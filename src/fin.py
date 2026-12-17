# src/fin.py — FinMind 共用 client（即時資金流監控用）
#
# 即時資料源：taiwan_stock_tick_snapshot（Sponsor 級，專屬 endpoint）
#   2027-02-01 起每次最多 50 檔、必帶 data_id → snapshot_batched() 分批抓（約 2,800 檔），
#   盤中即時更新、盤後為當日最終值。
#   欄位：close, change_rate, average_price, total_volume, total_amount(累計成交金額,元),
#         buy_volume/sell_volume(最佳買賣盤量), volume_ratio, date(時間戳), stock_id
#
# token：環境變數 FINMIND_TOKEN 或 repo 根 .env（不進 git）

from __future__ import annotations
import os
import requests
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
BASE = "https://api.finmindtrade.com/api/v4/data"
SNAP = "https://api.finmindtrade.com/api/v4/taiwan_stock_tick_snapshot"


def token() -> str:
    t = os.environ.get("FINMIND_TOKEN")
    if t:
        return t.strip()
    env = ROOT / ".env"
    if env.exists():
        for line in env.read_text(encoding="utf-8").splitlines():
            if line.strip().startswith("FINMIND_TOKEN="):
                return line.split("=", 1)[1].strip().strip('"').strip("'")
    raise RuntimeError("找不到 FINMIND_TOKEN（環境變數或 .env）")


def api_get(dataset: str, **params) -> list:
    """通用 /api/v4/data 查詢（建分類表用）。"""
    params.update(dataset=dataset, token=token())
    r = requests.get(BASE, params=params, timeout=40)
    r.raise_for_status()
    j = r.json()
    if j.get("status") not in (200, None):
        raise RuntimeError(f"{dataset}: {j.get('msg')}")
    return j.get("data") or []


SNAP_BATCH = 50  # FinMind 依證交所規範：2027-02-01 起每次最多 50 檔、必帶 data_id


def snapshot_batched(codes, workers: int = 6) -> list:
    """即時快照分批抓：每批最多 50 檔、data_id 重複帶參數（requests 傳 list 即是）。

    2027-02-01 起不再支援不帶 data_id 一次抓全市場（舊 snapshot_all）。逗號分隔 data_id 會回
    status 200＋0 列（2026-12-17 實測），所以一定要用 list。每批算 1 次額度。
    任一批失敗（單批先重試一次）就整次 raise，不回殘缺快照；同代號重複列只留第一筆。
    """
    from concurrent.futures import ThreadPoolExecutor

    codes = list(dict.fromkeys(str(c) for c in codes if c))
    chunks = [codes[i:i + SNAP_BATCH] for i in range(0, len(codes), SNAP_BATCH)]
    headers = {"Authorization": f"Bearer {token()}"}

    def one(chunk):
        for attempt in (1, 2):
            try:
                r = requests.get(SNAP, headers=headers, params={"data_id": chunk}, timeout=40)
                r.raise_for_status()
                j = r.json()
                if j.get("status") != 200:
                    raise RuntimeError(f"snapshot: {j.get('msg')}")
                return j.get("data") or []
            except Exception:
                if attempt == 2:
                    raise
        return []

    with ThreadPoolExecutor(max_workers=max(1, min(workers, len(chunks) or 1))) as ex:
        parts = list(ex.map(one, chunks))
    seen, out = set(), []
    for part in parts:
        for row in part:
            c = str(row.get("stock_id") or "")
            if c and c not in seen:
                seen.add(c)
                out.append(row)
    return out
