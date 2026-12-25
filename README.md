# 中文

## 劇本殺繁化助手 — 前端

劇本殺劇本簡繁轉換工具的前端，唯一目標是被兩個桌面版 App（`zh-cn-to-tw-mac`、`zh-cn-to-tw-windows`）內嵌使用，搭配後端 API [`zh-cn-to-tw-backend`](https://github.com/beethoreven/zh-cn-to-tw-backend)。這份文件分成兩個獨立的部分，請依需求閱讀:

- **[專案報告](#專案報告)**：前端的流程與模組怎麼設計、跟桌面殼怎麼溝通、為什麼這樣做。
- **[架設 SOP](#架設-sop)**：本機跑起來測試、打包進桌面版、設定下載頁的步驟。

這兩部分刻意分開，不要交叉閱讀；報告是背景知識，SOP 是操作手冊。

---

## 專案報告

### 這是什麼

Vanilla JavaScript（無框架、無建置流程），被桌面殼內嵌載入，是桌面版 App 畫面唯一的來源。程式拆成 `js/` 底下的 ES module 與 `css/` 底下的樣式檔。

處理流程分成三個 Stage：

- **Stage 1 繁化**：PDF 在使用者本機 OCR，OCR 完的文字連同每一行在頁面上的位置送到後端，後端依版面用程式移除頁碼與頁首頁尾、接行分段（PDF 上的空行照留）、整理標點與引號，再簡轉繁，不呼叫 LLM。每一個刪除與換行的判斷都寫在「分段紀錄」裡，可以另外下載。
- **Stage 2 通用修改**：後端用程式把半形標點轉全形、套用「修改前 → 修改後」的替換範本，產出修改報告；可選擇請 LLM 看過字詞類的修改、提醒可能改錯的地方（只提醒、不改字）。
- **Stage 3 校對**：LLM 挑出錯字與用詞問題，使用者勾選要套用的建議。

1.x 版只有兩個 Stage，當時的 Stage 2 就是現在的 Stage 3。

判斷是不是桌面殼載入的，靠網址的查詢參數：桌面殼載入頁面時會帶 `?desktop=1&ocrToken=<隨機值>&apiBase=<後端網址>&appMajor=..&appMinor=..&osTier=..`，`js/core/config.js` 一開始就讀這些參數。沒有這些參數（直接用瀏覽器打開）時，頁面維持鎖住、只顯示「請使用桌面版 App」，也沒有登入按鈕。

### 系統架構

```
zh-cn-to-tw/                     ← meta-repo，本機開發統一入口，本身不部署
├── zh-cn-to-tw-backend/         ← 後端 API，部署到 Render（Flask）
├── zh-cn-to-tw-web/             ← 本 repo：main 分支被桌面版 App 內嵌；GitHub Pages 服務的是另一個獨立的 update-page 分支（下載頁）
├── zh-cn-to-tw-mac/             ← macOS 桌面殼（Swift/SwiftUI + WKWebView）
├── zh-cn-to-tw-windows/         ← Windows 桌面殼（WPF + WebView2）
└── zh-cn-to-tw-ocr-service/     ← 只在使用者本機跑的 OCR 服務，被桌面殼當子行程拉起
```

### 直向流程與三個 Stage

左側「阿舍老師的叮嚀」固定不動，右側由上往下排三張 Stage 卡片，最上面是流程進度條。橫向並排塞不下第三個 Stage，直向才有擴充空間。

- **收合只是視覺上的差異**：卡片收起來時內容原封不動留著，只有重新整理、開始新的工作或換了劇本案才會清掉。流程自動接續時，會收起做完的卡片、捲到正在跑的那張；使用者自己按「開始」時不捲動，因為人就在那張卡片上，捲動反而會把剛出現的進度區捲離畫面。
- **流程進度條**：每個 Stage 有六種狀態：還沒開始、等等會執行、執行中、這次不執行、已完成、失敗或中斷。「接下去跑哪個 Stage」唯一的依據是 `app/workflow.js` 的 `planFrom` 從接續設定算出來的排程，`app/chain.js` 只看排出來的結果，不自己再判斷一次開關。
- **鎖定規則**：「開始」類按鈕在任何工作進行中都鎖住；後面 Stage 的設定在前面 Stage 跑的時候仍然可以改，輪到自己跑才鎖。直接上傳檔案的那一兩秒也算處理中，不然上傳完成時清掉其他 Stage 的動作，會把剛按下開始的工作一起清掉。
- **接續時用哪個設定**：自動接續到的每個 Stage 一律用自己畫面上的設定（model、輸出格式、分析報告），不沿用前一個 Stage 的。可以先到後面的 Stage 選好再從前面開始；前面的 Stage 在跑的時候，後面 Stage 的設定也還能改，輪到它開始時才讀。選了會接續的設定時，Stage 1 的接續選單、Stage 2 的「接續 Stage 3 校對」下面會列出後面各 Stage 會用的 model 與輸出格式（`app/chain.js` 的 `renderChainHints`）。
- **劇本案**：有工作在進行時劇本案選單會鎖住：跑到一半換劇本案，後面接續的 Stage 會用新的劇本案送出，用量就記錯案子。真的換了劇本案，三個 Stage 的進度全部清掉。
- **個人範本**：使用者下載目前的範本、自己增減、再選回來。只存在畫面的記憶體裡，重新整理、關掉 App 或登出就清掉。選檔當下就用 `js/stages/pattern-template.js` 檢查格式（跟後端同一套規則、訊息逐字相同），後端套用時還會再檢查一次，那一份才是權威。
- **分析報告**：在背景輪詢，不鎖畫面、也不擋接續 Stage 3（它只是給人看的提醒），但會請桌面殼別讓系統睡著。
- 半形轉全形在 Stage 2 用程式做，所以 Stage 3 的請求會帶 `skip_fullwidth_punct=true`，校對的前置處理不再叫 LLM 轉全形。

### 模組怎麼分

依職責分成幾層 ES module：

- `core/`：跟畫面流程無關的基礎：設定、API、DOM 工具、事件、下載、版本檢查、跟殼的橋接。
- `auth/`：登入。
- `app/`：跨 Stage 的流程：共用狀態、鎖定、流程進度條、接續、劇本案、用量。
- `stages/`：三個 Stage 各自的畫面與流程，以及本機 OCR。
- `admin/`：管理員介面。

依賴方向固定是 core → auth → app → stages，沒有循環。Stage 之間不互相 import，「做完接下一個」集中在 `app/chain.js`；模組之間用一個很小的事件匯流排（`core/events.js`）溝通。CSS 依 tokens → base → layout → components → pages → utilities 的順序載入，優先權靠載入順序控制。

- **ES module 不能用 `file://` 載入**：`file://` 的 Origin 是 `"null"`，module script 一律走 CORS，會被擋下、整頁什麼都不執行。所以桌面殼改用固定、但有正常來源的網址：Windows 是 WebView2 虛擬主機 `https://zh-cn-to-tw.example`，Mac 是自訂 scheme `zhcntotw://app`。來源固定，登入狀態才能跨次啟動保留。
- **語法上限是 Safari 13.0**：Mac 10.15 那包內建的 Safari 13.0 不支援 `??`、`?.`、`||=`、`replaceAll`、`Array#at`、private fields、top-level await、`Promise.allSettled`、`replaceChildren`。只要一個模組用到，那個模組跟 import 它的模組全部不會執行，症狀是整頁看起來載入了卻什麼都沒有。CSS 也避開 `@layer`、巢狀語法、`inset`。
- **半路上的非同步結果要能作廢**：輪詢有 generation 守門，晚到的舊回應不能蓋掉新一輪的畫面。另外有一個「登出 epoch」（`app/workflow.js` 的 `getRunEpoch()`）：登出時遞增，還在半路上的流程（最長的是 Stage 1 的本機 OCR）回來時發現 epoch 變了就整個放棄，不會把上一個登入狀態的結果寫進現在的畫面，也不會用現在的登入送出去。

### 殼與網頁的約定

約定集中在 `js/core/bridge.js`：

- 網頁 → 殼：`window.webkit.messageHandlers.<channel>.postMessage(...)`（WebView2 沒有這個物件，Windows 殼在頁面載入前注入一段 shim 補上）。channel 有 `desktopSignIn`、`ocrService`、`activityGuard`，以及只有 Mac 10.15 那包才有的 `legacyDownload`、`visionOcr`（用 `hasShellChannel` 判斷）；`consoleLog` 是殼注入的腳本用來把 console 訊息轉給殼記錄。
- 殼 → 網頁：直接執行一段 JS，呼叫的全域名稱有 `handleCredentialResponse`（登入完成，連同 nonce 原值）、`window.__desktopSignInFailed`、`showToast`、`window.__attemptAutoSaveBeforeSleep`、`window.__visionOcrProgress`，殼也會直接寫入 `window.__OCR_PORT__`。
- ES module 裡宣告的函式預設不是全域的，一定要經過 `exposeToShell` 掛上去，否則殼呼叫時什麼都不會發生。新增或改名任何一個，兩個殼都要跟著改。

### 為什麼 GitHub Pages 不服務這個分支

桌面版是唯一的使用方式，網頁內容不該是任何人打開網址就能用的東西。只把網頁藏進子資料夾不算數：GitHub Pages 對某個分支開著，那個分支底下所有檔案都打得開。所以 `main` 分支放真正的網頁內容（桌面殼打包時從這裡複製），另外開一個完全獨立的 `update-page` 分支（orphan，跟 `main` 沒有共同的檔案與歷史）放下載頁，Pages 只服務 `update-page`。`main` 的內容從結構上就不在 Pages 的服務範圍內。兩個桌面殼打包時直接從本機的工作目錄複製檔案，跟 Pages 服務哪個分支無關。

### 本機 OCR 服務：用到才開、用完就關

PaddleOCR 載入模型後常駐要約 400 MB 記憶體，卻只有 Stage 1 的 OCR 那一步用得到。所以 `js/stages/ocr.js` 在真的要送 PDF 之前，才透過 `ocrService` channel 請桌面殼把服務拉起來；OCR 結束（不管成功失敗）就在 `finally` 裡請殼關掉。

- 服務印出 port 的當下通常還沒開始接受連線，所以要**輪詢 `/health` 直到真的能服務**才送 PDF。第一次啟動時系統會先檢查服務裡上百個執行檔，可能要一兩分鐘，等超過 15 秒會提示使用者，最多等 400 秒。
- port 每次開關都會變，**故意不寫進網址參數**（那樣一變動就要重新載入頁面，會清掉做到一半的狀態），改成殼把最新 port 寫進 `window.__OCR_PORT__`，每次打本機 OCR 之前才即時讀。

### 有工作在跑時請系統別睡著

`js/app/workflow.js` 的 `setBusy()`（任何 Stage 在跑）與 `setBackgroundTask()`（不鎖畫面的背景工作，目前是分析報告）任一個成立，就透過 `activityGuard` channel 通知殼 `start`，全部結束才 `stop`，殼請系統在這段期間別睡著。使用者可能把一份大劇本丟著跑一整晚，跑到一半被睡眠打斷，已經付費的 LLM 呼叫就白費了。

工作跑完到使用者真的存檔之間還有一段空窗，所以另外用 `hasDownloaded` 追蹤「最新一份結果存下來了沒」：任何 Stage 開始就變 `false`，真的下載成功才變 `true`。Mac 殼在系統即將睡眠前呼叫 `window.__attemptAutoSaveBeforeSleep()`，還沒存的話依 Stage 3 → 2 → 1 的順序自動點一次下載。這是 best-effort：系統的睡眠通知沒辦法真的延後睡眠，不保證來得及。

### 強制更新檢查

App 啟動時與登入時，`js/auth/login.js` 會呼叫 `js/core/version.js` 的 `fetchUpdateMessage()`，把 `appMajor`/`appMinor` 與分流送到後端 `GET /api/version_check`。開始各 Stage 時不檢查：使用者不該選好檔案、調完設定，甚至做完前面的 Stage，才被要求更新。工作中途憑證失效的重新登入也不檢查。

- `force_update` 是 `true` 就鎖住整個畫面，在上方持續顯示說明與下載頁網址，也不能登入。下載頁網址刻意寫死在前端、跟 App 一起打包，不用後端回傳的網址：網址由伺服器決定的話，後端被入侵時，這個使用者最容易相信的提示就能把人導去假的下載頁。
- 查詢本身失敗（網路問題、後端剛好在冷啟動）不擋：查不到版本狀態不該變成擋住使用者工作的理由。
- `osTier` 決定送哪個分流：Mac 是 `11+` 或 `10.15`，送 `os=macos`；Windows 送 `os=windows&os_version=default`。

### Mac 10.15 那包的差異

`osTier` 是 `10.15` 時，有兩條路不一樣：

- **本機 OCR**：10.15 跑不動 OCR 服務依賴的推論引擎，所以改走 `visionOcr` channel：把 PDF 讀成 base64 交給殼，殼用內嵌的 Tesseract 逐頁辨識，進度透過 `window.__visionOcrProgress` 推回來。payload 的欄位刻意跟 OCR 服務的工作狀態對齊，兩條路共用同一套進度顯示，最後都只交出頁面文字，送後端那段完全共用。（channel 與函式名稱裡的 `vision` 是舊名稱，沒有改。）
- **下載**：平常用 `fetch` 拿 blob、模擬點擊觸發下載，這在 Mac 要靠 macOS 11.3 才有的 `WKDownload`。10.15 改把檔案轉成 base64 交給殼的 `legacyDownload` channel，由殼寫進下載資料夾。

不管走哪條路，存檔前檔名一律經過 `js/core/filename.js`：只留最後一段路徑、只接受 `.txt` 與 `.docx`。檔名來自伺服器的回應，會變成使用者電腦上的檔案，這個 App 只會下載這兩種。兩個殼存檔時也各自再擋一次。

### 用量數字不走輪詢

用量（今日 Gemini 次數、Claude 費用）只在登入時與每個 Stage 結束時更新（`js/app/usage.js`），不掛在進度輪詢裡。判斷準則是：持續輪詢的東西，先問「晚幾秒才更新，誰會發現、會壞掉什麼」，答不出來就不該是即時的。

### 登入狀態

登入後拿到的 session token（後端自己發的，不是 Google 的 ID Token）存進 `localStorage`，關掉 App 再打開仍是登入狀態。`localStorage` 照來源分開存，所以桌面殼一定要用固定來源載入頁面；來源一換就讀不到舊的登入狀態。登入時網頁把 Google 的 ID Token 跟殼這次登入產生的 nonce 原值一起送到 `/auth/login`（`js/auth/login.js`）。帳號選單有「登出所有裝置」。

只有後端回 401（登入真的失效）才會清掉它。連不上、或後端暫時回 429／5xx 時，登入與正在跑的工作都留著，隔一段時間自動再查（`js/core/api.js` 的 `isTemporaryError`）：後端恢復之後 token 仍然有效，當成登出處理的話，一次短暫的故障就會讓當時打開 App 的人全部要重新登入。

### 叮嚀內容由後端供應

左側「阿舍老師的叮嚀」的內容放在後端（`GET /api/ta-notice`），不放在這個 repo：前端要讀同目錄的檔案，在某些載入方式下做不到，改由 API 供應，所有版本走同一條路，改內容也不用重新打包桌面版。

### 頁面的安全設定

- **內容安全政策（CSP）**：`index.html` 開頭的 `<meta http-equiv="Content-Security-Policy">` 只允許執行這個 App 自己的腳本，只連得到自己的後端（正式網址，以及開發用的 `http://localhost`／`http://127.0.0.1`，本機 OCR 服務也在那裡）。萬一有人把內容塞進頁面，也沒辦法從別處載入腳本或把資料送到別的主機。要注意：WebKit 的 `'self'` 不認 Mac 版的自訂 scheme，`zhcntotw:` 一定要明寫，不然 App 自己的腳本會全被擋下（瀏覽器裡測不出來）；不允許 inline style，樣式全部放在 `css/`。殼注入或執行的腳本不受 CSP 影響。
- **不載入 Google 的任何腳本**：登入由殼在系統瀏覽器完成，頁面不必多信任一個外部來源。
- **`?apiBase=` 只收自己的後端**：只接受正式的後端網址，或 `http://localhost`、`http://127.0.0.1`（任何 port，不能帶路徑）。登入時 Google 的憑證會送到這個網址，能被指到任意主機等於把憑證交給別人；不接受的值一律改用正式網址。
- **`escapeHtml` 連引號一起跳脫**：結果會被放進屬性值，只跳脫 `& < >` 的話，值裡的引號能讓屬性提早結束。
- **Word 檔的隱藏文字**：後端不讀設成隱藏的文字，回應帶回略過的字數，`js/core/upload-notice.js` 用對話框告訴使用者。

### 檔案結構

```
index.html                 唯一的頁面骨架
assets/favicon.png
css/
  tokens.css               顏色、間距等設計變數（含深色模式）
  base.css / layout.css    基本元素、整頁版面
  components/              各元件：帳號、叮嚀、開關、流程進度條、Stage 卡片、
                           進度紀錄、校對建議、範本修改、提示、對話框
  pages/admin.css          管理員介面
  utilities.css            最後載入的通用 class
js/
  main.js                  進入點：依序初始化各模組，最後才初始化登入
  core/                    config、api、dom、events、toast、download、filename、version、modal、bridge、upload-notice
  auth/login.js            登入、登出
  app/                     state、workflow、stage-card、chain、bootstrap、options、project、usage、ta-notice
  stages/                  stage1、stage2、stage3、ocr、pattern-template
  admin/                   管理員介面（使用者、權限、劇本案）
```

沒有建置流程，整個資料夾直接被兩個桌面殼的打包腳本複製進 App。

### 已知限制

- 1.x 升級到 2.0 要重新登入一次（網頁來源換了）。
- 語法上限是 Safari 13.0，寫新程式碼前先看「模組怎麼分」那一段的清單。
- 直接用瀏覽器打開不能使用，登入與本機 OCR 都要靠桌面殼。

---

# 架設 SOP / Setup Guide

## Part A. 本機用瀏覽器看畫面

ES module 一定要用 http 開，直接雙擊 `index.html`（`file://`）整頁不會執行。用 Python 內建的靜態伺服器：

```bash
cd zh-cn-to-tw-web
python3 -m http.server 8000
```

打開下面的網址，帶上桌面版判斷需要的參數：

```
http://localhost:8000/?desktop=1&ocrToken=test&apiBase=http://localhost:5001
```

- `apiBase` 指向本機的後端（見 `zh-cn-to-tw-backend` 的 README）；要連正式後端就填正式網址。
- 沒有真正的桌面殼，登入和本機 OCR 都叫不動，這個模式只能看畫面與判斷邏輯。要端到端測試，照 Part B 在桌面殼裡跑。

## Part B. 在桌面殼裡跑

- **Mac**：照 `zh-cn-to-tw-mac` 的 README 用 `swift run` 跑開發版，設 `WEB_BASE_URL_OVERRIDE=http://localhost:8000/index.html` 指到 Part A 的伺服器。
- **Windows**：照 `zh-cn-to-tw-windows` 的 README 用 `dotnet run`，同樣設 `WEB_BASE_URL_OVERRIDE`。

## Part C. 打包進桌面版

這個 repo 沒有自己的部署：兩個桌面殼打包時，從 meta-repo 裡的 `zh-cn-to-tw-web` 資料夾複製檔案進 App。

- 預設複製的是目前 checkout 的內容，通常是 `main`。
- 要打包別的資料夾的前端（例如另一個 git worktree 裡還沒合併的分支）：Mac 打包前設 `WEB_SRC_DIR`，Windows 打包前設 `WEB_REPO_OVERRIDE`，指到那個資料夾。打包步驟見兩個殼各自的 README。
- `main` 上的前端必須是兩個殼現在都載得起來的版本。需要殼配合的改動先放在別的分支，兩個殼都改好之後再合併進 `main`。

## Part D. 設定 GitHub Pages 下載頁

下載頁放在獨立的 `update-page` 分支（跟 `main` 沒有共同的檔案與歷史），內容是桌面版安裝檔的下載連結。

1. 建立 orphan 分支並放進下載頁：

   ```bash
   git checkout --orphan update-page
   git rm -rf .
   # 新增 index.html（下載頁）
   git add index.html
   git commit -m "Download page"
   git push origin update-page
   git checkout main
   ```

2. 到 GitHub repo 的 **Settings → Pages**，**Source** 選 **Deploy from a branch**，分支選 `update-page`、資料夾選 `/ (root)`，按 **Save**。
3. 幾分鐘後打開 `https://<帳號>.github.io/zh-cn-to-tw-web/`，看到下載頁就是成功。

不要把 `update-page` 合併回 `main`，兩者刻意保持沒有共同歷史。

---

# English

## Script Murder Mystery Traditionalization Assistant — Frontend

The frontend of the script conversion tool. Its only purpose is to be embedded in the two desktop apps (`zh-cn-to-tw-mac`, `zh-cn-to-tw-windows`), working with the backend API [`zh-cn-to-tw-backend`](https://github.com/beethoreven/zh-cn-to-tw-backend). This document has two independent parts:

- **[Project Report](#project-report)**: how the frontend's flow and modules are designed, how it talks to the desktop shells, and why.
- **[Setup Guide](#setup-guide)**: running it locally, packaging it into the desktop apps, and setting up the download page.

The two parts are deliberately separate; the report is background, the guide is the manual.

---

## Project Report

### What This Is

Vanilla JavaScript (no framework, no build step), loaded inside the desktop shells, and the only source of the desktop apps' UI. The code is split into ES modules under `js/` and stylesheets under `css/`.

Processing has three stages:

- **Stage 1 conversion**: the PDF is OCR'd on the user's machine, and the text is sent to the backend for Simplified-to-Traditional conversion and LLM preprocessing (remove page numbers and headers, join broken sentences, full-width punctuation and quotes).
- **Stage 2 general edits**: the backend converts half-width punctuation to full-width in code and applies a "before → after" replacement template, producing a change report; optionally an LLM reviews the word replacements and flags likely mistakes (it only flags, never edits).
- **Stage 3 proofreading**: an LLM picks out typos and wording problems, and the user selects which suggestions to apply.

Version 1.x had only two stages; its Stage 2 is today's Stage 3.

Whether the page was loaded by a desktop shell is decided by the query string: the shell loads the page with `?desktop=1&ocrToken=<random>&apiBase=<backend URL>&appMajor=..&appMinor=..&osTier=..`, which `js/core/config.js` reads first. Without these parameters (opened directly in a browser) the page stays locked, shows only "please use the desktop app", and has no sign-in button.

### System Architecture

```
zh-cn-to-tw/                     ← meta-repo, local development entry point, not deployed
├── zh-cn-to-tw-backend/         ← backend API, deployed to Render (Flask)
├── zh-cn-to-tw-web/             ← this repo: main is embedded in the desktop apps; GitHub Pages serves a separate update-page branch (download page)
├── zh-cn-to-tw-mac/             ← macOS shell (Swift/SwiftUI + WKWebView)
├── zh-cn-to-tw-windows/         ← Windows shell (WPF + WebView2)
└── zh-cn-to-tw-ocr-service/     ← OCR service that runs only on the user's machine, started by the shells
```

### The Vertical Flow and Three Stages

The "Teacher's Notes" sidebar stays fixed on the left, and the three stage cards stack vertically on the right under a progress bar. Side by side there was no room for a third stage; vertically there is room to grow.

- **Collapsing is purely visual**: a collapsed card keeps its content; it is cleared only on reload, a new job, or a change of script project. When the flow continues automatically, finished cards collapse and the page scrolls to the running one; when the user presses "Start" themselves there is no scroll, since they are already on that card and scrolling would push the new progress area out of view.
- **Progress bar**: each stage has six states: not started, will run, running, skipped this time, done, failed or interrupted. The only source for "which stage runs next" is the schedule computed by `planFrom` in `app/workflow.js` from the continuation settings; `app/chain.js` follows that schedule and never re-checks the switches itself. When Stage 1's "preprocessing" is off, the rest of the flow uses no LLM at all.
- **Locking**: "Start" buttons are locked while any job runs; a later stage's settings stay editable while an earlier stage runs and lock only when their own stage starts. The second or two of a direct upload also counts as busy, otherwise clearing the other stages when the upload completes would also clear a job just started.
- **Which model a continued flow uses**: in a flow started from Stage 1, every later LLM step uses Stage 1's model; meanwhile the Stage 2 and 3 model menus show that model and are locked, so no one thinks changing them matters. The output format also follows the previous stage.
- **Script projects**: the project menu is locked while work is in progress: switching halfway would send later stages under the new project and bill usage to the wrong one. Actually switching projects clears all three stages.
- **Personal template**: users download the current template, edit it, and choose it again. It lives only in page memory and is cleared on reload, closing the app or signing out. It is checked as soon as it is chosen with `js/stages/pattern-template.js` (the same rules as the backend, messages word for word); the backend checks again when applying, and that check is authoritative.
- **Analysis report**: polled in the background; it does not lock the page or block continuing to Stage 3 (it is only a reminder for a person), but it does ask the shell to keep the system awake.
- Half-width-to-full-width conversion is done in code in Stage 2, so Stage 3 requests send `skip_fullwidth_punct=true` and proofreading preprocessing no longer asks the LLM to convert.

### How the Modules Are Split

ES modules in layers by responsibility:

- `core/`: foundations unrelated to the flow: settings, API, DOM helpers, events, downloads, version check, the bridge to the shell.
- `auth/`: sign-in.
- `app/`: cross-stage flow: shared state, locking, the progress bar, continuation, script projects, usage.
- `stages/`: each stage's UI and flow, plus local OCR.
- `admin/`: the admin interface.

Dependencies always run core → auth → app → stages, with no cycles. Stages never import each other; "when done, start the next" lives in `app/chain.js`, and modules talk through a tiny event bus (`core/events.js`). CSS loads in the order tokens → base → layout → components → pages → utilities, and precedence comes from load order.

- **ES modules cannot load from `file://`**: a `file://` page's Origin is `"null"`, and module scripts always go through CORS, so they are blocked and nothing runs. The shells therefore load from a fixed address with a proper origin: on Windows the WebView2 virtual host `https://zh-cn-to-tw.example`, on Mac the custom scheme `zhcntotw://app`. Because the origin is fixed, sign-in persists across launches.
- **Syntax is limited to Safari 13.0**: Safari 13.0, built into the Mac 10.15 build, lacks `??`, `?.`, `||=`, `replaceAll`, `Array#at`, private fields, top-level await, `Promise.allSettled` and `replaceChildren`. If one module uses any of them, it and every module importing it fail to run, and the page looks loaded but does nothing. CSS also avoids `@layer`, nesting and `inset`.
- **In-flight async results must be discardable**: polling has a generation guard so a late old response cannot overwrite a newer round. There is also a "sign-out epoch" (`getRunEpoch()` in `app/workflow.js`): it increments on sign-out, and a flow still in flight (the longest is Stage 1's local OCR) abandons itself when it sees the epoch changed — it never writes the previous session's results into the current page or submits with the current sign-in.

### The Contract Between Shell and Page

The contract lives in `js/core/bridge.js`:

- Page → shell: `window.webkit.messageHandlers.<channel>.postMessage(...)` (WebView2 has no such object; the Windows shell injects a shim before the page loads). The channels are `desktopSignIn`, `ocrService`, `activityGuard`, plus `legacyDownload` and `visionOcr`, which only the Mac 10.15 build has (checked with `hasShellChannel`); `consoleLog` is used by a shell-injected script to forward console messages to the shell's log.
- Shell → page: the shell runs a snippet of JS calling the globals `handleCredentialResponse` (sign-in finished, with the raw nonce), `window.__desktopSignInFailed`, `showToast`, `window.__attemptAutoSaveBeforeSleep` and `window.__visionOcrProgress`, and writes `window.__OCR_PORT__` directly.
- Functions declared in an ES module are not global by default and must be attached with `exposeToShell`, otherwise the shell's call does nothing. Adding or renaming any of these means changing both shells.

### Why GitHub Pages Does Not Serve This Branch

The desktop app is the only way to use the tool, so the web app should not be usable by anyone who opens a URL. Hiding it in a subfolder does not count: while GitHub Pages serves a branch, every file in that branch can be opened. So `main` holds the real web app (copied by the shells when packaging), and a fully separate `update-page` branch (an orphan with no shared files or history) holds the download page; Pages serves only `update-page`. The contents of `main` are structurally outside what Pages serves. Both shells copy files from the local working copy when packaging, regardless of which branch Pages serves.

### The Local OCR Service: Start on Use, Stop When Done

With its models loaded, PaddleOCR holds about 400 MB of memory, yet only Stage 1's OCR step needs it. So `js/stages/ocr.js` asks the shell through the `ocrService` channel to start the service only right before sending a PDF, and asks it to stop in `finally` once OCR ends, success or failure.

- When the service prints its port it is usually not yet accepting connections, so the page **polls `/health` until it is really ready** before sending the PDF. On first launch the system checks the hundreds of executables inside the service, which can take a minute or two; after 15 seconds the user is told, and the page waits up to 400 seconds.
- The port changes every time the service starts, so it is **deliberately not put in the URL** (a change would require reloading the page and lose work in progress); instead the shell writes the latest port to `window.__OCR_PORT__`, read just before each call to local OCR.

### Keeping the System Awake While Work Runs

Whenever `setBusy()` (any stage running) or `setBackgroundTask()` (background work that does not lock the page, currently the analysis report) in `js/app/workflow.js` holds, the page tells the shell `start` through the `activityGuard` channel, and `stop` once everything ends; the shell asks the system not to sleep meanwhile. A user may leave a large script running overnight, and a sleep halfway through wastes LLM calls that have already been paid for.

There is still a gap between a job finishing and the user saving it, so `hasDownloaded` tracks whether the latest result has been saved: it turns `false` when any stage starts and `true` only when a download actually succeeds. Just before the system sleeps, the Mac shell calls `window.__attemptAutoSaveBeforeSleep()`, which, if nothing was saved, clicks the first available download button in the order Stage 3 → 2 → 1. This is best-effort: the sleep notification cannot really delay sleep, so it may not finish in time.

### Forced-Update Check

When the app starts and when the user signs in, `js/auth/login.js` calls `fetchUpdateMessage()` in `js/core/version.js`, which sends `appMajor`/`appMinor` and the build to the backend's `GET /api/version_check`. Starting a stage does not check: users should not pick a file, adjust settings, or even finish earlier stages before being told to update. Signing in again after a session expires mid-work does not check either.

- If `force_update` is `true`, the whole page is locked, a notice with the download page address stays at the top, and signing in is not possible. The download page address is deliberately hard-coded in the frontend and packaged with the app rather than taken from the backend's response: if the server chose the address, a compromised backend could use this prompt — the one users trust most — to send people to a fake download page.
- If the query itself fails (network trouble, the backend cold-starting), nothing is blocked: not knowing the version status should not stop a user's work.
- `osTier` decides which build is sent: on Mac `11+` or `10.15` with `os=macos`; Windows sends `os=windows&os_version=default`.

### How the Mac 10.15 Build Differs

When `osTier` is `10.15`, two paths differ:

- **Local OCR**: 10.15 cannot run the inference engine the OCR service depends on, so the page uses the `visionOcr` channel: it reads the PDF as base64 and hands it to the shell, which recognises each page with a bundled Tesseract and pushes progress back through `window.__visionOcrProgress`. The payload fields deliberately match the OCR service's job status, so both paths share one progress display and both end with only page text; the code that sends it to the backend is shared. (The `vision` in channel and function names is an old name, kept as is.)
- **Downloads**: normally the page fetches a blob and simulates a click, which on Mac relies on `WKDownload`, available only from macOS 11.3. On 10.15 the file is converted to base64 and handed to the shell's `legacyDownload` channel, which writes it to the Downloads folder.

Either way, file names pass through `js/core/filename.js` before saving: only the last path segment is kept and only `.txt` and `.docx` are accepted. The name comes from the server's response and becomes a file on the user's computer, and this app only ever downloads those two types. Both shells check again when saving.

### Usage Numbers Are Not Polled

Usage (today's Gemini calls, Claude cost) is refreshed only at sign-in and when each stage ends (`js/app/usage.js`), not inside progress polling. The rule: for anything polled continuously, ask "if this updated a few seconds late, who would notice and what would break?" — if there is no answer, it should not be real-time.

### Sign-in State

The session token received after sign-in (issued by the backend, not Google's ID Token) is stored in `localStorage`, so the user stays signed in after closing and reopening the app. `localStorage` is separated by origin, which is why the shells must load the page from a fixed origin; if the origin changes, the old sign-in cannot be read. At sign-in the page sends Google's ID Token together with the raw nonce the shell generated for this sign-in to `/auth/login` (`js/auth/login.js`). The account menu has "sign out of all devices".

It is cleared only when the backend answers 401 (the sign-in really is invalid). When the backend cannot be reached or temporarily answers 429/5xx, the sign-in and any running job are kept and checked again after a while (`isTemporaryError` in `js/core/api.js`): the token is still valid once the backend recovers, and treating this as a sign-out would make everyone who opened the app during a short outage sign in again.

### The Notes Content Comes from the Backend

The content of the "Teacher's Notes" sidebar lives on the backend (`GET /api/ta-notice`), not in this repo: reading a file from the same folder is impossible under some loading methods, so an API serves it instead; every version uses the same path, and changing the content needs no desktop rebuild.

### Page Security Settings

- **Content Security Policy (CSP)**: the `<meta http-equiv="Content-Security-Policy">` at the top of `index.html` allows only the app's own scripts and connections only to its own backend (the production address, plus `http://localhost` / `http://127.0.0.1` for development, where the local OCR service also lives). Even if someone injects content into the page, it cannot load scripts from elsewhere or send data to another host. Note that WebKit's `'self'` does not cover the Mac app's custom scheme, so `zhcntotw:` must be listed explicitly or all the app's own scripts are blocked (this cannot be seen in a browser); inline styles are not allowed, so all styles live in `css/`. Scripts injected or run by the shells are not affected by CSP.
- **No Google scripts are loaded**: sign-in is done by the shell in the system browser, so the page need not trust another outside source.
- **`?apiBase=` only accepts our backends**: only the production backend address, or `http://localhost` / `http://127.0.0.1` (any port, no path). Google's credential is sent to this address at sign-in, so allowing any host would hand the credential to someone else; any other value falls back to the production address.
- **`escapeHtml` also escapes quotes**: results are placed in attribute values, and escaping only `& < >` would let a quote in a value end the attribute early.
- **Hidden text in Word files**: the backend skips text marked hidden and returns the number of skipped characters; `js/core/upload-notice.js` tells the user in a dialog.

### File Layout

```
index.html                 the only page skeleton
assets/favicon.png
css/
  tokens.css               design variables such as colours and spacing (including dark mode)
  base.css / layout.css    base elements, page layout
  components/              components: account, notes, toggles, progress bar, stage cards,
                           progress log, proofreading suggestions, template edits, toasts, dialogs
  pages/admin.css          admin interface
  utilities.css            general classes, loaded last
js/
  main.js                  entry point: initialises each module in order, sign-in last
  core/                    config, api, dom, events, toast, download, filename, version, modal, bridge, upload-notice
  auth/login.js            sign-in, sign-out
  app/                     state, workflow, stage-card, chain, bootstrap, options, project, usage, ta-notice
  stages/                  stage1, stage2, stage3, ocr, pattern-template
  admin/                   admin interface (users, permissions, script projects)
```

There is no build step; the whole folder is copied into the apps by both shells' packaging scripts.

### Known Limitations

- Upgrading from 1.x to 2.0 requires signing in once more (the page's origin changed).
- Syntax is limited to Safari 13.0; check the list in "How the Modules Are Split" before writing new code.
- It cannot be used by opening it directly in a browser; sign-in and local OCR both need a desktop shell.

---

# Setup Guide

## Part A. Viewing the Page in a Browser

ES modules must be served over http; double-clicking `index.html` (`file://`) runs nothing. Use Python's built-in static server:

```bash
cd zh-cn-to-tw-web
python3 -m http.server 8000
```

Open this address, with the parameters desktop detection needs:

```
http://localhost:8000/?desktop=1&ocrToken=test&apiBase=http://localhost:5001
```

- `apiBase` points at a local backend (see the `zh-cn-to-tw-backend` README); use the production address to connect to production.
- Without a real desktop shell, sign-in and local OCR cannot work; this mode only shows the UI and its logic. For end-to-end testing, run it inside a desktop shell as in Part B.

## Part B. Running Inside a Desktop Shell

- **Mac**: run the development build with `swift run` as in the `zh-cn-to-tw-mac` README, with `WEB_BASE_URL_OVERRIDE=http://localhost:8000/index.html` pointing at the server from Part A.
- **Windows**: use `dotnet run` as in the `zh-cn-to-tw-windows` README, with the same `WEB_BASE_URL_OVERRIDE`.

## Part C. Packaging into the Desktop Apps

This repo has no deployment of its own: when packaging, both desktop shells copy files from the `zh-cn-to-tw-web` folder inside the meta-repo into the app.

- By default they copy whatever is checked out, usually `main`.
- To package a frontend from another folder (for example an unmerged branch in another git worktree), set `WEB_SRC_DIR` before packaging on Mac, or `WEB_REPO_OVERRIDE` on Windows, pointing at that folder. Packaging steps are in each shell's README.
- The frontend on `main` must be one both shells can currently load. Changes that need the shells to change too go on another branch first and are merged into `main` once both shells are ready.

## Part D. Setting Up the GitHub Pages Download Page

The download page lives on a separate `update-page` branch (no shared files or history with `main`) and contains download links for the desktop installers.

1. Create the orphan branch with the download page:

   ```bash
   git checkout --orphan update-page
   git rm -rf .
   # add index.html (the download page)
   git add index.html
   git commit -m "Download page"
   git push origin update-page
   git checkout main
   ```

2. In the GitHub repo go to **Settings → Pages**, set **Source** to **Deploy from a branch**, choose the `update-page` branch and the `/ (root)` folder, and click **Save**.
3. After a few minutes open `https://<account>.github.io/zh-cn-to-tw-web/`; seeing the download page means it worked.

Never merge `update-page` back into `main`; the two deliberately share no history.
