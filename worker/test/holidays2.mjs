// 休市日比照週末：排程角色（docs/holiday-calendar.md §5a，2026-09-29 批次二）離線測試。
// 執行：cd worker && node test/holidays2.mjs
//
// 做法：直接打 `export default` 的 scheduled(event, env, ctx)——與生產同一個入口——
// 以 globalThis.fetch stub（記錄每個 URL）＋KV mock（記錄每次 get/put）＋ctx（收 waitUntil）重演。
// 行事曆用 repo 真實 data/twse_holidays.json（2026-09-25 中秋、09-28 教師節皆在 closed）。
//
// 「與改動前相同」的證據＝**對跑**：把 HEAD~ 的 worker/src/index.js（本批改動前）以 git show 取出，
// 同一組 stub 各跑一次，比對 fetch URL 集合與 KV 操作集合（去掉行事曆那一次 fetch 與破快取參數）。
// 取不到舊版（非 git 環境，或 CI：worker-deploy.yml 的 checkout 預設 fetch-depth 1、沒有 94c5773）時
// 對跑段落整段略過並印 WARN，其餘斷言照跑——F（硬上限）與 G（fail-open 正向斷言）不依賴舊版，CI 也守得住。
// 本機模擬淺 clone：HOLIDAYS2_BASE=deadbeef node test/holidays2.mjs
import { readFile, writeFile, mkdtemp } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import worker, {
  HOLIDAYS_URL, FRAME_CRON, ICHING_CRON, resetHolidayMemo, holidayCalCached, holidayToday,
  HOLIDAY_MEMO_OK_MS, HOLIDAY_MEMO_FAIL_MS, runHealthCheck, HEALTH_NON_TW, HOLIDAY_HARD_TIMEOUT_MS,
} from "../src/index.js";

let pass = 0, fail = 0;
function chk(name, ok, detail) {
  if (ok) pass++; else { fail++; console.log(`  x ${name}  ${detail || ""}`); }
}
const REAL_CAL = await readFile(new URL("../../data/twse_holidays.json", import.meta.url), "utf8");
const DATA_BASE = "https://raw.githubusercontent.com/shihpc/taiwan-flow-live-v2/main/data";

// ---- 舊版模組（改動前）：以「本批第一個改動前」的 commit 為準 ----
let OLD = null;
try {
  const base = process.env.HOLIDAYS2_BASE || "94c5773";
  const src = execFileSync("git", ["show", `${base}:worker/src/index.js`], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  if (src.includes("export function holidayToday")) throw new Error("base 已含本批改動");
  const dir = await mkdtemp(join(tmpdir(), "hol2-"));
  const p = join(dir, "index_old.mjs");
  await writeFile(p, src);
  OLD = (await import(p)).default;
} catch (e) {
  console.log(`WARN 取不到改動前的 worker（${e && e.message}），對跑段落略過`);
}

// ---- stub ----
function mockKV(seed = {}) {
  const m = new Map(Object.entries(seed));
  const ops = [];
  return {
    ops,
    async get(k, type) { ops.push(`get ${k}`); const v = m.get(k); if (v == null) return null; return type === "json" ? JSON.parse(v) : v; },
    async put(k, v) { ops.push(`put ${k}`); m.set(k, String(v)); },
    async delete(k) { ops.push(`del ${k}`); m.delete(k); },
  };
}
// cal: "ok" | "404" | "bad" | "throw"
function makeFetch(calMode, dateISO, calls, products = {}) {
  return async (input, init) => {
    const url = typeof input === "string" ? input : input.url;
    calls.push(url);
    if (url.startsWith(HOLIDAYS_URL)) {
      if (calMode === "throw") throw new TypeError("network down");
      if (calMode === "404") return new Response("nf", { status: 404 });
      if (calMode === "bad") return new Response("{not json", { status: 200 });
      return new Response(REAL_CAL, { status: 200 });
    }
    // 2026-12-17 分批快照：frame 依 classify.json 組代號清單（mock 給兩檔即可）
    if (url.includes("/classify.json")) return Response.json({ map: { "2330": { t: "twse" }, "2317": { t: "twse" } } });
    if (url.includes("taiwan_stock_tick_snapshot")) {
      const ts = `${dateISO} 10:00:00`;
      return Response.json({ status: 200, data: [
        { stock_id: "001", date: ts, close: 20000, change_price: 10 },
        { stock_id: "2330", date: ts, total_amount: 1e9, close: 1000 },
      ] });
    }
    if (url.includes("api.finmindtrade.com")) return Response.json({ status: 200, data: [] });
    if (url.includes("api.github.com")) return new Response(null, { status: 204 });
    if (url.includes("api.line.me") || url.includes("hooks.example")) return new Response("ok", { status: 200 });
    for (const k of Object.keys(products)) if (url.includes(k)) return Response.json(products[k]);
    return new Response("nf", { status: 404 });
  };
}
const ENV = (kv) => ({ FLOW_KV: kv, FINMIND_TOKEN: "tok-test", SNAP_MIN_ROWS: 1, GH_DISPATCH_TOKEN: "gh-test",
  ALERT_WEBHOOK: "https://hooks.example/x", LINE_TOKEN: "lt", LINE_USER_ID: "U1", DATA_BASE });
const tpeMs = (s) => Date.parse(`${s}:00+08:00`);   // "2026-09-25T10:00"
const norm = (u) => u.replace(/([?&])(_|d)=\d+/g, "$1$2=*");
const origFetch = globalThis.fetch;
const origLog = console.log, origErr = console.error;

async function run(mod, { cron, at, cal = "ok", seed = {}, products = {} }) {
  if (mod === worker) resetHolidayMemo();
  const calls = [];
  const kv = mockKV(seed);
  const date = at.slice(0, 10);
  globalThis.fetch = makeFetch(cal, date, calls, products);
  const logs = [];
  console.log = (...a) => logs.push(a.join(" "));
  console.error = (...a) => logs.push(a.join(" "));
  const waits = [];
  try {
    await mod.scheduled({ cron, scheduledTime: tpeMs(at) }, ENV(kv), { waitUntil: (p) => waits.push(p) });
    await Promise.allSettled(waits);
  } finally {
    globalThis.fetch = origFetch; console.log = origLog; console.error = origErr;
  }
  const fetches = calls.filter((u) => !u.startsWith(HOLIDAYS_URL)).map(norm);
  return { calls, fetches, kv: kv.ops, logs, calFetches: calls.filter((u) => u.startsWith(HOLIDAYS_URL)).length };
}
const isFin = (u) => u.includes("api.finmindtrade.com");
const isDispatch = (u) => u.includes("api.github.com") && u.includes("/dispatches");
const isAlert = (u) => u.includes("hooks.example") || u.includes("api.line.me");
const puts = (r) => r.kv.filter((o) => o.startsWith("put "));
const sortJ = (a) => JSON.stringify([...a].sort());

// ---- 角色表（cron 字串與 wrangler.toml 一致；時刻為台北） ----
const ROLES = [
  { id: "frame",            cron: FRAME_CRON,              hm: "10:00", tw: true },
  { id: "frame+flowLast",   cron: FRAME_CRON,              hm: "13:30", tw: true },
  { id: "sentinel",         cron: "*/5 9-14 * * 2-6",      hm: "18:00", tw: true },
  // （原 ticksample 角色已隨台指期 tick 量測班於 2026-10-23 拆除；cron 與 run 函式都已不存在，角色表由 22 列減為 21 列）
  { id: "backup-daysummary",cron: "35 5 * * 2-6",          hm: "13:35", tw: true },
  { id: "backup-intraday",  cron: "40 6 * * 2-6",          hm: "14:40", tw: true },
  { id: "backup-aetf",      cron: "35 10 * * 2-6",         hm: "18:35", tw: true },
  { id: "backup-baseline",  cron: "5 12 * * 2-6",          hm: "20:05", tw: true },
  { id: "recheck-aetf",     cron: "0 11 * * 2-6",          hm: "19:00", tw: true },
  { id: "evening-2130",     cron: "*/5 13-15 * * 2-6",     hm: "21:30", tw: true },
  { id: "evening-2230",     cron: "*/5 13-15 * * 2-6",     hm: "22:30", tw: true },
  { id: "health-eve",       cron: "50 15 * * 2-6",         hm: "23:50", tw: "health" },
  { id: "health-morn",      cron: "30 1 * * 2-6",          hm: "09:30", tw: "health" },
  // summary-am 窗（2026-09-29 使用者裁決「晨間產品每天出、照推」）：假日只擋 am summary 協調班，
  // 晨間圖卡（08:10 渲染 dispatch／08:20 推播）與 us 晨間補跑照跑；06:47 morning 完全照跑（tw:false）
  { id: "summary-am-0650",  cron: "50,55 22 * * *",        hm: "06:50", tw: "am" },
  { id: "summary-am-0700",  cron: "*/5 23 * * *",          hm: "07:00", tw: "am" },
  { id: "summary-am-0810",  cron: "*/10 0 * * *",          hm: "08:10", tw: "am" },
  { id: "summary-am-0820",  cron: "*/10 0 * * *",          hm: "08:20", tw: "am" },
  { id: "morning-0647",     cron: "7,47 0-14,22-23 * * *", hm: "06:47", tw: false },
  { id: "backup-us",        cron: "5 21 * * *",            hm: "05:05", tw: false },
  { id: "recheck-us",       cron: "35 21 * * *",           hm: "05:35", tw: false },
  { id: "news",             cron: "7,47 0-14,22-23 * * *", hm: "10:07", tw: false },
  { id: "iching",           cron: ICHING_CRON,             hm: "22:30", tw: false },
];
// 各場景 seed：series 存在（讓 TW 班在「沒有休市守門」時確實會往下走，差異才看得出來）
const seedFor = (d) => ({ [`series:${d}`]: JSON.stringify([{ t: "09:00", amt: 1, idx: 1, chg: 0 }]) });
// us.json：讓 us 班有東西可看（stale＝會補發；這裡給 stale 讓「us 照跑」看得出 dispatch）
const PRODUCTS = {};

// ---- A. 國定假日（09-25 週五、09-28 週一）：TW 角色零副作用 ----
for (const d of ["2026-09-25", "2026-09-28"]) {
  for (const R of ROLES) {
    const r = await run(worker, { cron: R.cron, at: `${d}T${R.hm}`, seed: seedFor(d), products: PRODUCTS });
    const tag = `${d} ${R.id}`;
    if (R.tw === true) {
      chk(`${tag}：不打 FinMind`, !r.fetches.some(isFin), r.fetches.join(","));
      chk(`${tag}：不 dispatch`, !r.fetches.some(isDispatch), r.fetches.join(","));
      chk(`${tag}：不告警／不推 LINE`, !r.fetches.some(isAlert), r.fetches.join(","));
      chk(`${tag}：不碰 KV（不寫 frame／series／fi／sentinel／bkfired／jobstat）`, r.kv.length === 0, r.kv.join(","));
      chk(`${tag}：除行事曆外零對外請求`, r.fetches.length === 0, r.fetches.join(","));
      chk(`${tag}：行事曆恰讀 1 次`, r.calFetches === 1, String(r.calFetches));
    } else if (R.tw === "health") {
      const prods = r.fetches.filter((u) => u.includes("raw.githubusercontent.com"));
      const allowed = prods.every((u) => /\/us\.json|\/lastweek\.json|\/classify\.json|taiwan-stock-news\/main\/news\.json|\/morning\.json/.test(u));
      chk(`${tag}：只抓美股／低頻班／news／morning 產物`, allowed, prods.join(","));
      chk(`${tag}：不抓 summary／flows／postmkt 等台股產物`,
        !prods.some((u) => /\/summary\/|taiwan-flows|postmkt|baseline|aetf|daysummary|intraday/.test(u)), prods.join(","));
      chk(`${tag}：不打 FinMind、不 dispatch`, !r.fetches.some(isFin) && !r.fetches.some(isDispatch));
      chk(`${tag}：不讀 series`, !r.kv.some((o) => o.includes("series:")), r.kv.join(","));
      if (R.id === "health-eve")
        chk(`${tag}：eve 照檢 news（使用者裁決 2026-09-29）`, prods.some((u) => u.includes("taiwan-stock-news/main/news.json")), prods.join(","));
      if (R.id === "health-eve" && d === "2026-09-25")
        chk(`${tag}：週五假日 eve 只剩 news`, prods.length === 1, prods.join(","));
      if (R.id === "health-eve" && d === "2026-09-28")
        chk(`${tag}：週一假日 eve 仍檢查 lastweek／meta（低頻班不依台股交易日）`,
          prods.some((u) => u.includes("lastweek.json")) && prods.some((u) => u.includes("classify.json")), prods.join(","));
      if (R.id === "health-morn")
        chk(`${tag}：morn 只剩 morning＋us（summary-am 不檢）`,
          prods.length === 2 && prods.some((u) => u.includes("/us.json")) && prods.some((u) => u.includes("/morning.json")), prods.join(","));
    } else if (R.tw === "am") {
      // 只擋 am summary 協調班：不 dispatch summary.yml、不讀 sumfired、不抓 summary 產物
      chk(`${tag}：am summary 不 dispatch`, !r.fetches.some((u) => u.includes("/summary.yml/")), r.fetches.join(","));
      chk(`${tag}：不讀 series／sumfired`, !r.kv.some((o) => o.includes("series:") || o.includes("sumfired:")), r.kv.join(","));
      chk(`${tag}：不抓 summary 產物`, !r.fetches.some((u) => u.includes("/data/summary/")), r.fetches.join(","));
      // 晨間圖卡照跑（不依賴舊版的正向斷言，CI 淺 clone 也跑）
      if (R.hm === "08:10")
        chk(`${tag}：晨間圖卡渲染照 dispatch cards.yml`, r.fetches.some((u) => u.includes("/cards.yml/dispatches")), r.fetches.join(","));
      if (R.hm === "08:20")
        chk(`${tag}：晨間圖卡推播照讀 manifest`, r.fetches.some((u) => u.includes("/cards/am/manifest.json")), r.fetches.join(","));
      // us 晨間補跑照跑：週五（09-25）us.json stale → dispatch us.yml；週一（09-28）既有 dow 守門本來就不跑
      if (R.hm === "07:00")
        chk(`${tag}：us 晨間補跑照跑（週五 dispatch／週一依既有守門不跑）`,
          r.fetches.some((u) => u.includes("/us.yml/dispatches")) === (d === "2026-09-25"), r.fetches.join(","));
      if (OLD) {
        // 與改動前相比：新版是舊版的子集，差額只能是 am summary 協調班自己的東西
        const o = await run(OLD, { cron: R.cron, at: `${d}T${R.hm}`, seed: seedFor(d), products: PRODUCTS });
        const minus = (a, b) => { const m = [...b]; return a.filter((x) => { const k = m.indexOf(x); if (k < 0) return true; m.splice(k, 1); return false; }); };
        const SUM = /\/data\/summary\/|\/summary\.yml\/|sumfired:|jobstat:|\/morning\.json/;
        const extraF = minus(r.fetches, o.fetches), extraK = minus(r.kv, o.kv);
        const lostF = minus(o.fetches, r.fetches), lostK = minus(o.kv, r.kv);
        chk(`${tag}：沒有舊版沒做的事`, !extraF.length && !extraK.length, `${extraF} | ${extraK}`);
        chk(`${tag}：少做的只有 am summary 協調班`, lostF.every((u) => SUM.test(u)) && lostK.every((k) => SUM.test(k)), `${lostF} | ${lostK}`);
      }
    } else {
      // 非台股交易日類（us／news／iching）：台股休市照跑，且與改動前逐項相同
      chk(`${tag}：照跑（有 dispatch）`, r.fetches.some(isDispatch), r.fetches.join(","));
      chk(`${tag}：不讀行事曆`, r.calFetches === 0, String(r.calFetches));
      if (OLD) {
        const o = await run(OLD, { cron: R.cron, at: `${d}T${R.hm}`, seed: seedFor(d), products: PRODUCTS });
        chk(`${tag}：與改動前相同（fetch）`, sortJ(r.fetches) === sortJ(o.fetches), `${r.fetches}\n    vs ${o.fetches}`);
        chk(`${tag}：與改動前相同（KV）`, sortJ(r.kv) === sortJ(o.kv), `${r.kv}\n    vs ${o.kv}`);
      }
    }
  }
}

// ---- B. 對跑：09-29 平日（行事曆正常）／09-25 行事曆 404／壞檔／拋錯（fail-open）＝改動前逐項相同 ----
// 對跑基準 94c5773 之後**刻意新增**的步驟（不屬休市日守門的行為變化），比對前自新版結果濾掉：
// - 2026-10-19 選股二追蹤推播 pushPick2Track（runEvening 末步：抓 postmkt data/pick2/track.json＋讀 alerted:<ymd>:pick2）
const LATER_ADDED = /\/data\/pick2\/track\.json|alerted:\d{8}:pick2$/;
const dropLater = (r) => ({ ...r, fetches: r.fetches.filter((u) => !LATER_ADDED.test(u)),
  kv: r.kv.filter((k) => !LATER_ADDED.test(k)) });
const cases = [["2026-09-29", "ok"], ["2026-09-25", "404"], ["2026-09-25", "bad"], ["2026-09-25", "throw"], ["2026-09-28", "throw"]];
for (const [d, cal] of cases) {
  for (const R of ROLES) {
    const r = dropLater(await run(worker, { cron: R.cron, at: `${d}T${R.hm}`, cal, seed: seedFor(d), products: PRODUCTS }));
    const tag = `${d} cal=${cal} ${R.id}`;
    if (OLD) {
      const o = await run(OLD, { cron: R.cron, at: `${d}T${R.hm}`, cal, seed: seedFor(d), products: PRODUCTS });
      chk(`${tag}：fetch 與改動前相同`, sortJ(r.fetches) === sortJ(o.fetches), `\n    new ${r.fetches}\n    old ${o.fetches}`);
      chk(`${tag}：KV 操作與改動前相同`, sortJ(r.kv) === sortJ(o.kv), `\n    new ${r.kv}\n    old ${o.kv}`);
    }
  }
}
// 09-29 正向確認：frame 真的寫了、哨兵真的探測了
{
  const d = "2026-09-29";
  const f = await run(worker, { cron: FRAME_CRON, at: `${d}T10:00`, seed: seedFor(d) });
  chk("09-29 frame：寫 f:2026-09-29:10:00", f.kv.includes("put f:2026-09-29:10:00"), f.kv.join(","));
  chk("09-29 frame：寫 fi:2026-09-29", f.kv.includes("put fi:2026-09-29"), f.kv.join(","));
  chk("09-29 frame：寫 series:2026-09-29", f.kv.includes("put series:2026-09-29"), f.kv.join(","));
  const s = await run(worker, { cron: "*/5 9-14 * * 2-6", at: `${d}T18:00` });
  chk("09-29 sentinel：探測 FinMind", s.fetches.filter(isFin).length === 4, s.fetches.join(","));
  const f404 = await run(worker, { cron: FRAME_CRON, at: "2026-09-25T10:00", cal: "404" });
  chk("fail-open：行事曆 404 時 09-25 frame 照寫（＝改動前）", f404.kv.includes("put f:2026-09-25:10:00"), f404.kv.join(","));
  chk("fail-open：log 註明未載入", f404.logs.some((l) => l.includes("holiday-cal 未載入")), f404.logs.join("|"));
}

// ---- C. 09-26 週六：只有 dow * 的 cron 會醒；行為與改動前相同、連行事曆都不讀 ----
for (const R of ROLES.filter((x) => x.cron.trim().split(/\s+/)[4] === "*")) {
  const d = "2026-09-26";
  const r = await run(worker, { cron: R.cron, at: `${d}T${R.hm}`, seed: {}, products: PRODUCTS });
  chk(`${d} ${R.id}：週末不讀行事曆`, r.calFetches === 0, String(r.calFetches));
  if (R.tw === true || R.tw === "am+us") {
    chk(`${d} ${R.id}：週末不 dispatch 台股班`, !r.fetches.some((u) => isDispatch(u) && !u.includes("/us.yml/") && !u.includes("build-news")), r.fetches.join(","));
  }
  if (OLD) {
    const o = await run(OLD, { cron: R.cron, at: `${d}T${R.hm}`, seed: {}, products: PRODUCTS });
    chk(`${d} ${R.id}：與改動前相同`, sortJ(r.fetches) === sortJ(o.fetches) && sortJ(r.kv) === sortJ(o.kv),
      `\n    new ${r.fetches} ${r.kv}\n    old ${o.fetches} ${o.kv}`);
  }
}

// ---- D. 記憶化：同 isolate 30 分內只讀一次；失敗 5 分內不重打；並發共用 in-flight ----
{
  resetHolidayMemo();
  let n = 0;
  const f = async () => { n++; return new Response(REAL_CAL, { status: 200 }); };
  const t0 = Date.parse("2026-09-25T02:00:00Z");
  const tp = { date: "2026-09-25", dow: 5, hour: 10, minute: 0 };
  const a = await holidayToday(tp, f, t0);
  const b = await holidayToday(tp, f, t0 + 60e3);
  chk("memo：09-25 判假日", a.holiday === true && b.holiday === true);
  chk("memo：1 分鐘後不再 fetch", n === 1, String(n));
  await holidayToday(tp, f, t0 + HOLIDAY_MEMO_OK_MS + 1);
  chk("memo：過 30 分重抓", n === 2, String(n));
  resetHolidayMemo();
  let m = 0;
  const bad = async () => { m++; return new Response("x", { status: 500 }); };
  const c = await holidayToday(tp, bad, t0);
  await holidayToday(tp, bad, t0 + HOLIDAY_MEMO_FAIL_MS - 1);
  chk("memo 失敗：fail-open holiday=false 且帶 err", c.holiday === false && /HTTP 500/.test(c.err), JSON.stringify(c));
  chk("memo 失敗：5 分內不重打", m === 1, String(m));
  await holidayToday(tp, bad, t0 + HOLIDAY_MEMO_FAIL_MS + 1);
  chk("memo 失敗：過 5 分重打", m === 2, String(m));
  resetHolidayMemo();
  let k = 0;
  const slow = async () => { k++; await new Promise((r) => setTimeout(r, 20)); return new Response(REAL_CAL, { status: 200 }); };
  const [x, y] = await Promise.all([holidayCalCached(slow, t0), holidayCalCached(slow, t0)]);
  chk("in-flight：並發兩次只 fetch 一次", k === 1 && x.cal && y.cal, String(k));
  resetHolidayMemo();
  let w = 0;
  const cnt = async () => { w++; return new Response(REAL_CAL, { status: 200 }); };
  const sat = await holidayToday({ date: "2026-09-26", dow: 6, hour: 10, minute: 0 }, cnt, t0);
  chk("週末：holiday=false 且不讀行事曆", sat.holiday === false && w === 0, `${JSON.stringify(sat)} n=${w}`);
  const tue = await holidayToday({ date: "2026-09-29", dow: 2, hour: 10, minute: 0 }, cnt, t0);
  chk("09-29：holiday=false", tue.holiday === false && w === 1);
  resetHolidayMemo();
  // 年度未涵蓋 → false
  const y27 = async () => new Response(JSON.stringify({ schema: 1, years: [2027], closed: ["2026-09-25"] }), { status: 200 });
  chk("年度未涵蓋 → fail-open false", (await holidayToday(tp, y27, t0)).holiday === false);
  resetHolidayMemo();
}
// 生產路徑的連續每分鐘 frame：同一 isolate 只讀一次行事曆
{
  resetHolidayMemo();
  const calls = [];
  globalThis.fetch = makeFetch("ok", "2026-09-25", calls);
  console.log = () => {};
  try {
    for (const hm of ["10:00", "10:01", "10:02", "10:03"]) {
      const waits = [];
      await worker.scheduled({ cron: FRAME_CRON, scheduledTime: tpeMs(`2026-09-25T${hm}`) },
        ENV(mockKV()), { waitUntil: (p) => waits.push(p) });
      await Promise.allSettled(waits);
    }
  } finally { globalThis.fetch = origFetch; console.log = origLog; }
  chk("每分鐘 frame：4 分鐘只讀 1 次行事曆（isolate 記憶化）", calls.filter((u) => u.startsWith(HOLIDAYS_URL)).length === 1, String(calls.length));
  resetHolidayMemo();
}

// ---- E. runHealthCheck 直呼：省略 opts.marketClosed ＝ 舊行為（既有測試不改即證）；帶上只剩非台股項 ----
{
  chk("HEALTH_NON_TW 恰為 us／lastweek／meta／news／morning", [...HEALTH_NON_TW].sort().join(",") === "lastweek,meta,morning,news,us");
  const kv = mockKV();
  const calls = [];
  const f = makeFetch("ok", "2026-09-25", calls);
  const out = await runHealthCheck(ENV(kv), { date: "2026-09-25", dow: 5, hour: 23, minute: 50 }, "eve", f, { marketClosed: true, dry: true });
  chk("health eve 週五假日 marketClosed → 只檢 news、不讀 series",
    out.checked === 1 && out.rows && out.rows[0].name === "news" && !kv.ops.some((o) => o.includes("series:")), JSON.stringify(out) + kv.ops.join(","));
  // 週二（非低頻檢查日）且 news 不在 targets 的 slot：morn 帶 marketClosed 仍剩 morning＋us
  const kv2 = mockKV(); const calls2 = [];
  const out2 = await runHealthCheck(ENV(kv2), { date: "2026-09-25", dow: 5, hour: 9, minute: 30 }, "morn", makeFetch("ok", "2026-09-25", calls2), { marketClosed: true, dry: true });
  chk("health morn 假日 marketClosed → morning＋us", out2.checked === 2 && out2.rows.map((x) => x.name).sort().join(",") === "morning,us", JSON.stringify(out2));
}

// ---- F. 硬上限（2026-09-29 驗收退回 M1）：signal 管不到的卡死路徑也要在上限內 fail-open ----
// 兩種卡法：①標頭回了、r.json() 永不 resolve（signal 管不到 body）②fetch 本身永不回（不理 signal）。
{
  const HUNG = Symbol("HUNG");
  const within = (p, ms) => Promise.race([p, new Promise((r) => setTimeout(() => r(HUNG), ms))]);
  const tp = { date: "2026-09-25", dow: 5, hour: 10, minute: 0 };
  const t0 = Date.parse("2026-09-25T02:00:00Z");
  chk("硬上限常數＝6 秒（> fetch signal 5 秒）", HOLIDAY_HARD_TIMEOUT_MS === 6000, String(HOLIDAY_HARD_TIMEOUT_MS));
  for (const [nm, mk] of [
    ["body 永不回", () => { let n = 0; const f = async () => { n++; return { ok: true, status: 200, json: () => new Promise(() => {}) }; }; return [f, () => n]; }],
    ["fetch 永不回", () => { let n = 0; const f = () => { n++; return new Promise(() => {}); }; return [f, () => n]; }],
  ]) {
    resetHolidayMemo();
    const [f, cnt] = mk();
    const a = await within(holidayToday(tp, f, t0, 30), 1000);
    chk(`${nm}：在硬上限內結束（不 HUNG）`, a !== HUNG, "HUNG");
    chk(`${nm}：fail-open holiday=false、err=timeout`, a !== HUNG && a.holiday === false && a.err === "timeout", JSON.stringify(a));
    // 並發共用 inflight 的呼叫也要一起結束
    resetHolidayMemo();
    const [f2] = mk();
    const both = await within(Promise.all([holidayToday(tp, f2, t0, 30), holidayToday(tp, f2, t0, 30)]), 1000);
    chk(`${nm}：並發兩次都在上限內結束`, both !== HUNG, "HUNG");
    // 之後再呼叫：失敗記憶生效，5 分內不再打、也不再卡
    const b = await within(holidayToday(tp, f, t0 + 60e3, 30), 200);
    chk(`${nm}：後續呼叫走失敗記憶、立即回（不再卡）`, b !== HUNG && b.holiday === false && b.err === "timeout", String(b === HUNG ? "HUNG" : JSON.stringify(b)));
    chk(`${nm}：後續呼叫不再 fetch`, cnt() === 1, String(cnt()));
    // 過 5 分：重試（這次行事曆正常 → 判假日），證明 inflight 已清空、沒被卡住的 promise 佔住
    let ok = 0;
    const good = async () => { ok++; return new Response(REAL_CAL, { status: 200 }); };
    const c = await within(holidayToday(tp, good, t0 + HOLIDAY_MEMO_FAIL_MS + 1, 30), 1000);
    chk(`${nm}：過 5 分重試成功（inflight 已清空）`, c !== HUNG && c.holiday === true && ok === 1, JSON.stringify(c));
  }
  resetHolidayMemo();
  // 生產預設（hardMs 省略＝6 秒）：scheduled frame 在 fetch 永不回時仍於上限內照寫 frame（fail-open）
  const calls = [];
  const kv = mockKV();
  const fin = makeFetch("ok", "2026-09-25", []);
  globalThis.fetch = (input, init) => {
    const url = typeof input === "string" ? input : input.url;
    calls.push(url);
    if (url.startsWith(HOLIDAYS_URL)) return new Promise(() => {});
    return fin(input, init);
  };
  const logs = [];
  console.log = (...a) => logs.push(a.join(" "));
  const t1 = Date.now();
  let res;
  try {
    const waits = [];
    res = await within((async () => {
      await worker.scheduled({ cron: FRAME_CRON, scheduledTime: tpeMs("2026-09-25T10:00") }, ENV(kv), { waitUntil: (p) => waits.push(p) });
      await Promise.allSettled(waits);
      return "done";
    })(), HOLIDAY_HARD_TIMEOUT_MS + 3000);
  } finally { globalThis.fetch = origFetch; console.log = origLog; }
  const el = Date.now() - t1;
  chk("scheduled frame（行事曆 fetch 永不回）：硬上限內結束", res === "done", `HUNG ${el}ms`);
  chk("scheduled frame（行事曆 fetch 永不回）：fail-open 照寫 frame", kv.ops.includes("put f:2026-09-25:10:00"), kv.ops.join(","));
  chk("scheduled frame（行事曆 fetch 永不回）：log 註明 timeout", logs.some((l) => l.includes("holiday-cal 未載入") && l.includes("timeout")), logs.join("|"));
  resetHolidayMemo();
}

// ---- G. fail-open 正向斷言（不依賴舊版對跑；CI 淺 clone 取不到 94c5773 時 B 段整段略過，靠這段守住）----
{
  const d = "2026-09-25";   // 真實行事曆裡的假日；404 → 必須照平日跑
  const s = await run(worker, { cron: "*/5 9-14 * * 2-6", at: `${d}T18:00`, cal: "404" });
  chk("fail-open 404：哨兵照探測 FinMind 四訊號", s.fetches.filter(isFin).length === 4, s.fetches.join(","));
  const f = await run(worker, { cron: FRAME_CRON, at: `${d}T10:00`, cal: "404", seed: seedFor(d) });
  chk("fail-open 404：frame 照寫 f／fi／series", ["f:2026-09-25:10:00", "fi:2026-09-25", "series:2026-09-25"].every((k) => f.kv.includes(`put ${k}`)), f.kv.join(","));
  // 「行事曆拋錯」那一型原本由 tick 量測班代表（2026-10-23 隨該班拆除）；改由 frame 守住同一型，斷言強度不變
  const ft = await run(worker, { cron: FRAME_CRON, at: `${d}T10:05`, cal: "throw", seed: seedFor(d) });
  chk("fail-open 拋錯：frame 照抓 FinMind 快照", ft.fetches.some(isFin), ft.fetches.join(","));
  chk("fail-open 拋錯：frame 照寫 f:", ft.kv.includes("put f:2026-09-25:10:05"), ft.kv.join(","));
  const he = await run(worker, { cron: "50 15 * * 2-6", at: `${d}T23:50`, cal: "bad", seed: seedFor(d) });
  const heP = he.fetches.filter((u) => u.includes("raw.githubusercontent.com"));
  chk("fail-open 壞檔：eve 健檢照舊檢查台股項（flows／postmkt／baseline）",
    ["taiwan-flows", "postmkt.json", "baseline.json"].every((x) => heP.some((u) => u.includes(x))), heP.join(","));
  chk("fail-open 壞檔：eve 健檢照舊讀 series", he.kv.some((o) => o.includes(`series:${d}`)), he.kv.join(","));
  const am = await run(worker, { cron: "50,55 22 * * *", at: `${d}T06:50`, cal: "404" });
  // 2026-12-11 起 am summary 協調班停用（SUMMARY_DISABLED）：06:50 窗在行事曆 404 時照常喚醒，但 summary 一律 disabled，
  // 原「照讀 sumfired」斷言已無對象；改守「停用後零 sumfired／零 summary.yml dispatch」。
  chk("am 窗（summary 停用）：不讀 sumfired、不 dispatch summary.yml",
    !am.kv.some((o) => o.includes("sumfired:")) && !am.fetches.some((u) => u.includes("/summary.yml/")), `${am.kv.join(",")} | ${am.fetches.join(",")}`);
}

console.log(`holidays2: ${pass} passed, ${fail} failed${OLD ? "" : "（對跑略過）"}`);
if (fail) process.exit(1);
