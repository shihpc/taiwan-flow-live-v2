"""backtest-regen 的比對器（2026-12-13，使用者裁定「容許小誤差」）。

用法：python backtest/regen_compare.py <已 commit 版> <重生版>
  exit 0：逐字相同，或只差在容許範圍內的數字（印 ::warning:: 列出差異）
  exit 1：文字／行數不同（含結論行），或任一數字超出容許範圍（印 ::error::）
仍是「只報不改」：本程式不寫任何檔、不 commit。

為什麼要容許：重抓是「用今天的 FinMind 回答同一段歷史」，FinMind 事後修訂歷史資料時，
重生報告的數字會差一點點（2026-12-02 實例：勝率 43.3%→43.4%、樣本 37427→37429、
分位界 0.0353→0.0356），結論完全沒變，舊的逐字比對因此每次都紅燈、沒人想看。

判準（每行各自比）：
  1. 骨架：把數字換成 # 並壓縮空白後，兩版必須完全相同。結論字樣（→ 單調／非單調、⚠ …）、
     節標題、行數有任何不同都算失敗。日期（YYYY-MM-DD）屬骨架、要逐字相同。
  2. 數字逐一配對：
     - 帶小數的百分比：一位小數（勝率等）差 ≤ 0.1 個百分點；兩位小數以上（超額報酬等）差 ≤ 0.05；
       整數百分比（>5% 這類條件標籤）必須相同
     - 整數且 |值| ≥ 100（樣本數 N 等）：相對差 ≤ INT_REL_TOL
     - 其他整數（Q4、T+3、>5 之類的標籤）：必須相同
     - 其他小數（分位界等）：差 ≤ max(DEC_ABS_TOL, DEC_REL_TOL × |值|)
     - 正負號翻轉只在差距本身也落在上述容許內時才放行
     - 先訂的門檻要逐字相同：緊跟在 ≥ ≤ > < 後的數字、「門檻」後面的數字、以「- 」開頭的
       附註行（都是寫死的判準，不是重算結果；2026-12-13 覆驗補）
  3. 日期（YYYY-MM-DD、YYYY-MM）與千分位數字（104,860）各算一個單位。
"""
import re
import sys

PCT_TOL_1DP = 0.1    # 一位小數的百分比，百分點
PCT_TOL_2DP = 0.05   # 兩位小數以上的百分比，百分點
INT_REL_TOL = 0.001  # 0.1%
DEC_ABS_TOL = 0.001
DEC_REL_TOL = 0.01

DATE_RE = re.compile(r"(?<!\d)\d{4}-\d{2}(?:-\d{2})?(?!\d)")
NUM_RE = re.compile(r"([≥≤<>]\s*|門檻\D{0,3}?)?(?<![\w.,])([-+]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?)(%?)")


def _tokens(line):
    """回 (骨架, [(字串, 是否百分比), ...])。日期先抽出當骨架文字。"""
    dates = DATE_RE.findall(line)
    masked = DATE_RE.sub("\0", line)
    nums = []

    note = line.lstrip().startswith("- ")

    def sub(m):
        lead, num, pct = m.group(1) or "", m.group(2), bool(m.group(3))
        nums.append((num, pct, note or bool(lead)))
        return lead + ("#%" if pct else "#")

    skel = NUM_RE.sub(sub, masked)
    for d in dates:
        skel = skel.replace("\0", d, 1)
    return " ".join(skel.split()), nums


def _decimals(t):
    return len(t.split(".")[1]) if "." in t else 0


def _num_ok(a, b, is_pct, exact=False):
    if a == b:
        return True
    if exact:
        return False
    x, y = float(a.replace(",", "")), float(b.replace(",", ""))
    a, b = a.replace(",", ""), b.replace(",", "")
    if is_pct:
        if "." not in a and "." not in b:   # 整數百分比是條件標籤（買強度>5%），不放寬
            return False
        tol = PCT_TOL_1DP if max(_decimals(a), _decimals(b)) <= 1 else PCT_TOL_2DP
        return abs(x - y) <= tol + 1e-9
    if "." not in a and "." not in b:
        if abs(x) >= 100 and abs(y) >= 100:
            return abs(x - y) <= INT_REL_TOL * max(abs(x), abs(y)) + 1e-9
        return False
    return abs(x - y) <= max(DEC_ABS_TOL, DEC_REL_TOL * max(abs(x), abs(y))) + 1e-9


def compare(old_text, new_text):
    """回 (ok, 容許內差異[], 失敗原因[])。"""
    old, new = old_text.splitlines(), new_text.splitlines()
    if len(old) != len(new):
        return False, [], [f"行數不同：已 commit {len(old)} 行、重生 {len(new)} 行"]
    soft, hard = [], []
    for i, (a, b) in enumerate(zip(old, new), 1):
        if a == b:
            continue
        sa, na = _tokens(a)
        sb, nb = _tokens(b)
        if sa != sb or len(na) != len(nb):
            hard.append(f"第 {i} 行文字不同：\n  - {a}\n  + {b}")
            continue
        bad = [f"{x[0]}→{y[0]}" for x, y in zip(na, nb) if not _num_ok(x[0], y[0], x[1], x[2] or y[2])]
        if bad:
            hard.append(f"第 {i} 行數字超出容許（{', '.join(bad)}）：\n  - {a}\n  + {b}")
        else:
            soft.append(f"第 {i} 行：\n  - {a}\n  + {b}")
    return not hard, soft, hard


def main(argv):
    if len(argv) != 3:
        print("用法：regen_compare.py <已 commit 版> <重生版>")
        return 2
    with open(argv[1], encoding="utf-8") as f:
        old = f.read()
    with open(argv[2], encoding="utf-8") as f:
        new = f.read()
    if old == new:
        print("OK: 重生的 report_sorting.md 與 repo 內容逐字相同")
        return 0
    ok, soft, hard = compare(old, new)
    if ok:
        print(f"::warning::report_sorting.md 有 {len(soft)} 行數字小差、都在容許內"
              "（多半是 FinMind 事後修訂歷史資料），結論字樣不變，視為通過")
        print("\n".join(soft))
        return 0
    print(f"::error::report_sorting.md 重生後超出容許：{len(hard)} 處")
    print("\n".join(hard))
    if soft:
        print(f"----- 另有 {len(soft)} 行在容許內 -----")
        print("\n".join(soft))
    print("判讀順序：①先確認不是 FinMind 事後修訂歷史造成的資料差異；"
          "②若是腳本變更造成 → 本機重跑 run_sorting.py 後 commit 新報告；"
          "③若是報告被手改 → 以腳本產出為準還原。本班不自動 commit。")
    return 1


if __name__ == "__main__":
    sys.exit(main(sys.argv))
