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
  chk("午報 兩欄", p.sides.length === 2 && p.sides[0].name === "多單" && p.sides[1].name === "空單");
  chk("午報 多單夜盤去掉括號說明", p.sides[0].night === "21:30 CPI 前不進場；數據符合或低於預期、期貨站穩 39,000 再小量試多", p.sides[0].night);
  chk("午報 空單停損", p.sides[1].stop === "站上 39,750（12/9 夜盤高 39,702 之上）", p.sides[1].stop);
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
  chk("午報樣本", a && a.date === "2026-12-07" && a.bias === "觀望偏空" && a.sides.length === 2 && a.inst.total === "−207.31", JSON.stringify(a && a.inst));
  chk("晚報樣本（第 0 期不顯示期數）", b && b.date === "2026-12-08" && b.picks.out.length === 5 && reportText(b, "evening").startsWith("【每日晚報 12/8】\n"), b && reportText(b, "evening").split("\n")[0]);
}
// ---- 降級：解析不到的段落省略，不整則消失 ----
{
  chk("非字串／空／未知 kind → null", parseReport(null, "noon") === null && parseReport("", "noon") === null && parseReport(NOON, "x") === null);
  chk("沒有刊頭日期 → null", parseReport(NOON.replace(/<p class="dateline">[\s\S]*?<\/p>/, ""), "noon") === null);
  chk("超大頁面 → null", parseReport(NOON + " ".repeat(400001), "noon") === null);
  const bare = parseReport('<header><p class="dateline"><strong>2026 年 12 月 10 日（週四）</strong> · 第 9 期</p></header>', "noon");
  chk("只有刊頭 → 已出刊＋連結", bare && reportText(bare, "noon") === "【每日午報 12/10 · 第 9 期】\n已出刊\n全文：https://shihpc.github.io/taiwan-stock-news/#tab=noon\nAI 研判，未經回測，非保證", bare && reportText(bare, "noon"));
  const noPlan = parseReport(NOON.replace(/<section[^>]*id="sec-plan"[\s\S]*?<\/section>/, ""), "noon");
  chk("缺策略節 → 仍有傾向與法人", noPlan.sides.length === 0 && reportText(noPlan, "noon").includes("整體傾向：觀望") && reportText(noPlan, "noon").includes("法人（初值）"));
  const badInst = parseReport(NOON.replace("−74.92", "未取得"), "noon");
  chk("法人格不是數字 → 該項省略", badInst.inst.total === null && !reportText(badInst, "noon").includes("上市合計") && reportText(badInst, "noon").includes("外資台指期 −100,001 口"));
  const empty = parseReport(EVE.replace(/(<table class="pos picks">[\s\S]*?<tbody>)[\s\S]*?(<\/tbody>)/, '$1<tr><td colspan="4">今日無命中 2 個以上來源的個股</td></tr>$2'), "evening");
  chk("某側 0 檔 → 今日無", empty.picks.in.length === 0 && reportText(empty, "evening").includes("資金流入側：今日無\n"), JSON.stringify(empty.picks));
  const long = parseReport(NOON.replace("21:30 CPI 前不進場", "很長".repeat(200)), "noon");
  chk("單列截到 90 字並加省略號", Array.from(long.sides[0].night).length === 90 && long.sides[0].night.endsWith("…"));
  chk("歷史存檔不會被讀成當期", parseReport(NOON.replace(/<section[^>]*id="sec-bias"[\s\S]*?<\/section>/, ""), "noon").bias === null);
  chk("rpText 解實體、去標籤", rpText("<b>A&amp;B</b>&nbsp;&lt;x&gt; &#8722;1 &bogus; &#55357;") === "A&B <x> −1");
  const inj = parseReport(NOON.replace('<span class="tg neu">觀望</span>', '<span class="tg neu">觀望&lt;script&gt;</span>'), "noon");
  chk("傾向欄超過 12 字（異常內容）→ 不採用", inj.bias === null && !reportText(inj, "noon").includes("script"));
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
