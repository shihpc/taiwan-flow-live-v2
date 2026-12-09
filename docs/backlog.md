# 待辦與已知事項（backlog）

依鐵律第 5 條：範圍外問題記在這裡，不只寫在 PR 說明。每筆寫明來源與登錄日；處理完就刪掉該筆（歷史看 git）。
「現況未查證」表示該筆抄自既有文件，登錄時沒有重新確認。

## 待使用者決定
- **baseline 法人欄位首班暫定值**（2026-11-18 調查）：台北 20:06 首班的法人欄位常為暫定值（87 對早晚版有 58 對不同），晚班會自行更正。選項：維持現狀／畫面標示暫定／延後首班。

## 上線後尚未回查
- **點位穿越提醒首日核對**（2026-12-09 登錄；`docs/level-alerts.md` §5）：部署後第一個交易日 13:35 後看 `/alerts/log`——應無 `idx5` 事件；有 `lv:` 事件時對照 LINE 與當日指數走勢；出現 `lv-stale` 表示 postmkt 點位檔沒跟上，查該站 `diag.yml`。
- aetf 群益補位三項未驗證（fundId 504、端點欄位、T+1 語意），細節見 `docs/handoff-archive.md`。現況未查證。

（2026-11-29 已回查並結案：us.json `date` 眾數口徑——11-27 清晨三版在 1/24、5/24 列到新日時 `date` 停在舊日、18/24 時才推進；
chain_daily 近日重抓——baseline run 46073586330 的 log 有「近日重抓 3 天…內容有變 0 天」並由 `noop_guard` 判定不 commit；
`reconcile.yml`——7 次排程全綠，run 45944994887 的 log 逐日列出「相符」。）

## 待處理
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
