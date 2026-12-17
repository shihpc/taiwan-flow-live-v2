# 待辦與已知事項（backlog）

依鐵律第 5 條：範圍外問題記在這裡，不只寫在 PR 說明。每筆寫明來源與登錄日；處理完就刪掉該筆（歷史看 git）。
「現況未查證」表示該筆抄自既有文件，登錄時沒有重新確認。

## 待使用者決定
- **baseline 法人欄位首班暫定值**（2026-11-18 調查）：台北 20:06 首班的法人欄位常為暫定值（87 對早晚版有 58 對不同），晚班會自行更正。選項：維持現狀／畫面標示暫定／延後首班。

## 上線後尚未回查
- **即時快照分批首個交易日**（2026-12-17 登錄；CLAUDE.md「已知限制／坑」第 9 條）：部署後第一個交易日盤中確認①根路徑 `frames_today` 每分鐘增加、無 `err:<date>` ②`/livediag` 的 `snap.src` 多為 `kv`、`age_s` ≤150 ③FinMind `user_info` 的當小時用量約 3,900＋背景量、低於 6000（盤中背景用量未實測）④13:35 後 frame 回 skipped 且不再打快照。
- **2027-02-01 新規定生效日**（2026-12-17 登錄）：當天（週一）盤中確認 frame 與 `/live` 照常；FinMind 屆時若對超過 50 檔或缺 data_id 的回應方式與 2026-12-17 實測不同，看 `err:<date>` 與 `/livediag`。
- **摘要分析 tab 移除回查**（2026-12-13 登錄）：合併部署後開線上頁（手機寬度）確認 nav 只剩 6 個 tab、即時一覽定調句旁無「AI 深入解讀」鈕、console 無錯誤與 CSP `Refused to` 訊息、footer 版本列仍正常（`api.github.com` 保留）。
- **postmkt AI 彙總停用回查**（2026-12-11 登錄）：部署後第一個交易日，`/sumcheck?slot=pm`（dry）應回 `skipped:"disabled"`，23:50 eve／09:30 morn 健檢告警不再出現 summary-pm／summary-am。
- **三報 LINE 文字摘要首日**（2026-12-10 登錄；`docs/report-push.md` §5）：部署後第一個交易日 17:40、22:15 各確認使用者 LINE 收到午報、晚報摘要且內容與網頁一致。
- **點位穿越提醒調整回查**（2026-12-10 登錄；`docs/level-alerts.md` §5）：部署後第一個交易日 13:35 後看 `/alerts/log`——事件只來自 3 種方法以上的帶；同分鐘多個邊時 LINE 只收到一行（log 仍逐邊）。
- aetf 群益補位三項未驗證（fundId 504、端點欄位、T+1 語意），細節見 `docs/handoff-archive.md`。現況未查證。

（2026-11-29 已回查並結案：us.json `date` 眾數口徑——11-27 清晨三版在 1/24、5/24 列到新日時 `date` 停在舊日、18/24 時才推進；
chain_daily 近日重抓——baseline run 46073586330 的 log 有「近日重抓 3 天…內容有變 0 天」並由 `noop_guard` 判定不 commit；
`reconcile.yml`——7 次排程全綠，run 45944994887 的 log 逐日列出「相符」。）

## 待處理
- **frame 的全市場成交額含子指數**（2026-12-17 分批快照時發現，既有行為、未改）：`storeFrame` 的 `mktAmt`（存進 `series:<date>` 的 `amt`）把 001/101 以外的指數列成交額也加進去，2026-12-17 實測個股合計 8,726 億、其他指數列合計 16,827 億，序列值約為真實大盤的 3 倍。分批後刻意沿用（`SNAP_INDEX_CODES` 42 個有成交額的指數照抓）以免序列口徑跳動；要修正得先查前端與下游怎麼用這個值。另：classify 未收錄的代號（當天 8 檔新 ETF，占 0.006%）分批後不再計入。
- **即時快照額度的邊角**（2026-12-17 分批快照時記下）：①平日國定假日 frame 不跑，若有人一直開著 `/live`，每 150 秒自抓一輪（每小時約 1,560 次），沒有「休市不抓」或失敗後冷卻；②FinMind 回 402（額度用完）時每次請求都會再試，沒有負向快取。目前影響小，額度吃緊時再處理。
- **哨兵 KV 寫入持續失敗時沒有告警**（2026-12-15 登錄，taiwan-flow-live-v2#40 驗收建議）：dispatch 成功後寫 `sentinel:` 鍵失敗現在只 log，下一輪會再 dispatch（冪等無害）。若是 KV 每日寫入額度用完，整晚每 5 分重發一次且無告警。可考慮另設一則不依賴 KV 去重的提醒。
- `README.md`「目前功能（7 個頁籤）」早已過時（仍列晨報、主動ETF，未列即時一覽；2026-12-13 移除摘要分析時發現，未改）。
- summary 停用後的殘留（2026-12-11）：`runSummaryDispatch`／`summaryReady`／`/sumcheck` 端點仍保留未刪；`fxCardSummaryLongform` 經 `FX_LONGFORM_CARD` 路徑每晚仍會執行、抓一次 404 的 summary 檔後安全 skip（記 `longform:"no-card"`、不告警）；am 窗 `holidaySkip` 仍為已停用步驟讀一次行事曆；多處註解（index.js 約 :2125／:2222／:5011、wrangler.toml、cards.yml、`docs/holiday-calendar.md`）仍描述 summary 運作，`SUMMARY_DISABLED` 改回 false 即復活；確定不再恢復時可整段移除（連同 `test/summary.mjs` 1)–8) 段的 `summaryForce`）。`test/holidays2.mjs` B 段與 94c5773 的對跑在完整歷史下本來就有 30 項不符（CI 淺 clone 略過），停用後增為 90 項；`test/adminkey.mjs` 對跑段同樣由 1 項增為 11 項（`/sumcheck` 回 disabled、`/health` 少抓 summary 檔）。差額皆為 summary 相關。
- 三報 LINE 摘要驗收非阻擋項（2026-12-10）：兩報策略節下方「部分為現貨價位，下單自行換算」的提醒沒帶進 LINE（要不要加一句固定短語待使用者裁定）；LINE 成功但 KV 寫入失敗時下一輪會重推一次；本檔 `CLAUDE.md` 已在 3 萬位元組上限邊緣，需另案瘦身。
- 三報 LINE 摘要（2026-12-10）：當日未出刊或頁面無法解析時不告警，可評估納入 `health` 健檢班；taiwan-stock-news 端尚無針對 Worker 所依賴結構的專屬守門測試（目前靠既有兩支測試涵蓋多數）。
- 點位穿越提醒（2026-12-09；驗收非阻擋項，commit `d084bce`）：③漏判可改為每分鐘掃當日所有相鄰點對、靠當日一次去重補判；④送出失敗的事件不重送；⑤點位檔過期那天每分鐘多一次 `alerts:log` 讀取；⑥本檔 `CLAUDE.md` 已貼近 3 萬位元組上限；①點位檔讀取失敗目前只在 09:05／10:05 提示，未納入 `health` 健檢班；②`PROJECT_SUMMARY.md` 第九期段落仍描述事件①為預設，下次整理主記憶時更新。
- `reconcile.yml` 觀察到兩點（2026-11-29）：①GitHub cron 延遲 5–7 小時，實際在台北 12:00–15:00 才跑，超過設計假設的 4 小時 23 分，目標日因此算成當日而非前一日（對帳的仍是序列最近 3 個交易日，結果不受影響；週六那班會因目標日是週末而整班不對帳，週五要等下週二那班補對）②2026-11-24 的市場總額差 +0.978%，貼近 1% 門檻（先前 30 日實測最大 0.32%），再出現就要重看門檻或口徑差。
- 美國假日隔天早場彙總被誤標：2026-11-27 am 場 `us_gate` 預期 11-26（感恩節休市）、白等 60 分並標 `fresh=false`。已知限制的首次實例（處置在 postmkt `build_summary.py` 與本 repo `lastExpectedUsTradingDate` 兩處同步）。
- `worker/src/index.js` 有三處註解寫細節「見 CLAUDE.md」（約 :1241 撞點比對、:4548 管理端點路由表、:4663 休市角色表），那些內容已移到 `docs/handoff-archive.md`。改註解會觸發 Worker 部署，下次動 Worker 時順手改。
- `claude-harness/docs/schedule-map.md` 尚未補 `reconcile.yml` 與 chain_daily 重抓。現況未查證。
- `GH_DISPATCH_TOKEN` 實際涵蓋哪些 repo 未直接驗證（文件記五個）。
- revenue 主觸發：整個月都沒產出時沒有專門告警（已知限制 8）。
- `/line/webhook` 未驗 `x-line-signature`。
- `src/meta.py` 寫入 `classify.json` 前未消毒 FinMind 字串（前端已有 `escI()`；改上游屬跨站變更）。
- `CLAUDE.md` 跨站消費者清單只列本檔原記載者，postmkt 市場總覽讀的幾支檔未列全。
