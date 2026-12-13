"""backtest/regen_compare.py：容許小誤差的回測重生比對（2026-12-13）。"""
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "backtest"))
import regen_compare as rc  # noqa: E402

BASE = """# M1. 排序
期間 2025-06-15 ~ 2026-07-01
    Q4       N= 1572  勝大盤 43.3%  超額avg -0.21% med -0.64%  [-0.0954~0.0353]
    Q5(末)    N= 1575  勝大盤 41.8%  超額avg -0.50% med -0.75%  [0.0354~1.0527]
  → 非單調  Q1−Q末超額差=-0.30%
僅法人買強度>5%                      N= 37427  T+1漲 50.2%  T+3漲 50.6%  超額T+3 avg +0.21% med -0.69%
交集（新高∩買強度>5%）                  N=  9999  T+1漲 47.2%
⚠ 交集超額不優於單條件
"""


def run(old, new):
    return rc.compare(old, new)


def test_identical():
    assert run(BASE, BASE) == (True, [], [])


def test_real_2026_12_02_finmind_revision_passes():
    new = (BASE
           .replace("43.3%  超額avg -0.21% med -0.64%  [-0.0954~0.0353]", "43.4%  超額avg -0.20% med -0.63%  [-0.0954~0.0356]")
           .replace("41.8%  超額avg -0.50% med -0.75%  [0.0354~", "41.7%  超額avg -0.51% med -0.78%  [0.0356~")
           .replace("差=-0.30%", "差=-0.29%")
           .replace("N= 37427", "N= 37429"))
    ok, soft, hard = run(BASE, new)
    assert ok and len(soft) == 4 and not hard


def test_conclusion_word_change_fails():
    ok, _, hard = run(BASE, BASE.replace("→ 非單調", "→ 單調"))
    assert not ok and "文字不同" in hard[0]


def test_warning_line_removed_fails():
    ok, _, hard = run(BASE, BASE.replace("⚠ 交集超額不優於單條件\n", ""))
    assert not ok and "行數不同" in hard[0]


def test_percent_over_tolerance_fails():
    ok, _, hard = run(BASE, BASE.replace("勝大盤 43.3%", "勝大盤 43.5%"))
    assert not ok and "43.3→43.5" in hard[0]


def test_percent_at_tolerance_passes():
    assert run(BASE, BASE.replace("勝大盤 43.3%", "勝大盤 43.4%"))[0]


def test_sample_count_real_change_fails():
    # 2026-10-01 名單變動那種真漂移：48,173→48,340（0.35%）
    ok, _, _ = run(BASE, BASE.replace("N= 37427", "N= 37557"))
    assert not ok


def test_sample_count_small_change_passes():
    assert run(BASE, BASE.replace("N= 37427", "N= 37460"))[0]


def test_alignment_space_change_passes():
    assert run(BASE, BASE.replace("N=  9999", "N= 10001"))[0]


def test_date_change_fails():
    assert not run(BASE, BASE.replace("2026-07-01", "2026-07-02"))[0]


def test_small_integer_label_change_fails():
    assert not run(BASE, BASE.replace("T+3漲", "T+5漲"))[0]


def test_integer_percent_label_change_fails():
    assert not run(BASE, BASE.replace("買強度>5%                      N", "買強度>6%                      N"))[0]


def test_small_avg_change_passes():

    assert run(BASE, BASE.replace("超額T+3 avg +0.21%", "超額T+3 avg +0.15%"))[0]


def test_decimal_bound_large_change_fails():
    assert not run(BASE, BASE.replace("~1.0527]", "~1.2000]"))[0]


def test_cli_exit_codes(tmp_path):
    a, b = tmp_path / "a.md", tmp_path / "b.md"
    a.write_text(BASE, encoding="utf-8")
    script = str(ROOT / "backtest" / "regen_compare.py")
    for new, code, word in [
        (BASE, 0, "逐字相同"),
        (BASE.replace("N= 37427", "N= 37429"), 0, "::warning::"),
        (BASE.replace("→ 非單調", "→ 單調"), 1, "::error::"),
    ]:
        b.write_text(new, encoding="utf-8")
        p = subprocess.run([sys.executable, script, str(a), str(b)], capture_output=True, text=True)
        assert p.returncode == code and word in p.stdout


def test_workflow_uses_comparator_and_never_commits():
    wf = (ROOT / ".github/workflows/backtest-regen.yml").read_text(encoding="utf-8")
    assert "backtest/regen_compare.py" in wf
    assert "git show HEAD:backtest/report_sorting.md" in wf
    assert "git commit" not in wf and "git push" not in wf
    assert "contents: read" in wf
