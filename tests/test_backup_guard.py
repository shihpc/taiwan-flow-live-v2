# tests/test_backup_guard.py — GitHub 備援排程守門（src/backup_guard.py；免 token 免網路）
import json
import subprocess
import sys
from datetime import datetime, timezone
from pathlib import Path

import pytest
import yaml

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "src"))
from backup_guard import decide, intended_taipei_date, produced  # noqa: E402

U = timezone.utc


def at(s):
    return datetime.fromisoformat(s).replace(tzinfo=U)


# ---------- 這班負責哪一天 ----------

@pytest.mark.parametrize("cron,now,day", [
    ("15 13 * * 1-5", "2026-12-11T13:20", "2026-12-11"),   # baseline 21:15 準時
    ("15 13 * * 1-5", "2026-12-12T00:05", "2026-12-11"),   # 晚到隔天 08:05 台北 → 仍是週五那班
    ("15 13 * * 1-5", "2026-12-12T06:34", "2026-12-11"),   # 晚到 14:34 台北
    ("10 6 * * 1-5",  "2026-12-11T18:05", "2026-12-11"),   # intraday 14:10 晚到隔天 02:05 台北
    ("10 6 * * 1-5",  "2026-12-11T23:52", "2026-12-11"),   # 晚到隔天 07:52 台北
    ("5 11 * * 1-5",  "2026-12-11T11:40", "2026-12-11"),   # aetf 19:05
    ("15 14 * * 1-5", "2026-12-11T15:59", "2026-12-11"),   # aetf 22:15 → 23:59 台北
    ("15 14 * * 1-5", "2026-12-11T16:30", "2026-12-11"),   # → 隔天 00:30 台北仍是原本那天
])
def test_intended_day(cron, now, day):
    assert intended_taipei_date(cron, at(now)) == day


def test_bad_cron():
    assert intended_taipei_date("", at("2026-12-11T13:20")) is None
    assert intended_taipei_date("*/5 * * * *", at("2026-12-11T13:20")) is None


# ---------- 產物判斷與決定 ----------

def _w(root, rel, obj):
    p = root / rel
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_text(obj if isinstance(obj, str) else json.dumps(obj), encoding="utf-8")


def test_skip_when_main_run_already_produced(tmp_path):
    _w(tmp_path, "data/baseline.json", {"date": "2026-12-11"})
    v = decide("schedule", "15 13 * * 1-5", "data/baseline.json", "date", at("2026-12-12T00:05"), tmp_path)
    assert v.startswith("skip")


def test_run_when_not_produced(tmp_path):
    _w(tmp_path, "data/baseline.json", {"date": "2026-12-10"})
    v = decide("schedule", "15 13 * * 1-5", "data/baseline.json", "date", at("2026-12-12T00:05"), tmp_path)
    assert v.startswith("run")


def test_dispatch_always_runs(tmp_path):
    _w(tmp_path, "data/baseline.json", {"date": "2026-12-11"})
    for ev in ("workflow_dispatch", "", "push"):
        assert decide(ev, "15 13 * * 1-5", "data/baseline.json", "date",
                      at("2026-12-11T13:20"), tmp_path).startswith("run")


def test_dated_file_existence(tmp_path):
    _w(tmp_path, "data/intraday/2026-12-11.json", {"x": 1})
    args = ("data/intraday/{date}.json", None)
    assert decide("schedule", "10 6 * * 1-5", *args, at("2026-12-11T18:05"), tmp_path).startswith("skip")
    assert decide("schedule", "10 6 * * 1-5", *args, at("2026-12-14T06:20"), tmp_path).startswith("run")


@pytest.mark.parametrize("content", ["{not json", json.dumps([1]), json.dumps({"date": 20261211}),
                                     json.dumps({"date": None})])
def test_bad_product_runs(tmp_path, content):
    _w(tmp_path, "data/baseline.json", content)
    assert produced("data/baseline.json", "date", "2026-12-11", tmp_path) is False
    assert decide("schedule", "15 13 * * 1-5", "data/baseline.json", "date",
                  at("2026-12-11T13:20"), tmp_path).startswith("run")


def test_missing_product_runs(tmp_path):
    assert decide("schedule", "15 13 * * 1-5", "data/nope.json", "date",
                  at("2026-12-11T13:20"), tmp_path).startswith("run")


def test_cli_never_fails(tmp_path):
    env = {"EVENT": "schedule", "SCHEDULE": "15 13 * * 1-5", "NOW": "2026-12-12T00:05:00", "PATH": "/usr/bin:/bin"}
    _w(tmp_path, "data/baseline.json", {"date": "2026-12-11"})
    r = subprocess.run([sys.executable, str(ROOT / "src/backup_guard.py"), "data/baseline.json", "date"],
                       cwd=tmp_path, env=env, capture_output=True, text=True)
    assert r.returncode == 0 and r.stdout.startswith("skip"), r.stderr
    r = subprocess.run([sys.executable, str(ROOT / "src/backup_guard.py")], cwd=tmp_path, env=env,
                       capture_output=True, text=True)
    assert r.returncode == 0 and r.stdout.startswith("run"), r.stderr


# ---------- workflow 接線 ----------

WIRED = {
    "baseline": ("data/baseline.json", "date"),
    "daysummary": ("data/daysummary/latest.json", "date"),
    "aetf": ("data/aetf/latest.json", "run_date"),
    "intraday": ("data/intraday/{date}.json", None),
}


@pytest.mark.parametrize("wf", sorted(WIRED))
def test_workflow_wiring(wf):
    d = yaml.safe_load((ROOT / f".github/workflows/{wf}.yml").read_text(encoding="utf-8"))
    jobs = d["jobs"]
    g = jobs["guard"]
    step = next(s for s in g["steps"] if s.get("uses") == "./.github/actions/backup-guard")
    prod, field = WIRED[wf]
    assert step["with"]["product"] == prod
    assert step["with"].get("field") == field
    if wf == "aetf":
        assert step["with"]["min_after"] == "${{ github.event.schedule == '15 14 * * 1-5' && '21:45' || '' }}"
        crons = [c["cron"] for c in d[True]["schedule"]]
        assert "15 14 * * 1-5" in crons and "5 11 * * 1-5" in crons
    else:
        assert "min_after" not in step["with"]
    b = jobs["build"]
    assert b["needs"] == "guard"
    # 守門自己壞掉（輸出空）時 build 仍要跑：用 !cancelled()，且只在明確 'false' 時跳過
    assert b["if"] == "${{ !cancelled() && needs.guard.outputs.run != 'false' }}"


@pytest.mark.parametrize("wf", sorted(WIRED))
def test_product_paths_exist_in_repo(wf):
    prod, field = WIRED[wf]
    if "{date}" in prod:
        assert (ROOT / Path(prod).parent).is_dir()
    else:
        doc = json.loads((ROOT / prod).read_text(encoding="utf-8"))
        assert isinstance(doc.get(field), str)


def test_us_yml_not_guarded_here():
    """us 自帶 --done 提早結束（#34），不重複加守門。"""
    d = yaml.safe_load((ROOT / ".github/workflows/us.yml").read_text(encoding="utf-8"))
    assert "guard" not in d["jobs"]


# ---------- aetf 二段（min_after）----------

AE = ("data/aetf/latest.json", "run_date")


def test_aetf_stage2_not_skipped_after_stage1_only(tmp_path):
    """一段 19:05 跑完（generated_at 19:10）→ 22:15 二段備援不得跳過。"""
    _w(tmp_path, AE[0], {"run_date": "2026-12-11", "generated_at": "2026-12-11T19:10:00+08:00"})
    v = decide("schedule", "15 14 * * 1-5", *AE, at("2026-12-11T14:20"), tmp_path, "21:45")
    assert v.startswith("run")
    # 一段備援（無 min_after）照樣可跳過
    assert decide("schedule", "5 11 * * 1-5", *AE, at("2026-12-11T11:40"), tmp_path).startswith("skip")


def test_aetf_stage2_skipped_when_aetf2_ran(tmp_path):
    _w(tmp_path, AE[0], {"run_date": "2026-12-11", "generated_at": "2026-12-11T21:52:00+08:00"})
    assert decide("schedule", "15 14 * * 1-5", *AE, at("2026-12-12T03:00"), tmp_path, "21:45").startswith("skip")


@pytest.mark.parametrize("gen", [None, "", "garbage", "2026-12-11T21:52:00", "2026-12-12T00:10:00+08:00"])
def test_aetf_stage2_bad_or_other_day_generated_at_runs(tmp_path, gen):
    doc = {"run_date": "2026-12-11"}
    if gen is not None:
        doc["generated_at"] = gen
    _w(tmp_path, AE[0], doc)
    assert decide("schedule", "15 14 * * 1-5", *AE, at("2026-12-11T14:20"), tmp_path, "21:45").startswith("run")
