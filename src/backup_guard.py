# src/backup_guard.py — GitHub 備援排程「產物已是當期就不跑」守門（純標準庫、免 token、免網路）
#
# 背景（2026-12-13）：Worker 是主排程，GitHub cron 是兜底備援。近來 GitHub 排程延遲 8~19 小時，
# 備援常在主班早已產出之後才啟動，照樣重抓重算一次（baseline 隔天早上才跑 31~41 分鐘等）。
# 判斷：只管 event=schedule（手動 workflow_dispatch／Worker dispatch 一律照跑）。
#   ① 由 cron 字串的時:分推回「這班原本該跑的時刻」＝最近一次（≤ 現在）的那個 UTC 時:分；
#      該時刻的台北日期＝這班負責的資料日（晚 8 小時跑也還是算原本那天）。
#   ② 產物（repo 裡的檔）已是那一天 → skip；否則照跑。
# 任何解析失敗、檔案缺、欄位怪 → 一律 run（守門只能少跑，不能讓備援該跑時沒跑）。
#
# 用法：python3 src/backup_guard.py <產物路徑，可含 {date}> [欄位名] [最早時刻 HH:MM]
#   欄位名省略＝檔案存在即算已產出（intraday 按日命名）。
#   最早時刻（選填）：另要求產物 generated_at 的台北時間 ≥ 那天的 HH:MM 才算已產出。
#     給 aetf 二段（22:15 備援、Worker aetf2 台北 21:45 無條件重跑抓晚揭露）用：
#     一段 19:05 跑完 run_date 已是當天，只看 run_date 會讓二段備援永遠被跳過。
#   讀環境變數 EVENT（github.event_name）、SCHEDULE（github.event.schedule）；NOW 供測試（ISO，UTC）。
#   印一行：「run …」或「skip …」，rc 一律 0。
from __future__ import annotations

import json
import os
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path

TPE = timezone(timedelta(hours=8))


def intended_taipei_date(schedule: str, now_utc: datetime) -> str | None:
    """cron 'M H * * dow' → 這班原本該跑時刻的台北日期；解析不了回 None。"""
    try:
        parts = schedule.split()
        minute, hour = int(parts[0]), int(parts[1])
    except Exception:
        return None
    slot = now_utc.replace(hour=hour, minute=minute, second=0, microsecond=0)
    if slot > now_utc:
        slot -= timedelta(days=1)
    return slot.astimezone(TPE).date().isoformat()


def produced(product: str, field: str | None, day: str, root: Path,
             min_after: str | None = None) -> bool:
    try:
        p = root / product.replace("{date}", day)
        if not field:
            return p.is_file()
        doc = json.loads(p.read_text(encoding="utf-8"))
        v = doc.get(field)
        if not (isinstance(v, str) and v[:10] == day):
            return False
        if min_after:
            g = datetime.fromisoformat(doc.get("generated_at"))
            if g.tzinfo is None:
                return False
            g = g.astimezone(TPE)
            hh, mm = (int(x) for x in min_after.split(":"))
            return g.date().isoformat() == day and (g.hour, g.minute) >= (hh, mm)
        return True
    except Exception:
        return False


def decide(event: str, schedule: str, product: str, field: str | None,
           now_utc: datetime, root: Path, min_after: str | None = None) -> str:
    if event != "schedule":
        return f"run（{event or '未知事件'}，非排程一律照跑）"
    day = intended_taipei_date(schedule or "", now_utc)
    if not day:
        return f"run（cron 解析不了：{schedule!r}）"
    if produced(product, field, day, root, min_after):
        extra = f"且 {min_after} 後已重跑" if min_after else ""
        return f"skip（{product} 已是 {day}{extra}，主班已產出，備援不再重跑）"
    return f"run（{product} 尚非 {day}）"


def main(argv: list[str]) -> str:
    try:
        product = argv[0]
        field = argv[1] if len(argv) > 1 and argv[1] else None
        min_after = argv[2] if len(argv) > 2 and argv[2] else None
        now = os.environ.get("NOW")
        now_utc = datetime.fromisoformat(now) if now else datetime.now(timezone.utc)
        if now_utc.tzinfo is None:
            now_utc = now_utc.replace(tzinfo=timezone.utc)
        return decide(os.environ.get("EVENT", ""), os.environ.get("SCHEDULE", ""),
                      product, field, now_utc.astimezone(timezone.utc), Path.cwd(), min_after)
    except Exception as e:
        return f"run（守門例外：{type(e).__name__}）"


if __name__ == "__main__":
    print(main(sys.argv[1:]))
