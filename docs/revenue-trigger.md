# 月營收管線改由 Worker 主觸發（規格與驗收條件）

建立：2026-11-13。使用者指示：「靠 taiwan-flow-live-v2 的 Worker 主動觸發、排程只當備援」。

> **2026-12-10 改版（§6）**：日期窗改台北 1–11 日、cron 改每天 `13 23 * * *`、新鮮度改 `revDaily`（窗內每天 dispatch）。§2／§3 的窗、cron、`revMonth` 敘述為改版前紀錄。

## 1. 背景

postmkt `.github/workflows/revenue.yml`（月營收 Beat／Miss，規格 `postmkt/docs/revenue-beatmiss.md`）原本只有 GitHub cron
`30 23 10-15 * *`（台北每月 11–16 日 07:30）。2026-11-13 第一次排程**未準時觸發**（台北 08:44 查仍無 run）；同 repo 其他排程
11/12 晚間實測延遲約 7 小時（例：`build.yml` cron UTC 13:53 → 實際 21:08）。GitHub 排程整次跳過時連 `notify-failure` 都不會觸發，
沒有人會知道某個月沒產出。家族其他每日管線早已改成 Worker 主觸發、GH cron 兜底（本檔 `worker/src/index.js` 的
`// ---- 排程備援` 區塊）。本批把月營收納入同一套機制。

## 2. 設計

- **納入 `export function backupPipelines`**，新增一條：
  `{ name: "revenue", repo: "postmkt", wf: "revenue.yml", url: \`${POSTMKT_BASE}/data/revenue/index.json\`, field: "latest", mode: "revMonth", tw: false, ... }`。
  沿用既有的 token 守門、`bkfired:<date>:revenue` 冪等、產物新鮮度檢查、`ghDispatchWithRetry`、dispatch 失敗告警（`bk-err-revenue`）、
  `/backup?name=revenue` 手動檢查端點（`dry` 預設 1，不需管理金鑰）。
- **新的新鮮度模式 `revMonth`**（加在 `export function productFresh`）：產物 `latest`（`YYYY-MM`）≥ 台北今日的**上一個月**即新鮮
  （1 月的上一個月是前一年 12 月）。`latest` 缺值、型別不對、格式不合 `^\d{4}-\d{2}$` 一律不新鮮（→ 補發）。
  既有模式（`date`／`genToday`／`usDate`）行為逐字不變。
- **日期守門**：只在台北日期的「日」為 **11–16** 時動作，其他日子回 `{skipped: "out-of-window"}`、不抓產物、不讀寫 KV、不 dispatch。
  理由：申報期限每月 10 日、遇假日順延；與 postmkt GH cron 的 11–16 日同一個窗。
- **不看交易日、不看週末、不看國定假日**：月營收是每月申報的公開資料，週末與國定假日照樣可抓。實作上：
  ①`runBackup` 的 `tw:false` 分支目前有「台北週末不跑」的守門（給 us 班），**revenue 必須不受它影響**（新增一個明確的旗標，例如 `anyDay: true`，
  只有 revenue 帶；us 班行為逐字不變）；②`scheduled` handler 的國定假日守門本來就只套 `bpipe.tw` 為真的班，revenue 為 `tw:false` 自然不受影響。
- **cron**：新增一條 `"13 23 10-15 * *"`＝UTC 每月 10–15 日 23:13＝**台北每月 11–16 日 07:13**（比 GH cron 的 07:30 早 17 分；分鐘選 13 是為了避開
  既有 cron 的同分撞點——`*/5 23 * * *` 只有 5 的倍數、`7,47 0-14,22-23` 只有 :07／:47、`10 23 * * 2-6` 是 :10）。加進 `wrangler.toml` 的 `crons`
  與 `export const BACKUP_CRONS`（值 `"revenue"`）。由 `dispatchRoleForCron` 精確攔截，**不可落到 `scheduledRole`**（台北 07:13 若 fallthrough 會被當成
  frame 或其他角色）。**不加 recheck cron**：每天只檢查一次、窗內 6 天＝最多 6 次 dispatch；同日 GH cron 仍會再跑一次。
- **冪等與並存**：Worker 判定新鮮就不 dispatch；GH cron 照舊每天跑一次（postmkt builder 內容相同就不寫檔、不 commit；workflow 有 concurrency group
  序列化），兩邊交錯不會產生重複 commit 或衝突。
- **postmkt 端**：`revenue.yml` 的 cron **原樣保留**（兜底），只改註解說明 Worker 為主觸發；README／CLAUDE.md（佈局段非 CANON 部分）同步。

## 3. 已知限制（寫進 CLAUDE.md）

- 新鮮度只看「`latest` 是否已到上個月」：上個月一旦產出，之後幾天的 Worker 檢查都會判新鮮、不 dispatch；**晚報公司與數字更正的重算只靠
  GH cron**（延遲數小時無妨，只要不是整次被跳過）。
- 首日（11 日）若上市櫃公司多數尚未申報（期限順延的月份），postmkt builder 會因「可分析家數未達五成」不寫檔 → 產物仍舊 → 隔天 Worker 再發一次；
  這是預期行為，不告警。
- `alertJob` 本體對台北週末一律 skip，**週末那天 dispatch 失敗不會告警**（既有限制，同 iching 週六班）。
- 6 天窗內每天都 dispatch 失敗或 workflow 每次都沒產出，目前沒有專門的「整個月沒產出」告警（`runHealthCheck` 不納入本班，避免本批擴張；另案）。

## 4. 驗收條件

目標專案：`/home/claude/taiwan-flow-live-v2`（Worker）與 `/home/claude/postmkt`（文件與 workflow 註解）。

1. `worker/test/*.mjs` 全部通過（同 `worker-deploy.yml` 的 glob 跑法）；新增測試至少涵蓋：
   - `productFresh` 的 `revMonth`：當月上一月＝新鮮、更早＝不新鮮、1 月跨年、缺值／非字串／格式不合＝不新鮮；既有三種模式的輸出不變。
   - `runBackup(revenue)`：台北 10 日與 17 日 → `out-of-window`（零 fetch、零 KV）；11 日與 16 日 → 進入判定；**週六、週日照樣進入判定**；
     產物不新鮮 → 恰 dispatch 一次 `postmkt/revenue.yml`、寫 `bkfired`；產物新鮮 → 不 dispatch；同日第二次呼叫 → `already-fired` 短路；`dry` 只回決策。
   - us 班的週末守門行為不變（既有測試不得放寬）。
   - `dispatchRoleForCron("13 23 10-15 * *")` 回 `{kind:"backup", name:"revenue"}`；`scheduled` handler 對該 cron 在國定假日照樣呼叫 `runBackup`。
2. `wrangler.toml` 的 crons 由 22 條變 23 條，`test/routing.mjs` 的條數與 cron→角色對照表同步；以腳本逐分鐘展開一個月（含 10–16 日）比對，
   新 cron 與既有 22 條**沒有同分撞點**（腳本不進 repo，結果寫進 CLAUDE.md）。
3. 既有角色行為不變：除新增那條 cron 外，`dispatchRoleForCron`／`scheduledRole` 對既有 22 條 cron 的輸出逐字相同；既有測試只允許因條數或對照表新增而改，
   不得放寬任何既有斷言。
4. 文件：本 repo CLAUDE.md（排程備援相關段落、cron 條數、測試支數若有變）、`worker/wrangler.toml` 該 cron 的行內註解；postmkt 的 `revenue.yml` 註解、
   README 與 CLAUDE.md 對 revenue workflow「只有 GitHub cron」的敘述改為「Worker 主觸發＋GH cron 兜底」。兩邊 CANON 區塊不動。
5. 部署：push 後 `worker-deploy` workflow 成功；**線上驗證**：`GET https://taiwan-flow-v2.shihpc.workers.dev/backup?name=revenue`（dry）在台北 11–16 日
   回 `fresh: true`、`productDate: "2026-10"`（或當時最新月份）——證明線上跑的是新版且讀得到產物；窗外日期回 `out-of-window`。
6. 首次 cron 實際觸發（台北 2026-11-14 07:13）後，以 `/jobs` 或 `wrangler tail` 可見該班的決策紀錄（預期 `fresh`，因 10 月已產出）。

## 5. 驗收結果

- 1–4：✅ fresh-context 驗收者對 `a944810` 逐條通過（31 支測試全過＋獨立 67 項；既有 7 條班 241,920 組情境新舊對跑差異 0；一年逐分鐘同分撞點 0）。
  驗收後只更正 CLAUDE.md 一個對跑次數（`06789fb`，純文件）。
- 5：✅ `worker-deploy` run 43342980254 成功（2026-11-13 01:11Z，Version `0797be21-e9eb-40b2-af81-179db689aca1`）；部署 log 列出 23 條 schedule、
  含 `13 23 10-15 * *`＝Cloudflare 接受日期欄範圍寫法。線上 `GET /backup?name=revenue`（使用者 2026-11-13 台北 15:32 以瀏覽器開啟，
  雲端 session 連不到 workers.dev）回 `{"dry":true,"name":"revenue","fresh":true,"productDate":"2026-10"}`。窗外日的 `out-of-window` 未線上實測（要等 11/17 起），
  以測試為依據。
- 6：✅ 台北 2026-11-14（六）07:13 首次觸發，`/jobs`（使用者 09:03 台北開啟）記錄 `{"t":"07:13","n":"revenue","r":"fresh","x":"2026-10"}`——準點、週六照跑、判新鮮未 dispatch，與預期相符。**本案結案。**

## 6. 2026-12-10 改版：每月台北 1–11 日每天 dispatch、11 日後停止

### 6.1 使用者裁定（2026-12-10；postmkt 側登錄於 `postmkt/docs/revenue-beatmiss.md` §8）

1. 每月**台北 1 日到 11 日每天執行**（本 Worker 主觸發與 postmkt GH cron 兜底都是），**11 日後全部停止**。使用者已被告知代價：
   11 日後的晚報與更正永遠不會進當月檔（實例：10 月檔 11/14 兜底班仍有變動，7769 鴻勁 149→150、Miss 13→12），仍選擇停在 11 日；
   要補只能手動 `workflow_dispatch` 帶 `months`。
2. 已公布家數不到一半也寫初版（postmkt 端，畫面標 N/150）。
3. 提早時點無回測依據（回測進場點是 10 日申報期限後），畫面「AI 研判，未經回測，非保證」不變。

### 6.2 設計（取代 §2 的日期窗、cron 與新鮮度模式；其餘沿用）

- `export const REV_DAY_WINDOW` 改 `{ from: 1, to: 11 }`（原 11–16）。
- cron 改 `"13 23 * * *"`＝每天 UTC 23:13＝**台北隔日 07:13**（`wrangler.toml` 第 23 條、`BACKUP_CRONS` 鍵完全一致，**crons 仍 23 條**）。
  窗判定看台北日：UTC 某月最後一天 23:13＝台北次月 1 日→進窗；UTC 10 日 23:13＝台北 11 日→進窗；UTC 11 日 23:13＝台北 12 日→出窗。
  窗外日由 `runBackup` 的 `dayWindow` 守門回 `{skipped:"out-of-window"}`，零 fetch／零 KV／零 dispatch（一年約 6 成的喚醒是這種空轉，成本＝一次 isolate 喚醒）。
- 新鮮度模式改 **`revDaily`**：`productFresh` 一律回 `false`＝窗內**每天 dispatch 一次**（初版每日更新、11 日那班把初版轉正式）；
  `runBackup` 照舊抓 `data/revenue/index.json`，`latest` 只用於 `productDate` 顯示與 log。冪等仍靠 `bkfired:<date>:revenue`（一天一次）。
  原 `revMonth` 分支與 `prevMonthOf` 已無人使用，一併刪除（既有其他班的模式 `date`／`genToday`／`usDate` 未動）。
- `tw:false`＋`anyDay:true` 不變：週末與國定假日照跑；`scheduled` handler 的休市守門只套 `tw:true` 的班。
- postmkt `revenue.yml` 兜底 cron 改每天 `30 23 * * *`，第一步台北日期守門在 schedule／push 事件且台北日 >11 時跳過其餘步驟
  （`workflow_dispatch` 不受守門，所以本 Worker 的 dispatch 不會被擋）。

### 6.3 驗收條件

1. `worker/test/*.mjs` 全部通過；`test/backup.mjs` 涵蓋：設定（`revDaily`、窗 1–11、cron 與 toml 一致、toml 23 條）、`inDayWindow`（1／11 進、12／16／31 出）、
   `productFresh` revDaily 恆 false、`runBackup`（1、11 日 dispatch；即使 `latest` 已是上個月仍 dispatch；12、16、31 日 `out-of-window` 零副作用；週末照跑；
   同日第二次 `already-fired`、隔日再 dispatch；`dry` 回 `wouldDispatch`；無 token）、`scheduled` 真入口以 UTC 時刻驅動的跨日／跨月／跨年進出窗、
   國定假日（2026-10-09）照 dispatch 且同日 daysummary 被休市守門擋。`test/routing.mjs` 更新 cron→角色對照表並斷言舊 cron 已不存在。
2. 同分撞點：一年逐分鐘展開，新 cron 與其餘 22 條同分 0 次（結果記於 CLAUDE.md）。
3. 對跑 `origin/main`：其餘 22 條 cron 的 `dispatchRoleForCron`／`backupPipelineForCron`、`scheduledRole`（一年逐分鐘）、其餘 7 條 pipeline 的設定與 `runBackup` 行為差異 0。
4. 上線後（**本批未做，需 push＋`worker-deploy` 成功後**）：`GET /backup?name=revenue`（dry）在台北 1–11 日回 `wouldDispatch:true`、12 日起回 `out-of-window`；
   若 2026-12-10 晚間部署，台北 2026-12-11 07:13 起 `/jobs` 可見 `revenue` `fired#1`，並在 postmkt 有對應的 workflow_dispatch run（部署晚於該時刻則改為 2027-01-01 07:13）。

### 6.4 實作結果（2026-12-10，本機，未 push）

- `worker/test/*.mjs` 31 支：29 支全過；`holidays2.mjs`（10 項）與 `adminkey.mjs`（1 項）的**對跑段**在完整 clone 下失敗，
  **改動前的 `origin/main` 也是同樣的 10＋1 項失敗**（以 `git stash` 回到改動前實跑確認），屬既有問題、與本批無關
  （CI 為淺 clone，這兩段印 WARN 略過）。
- 撞點與對跑結果見 CLAUDE.md「revenue＝postmkt 月營收主觸發」條。

### 6.4b 上線與首日實證（2026-12-11）

- 兩 repo 於台北 2026-12-11 00:16 推上 main（使用者授權本批直接推 main）；`worker-deploy` run 48590658036 成功，Version `579e2fd9-ac73-4574-b989-b7144062251c`，部署 log 列出 `schedule: 13 23 * * *`。
- 首次排程觸發：postmkt `revenue.yml` workflow_dispatch run 48670197257 建立於 **2026-12-10T23:13:08Z＝台北 12-11 07:13:08**（準點），守門 log「台北今日為 11 日，事件 workflow_dispatch，照常執行」，
  產出「2026-11 已公布 150/150｜高預期Beat 11｜低預期Miss 2｜Beat 9｜Miss 8｜已寫檔」（commit `fd0a7ce`；前一晚 00:18 push 觸發那版為 141/150）。
- 待補：`/jobs` 的 revenue `fired` 紀錄（雲端 session 連不到 workers.dev，請使用者開啟）；台北 12 日起 `out-of-window` 與 GH schedule 被守門擋下的首次實證要等 12/12；
  初版（`preliminary:true`）首次實證要等 2027-01-01。

### 6.4c 同分撞點與改動前對跑（2026-12-10；2026-12-17 由 CLAUDE.md 移來）

**同分撞點（2026-12-10，一次性腳本不進 repo）**：toml 23 條逐分鐘展開 UTC 2026-12-01～2027-11-30（525,600 分，dow 依 Quartz 1＝週日～7＝週六），新 cron 觸發 365 次、與其餘 22 條同分 **0** 次（UTC 23 時既有分鐘＝:07／:47、5 的倍數、:10）；腳本自我檢驗 `10 23 * * 2-6`×`*/5 23 * * *` 一週撞點＝5（與既有記載相符）。**對跑**（`git show origin/main:worker/src/index.js` 改動前版本）：其餘 22 條 cron 的 `dispatchRoleForCron`／`backupPipelineForCron` 44 組、`scheduledRole` 一年逐分鐘 11,563,200 組、其餘 7 條 pipeline 設定逐字、`runBackup`（7 條 × 52 天 × 4 時點 × 產物 4 態 × KV 4 態 × dry × token，93,184 組）**差異皆 0**。

### 6.5 已知限制

見 CLAUDE.md「已知限制／坑」第 8 條（12 日後不更正、月初家數少、週末 dispatch 失敗不告警、無整月沒產出告警、手動 dry=0 冷卻後會 recheck）。

