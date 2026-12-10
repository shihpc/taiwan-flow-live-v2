// test/reportpush.mjs —— 三報 LINE 文字摘要（docs/report-push.md）。離線：fixtures 是 taiwan-stock-news 的真實頁面與凍結樣本。
import fs from "node:fs";
import { parseReport, reportText, pushReport, rpText, REPORT_PUSH, REPORT_RAW_BASE, alertedKey } from "../src/index.js";

let pass = 0, fail = 0;
const chk = (name, ok, extra) => { if (ok) pass++; else { fail++; console.log("  x", name, extra === undefined ? "" : extra); } };
const fx = (n) => fs.readFileSync(new URL(`./fixtures/${n}.html`, import.meta.url), "utf8");
const NOON = fx("report-noon-20261210"), EVE = fx("report-evening-20261210");

// ---- parseReport：真實頁面 ----
{
  const p = parseReport(NOON, "noon");
  chk("午報 日期／期數／傾向", p && p.date === "2026-12-10" && p.edition === 3 && p.bias === "觀望" && p.rel === null, JSON.stringify(p && [p.date, p.edition, p.bias, p.rel]));
  chk("午報 兩欄", p.plan.length === 2 && p.plan[0].name === "多單" && p.plan[1].name === "空單");
  chk("午報 多單夜盤去掉括號說明", p.plan[0].night === "21:30 CPI 前不進場；數據符合或低於預期、期貨站穩 39,000 再小量試多", p.plan[0].night);
  chk("午報 空單停損", p.plan[1].stop === "站上 39,750（12/9 夜盤高 39,702 之上）", p.plan[1].stop);
  chk("午報 法人", p.inst.total === "−74.92" && p.inst.ftx === "−100,001" && p.inst.note === null, JSON.stringify(p.inst));
  chk("午報 無個股名單", p.picks.in === null && p.picks.out === null);
  const t = reportText(p, "noon");
  const L = t.split("\n");
  chk("午報 文字首尾", L[0] === "【每日午報 12/10 · 第 3 期】" && L[1] === "整體傾向：觀望" && L.at(-2) === "全文：https://shihpc.github.io/taiwan-stock-news/#tab=noon" && L.at(-1) === "AI 研判，未經回測，非保證", t);
  chk("午報 法人標初值", L.includes("法人（初值）：上市合計 −74.92 億；外資台指期 −100,001 口"), t);
  chk("午報 含夜盤／日盤／停損各兩列", ["夜盤：", "日盤：", "停損："].every((k) => L.filter((x) => x.startsWith(k)).length === 2));
  chk("午報 不含 HTML 與歷史存檔內容", !/[<>]/.test(t) && !t.includes("第 2 期") && !t.includes("補登"));
}
{
  const p = parseReport(EVE, "evening");
  chk("晚報 日期／期數／傾向／相對午報", p && p.date === "2026-12-10" && p.edition === 1 && p.bias === "觀望" && p.rel === "維持", JSON.stringify(p && [p.date, p.edition, p.bias, p.rel]));
  chk("晚報 法人終值與回修", p.inst.total === "−69.14" && p.inst.note === "回修 +5.78" && p.inst.ftx === "−100,001", JSON.stringify(p.inst));
  chk("晚報 流入側 8 檔、流出側 1 檔", p.picks.in.length === 8 && p.picks.in[0] === "世芯-KY（3661）" && p.picks.out.join() === "義隆（2458）", JSON.stringify(p.picks));
  const t = reportText(p, "evening");
  chk("晚報 文字", t.startsWith("【每日晚報 12/10 · 第 1 期】\n整體傾向：觀望（相對午報：維持）\n") && t.includes("\n法人（終值）：上市合計 −69.14 億（回修 +5.78）；外資台指期 −100,001 口\n") && t.includes("\n資金流出側（減碼觀察）：義隆（2458）\n") && t.endsWith("#tab=evening\nAI 研判，未經回測，非保證"), t);
  chk("晚報 個股只列名單、不含個股價位", !t.includes("進場 4,130") && !t.includes("3,870") && !t.includes("壓力 105"), t);
  chk("晚報 流出側無放空賣出字樣", !/放空|賣出|做空/.test(t.split("資金流出側")[1] || ""));
  chk("長度在上限內", t.length < 1800 && reportText(parseReport(NOON, "noon"), "noon").length < 1800);
}
// ---- 凍結樣本（另一期的版式）也能解析 ----
{
  const a = parseReport(fx("report-noon-sample"), "noon"), b = parseReport(fx("report-evening-sample"), "evening");
  chk("午報樣本", a && a.date === "2026-12-07" && a.bias === "觀望偏空" && a.plan.length === 2 && a.inst.total === "−207.31", JSON.stringify(a && a.inst));
  chk("晚報樣本（第 0 期不顯示期數）", b && b.date === "2026-12-08" && b.picks.out.length === 5 && reportText(b, "evening").startsWith("【每日晚報 12/8】\n"), b && reportText(b, "evening").split("\n")[0]);
}
// ---- 降級：解析不到的段落省略，不整則消失 ----
{
  chk("非字串／空／未知 kind → null", parseReport(null, "noon") === null && parseReport("", "noon") === null && parseReport(NOON, "x") === null);
  chk("沒有刊頭日期 → null", parseReport(NOON.replace(/<p class="dateline">[\s\S]*?<\/p>/, ""), "noon") === null);
  chk("超大頁面 → null", parseReport(NOON + " ".repeat(400001), "noon") === null);
  const bare = parseReport('<header><p class="dateline"><strong>2026 年 12 月 10 日（週四）</strong> · 第 9 期</p></header><section class="block" id="sec-bias"><h2>整體傾向</h2></section>', "noon");
  chk("只有刊頭、沒有該報的身分節 → wrong（不推）", parseReport('<p class="dateline"><strong>2026 年 12 月 10 日</strong></p>', "noon").wrong === true);
  chk("只有刊頭 → 已出刊＋連結", bare && reportText(bare, "noon") === "【每日午報 12/10 · 第 9 期】\n已出刊\n全文：https://shihpc.github.io/taiwan-stock-news/#tab=noon\nAI 研判，未經回測，非保證", bare && reportText(bare, "noon"));
  const noPlan = parseReport(NOON.replace(/<section[^>]*id="sec-plan"[\s\S]*?<\/section>/, ""), "noon");
  chk("缺策略節 → 仍有傾向與法人", noPlan.plan === null && !reportText(noPlan, "noon").includes("期指策略") && reportText(noPlan, "noon").includes("整體傾向：觀望") && reportText(noPlan, "noon").includes("法人（初值）"));
  const badInst = parseReport(NOON.replace("−74.92", "未取得"), "noon");
  chk("法人格不是數字 → 該項省略", badInst.inst.total === null && !reportText(badInst, "noon").includes("上市合計") && reportText(badInst, "noon").includes("外資台指期 −100,001 口"));
  const empty = parseReport(EVE.replace(/(<table class="pos picks">[\s\S]*?<tbody>)[\s\S]*?(<\/tbody>)/, '$1<tr><td colspan="4">今日無命中 2 個以上來源的個股</td></tr>$2'), "evening");
  chk("某側 0 檔 → 今日無", empty.picks.in.length === 0 && reportText(empty, "evening").includes("資金流入側：今日無\n"), JSON.stringify(empty.picks));
  const long = parseReport(NOON.replace("21:30 CPI 前不進場", "很長".repeat(200)), "noon");
  chk("單列截到 90 字並加省略號", Array.from(long.plan[0].night).length === 90 && long.plan[0].night.endsWith("…"));
  chk("歷史存檔不會被讀成當期", parseReport(NOON.replace(/<p class="bias">[\s\S]*?<\/p>/, ""), "noon").bias === null);
  chk("rpText 解實體、去標籤", rpText("<b>A&amp;B</b>&nbsp;&lt;x&gt; &#8722;1 &bogus; &#55357;") === "A&B <x> −1");
  const inj = parseReport(NOON.replace('<span class="tg neu">觀望</span>', '<span class="tg neu">觀望&lt;script&gt;</span>'), "noon");
  chk("傾向欄超過 12 字（異常內容）→ 不採用", inj.bias === null && !reportText(inj, "noon").includes("script"));
}
// ---- 版式小變異：寧可省略、不可張冠李戴（獨立驗收 B1–B4）----
{
  const N = (f) => { const p = parseReport(f(NOON), "noon"); return { p, t: reportText(p, "noon") }; };
  const E = (f) => { const p = parseReport(f(EVE), "evening"); return { p, t: reportText(p, "evening") }; };
  const base = reportText(parseReport(NOON, "noon"), "noon"), baseE = reportText(parseReport(EVE, "evening"), "evening");
  // B1：class 多一個字、side 帶方向 class、粗體包冒號、strong、li 帶 class → 結果與原本相同
  for (const [nm, f] of [
    ["tg long strong", (h) => h.replace('<span class="tg long">', '<span class="tg long strong">')],
    ["tg short strong", (h) => h.replace('<span class="tg short">', '<span class="tg strong short">')],
    ["side long／side short", (h) => { let i = 0; return h.replace(/<div class="side">/g, () => `<div class="side ${i++ ? "short" : "long"}">`); }],
    ["<b>夜盤：</b>", (h) => h.replace(/<li><b>夜盤<\/b>/g, "<li><b>夜盤：</b>")],
    ["<strong>＋li class", (h) => h.replace(/<li><b>日盤<\/b>/g, '<li class="x">\n <strong> 日盤 </strong>')],
    ["bias 多 class", (h) => h.replace('<p class="bias">', '<p class="bias big">')],
    ["table class 順序與多一個", (h) => h.replace('<table class="pos inst">', '<table class="inst pos wide">')],
    ["dateline 多 class、無空白", (h) => h.replace('<p class="dateline">', '<p class="dateline main">').replace("2026 年 12 月 10 日", "2026年12月10日").replace("第 3 期", "第3期")],
  ]) chk(`午報變異「${nm}」結果不變`, N(f).t === base, N(f).t);
  // 停損寫成「停損／出場」→ 仍取到；兩邊對調順序 → 仍是多單在前且各自的停損
  chk("停損／出場 仍取到", N((h) => h.replace(/<li><b>停損<\/b>/g, "<li><b>停損／出場</b>")).t === base);
  const sw = N((h) => { const m = /(<div class="side">[\s\S]*?<\/div>)\s*(<div class="side">[\s\S]*?<\/div>)/.exec(h); return h.replace(m[0], `${m[2]}\n${m[1]}`); });
  chk("兩欄對調仍多單在前、停損不錯置", sw.t === base, sw.t);
  // 不是恰好多空各一 → 整段改「見全文」，絕不只列一邊
  const one = N((h) => h.replace('<span class="tg short">', '<span class="tg other">'));
  chk("認不出其中一邊 → 期指策略：見全文", one.p.plan === null && one.t.includes("\n期指策略：見全文\n") && !one.t.includes("▍") && !one.t.includes("夜盤："), one.t);
  const two = N((h) => h.replace('<span class="tg short">', '<span class="tg long">'));
  chk("兩欄同方向 → 見全文", two.p.plan === null && two.t.includes("期指策略：見全文"));
  const noUl = N((h) => h.replace(/(<span class="tg short">[\s\S]*?)<ul>[\s\S]*?<\/ul>/, "$1<p>不建議進場</p>"));
  chk("一邊沒有列 → 標題仍在並寫見全文", noUl.t.includes("\n▍空單：見全文\n") && noUl.t.includes("▍多單\n夜盤："), noUl.t);
  const noStop = N((h) => h.replace(/<li><b>停損<\/b>[\s\S]*?<\/li>/, ""));
  chk("缺停損列 → 停損：見全文（不借用另一邊）", noStop.t.includes("日盤：開盤守住 38,780 並站回 39,000 再進；或回測 38,527–38,780 不破時小量承接\n停損：見全文\n▍空單"), noStop.t);
  // B4：欄序改變 → 依表頭找欄；找不到表頭就省略
  const swapCol = N((h) => h.replace(/(<section[^>]*id="sec-inst"[\s\S]*?<table class="pos inst">)([\s\S]*?)(<\/table>)/, (m, a, b, c) => a + b.replace(/(<t[hd][^>]*>[\s\S]*?<\/t[hd]>)\s*(<t[hd][^>]*>[\s\S]*?<\/t[hd]>)\s*(<t[hd][^>]*>[\s\S]*?<\/t[hd]>)/g, "$1$3$2") + c));
  chk("午報現貨表欄序對調仍取初值欄", swapCol.p.inst.total === "−74.92", JSON.stringify(swapCol.p.inst));
  const noHead = N((h) => h.replace("12/10 初值", "今日"));
  chk("表頭認不出 → 省略上市合計", noHead.p.inst.total === null && !noHead.t.includes("上市合計") && noHead.t.includes("外資台指期 −100,001 口"), noHead.t);
  const eSwap = E((h) => h.replace(/(<section[^>]*id="sec-delta"[\s\S]*?<table[^>]*>)([\s\S]*?)(<\/table>)/, (m, a, b, c) => a + b.replace(/(<t[hd][^>]*>[\s\S]*?<\/t[hd]>)\s*(<t[hd][^>]*>[\s\S]*?<\/t[hd]>)\s*(<t[hd][^>]*>[\s\S]*?<\/t[hd]>)/g, "$1$3$2") + c));
  chk("晚報 delta 表欄序對調仍取終值與回修", eSwap.p.inst.total === "−69.14" && eSwap.p.inst.note === "回修 +5.78", JSON.stringify(eSwap.p.inst));
  // B2：個股名單以小標題定位
  const w1 = E((h) => h.replace('<table class="pos picks">', '<table class="pos picks wide">'));
  chk("picks 表多一個 class 結果不變", w1.t === baseE, w1.t);
  const noThead = E((h) => h.replace(/(<section[^>]*id="sec-picks"[\s\S]*?)<thead>[\s\S]*?<\/thead>/, "$1"));
  chk("沒有 thead 仍取到名單", noThead.p.picks.in.length === 8 && noThead.p.picks.out.length === 1, JSON.stringify(noThead.p.picks));
  const col5 = E((h) => h.replace(/(<section[^>]*id="sec-picks"[\s\S]*?<tbody>\s*<tr>)/, "$1").replace(/(<section[^>]*id="sec-picks"[\s\S]*)/, (m) => m.replace(/<\/td>\s*<\/tr>/g, "</td><td>x</td></tr>")));
  chk("多一欄仍取到名單、不誤報今日無", col5.p.picks.in.length === 8 && !col5.t.includes("今日無"), col5.t);
  const lost = E((h) => h.replace(/<h3[^>]*>\s*資金流出側/, "<h3>其他"));
  chk("少一個小標題 → 兩側都省略（不把流出側當流入側）", lost.p.picks.in === null && lost.p.picks.out === null && !lost.t.includes("資金流入側") && !lost.t.includes("資金流出側"), lost.t);
  const firstGone = E((h) => h.replace(/(<h3[^>]*>\s*資金流入側[\s\S]*?)<table class="pos picks">[\s\S]*?<\/table>/, "$1<p>未取得</p>"));
  chk("流入側沒有表 → 只省略流入側，流出側不會被挪上來", firstGone.p.picks.in === null && firstGone.p.picks.out.join() === "義隆（2458）" && !firstGone.t.includes("資金流入側"), firstGone.t);
  const junk = E((h) => h.replace("世芯-KY</b>", "世芯-KY</b>").replace(/（3661）/, "（3661） 收 4,160 進場 4,130"));
  chk("個股格夾帶其他文字只取名稱與代號", junk.p.picks.in[0] === "世芯-KY（3661）" && !junk.t.includes("4,130"), junk.p.picks.in[0]);
  // B3：檔案放錯版式 → wrong，不推
  chk("午報版式放進晚報檔 → wrong", parseReport(NOON, "evening").wrong === true && parseReport(EVE, "noon").wrong === true);
  // 註解內的範例不會被讀成內容
  const cm = N((h) => h.replace("<body>", '<body><!-- <section id="sec-plan"><div class="side"><span class="tg long">多單</span><ul><li><b>夜盤</b>：範例 99,999</li></ul></div></section> -->'));
  chk("HTML 註解先剝除", cm.t === base);
  // 第二輪驗收 N1：多一張表、表頭兩欄都符合 → 逐表找、恰一欄才採用
  const extra = E((h) => h.replace(/(<section[^>]*id="sec-delta"[\s\S]*?)(<div class="poswrap">|<table)/, '$1<table class="pos"><thead><tr><th>項目</th><th>終值</th></tr></thead><tbody><tr><td>上櫃</td><td>+30.29</td></tr></tbody></table>$2'));
  chk("delta 節前面多一張表仍取對終值", extra.p.inst.total === "−69.14" && extra.p.inst.note === "回修 +5.78", JSON.stringify(extra.p.inst));
  const two1 = N((h) => h.replace(/<th>12\/9<\/th>/, "<th>12/9 初值</th>"));
  chk("午報兩欄都含初值 → 以當日 M/D 那欄為準", two1.p.inst.total === "−74.92", JSON.stringify(two1.p.inst));
  const two2 = N((h) => h.replace("12/10 初值", "本日初值").replace(/<th>12\/9<\/th>/, "<th>前日初值</th>"));
  chk("午報兩欄都含初值且無當日 M/D → 省略", two2.p.inst.total === null && !two2.t.includes("上市合計"), JSON.stringify(two2.p.inst));
  const two3 = E((h) => h.replace("<th>午報初值</th>", "<th>前一日終值</th>"));
  chk("晚報兩欄含終值 → 取恰為「終值」那欄", two3.p.inst.total === "−69.14", JSON.stringify(two3.p.inst));
  const dupRow = N((h) => h.replace(/(<tr><td><b>上市合計)/, "<tr><td><b>上市合計（前日修正）</b></td><td>−1.00</td><td>−2.00</td><td>x</td></tr>$1"));
  chk("目標列不只一列 → 省略", dupRow.p.inst.total === null, JSON.stringify(dupRow.p.inst));
  // N2：列首標籤只接受標點或括號開頭的後綴
  const tgt = N((h) => h.replace("<li><b>夜盤</b>", "<li><b>夜盤目標</b>：39,268</li>\n<li><b>夜盤</b>"));
  chk("「夜盤目標」不會被當成夜盤", tgt.t === base, tgt.t);
  const aft = N((h) => h.replace("<li><b>停損</b>", "<li><b>停損後</b>：反手</li>\n<li><b>停損</b>"));
  chk("「停損後」不會被當成停損", aft.t === base, aft.t);
  // 其他：class 與文字相反、名單某列解析不出、colspan 與資料列並存、相對午報雜字
  const rev = N((h) => h.replace('<span class="tg long">多單', '<span class="tg short">多單').replace('<span class="tg short">空單', '<span class="tg long">空單'));
  chk("class 與文字相反 → 見全文", rev.p.plan === null && rev.t.includes("期指策略：見全文"), rev.t);
  const half = E((h) => h.replace("（6510）", "(6510)"));
  chk("某列代號解析不出 → 整側省略", half.p.picks.in === null && half.p.picks.out.length === 1 && !half.t.includes("資金流入側"), JSON.stringify(half.p.picks));
  const both = E((h) => h.replace(/(<h3[^>]*>\s*資金流入側[\s\S]*?<tbody>)/, '$1<tr><td colspan="4">今日無新增個股</td></tr>'));
  chk("colspan 列與資料列並存 → 以資料列為準", both.p.picks.in.length === 8, JSON.stringify(both.p.picks));
  chk("相對午報少句號不帶進雜字", E((h) => h.replace("<b>相對午報：維持。</b>", "<b>相對午報：維持</b>")).p.rel === "維持");
  chk("相對午報：由 X 調整為 Y", E((h) => h.replace("相對午報：維持。", "相對午報：由觀望調整為觀望偏空。")).p.rel === "由觀望調整為觀望偏空");
  chk("相對午報非固定句型 → 不採用", E((h) => h.replace("相對午報：維持。", "相對午報：見下文說明。")).p.rel === null);
  chk("相對午報寫在粗體外也取到", E((h) => h.replace("<b>相對午報：維持。</b>", "<b>相對午報</b>：維持。")).p.rel === "維持");
}
// ---- pushReport：時窗、去重、非今日不推、LINE 失敗不寫鍵 ----
const mkEnv = (over = {}) => {
  const store = new Map(), puts = [];
  const kv = { async get(k, ty) { const v = store.get(k); return v === undefined ? null : (ty === "json" ? JSON.parse(v) : v); },
    async put(k, v) { store.set(k, v); puts.push(k); } };
  return { store, puts, env: { FLOW_KV: kv, LINE_TOKEN: "t", LINE_USER_ID: "u", ...over } };
};
const mkFetch = (page, lineStatus = 200) => {
  const calls = [];
  const f = async (u, init) => {
    calls.push({ u: String(u), init });
    if (String(u).startsWith(REPORT_RAW_BASE)) return page === null ? { ok: false, status: 404 } : { ok: true, status: 200, text: async () => page };
    return { ok: lineStatus === 200, status: lineStatus, text: async () => "" };
  };
  return { f, calls };
};
const TP = (h, m, date = "2026-12-10") => ({ date, hour: h, minute: m, dow: 4 });
{
  chk("時窗常數", REPORT_PUSH.noon.after === 1030 && REPORT_PUSH.noon.until === 1255 && REPORT_PUSH.evening.after === 1305 && REPORT_PUSH.evening.until === 1435);
  let e = mkEnv(), w = mkFetch(NOON);
  let r = await pushReport(e.env, TP(17, 5), "noon", w.f);
  chk("午報 17:10 前不動作", r.waiting === "before-window" && w.calls.length === 0);
  r = await pushReport(e.env, TP(21, 0), "noon", w.f);
  chk("午報 20:55 後不動作", r.skipped === "after-window" && w.calls.length === 0);
  r = await pushReport(e.env, TP(17, 20), "noon", w.f);
  const line = w.calls.find((c) => !c.u.startsWith(REPORT_RAW_BASE));
  chk("午報 推送成功並寫去重鍵", r.sent === true && r.edition === 3 && e.store.get(alertedKey("2026-12-10", "report-noon")) === "pushed" && !!line, JSON.stringify(r));
  chk("抓的是午報頁且帶破快取參數", /daily-noon\.html\?d=\d+$/.test(w.calls[0].u), w.calls[0].u);
  const body = line && JSON.parse(line.init.body);
  chk("LINE 內容＝reportText", body && JSON.stringify(body).includes("每日午報 12/10 · 第 3 期") && JSON.stringify(body).includes("AI 研判，未經回測，非保證"));
  const n0 = w.calls.length;
  r = await pushReport(e.env, TP(17, 25), "noon", w.f);
  chk("同日不重推、不再抓頁面", r.skipped === "already-pushed" && w.calls.length === n0);
  // 刊頭不是今日 → 等，不推、不寫鍵
  e = mkEnv(); w = mkFetch(NOON);
  r = await pushReport(e.env, TP(17, 20, "2026-12-11"), "noon", w.f);
  chk("頁面非今日 → 等下一輪", r.waiting === "not-today" && r.pageDate === "2026-12-10" && e.puts.length === 0 && w.calls.length === 1, JSON.stringify(r));
  // LINE 失敗 → 不寫鍵，下一輪重試成功
  e = mkEnv(); w = mkFetch(EVE, 500);
  r = await pushReport(e.env, TP(21, 50), "evening", w.f);
  chk("LINE 失敗不寫鍵", /LINE HTTP 500/.test(r.error || "") && e.puts.length === 0, JSON.stringify(r));
  w = mkFetch(EVE);
  r = await pushReport(e.env, TP(21, 55), "evening", w.f);
  chk("下一輪重試成功", r.sent === true && e.store.has(alertedKey("2026-12-10", "report-evening")) && /daily-evening\.html/.test(w.calls[0].u));
  chk("午報與晚報去重鍵互不影響", !e.store.has(alertedKey("2026-12-10", "report-noon")));
  // 晚報時窗
  e = mkEnv(); w = mkFetch(EVE);
  chk("晚報 21:45 前不動作", (await pushReport(e.env, TP(21, 40), "evening", w.f)).waiting === "before-window" && w.calls.length === 0);
  chk("晚報 23:55 仍可推", (await pushReport(e.env, TP(23, 55), "evening", w.f)).sent === true);
  // 讀取失敗、無法解析、未設通道、dry、bad kind
  e = mkEnv(); w = mkFetch(null);
  chk("頁面 404 → skip、不寫鍵", (await pushReport(e.env, TP(17, 20), "noon", w.f)).skipped === "fetch-failed" && e.puts.length === 0);
  w = mkFetch("<html>壞掉</html>");
  chk("無法解析 → skip、不推", (await pushReport(e.env, TP(17, 20), "noon", w.f)).skipped === "unparsable" && w.calls.length === 1);
  const thrower = async () => { throw new TypeError("https://secret.example/x"); };
  r = await pushReport(e.env, TP(17, 20), "noon", thrower);
  chk("fetch 拋錯只回錯誤型別、不帶訊息", r.skipped === "fetch-failed" && r.error === "TypeError", JSON.stringify(r));
  e = mkEnv({ LINE_TOKEN: "" }); w = mkFetch(NOON);
  { const x = mkEnv(), y = mkFetch(EVE);
    const rr = await pushReport(x.env, TP(21, 50), "noon", y.f);   // 用午報 kind 去讀到晚報版式（wrong）
    chk("版式不符 → wrong-kind、不推不寫鍵", rr.skipped === "after-window" || rr.skipped === "wrong-kind");
    const r3 = await pushReport(x.env, TP(17, 20), "noon", y.f);
    chk("午報檔內容是晚報版式 → wrong-kind", r3.skipped === "wrong-kind" && x.puts.length === 0 && y.calls.length === 1, JSON.stringify(r3));
    const z = mkEnv({ FLOW_KV: undefined }), q = mkFetch(NOON);
    chk("沒有 KV → 不推（避免每輪重推）", (await pushReport(z.env, TP(17, 20), "noon", q.f)).skipped === "no-kv" && q.calls.length === 0); }
  chk("未設通道 → skip、不抓頁面", (await pushReport(e.env, TP(17, 20), "noon", w.f)).skipped === "no-channel" && w.calls.length === 0);
  e = mkEnv(); w = mkFetch(NOON);
  r = await pushReport(e.env, TP(17, 20), "noon", w.f, { dry: true });
  chk("dry 不送不寫", r.wouldPush === true && r.text.startsWith("【每日午報") && w.calls.length === 1 && e.puts.length === 0);
  chk("未知 kind", (await pushReport(e.env, TP(17, 20), "x", w.f)).skipped === "bad-kind");
}
// ---- 靜態：不新增 cron、掛在既有兩個班 ----
{
  const src = fs.readFileSync(new URL("../src/index.js", import.meta.url), "utf8");
  chk("handler 兩處掛載", src.split('pushReport(env, tp, "noon")').length === 2 && src.split('pushReport(env, tp, "evening")').length === 2);
  chk("無 .list( 依賴", !/\.list\(/.test(src));
}
console.log(`${fail ? "FAIL" : "PASS"}  ${pass} 通過 / ${fail} 失敗`);
if (fail) process.exit(1);
