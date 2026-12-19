// 本機 OCR：PDF 一律在使用者電腦上辨識，後端只收辨識完的文字。
// - Mac 11+、Windows：桌面殼內嵌的 zh-cn-to-tw-ocr-service（HTTP，用到才開）
// - Mac 10.15：殼內嵌的 Tesseract（訊息通道，見 runVisionOcrJob）

import { DESKTOP_MODE, DESKTOP_OCR_TOKEN } from "../core/config.js";
import { postToShell, exposeToShell } from "../core/bridge.js";

// 本機 OCR service 是「用到才開、用完就關」的：它只在 Stage 1 的 OCR 那一步
// 派得上用場，而且 OCR 模型的記憶體佔用跑完不會完全還回去，關掉重開才收得
// 回來。所以它平常根本沒在跑，port 也不是固定值——網址上刻意不帶 port，改由
// 桌面殼在服務起來/關掉時直接把最新的值寫進 window.__OCR_PORT__。刻意不走
// 「改網址再重新載入」那條路，那樣會把使用者做到一半的工作狀態清掉。
function desktopOcrBase() {
  if (!DESKTOP_MODE) return null;
  const port = window.__OCR_PORT__;
  return port ? `http://127.0.0.1:${port}` : null;
}

// 請桌面殼把本機 OCR 服務拉起來，並等到它真的可以服務了才回傳 base URL。
// 一定要等：殼啟動 process、process 綁好 port、port 再被推回這個頁面，
// 整串是非同步的。這裡等的是 /health 真的回應，不是只等 port 出現——
// port 是 process 一綁好就印出來的，那時候 Flask 不見得已經開始接受連線。
//
// 裝好之後第一次啟動很慢：系統會先逐一檢查服務內嵌的上百個執行檔與函式庫
// （Mac 實測 49～79 秒，之後不到 2 秒）。殼那邊每次最多等 180 秒、重試一次，
// 這裡的上限要比殼的兩次加起來長，不然殼還在等、這裡先放棄了。等超過
// 15 秒就告訴使用者這是第一次啟動的正常現象，不要讓人以為當掉了。
const OCR_STARTUP_LIMIT_MS = 400000;
const OCR_STARTUP_SLOW_NOTICE_MS = 15000;

async function ensureDesktopOcrReady(onSlow) {
  postToShell("ocrService", { action: "start" });

  const started = Date.now();
  const deadline = started + OCR_STARTUP_LIMIT_MS;
  let slowNoticeShown = false;
  while (Date.now() < deadline) {
    if (!slowNoticeShown && onSlow && Date.now() - started > OCR_STARTUP_SLOW_NOTICE_MS) {
      slowNoticeShown = true;
      onSlow();
    }
    const base = desktopOcrBase();
    if (base) {
      try {
        const res = await fetch(`${base}/health`, { headers: { "X-OCR-Token": DESKTOP_OCR_TOKEN } });
        if (res.ok) return base;
      } catch (e) {
        // 還沒開始接受連線，下一輪再試
      }
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error("本機 OCR 服務啟動逾時，請再按一次「上傳並開始繁化」重試");
}

// OCR 結束（結果已經拿到手）就把服務關掉釋放記憶體；失敗也要關。
function releaseDesktopOcr() {
  if (!DESKTOP_MODE) return;
  postToShell("ocrService", { action: "stop" });
}

// 本機 ocr-service 的 /ocr/pdf/start 只負責啟動、立刻回 job_id，實際的逐頁
// OCR 在它自己的背景執行緒跑，這裡輪詢 /ocr/pdf/status/<job_id> 拿進度。
// 本機服務沒有登入 token，改帶 X-OCR-Token。
// 連續幾次連不上本機服務就當它已經死了（每 5 秒一次，約 15 秒）。
const MAX_CONSECUTIVE_POLL_ERRORS = 3;

function pollLocalOcrJob(jobId, hooks) {
  return new Promise((resolve, reject) => {
    let consecutiveErrors = 0;
    const fail = (message) => {
      clearInterval(timer);
      reject(new Error(message));
    };
    // 先立刻查一次，再每 5 秒一次
    const tick = async () => {
      // 服務中途結束（crash、被系統砍掉）時殼會把 port 清成 null。job 只存在
      // 那個服務的記憶體裡，就算之後再拉起一個新的也查不到這個 job，等下去
      // 不會有結果。原本這裡只有「done／failed」兩個出口，服務死掉時每一輪
      // 都落進下面的 catch、永遠等不到結束，Stage 1 會一直停在「執行中」、
      // 所有表單鎖住。
      const base = desktopOcrBase();
      if (!base) {
        fail("本機 OCR 服務意外結束，請再按一次「上傳並開始繁化」重試");
        return;
      }
      let res;
      let job;
      try {
        res = await fetch(`${base}/ocr/pdf/status/${jobId}`, {
          headers: { "X-OCR-Token": DESKTOP_OCR_TOKEN },
        });
        job = await res.json();
      } catch (e) {
        // 本機連線偶爾失敗一次就再試，連續失敗才當成服務已經不在了
        consecutiveErrors++;
        if (consecutiveErrors >= MAX_CONSECUTIVE_POLL_ERRORS) {
          fail("連不上本機 OCR 服務，請再按一次「上傳並開始繁化」重試");
        }
        return;
      }
      consecutiveErrors = 0;

      hooks.onLogs(job.logs);

      if (!res.ok || job.status === "failed") {
        clearInterval(timer);
        reject(new Error(job.error || "本機 OCR 辨識失敗"));
        return;
      }
      if (job.status === "done") {
        clearInterval(timer);
        resolve(job);
        return;
      }

      // 依實際階段顯示。模型載入單獨要花一段時間（實測不同機器從 5 秒到
      // 25 秒都有，而且服務是用到才開的，每次都會重來一次），如果這段時間
      // 一路顯示「辨識中（第 0/N 頁）」，使用者會以為當掉了。
      if (job.phase === "preparing") {
        hooks.onStatus("本機 OCR 準備中（讀取 PDF）");
      } else if (job.phase === "loading_model") {
        hooks.onStatus("載入辨識模型中（每次辨識前一次，時間依電腦效能而定）");
      } else {
        hooks.onStatus(
          job.total_pages ? `本機 OCR 辨識中（第 ${job.current_page}/${job.total_pages} 頁）` : "本機 OCR 辨識中"
        );
      }
    };
    // 先排好 interval 再手動觸發第一次：tick() 裡 done/failed 會
    // clearInterval(timer)，順序反過來的話第一拍如果剛好就該收尾，timer
    // 還沒賦值，清不掉真正的 interval。
    const timer = setInterval(tick, 5000);
    tick();
  });
}

// 10.15 分流的本機 OCR：zh-cn-to-tw-ocr-service 在真正的 macOS 10.15 上跑
// 不動（見 zh-cn-to-tw-mac 的 TesseractOCRManager.swift），改用 visionOcr 訊息
// 通道——把 PDF 讀成 base64 postMessage 過去，殼用內嵌的 Tesseract 處理
// （2.0（含）以前用 Apple Vision framework，10.15 的 Vision 只認得英文，所以換掉；
// 通道名稱沿用舊名），
// 再呼叫 window.__visionOcrProgress(payload) 把進度/結果推回來。resolve 的
// 形狀（{ pages, layout }）刻意跟 pollLocalOcrJob 一致。
function runVisionOcrJob(file, options, hooks) {
  return new Promise((resolve, reject) => {
    const jobId = `${Date.now()}-${Math.random().toString(36).slice(2)}`;

    // 用完就拆掉，避免上一份工作的殘留 callback 在下一份工作開始後才姍姍
    // 來遲（用 jobId 比對雖然也能擋掉，但拆乾淨更保險）
    exposeToShell("__visionOcrProgress", (payload) => {
      if (payload.jobId !== jobId) return;
      hooks.onLogs(payload.logs);

      if (payload.status === "failed") {
        delete window.__visionOcrProgress;
        reject(new Error(payload.error || "本機 OCR 辨識失敗"));
        return;
      }
      if (payload.status === "done") {
        delete window.__visionOcrProgress;
        resolve({ pages: payload.pages, layout: payload.layout });
        return;
      }
      hooks.onStatus(
        payload.totalPages
          ? `本機 OCR 辨識中（第 ${payload.currentPage != null ? payload.currentPage : 0}/${payload.totalPages} 頁）`
          : "本機 OCR 準備中（讀取 PDF）"
      );
    });

    const reader = new FileReader();
    reader.onerror = () => {
      delete window.__visionOcrProgress;
      reject(new Error("讀取 PDF 檔案失敗"));
    };
    reader.onload = () => {
      const base64 = String(reader.result).split(",")[1] || "";
      postToShell("visionOcr", {
        jobId,
        pdfBase64: base64,
        dpi: options.dpi,
        detectCover: options.detectCover,
        splitLeftRight: options.splitLeftRight,
      });
    };
    reader.readAsDataURL(file);
  });
}

// 對外的單一入口：依平台選擇 OCR 方式，回傳 { pages, layout, possibleMissing }。
// pages 是每一頁的文字；layout 是每一頁的版面（每一行在頁面上的位置，後端靠它
// 判斷頁首頁碼與分段，格式見後端 pipeline/layout_join.py），舊版 App 內嵌的 OCR
// 不會給，是 null；possibleMissing 是要對照原檔確認的位置
// （[{kind, page, pdf_page, half, line, before, after, text}]，kind 是
// "gap"＝可能漏了一行、"unclear"＝這一行認不清楚），只有本機 OCR 服務會
// 回報，Tesseract 那條路一律是空陣列。
// options: {dpi, detectCover, splitLeftRight, boxThresh, useVision}
// hooks: {onStatus(text), onLogs(logs)}
export async function runLocalOcr(file, options, hooks) {
  if (options.useVision) {
    // 殼每頁跑一次 Tesseract 就結束，沒有常駐的 subprocess 要啟動/關閉
    hooks.onStatus("本機 OCR 準備中（讀取 PDF）");
    const result = await runVisionOcrJob(file, options, hooks);
    return { pages: result.pages, layout: result.layout || null, possibleMissing: [] };
  }

  hooks.onStatus("啟動本機 OCR 服務");
  // 服務平常是關著的，這裡請殼把它拉起來並等到真的可以用。不管後面成功
  // 還是失敗，finally 都會把它關掉，記憶體不會一直佔著。
  try {
    const ocrBase = await ensureDesktopOcrReady(() =>
      hooks.onStatus("啟動本機 OCR 服務（第一次使用需要比較久，可能要一兩分鐘，請稍候）")
    );
    hooks.onStatus("本機 OCR 辨識中");
    const formData = new FormData();
    formData.append("file", file);
    formData.append("dpi", options.dpi);
    formData.append("detect_cover", options.detectCover ? "true" : "false");
    formData.append("split_left_right", options.splitLeftRight ? "true" : "false");
    formData.append("box_thresh", options.boxThresh);

    const startRes = await fetch(`${ocrBase}/ocr/pdf/start`, {
      method: "POST",
      headers: { "X-OCR-Token": DESKTOP_OCR_TOKEN },
      body: formData,
    });
    if (!startRes.ok) {
      const err = await startRes.json();
      throw new Error(err.error || "本機 OCR 辨識失敗");
    }
    const started = await startRes.json();
    const job = await pollLocalOcrJob(started.job_id, hooks);
    return { pages: job.pages, layout: job.layout || null, possibleMissing: job.possible_missing || [] };
  } finally {
    // OCR 這一步已經結束，結果也已經在手上了，服務沒有存在的必要。後面
    // 把文字送去 Render 處理那段完全不需要它。
    releaseDesktopOcr();
  }
}
