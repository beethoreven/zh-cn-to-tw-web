// Stage 之間的串接：「做完接下一個」與「下一步」按鈕，以及選接續時的確認提示。
//
// 規則（跟畫面上的說明文字一致）：
// - 接下去要跑哪個 Stage，一律看 js/app/workflow.js 的 planFrom 排出來的
//   planned（Stage 1 的「完成後自動接續執行」選單、Stage 2 的「接續 Stage 3
//   校對」開關都在那裡算），這裡不自己再判斷一次開關。Stage 2 接 Stage 3
//   不等分析報告，那只是給人看的提醒。
// - 自動接到 Stage 2／Stage 3 時，每個 Stage 一律用自己畫面上的設定（model、
//   輸出格式、分析報告開關…），誰都不沿用誰。使用者可以先到後面的 Stage 選好，
//   再從前面開始跑；前面的 Stage 在跑的時候，後面 Stage 的設定也還可以改，
//   輪到它開始時才讀。
// - 選了會接續的設定時，畫面上列出後面各 Stage 會用的 model 與輸出格式
//   （renderChainHints），不用切過去也看得到。

import { on } from "../core/events.js";
import { byId } from "../core/dom.js";
import { scrollToStage, setCollapsed } from "./stage-card.js";
import { getStageStatus, planFrom } from "./workflow.js";
import * as stage2 from "../stages/stage2.js";
import * as stage3 from "../stages/stage3.js";

function formatName(docx) {
  return docx ? "docx" : "txt";
}

function describeStage2() {
  const s = stage2.describeForChain();
  const analysis = s.analysis ? `分析報告用 ${s.model}` : "不做分析報告";
  return `Stage 2 通用修改（${analysis}，輸出 ${formatName(s.docx)}）`;
}

function describeStage3() {
  const s = stage3.describeForChain();
  const preprocess = s.preprocess ? "，會再做前置處理" : "";
  return `Stage 3 校對（用 ${s.model}${preprocess}，輸出 ${formatName(s.docx)}）`;
}

// 從 origin 開始會接續跑到的 Stage，各用什麼設定。沒有要接續就回傳空字串。
function describePlan(origin) {
  const next = planFrom(origin).filter((stage) => stage > origin);
  if (!next.length) return "";
  const parts = next.map((stage) => (stage === 2 ? describeStage2() : describeStage3()));
  const where = next.length > 1 ? "各 Stage" : ` Stage ${next[0]}`;
  return `接下來：${parts.join(" → ")}。要改請到${where} 的設定。`;
}

function renderHint(el, text) {
  el.textContent = text;
  el.hidden = !text;
}

export function renderChainHints() {
  renderHint(byId("stage1-chain-hint"), describePlan(1));
  renderHint(byId("pattern-chain-hint"), describePlan(2));
}

export function initChain() {
  on("stage1:done", (event) => {
    if (getStageStatus(2) === "planned") {
      stage2.startFromUpstream(event.jobId, "Stage 1 的結果");
    } else if (getStageStatus(3) === "planned") {
      stage3.startFromUpstream(event.jobId, "Stage 1 的結果", "stage1");
    }
  });

  on("stage2:done", (event) => {
    if (getStageStatus(3) !== "planned") return;
    stage3.startFromUpstream(event.jobId, "Stage 2 的結果", "stage2");
  });

  on("stage1:next", (event) => {
    if (event.stage === 2) {
      stage2.acceptSource(event.jobId, "Stage 1 的結果");
    } else {
      stage3.acceptSource(event.jobId, "Stage 1 的結果", "stage1");
    }
    setCollapsed(event.stage, false);
    scrollToStage(event.stage);
  });

  on("stage2:next", (event) => {
    stage3.acceptSource(event.jobId, "Stage 2 的結果", "stage2");
    setCollapsed(3, false);
    scrollToStage(3);
  });

  // 接續提示：接續選單／開關、後面 Stage 的設定（各 Stage 改了設定、model
  // 選單載入或因換劇本案重畫時會 emit stage:settings-changed）
  byId("stage1-chain-select").addEventListener("change", renderChainHints);
  byId("pattern-chain-toggle").addEventListener("change", renderChainHints);
  on("stage:settings-changed", renderChainHints);
  renderChainHints();
}
