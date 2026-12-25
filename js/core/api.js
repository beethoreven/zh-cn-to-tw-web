// 呼叫後端：登入憑證（session token）、自動附上憑證的 authedFetch，以及
// 憑證中途失效時「就地重新登入、再自動重打一次」的機制。
//
// 憑證是應用程式自己簽發的 session token（/auth/login 用 Google ID Token
// 換來的，見後端 auth_utils/sessions.py），不是 Google ID Token 本身——
// Google 的只活約 1 小時，直接拿來用會讓長時間的工作每小時被打斷一次，
// 甚至讓已經付費算出來的 LLM 結果存不下來（實測發生過）。session token
// 是滑動效期，只要還在用就不會過期。存在 localStorage：重新整理、重開
// App 都還在，只有明確登出才清掉。

import { DESKTOP_MODE, SESSION_TOKEN_STORAGE_KEY } from "./config.js";
import { postToShell } from "./bridge.js";
import { showReauthFailedDialog } from "./modal.js";
import { showToast } from "./toast.js";

let sessionToken = localStorage.getItem(SESSION_TOKEN_STORAGE_KEY);

export function getSessionToken() {
  return sessionToken;
}

export function setSessionToken(token) {
  sessionToken = token;
  if (token) {
    localStorage.setItem(SESSION_TOKEN_STORAGE_KEY, token);
  } else {
    localStorage.removeItem(SESSION_TOKEN_STORAGE_KEY);
  }
}

export function authHeaders() {
  return sessionToken ? { Authorization: `Bearer ${sessionToken}` } : {};
}

// ===== 憑證中途失效時的重新登入 =====
//
// session 還是可能因為其他原因失效（管理員停用帳號、真的閒置太久），這時
// 401 代表的是「登入過，但這個 token 剛好在這個時間點失效」——如果跟真的
// 沒登入一樣直接判定失敗、清掉狀態，已經花了 LLM 費用算出來的結果會存不
// 下來。所以 authedFetch 撞到 401 時就地觸發一次重新登入，等拿到新 token
// 後用同一組參數自動重打一次，呼叫端完全不用知道中間發生過這件事。
// 管理員停用的帳號，重新登入本身會在 /auth/login 的白名單檢查失敗，不會
// 無限重試。

let reauthInFlight = false;
let reauthResolvers = [];

export function isReauthInFlight() {
  return reauthInFlight;
}

function triggerReauth() {
  if (DESKTOP_MODE) {
    postToShell("desktopSignIn", {});
  } else {
    // 不是桌面殼載入的頁面沒有人能完成登入：直接走登入失敗那條路，不然等
    // 重新登入的請求會永遠卡住
    handleDesktopSignInFailed("請使用桌面版 App");
  }
}

// 同一次過期只觸發一次重新登入，不管同時有幾個請求撞到 401——不然背景
// 輪詢加上使用者手動點的按鈕，可能一次跳出好幾個系統瀏覽器分頁
function requestReauthOnce() {
  if (reauthInFlight) return;
  reauthInFlight = true;
  showToast("登入已過期，請重新登入以繼續（目前的工作進度不會遺失）", "error");
  triggerReauth();
}

// 等下一次重新登入成功——刻意不設逾時：使用者可能過一段時間才回來完成
// 系統瀏覽器那邊的登入，讓呼叫端這樣等著，好過顯示「工作不見了」這種
// 誤導訊息逼使用者重新上傳/重新校對
function waitForReauth() {
  return new Promise((resolve) => {
    reauthResolvers.push(resolve);
  });
}

// 不管重新登入成功還是失敗，都要呼叫這支把等待中的呼叫端放行——失敗時
// 漏做的話 reauthInFlight 會永遠卡在 true：所有背景輪詢會永遠跳過，之後
// 任何 401 也不會再觸發新的一次重新登入，使用者只能整頁重新整理才能恢復。
export function settleReauthWaiters() {
  reauthInFlight = false;
  closeReauthFailedDialog();
  const resolvers = reauthResolvers;
  reauthResolvers = [];
  resolvers.forEach((resolve) => resolve());
}

// 桌面殼的系統瀏覽器登入失敗（逾時、分頁被關掉、本機 port 被占用）時，
// 殼會呼叫這支（經 window.__desktopSignInFailed，見 js/auth/login.js）。
//
// 重新登入的狀態：閒置 →（撞到 401）等待中 →（殼交回 token）放行。原本
// 殼在失敗時只跳 alert、不通知網頁，「等待中」就沒有任何出口：
// reauthInFlight 永遠是 true，所有輪詢每一輪都跳過，之後的 401 也不會再
// 觸發登入，畫面停在「執行中」直到整頁重新整理。
//
// 失敗時刻意不放行等待中的請求：放行的話它們會拿舊 token 重打、拿到 401，
// 呼叫端只會把它當成「找不到這個處理進度」，把明明還在跑的工作標成失敗。
// 改成留在「等待中」，給一顆「重新登入」按鈕讓使用者自己決定何時再試。
// 不在重新登入流程中（沒登入時按登入鈕失敗）就維持原本的提示。
let closeReauthDialog = null;

function closeReauthFailedDialog() {
  if (closeReauthDialog) {
    closeReauthDialog();
    closeReauthDialog = null;
  }
}

export function handleDesktopSignInFailed(reason) {
  if (!reauthInFlight) {
    alert(`登入失敗，請重試（${reason}）`);
    return;
  }
  closeReauthFailedDialog();
  closeReauthDialog = showReauthFailedDialog({
    reason,
    onRetry: () => {
      closeReauthDialog = null;
      triggerReauth();
    },
  });
}

// 除了不需要登入的端點（/api/health、/api/ta-notice、/auth/*）以外，所有
// 打後端的 fetch 都要透過這支。options.body 是字串或 FormData 時重打都安全
// （字串可重複使用，FormData 也不會因為傳給 fetch() 一次就被消耗掉）。
export async function authedFetch(url, options) {
  const opts = options || {};
  const headers = Object.assign({}, opts.headers || {}, authHeaders());
  const res = await fetch(url, Object.assign({}, opts, { headers }));
  if (res.status !== 401 || !sessionToken) return res;
  requestReauthOnce();
  await waitForReauth();
  const retryHeaders = Object.assign({}, opts.headers || {}, authHeaders());
  return fetch(url, Object.assign({}, opts, { headers: retryHeaders }));
}

// 後端暫時沒辦法回答（請求太頻繁、重新啟動中、連不上資料庫），不是「這件事
// 不成立」：登入還有效、工作也還在跑，過一會兒再問就好。不能跟 401（登入失效）、
// 404（找不到這個工作）用同一種方式處理。
export function isTemporaryError(res) {
  return res.status === 429 || res.status >= 500;
}

// 輪詢進度時碰到暫時的錯誤，要顯示在狀態列的話。工作還在伺服器上跑，不能標成
// 失敗，但也不能什麼都不說：畫面停著不動，看起來像當掉。
export function temporaryErrorText(data) {
  return `${(data && data.error) || "暫時連不上伺服器"}（工作仍在進行，會自動重試）`;
}

// 把非 2xx 的回應轉成例外，訊息優先用後端的 error 欄位
export async function errorFromResponse(res, fallback) {
  const data = await res.json().catch(() => ({}));
  const err = new Error(data.error || fallback);
  err.details = data.details;
  return err;
}
