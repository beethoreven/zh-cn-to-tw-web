// Google 登入、授權檢查、登出，以及沒登入時的頁面鎖定。
//
// 登入後拿到的 Google ID Token 只用來跟後端換一次應用程式自己的 session
// token（/auth/login），之後一律用 session token（見 js/core/api.js 的說明）。
// 這份前端只給桌面版用。登入不在內嵌 WebView 裡跑 Google 的登入彈出視窗
// （Google 會限制/降級內嵌瀏覽器裡的登入流程，實測撞過 window.open 被擋、
// 帳戶選擇視窗越開越多），而是請桌面殼用系統瀏覽器完成登入，殼再呼叫
// handleCredentialResponse() 把結果交回來。頁面不載入 Google 的任何腳本。
//
// 這個模組只管登入本身；登入狀態改變時用事件通知其他模組：
// - auth:authorized   授權通過（payload: {email, isAdmin}）
// - auth:signed-out   回到未登入狀態（各模組把自己的狀態清掉）

import { API_BASE, DESKTOP_MODE } from "../core/config.js";
import {
  authHeaders,
  getSessionToken,
  handleDesktopSignInFailed,
  isTemporaryError,
  setSessionToken,
  settleReauthWaiters,
} from "../core/api.js";
import { exposeToShell, postToShell } from "../core/bridge.js";
import { byId } from "../core/dom.js";
import { emit } from "../core/events.js";
import { showConfirmDialog } from "../core/modal.js";
import { fetchUpdateMessage } from "../core/version.js";
import { hideConnectionNotice, showConnectionNotice, showToast } from "../core/toast.js";
import { state } from "../app/state.js";
import { refreshLockStates } from "../app/workflow.js";

// 鎖定效果特意套用在 .main-column（不是整個 .container）：CSS 的 opacity
// 會透過合成往下影響所有子元素，子元素自己設 opacity:1 沒辦法蓋掉父層的
// 效果——.sidebar-column（阿舍老師的叮嚀）是 .main-column 的手足，不是
// 子孫，這樣鎖定就完全影響不到它。這只是視覺提示，真正擋掉未授權存取的
// 是後端每支 API 自己驗證 token。
const mainColumnEl = document.querySelector(".main-column");
const googleSigninBtnEl = byId("google-signin-button");
const accountSlotEl = byId("account-slot");
const accountLabelEl = byId("account-label");
const accountDropdownEl = byId("account-dropdown");
const btnSignOut = byId("btn-sign-out");
const btnSignOutAll = byId("btn-sign-out-all");

export function setPageLocked(locked) {
  mainColumnEl.classList.toggle("page-locked", locked);
}

// 被要求強制更新時的說明。查到一次就一直擋到重開 App（空字串代表沒有）
let updateMessage = "";

function showUpdateRequiredUI() {
  googleSigninBtnEl.hidden = true;
  accountSlotEl.hidden = true;
  setPageLocked(true);
  showConnectionNotice(updateMessage, true);
}

// 版本太舊就鎖住整個畫面並回傳 true。不發出 auth:authorized，所以劇本案
// 選不了，各 Stage 的開始按鈕也都維持鎖住。
async function blockIfOutdated() {
  if (!updateMessage) updateMessage = await fetchUpdateMessage();
  if (!updateMessage) return false;
  showUpdateRequiredUI();
  return true;
}

// 暫時查不到登入狀態時，隔一段時間自己再查，不用請使用者重新整理。每次失敗間隔
// 加倍，後端長時間有問題時不會一直打它。
const AUTH_RETRY_FIRST_MS = 10 * 1000;
const AUTH_RETRY_MAX_MS = 5 * 60 * 1000;
let authRetryDelay = AUTH_RETRY_FIRST_MS;
let authRetryTimer = null;

function stopAuthRetry() {
  clearTimeout(authRetryTimer);
  authRetryTimer = null;
  authRetryDelay = AUTH_RETRY_FIRST_MS;
}

// 連不上後端，或後端暫時回錯：先鎖住，但存著的登入一定要留著。後端恢復之後它
// 仍然有效，清掉的話，一次短暫的故障就會讓當時打開 App 的人全部要重新登入。
function showStatusUnavailable() {
  state.authorized = false;
  setPageLocked(true);
  showConnectionNotice(
    "暫時連不上伺服器，會自動重試，不用重新登入。\n" +
      "如果久未使用，伺服器可能正在啟動（約需 1 分鐘）；若持續失敗請檢查網路連線。",
    true
  );
  clearTimeout(authRetryTimer);
  authRetryTimer = setTimeout(checkAuthStatus, authRetryDelay);
  authRetryDelay = Math.min(authRetryDelay * 2, AUTH_RETRY_MAX_MS);
}

function showSignedOutUI() {
  stopAuthRetry();
  setSessionToken(null);
  state.authorized = false;
  state.isAdmin = false;
  googleSigninBtnEl.hidden = false;
  accountSlotEl.hidden = true;
  accountDropdownEl.hidden = true;
  setPageLocked(true);
  // 回到未登入狀態時一併清掉連線提示——不清的話，先前的「正在連線…」
  // 或「此帳號尚未獲得授權」會留在畫面上，跟現在的登入按鈕互相矛盾。
  hideConnectionNotice();
  // 其他模組各自清掉自己的狀態（劇本案選擇、選項快取、各 Stage 的工作…）：
  // 同一個畫面換一個帳號登入後，不能還看得到上一個使用者的結果，下載鍵
  // 背後也不能還指著上一個使用者的 job。
  emit("auth:signed-out");
  // 等重新登入的途中登出：等待中的請求放行（各 Stage 已經因為上面的
  // auth:signed-out 作廢了這一輪，放行後的結果不會寫進畫面），「重新登入
  // 沒有完成」的對話窗也一併關掉，不然會蓋在未登入的畫面上
  settleReauthWaiters();
  refreshLockStates();
  // 登入到一半才查到要更新時，不能又把登入按鈕放出來
  if (updateMessage) showUpdateRequiredUI();
}

function showSignedInUI(email) {
  googleSigninBtnEl.hidden = true;
  accountSlotEl.hidden = false;
  accountLabelEl.textContent = email ? email.split("@")[0] : "帳號";
}

async function checkAuthStatus() {
  if (!getSessionToken()) {
    setPageLocked(true);
    return;
  }
  // 啟動（有存著的 token）與登入都會走到這裡。已經授權過代表這是工作中途
  // 憑證失效的重新登入，不檢查版本，不能打斷正在跑的工作
  if (!state.authorized && (await blockIfOutdated())) return;
  // 等回應的期間可能已經重新登入（或登出）了：這時候回來的結果講的是舊的憑證，
  // 用它來判斷的話，會把剛拿到的新憑證清掉
  const token = getSessionToken();
  const stale = () => token !== getSessionToken();
  try {
    const res = await fetch(`${API_BASE}/auth/status`, { headers: authHeaders() });
    const data = await res.json().catch(() => ({}));
    if (stale()) return;
    // 不印 email：10.15 那包把網頁的 console 輸出寫進使用者電腦上的 log 檔，
    // 遠端排查時會請使用者把那個檔案傳過來，診斷只需要授權結果
    console.log("[auth] /auth/status →", res.status, {
      authorized: !!data.authorized,
      is_admin: !!data.is_admin,
    });
    if (isTemporaryError(res)) {
      showStatusUnavailable();
    } else if (res.status === 200) {
      stopAuthRetry();
      state.authorized = !!data.authorized;
      state.isAdmin = !!data.is_admin;
      showSignedInUI(data.email);
      if (!state.authorized) {
        setPageLocked(true);
        showConnectionNotice("此帳號尚未獲得授權，請聯絡管理員。", true);
        showToast("此帳號尚未獲得授權", "error");
      } else {
        setPageLocked(false);
        hideConnectionNotice();
        emit("auth:authorized", { email: data.email, isAdmin: state.isAdmin });
      }
    } else {
      // token 過期或無效，視同沒登入，回到登入前的狀態
      showSignedOutUI();
      showToast("登入已過期，請重新登入", "error");
    }
  } catch (err) {
    // 網路層級的失敗（例如 CORS 被擋、連不上後端）：一定要讓使用者知道
    // 檢查失敗了，不能靜默鎖住、讓頁面莫名其妙變灰。
    if (stale()) return;
    console.error("[auth] checkAuthStatus 發生例外：", err);
    showStatusUnavailable();
  }
}

// Google 回傳的 response.credential 是 Google ID Token（效期約 1 小時），
// 這裡換一次應用程式自己的 session token。不管成功還是失敗，都要呼叫
// settleReauthWaiters() 放行正在等重新登入的呼叫端，見 js/core/api.js。
// 桌面殼登入完成後會直接呼叫這支（見 js/core/bridge.js），另外帶
// response.nonce：殼這次登入產生的 nonce 原值，後端用它確認這個 token
// 是這個 App 自己登入拿到的（見 zh-cn-to-tw-backend 的 auth_utils/auth.py）。
// 還沒帶 nonce 的舊版殼沒有這個欄位，JSON.stringify 會略過 undefined 的
// 欄位，送出去的內容跟以前一樣。
async function handleCredentialResponse(response) {
  try {
    const res = await fetch(`${API_BASE}/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id_token: response.credential, nonce: response.nonce }),
    });
    const data = await res.json().catch(() => ({}));
    if (isTemporaryError(res)) {
      // 不是帳號的問題，請使用者再試一次就好。工作途中重新登入的話，等待中的
      // 請求與畫面上的工作都要留著
      handleDesktopSignInFailed(data.error || "伺服器暫時沒有回應");
      return;
    }
    if (!res.ok) {
      showSignedOutUI();
      settleReauthWaiters();
      showToast(data.error || "登入失敗，請再試一次", "error");
      return;
    }
    setSessionToken(data.session_token);
    settleReauthWaiters();
    checkAuthStatus();
  } catch (err) {
    console.error("[auth] 登入換發 session 失敗：", err);
    handleDesktopSignInFailed("連不上伺服器，請檢查網路連線");
  }
}

function initGoogleSignIn() {
  if (!DESKTOP_MODE) {
    // 不是桌面殼載入的（例如直接用瀏覽器打開）：沒有任何方式能登入，維持
    // 鎖住並說明原因。以前的純瀏覽器版已經停用
    googleSigninBtnEl.hidden = true;
    setPageLocked(true);
    showConnectionNotice("請使用桌面版 App。", true);
    return;
  }

  const hasSessionToken = !!getSessionToken();
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "desktop-signin-btn";
  btn.textContent = "使用 Google 帳戶登入";
  btn.addEventListener("click", () => {
    postToShell("desktopSignIn", {});
  });
  // 不用 replaceChildren()：它要 Safari 14，10.15 出廠的 Safari 13.0 沒有，
  // 呼叫下去是 TypeError，登入按鈕就整個出不來
  googleSigninBtnEl.innerHTML = "";
  googleSigninBtnEl.appendChild(btn);

  setPageLocked(true);
  if (hasSessionToken) {
    // localStorage 裡已經有存起來的 token，直接拿去問後端還有沒有效——這就是
    // 「重新整理/重開 App 不會登出」的關鍵。先鎖住再問：Render 冷啟動實測
    // 可能超過一分鐘，沒鎖的話使用者會看到一個可以操作、但所有下拉選單都
    // 是空的表單。checkAuthStatus 三條路徑都會正確設定最終狀態。
    showConnectionNotice("正在連線到伺服器…\n如果久未使用，可能需要約 1 分鐘的冷啟動，請稍候。");
    checkAuthStatus();
  } else {
    // 還沒登入也先查，不用等登入完才知道要更新
    blockIfOutdated();
  }
}

// 跟一般登出不同，這裡要等後端回應：這是使用者察覺帳號可能外洩時用的，
// 後端沒有真的撤銷成功的話一定要讓使用者知道，不能看起來像成功了。
// 401 代表這個 token 本來就已經失效，對這一台來說結果相同，照樣登出。
async function signOutEverywhere() {
  try {
    const res = await fetch(`${API_BASE}/auth/logout-all`, { method: "POST", headers: authHeaders() });
    if (res.status !== 200 && res.status !== 401) throw new Error(`HTTP ${res.status}`);
  } catch (err) {
    console.error("[auth] 登出所有裝置失敗：", err);
    showToast("登出所有裝置失敗，其他裝置的登入仍然有效，請稍後再試", "error");
    return;
  }
  showSignedOutUI();
  showToast("已登出所有裝置", "success");
}

export function initLogin() {
  exposeToShell("handleCredentialResponse", handleCredentialResponse);
  // 殼的系統瀏覽器登入失敗時呼叫（兩個殼都有），見 js/core/api.js
  exposeToShell("__desktopSignInFailed", handleDesktopSignInFailed);

  accountSlotEl.addEventListener("click", () => {
    accountDropdownEl.hidden = !accountDropdownEl.hidden;
  });
  document.addEventListener("click", (e) => {
    if (!accountSlotEl.contains(e.target)) accountDropdownEl.hidden = true;
  });

  btnSignOut.addEventListener("click", (e) => {
    // 這個按鈕包在 account-slot 裡面，點擊事件會往上冒泡觸發 account-slot
    // 自己的「切換下拉選單開關」監聽器，把剛關好的下拉選單又扳回開啟
    e.stopPropagation();
    // 讓後端也把這個 session 刪掉，登出應該要是真的登出。刻意不 await：
    // 失敗（例如網路問題）也不該擋住使用者登出。
    fetch(`${API_BASE}/auth/logout`, { method: "POST", headers: authHeaders() }).catch(() => {});
    showSignedOutUI();
  });

  btnSignOutAll.addEventListener("click", (e) => {
    e.stopPropagation();
    accountDropdownEl.hidden = true;
    showConfirmDialog({
      title: "登出所有裝置",
      message: "這個帳號在每一台電腦上的登入都會失效，包含這一台。進行中的工作會在下次存取時要求重新登入。",
      confirmLabel: "全部登出",
      onConfirm: signOutEverywhere,
    });
  });

  initGoogleSignIn();
}
