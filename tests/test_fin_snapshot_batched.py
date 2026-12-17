# tests/test_fin_snapshot_batched.py — fin.snapshot_batched 分批抓即時快照（免 token 免網路）
#
# FinMind 依證交所規範：2027-02-01 起每次最多 50 檔、必帶 data_id（不再支援一次抓全市場）。
# 守：每批 ≤50、data_id 以 list 傳（requests 會展開成重複參數；逗號分隔會被靜默回空）、
# token 走標頭不進 params、單批重試一次、連敗整次 raise、重複列只留第一筆。
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "src"))
import fin  # noqa: E402


class FakeResp:
    def __init__(self, data, status=200, http=200):
        self._j = {"status": status, "data": data}
        self.status_code = http

    def raise_for_status(self):
        if self.status_code >= 400:
            raise RuntimeError(f"HTTP {self.status_code}")

    def json(self):
        return self._j


@pytest.fixture
def calls(monkeypatch):
    monkeypatch.setenv("FINMIND_TOKEN", "tok")
    log = []
    plan = {}

    def fake_get(url, headers=None, params=None, timeout=None):
        ids = params["data_id"]
        log.append({"url": url, "headers": headers, "params": params})
        h = plan.get("hook")
        if h:
            r = h(ids, len(log))
            if r is not None:
                return r
        return FakeResp([{"stock_id": c, "close": 1} for c in ids])

    monkeypatch.setattr(fin.requests, "get", fake_get)
    return log, plan


def test_chunks_and_params(calls):
    log, _ = calls
    codes = [str(1000 + i) for i in range(123)]
    rows = fin.snapshot_batched(codes)
    assert len(log) == 3
    assert all(isinstance(c["params"]["data_id"], list) and len(c["params"]["data_id"]) <= 50 for c in log)
    assert sorted(x for c in log for x in c["params"]["data_id"]) == sorted(codes)
    assert all("token" not in c["params"] and c["headers"]["Authorization"] == "Bearer tok" for c in log)
    assert len(rows) == 123


def test_dedupe_and_empty_codes(calls):
    log, plan = calls
    plan["hook"] = lambda ids, n: FakeResp([{"stock_id": "2330", "close": 1}, {"stock_id": "2330", "close": 2}])
    rows = fin.snapshot_batched(["2330", "2330", "", "2317"])
    assert len(log) == 1 and log[0]["params"]["data_id"] == ["2330", "2317"]
    assert rows == [{"stock_id": "2330", "close": 1}]


def test_retry_once_then_ok(calls):
    log, plan = calls
    seen = {"n": 0}

    def hook(ids, n):
        if "1000" in ids and seen["n"] == 0:
            seen["n"] += 1
            return FakeResp([], http=502)
        return None

    plan["hook"] = hook
    rows = fin.snapshot_batched([str(1000 + i) for i in range(60)], workers=1)
    assert len(rows) == 60 and len(log) == 3


def test_fail_twice_raises(calls):
    _, plan = calls
    plan["hook"] = lambda ids, n: FakeResp([], status=402)
    with pytest.raises(RuntimeError):
        fin.snapshot_batched(["2330"])
