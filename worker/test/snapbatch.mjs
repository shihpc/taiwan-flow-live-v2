// 即時快照分批（2026-12-17，FinMind 2027-02-01 起每次最多 50 檔、必帶 data_id）離線單元測試。
// 執行：cd worker && node test/snapbatch.mjs
import { readFile } from "node:fs/promises";
import {
  SNAP_BATCH, SNAP_CONCURRENCY, SNAP_INDEX_CODES, SNAP_MIN_ROWS, SNAP_KV_KEY,
  SNAP_MAX_AGE_TRADING_MS, SNAP_MAX_AGE_OFF_MS,
  snapUniverse, snapChunks, snapUrl, finSnapshotBatched, snapPack, snapUnpack, snapMaxAge,
  getSnapshot, _resetSnapshot, storeFrame,
} from "../src/index.js";

let pass = 0, fail = 0;
function chk(name, ok, detail) {
  if (ok) { pass++; } else { fail++; console.log(`  x ${name}  ${detail || ""}`); }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const codesOf = (u) => new URL(u).searchParams.getAll("data_id");
const row = (c, extra = {}) => ({ stock_id: c, date: "2026-12-17 10:00:00", close: 100, change_rate: 1,
  change_price: 1, total_amount: 1e6, total_volume: 10, buy_volume: 5, sell_volume: 5, ...extra });
// 依請求的 data_id 回對應列（模擬 FinMind 分批回應）；hook 可改寫個別請求的回應
function fakeFin({ hook, delay = 0 } = {}) {
  const st = { calls: [], inits: [], open: 0, maxOpen: 0 };
  st.fetchFn = async (u, init) => {
    st.calls.push(u); st.inits.push(init);
    st.open += 1; st.maxOpen = Math.max(st.maxOpen, st.open);
    try {
      if (delay) await sleep(delay);
      const codes = codesOf(u);
      const h = hook && hook(codes, st.calls.length);
      if (h) return h;
      return new Response(JSON.stringify({ status: 200, data: codes.map((c) => row(c)) }));
    } finally { st.open -= 1; }
  };
  return st;
}
function mockKV(init) {
  const store = new Map(Object.entries(init || {}));
  const ops = [];
  return { store, ops,
    async get(k, type) { ops.push(`get ${k}`); const v = store.get(k); if (v === undefined) return null; return type === "json" ? JSON.parse(v) : v; },
    async put(k, v, o) { ops.push(`put ${k}`); store.set(k, v); },
  };
}

// ---- 1. 代號清單與切批 ----
{
  chk("指數代號 42 個、含 001 與 101", SNAP_INDEX_CODES.length === 42 && SNAP_INDEX_CODES.includes("001")
    && SNAP_INDEX_CODES.includes("101"), String(SNAP_INDEX_CODES.length));
  const u = snapUniverse({ "2330": {}, "1101": {}, "001": {}, "2330 ": {} });
  chk("snapUniverse：指數在前、其餘排序、與指數不重複", u[0] === "001" && u.length === 42 + 3
    && u.indexOf("1101") === 42 && u.filter((c) => c === "001").length === 1, u.slice(40).join(","));
  chk("snapUniverse(null) → 只有指數", snapUniverse(null).length === 42);
  const big = Array.from({ length: 123 }, (_, i) => String(1000 + i));
  const ch = snapChunks(big);
  chk("snapChunks：每批 ≤50、合起來不漏不重", SNAP_BATCH === 50 && ch.length === 3 && ch.every((c) => c.length <= 50)
    && ch.flat().join() === big.join(), ch.map((c) => c.length).join(","));
  const url = snapUrl(["2330", "2317", "001"]);
  chk("snapUrl：data_id 重複帶參數（非逗號分隔）", JSON.stringify(codesOf(url)) === '["2330","2317","001"]'
    && !url.includes("%2C") && !url.includes(","), url);
  chk("snapUrl：網址不含 token", !/token/i.test(url), url);
  // 用 repo 真實 classify.json 估批數與額度
  const cl = JSON.parse(await readFile(new URL("../../data/classify.json", import.meta.url), "utf-8"));
  const real = snapUniverse(cl.map);
  const n = snapChunks(real).length;
  chk("真實 classify：批數 60–70（每分鐘 frame 額度估計）", n >= 60 && n <= 70, `codes=${real.length} 批數=${n}`);
  console.log(`  i 真實代號 ${real.length} 檔 → ${n} 批（盤中 frame 每小時約 ${n * 60} 次額度）`);
}

// ---- 2. finSnapshotBatched：主路徑 ----
{
  const codes = Array.from({ length: 230 }, (_, i) => String(2000 + i));
  const f = fakeFin({ delay: 5 });
  const rows = await finSnapshotBatched("tok", codes, { fetchFn: f.fetchFn, minRows: 1 });
  chk("每批一次請求（230 檔 → 5 批）", f.calls.length === 5, String(f.calls.length));
  chk("每批 ≤50 檔", f.calls.every((u) => codesOf(u).length <= 50));
  chk("所有代號都被請求到", f.calls.flatMap(codesOf).sort().join() === [...codes].sort().join());
  chk("token 走 Authorization 標頭、不進網址",
    f.inits.every((i) => i.headers.Authorization === "Bearer tok") && f.calls.every((u) => !u.includes("tok")));
  chk("每批都帶 signal", f.inits.every((i) => i.signal && typeof i.signal.aborted === "boolean"));
  chk("回傳列數＝代號數", rows.length === 230, String(rows.length));
  chk("併發不超過 SNAP_CONCURRENCY", f.maxOpen <= SNAP_CONCURRENCY && f.maxOpen > 1, String(f.maxOpen));
}
// 重複列只留一筆
{
  const f = fakeFin({ hook: (c) => new Response(JSON.stringify({ status: 200, data: [row("2330"), row("2330", { close: 1 })] })) });
  const rows = await finSnapshotBatched("tok", ["2330", "2317"], { fetchFn: f.fetchFn, minRows: 1 });
  chk("同代號重複列只留第一筆", rows.length === 1 && rows[0].close === 100, JSON.stringify(rows));
}
// 單批失敗一次 → 重試成功
{
  let n502 = 0;
  const f = fakeFin({ hook: (c) => (c.includes("2060") && n502++ === 0 ? new Response("x", { status: 502 }) : null) });
  const codes = Array.from({ length: 120 }, (_, i) => String(2000 + i));
  const rows = await finSnapshotBatched("tok", codes, { fetchFn: f.fetchFn, minRows: 1 });
  chk("單批 502 一次 → 該批重試成功、整體完整", rows.length === 120 && f.calls.length === 4, `${rows.length}/${f.calls.length}`);
}
// 單批連敗 → 整次 throw（全有或全無）
{
  const f = fakeFin({ hook: (c) => (c.includes("2060") ? new Response("x", { status: 503 }) : null) });
  const codes = Array.from({ length: 120 }, (_, i) => String(2000 + i));
  let err = null;
  try { await finSnapshotBatched("tok", codes, { fetchFn: f.fetchFn, minRows: 1 }); } catch (e) { err = e.message; }
  chk("單批連敗 → throw，不回殘缺快照", err === "snapshot HTTP 503", String(err));
  chk("錯誤訊息不含網址與 token", err && !/http|tok/i.test(err.replace("HTTP", "")), String(err));
}
// status ≠ 200 → throw
{
  const f = fakeFin({ hook: () => new Response(JSON.stringify({ status: 402, msg: "Requests reach the upper limit" })) });
  let err = null;
  try { await finSnapshotBatched("tok", ["2330"], { fetchFn: f.fetchFn, minRows: 1 }); } catch (e) { err = e.message; }
  chk("status 402（額度用完）→ throw", /^snapshot: /.test(String(err)), String(err));
}
// 列數過少 → throw（例如格式被改、每批靜默回空）
{
  const f = fakeFin({ hook: () => new Response(JSON.stringify({ status: 200, data: [] })) });
  let err = null;
  try { await finSnapshotBatched("tok", ["2330", "2317"], { fetchFn: f.fetchFn }); } catch (e) { err = e.message; }
  chk("每批都回空 → throw（預設下限 SNAP_MIN_ROWS）", SNAP_MIN_ROWS === 1000 && /列數過少/.test(String(err)), String(err));
}
// 整次截止 → throw
{
  let t = 0;
  const now = () => t;
  const f = fakeFin({ hook: () => { t += 10000; return null; } });
  const codes = Array.from({ length: 300 }, (_, i) => String(2000 + i));
  let err = null;
  try { await finSnapshotBatched("tok", codes, { fetchFn: f.fetchFn, now, minRows: 1, concurrency: 1, deadlineMs: 25000 }); }
  catch (e) { err = e.message; }
  chk("超過整次截止 → throw、不再發新批", err === "snapshot 分批逾時" && f.calls.length === 3, `${err} / ${f.calls.length}`);
}

// ---- 3. KV 精簡格式 ----
{
  const rows = [row("2330"), row("001", { buy_volume: undefined, sell_volume: undefined })];
  const rec = JSON.parse(JSON.stringify(snapPack(rows, 123)));
  const back = snapUnpack(rec);
  chk("snapPack → snapUnpack 欄位逐值相同（缺值成 null）", back.length === 2 && back[0].total_amount === 1e6
    && back[0].date === "2026-12-17 10:00:00" && back[1].stock_id === "001" && back[1].buy_volume === null,
    JSON.stringify(back));
  chk("snapUnpack 壞資料 → null", snapUnpack(null) === null && snapUnpack({ v: 2 }) === null
    && snapUnpack({ v: 1, gen: 1, cols: [], rows: "x" }) === null);
}

// ---- 4. 沿用門檻 ----
{
  chk("盤中（週三 10:00）→ 150 秒", snapMaxAge({ dow: 3, hour: 10, minute: 0 }) === SNAP_MAX_AGE_TRADING_MS
    && SNAP_MAX_AGE_TRADING_MS === 150000);
  chk("13:35 仍算盤中、13:36 起算盤外", snapMaxAge({ dow: 3, hour: 13, minute: 35 }) === SNAP_MAX_AGE_TRADING_MS
    && snapMaxAge({ dow: 3, hour: 13, minute: 36 }) === SNAP_MAX_AGE_OFF_MS);
  chk("08:59、週六 → 600 秒", snapMaxAge({ dow: 3, hour: 8, minute: 59 }) === SNAP_MAX_AGE_OFF_MS
    && snapMaxAge({ dow: 6, hour: 10, minute: 0 }) === SNAP_MAX_AGE_OFF_MS && SNAP_MAX_AGE_OFF_MS === 600000);
}

// ---- 5. getSnapshot：KV 共用、自抓、去重、備援 ----
const T0 = Date.parse("2026-12-17T10:00:00+08:00");   // 週四盤中
const CLMAP = { "2330": {}, "2317": {} };
function envWith(kv, finStub, clOk = true) {
  globalThis.fetch = async (u, init) => {
    const s = String(u);
    if (s.includes("/classify.json")) return clOk ? new Response(JSON.stringify({ map: CLMAP })) : new Response("nf", { status: 404 });
    return finStub.fetchFn(s, init);
  };
  return { FINMIND_TOKEN: "tok", DATA_BASE: "https://example.invalid/data", FLOW_KV: kv, SNAP_MIN_ROWS: 1 };
}
const origFetch = globalThis.fetch;
const origLog = console.log;
{
  _resetSnapshot();
  const kv = mockKV({ [SNAP_KV_KEY]: JSON.stringify(snapPack([row("2330")], T0 - 60000)) });
  const f = fakeFin();
  const env = envWith(kv, f);
  const s = await getSnapshot(env, { now: () => T0 });
  chk("盤中 KV 60 秒前的快照 → 沿用、零 FinMind 請求", s.src === "kv" && f.calls.length === 0 && s.rows[0].stock_id === "2330",
    `${s.src}/${f.calls.length}`);
  const s2 = await getSnapshot(env, { now: () => T0 + 100000 });   // 160 秒 > 150
  chk("KV 超過 150 秒 → 自己分批抓並寫回 KV", s2.src === "fresh" && f.calls.length === 1
    && kv.ops.includes(`put ${SNAP_KV_KEY}`), `${s2.src}/${f.calls.length}/${kv.ops.join(",")}`);
  chk("自抓代號＝指數 42 檔＋classify 2 檔（一批）", codesOf(f.calls[0]).length === 44, String(codesOf(f.calls[0]).length));
  const rec = JSON.parse(kv.store.get(SNAP_KV_KEY));
  chk("寫回的 gen＝抓完的時間", rec.gen === T0 + 100000 && rec.rows.length === 44, `${rec.gen}/${rec.rows.length}`);
}
{
  _resetSnapshot();
  const kv = mockKV({ [SNAP_KV_KEY]: JSON.stringify(snapPack([row("2330")], T0 - 1000)) });
  const f = fakeFin();
  const env = envWith(kv, f);
  const s = await getSnapshot(env, { fresh: true, now: () => T0 });
  chk("fresh:true（frame）→ KV 再新也照抓", s.src === "fresh" && f.calls.length === 1);
}
{
  _resetSnapshot();
  const kv = mockKV();
  const f = fakeFin();
  const env = envWith(kv, f);
  const s = await getSnapshot(env, { write: false, now: () => T0 });
  chk("write:false（/livediag）→ 抓了也不寫 KV", s.src === "fresh" && !kv.ops.some((o) => o.startsWith("put")), kv.ops.join(","));
}
{
  _resetSnapshot();
  const kv = mockKV();
  const f = fakeFin({ delay: 20 });
  const env = envWith(kv, f);
  const [a, b, c] = await Promise.all([getSnapshot(env, { now: () => T0 }), getSnapshot(env, { now: () => T0 }),
    getSnapshot(env, { fresh: true, now: () => T0 })]);
  chk("同 isolate 並發三個請求 → 只抓一輪（共用同一份）", f.calls.length === 1 && a === b && b === c, String(f.calls.length));
}
{
  _resetSnapshot();
  const prev = snapPack([row("2330"), row("9999")], T0 - 3600000);
  const kv = mockKV({ [SNAP_KV_KEY]: JSON.stringify(prev) });
  const f = fakeFin();
  console.log = () => {};
  const env = envWith(kv, f, false);
  const s = await getSnapshot(env, { now: () => T0 });
  console.log = origLog;
  const req = codesOf(f.calls[0]);
  chk("classify 讀不到 → 改用 KV 上一份快照的代號", s.src === "fresh" && req.includes("9999") && req.includes("001"), req.join(","));
}
{
  _resetSnapshot();
  const kv = mockKV();
  const f = fakeFin();
  console.log = () => {};
  const env = envWith(kv, f, false);
  let err = null;
  try { await getSnapshot(env, { now: () => T0 }); } catch (e) { err = e.message; }
  console.log = origLog;
  chk("classify 與 KV 備援皆無 → throw、零 FinMind 請求", /代號清單取不到/.test(String(err)) && f.calls.length === 0, String(err));
}
{
  _resetSnapshot();
  const kv = mockKV();
  kv.put = async () => { throw new Error("KV quota"); };
  const f = fakeFin();
  console.log = () => {};
  const env = envWith(kv, f);
  const s = await getSnapshot(env, { now: () => T0 });
  console.log = origLog;
  chk("KV 寫入失敗不影響本次結果", s.src === "fresh" && s.rows.length === 44);
}
{
  _resetSnapshot();
  globalThis.fetch = origFetch;
  let err = null;
  try { await getSnapshot({ FLOW_KV: mockKV() }, { now: () => T0 }); } catch (e) { err = e.message; }
  chk("缺 FINMIND_TOKEN → throw", /缺少 FINMIND_TOKEN/.test(String(err)), String(err));
}
{
  _resetSnapshot();
  const kv = mockKV();
  const f = fakeFin({ delay: 20 });
  const env = envWith(kv, f);
  // /livediag（write:false）先開抓、frame（fresh、要寫）中途加入 → 照寫 KV
  const [a, b] = await Promise.all([getSnapshot(env, { write: false, now: () => T0 }),
    (async () => { await sleep(5); return getSnapshot(env, { fresh: true, now: () => T0 }); })()]);
  chk("write:false 先開抓、要寫的呼叫者中途加入 → 照寫 KV", f.calls.length === 1 && a === b
    && kv.ops.includes(`put ${SNAP_KV_KEY}`), kv.ops.join(","));
  // 下一輪只有 write:false → 不寫（旗標已重設）
  const kv2 = mockKV();
  const env2 = envWith(kv2, fakeFin());
  await getSnapshot(env2, { write: false, now: () => T0 });
  chk("上一輪的寫入旗標不會殘留到下一輪", !kv2.ops.some((o) => o.startsWith("put")), kv2.ops.join(","));
}
{
  _resetSnapshot();
  const kv = mockKV();
  let n = 0;
  const bad = fakeFin({ hook: () => { n++; return n <= 2 ? new Response("x", { status: 500 }) : null; } });
  console.log = () => {};
  const env = envWith(kv, bad);
  let err = null;
  try { await getSnapshot(env, { now: () => T0 }); } catch (e) { err = e.message; }
  const s = await getSnapshot(env, { now: () => T0 });
  console.log = origLog;
  chk("一輪失敗後 inflight 清掉，下一個請求重新抓且成功", /HTTP 500/.test(String(err)) && s.src === "fresh"
    && s.rows.length === 44, `${err}/${s.src}`);
}
globalThis.fetch = origFetch;

// ---- 5b. 列順序：三位數指數列一律在前（storeFrame 的 _ts 取第一個非 001/101 列）----
{
  // 第一批回應刻意把個股排在指數前面
  const f = fakeFin({ hook: (codes) => {
    const rows = codes.map((c) => row(c));
    rows.reverse();
    return new Response(JSON.stringify({ status: 200, data: rows }));
  } });
  const codes = snapUniverse({ "2330": {}, "1101": {}, "00878": {} });
  const rows = await finSnapshotBatched("tok", codes, { fetchFn: f.fetchFn, minRows: 1 });
  const firstNonIdx = rows.findIndex((r) => !/^\d{3}$/.test(r.stock_id));
  chk("指數列全在個股之前", firstNonIdx === 42 && rows.slice(0, 42).every((r) => /^\d{3}$/.test(r.stock_id)),
    rows.slice(40, 45).map((r) => r.stock_id).join(","));
  const firstForTs = rows.find((r) => r.stock_id !== "001" && r.stock_id !== "101");
  chk("storeFrame 取 _ts 的那一列是指數列", /^\d{3}$/.test(firstForTs.stock_id), firstForTs.stock_id);
}
{
  // 非 2xx 時先 cancel body
  let canceled = 0;
  const f = fakeFin({ hook: () => new Response(new ReadableStream({ start() {}, cancel() { canceled++; } }), { status: 402 }) });
  let err = null;
  try { await finSnapshotBatched("tok", ["2330"], { fetchFn: f.fetchFn, minRows: 1 }); } catch (e) { err = e.message; }
  chk("非 2xx 回應會先釋放 body 再 throw", /HTTP 402/.test(String(err)) && canceled >= 1, `${err}/${canceled}`);
}

// ---- 6. storeFrame：盤後在抓之前就跳過（省額度）----
{
  let called = 0;
  const kv = mockKV();
  const o = await storeFrame({ FLOW_KV: kv }, Date.parse("2026-12-17T13:40:00+08:00"),
    { snapFn: async () => { called++; return [row("2330")]; } });
  chk("13:40 → skipped 且沒抓快照", o.skipped === true && called === 0 && kv.ops.length === 0, `${JSON.stringify(o)} / ${called}`);
}

// ---- 7. 原始碼守門：不再有不帶 data_id 的全市場快照呼叫 ----
{
  const src = await readFile(new URL("../src/index.js", import.meta.url), "utf-8");
  chk("worker 原始碼不再出現 FIN_SNAP?token= 形式", !/FIN_SNAP\}\?token=/.test(src));
  const uses = [...src.matchAll(/FIN_SNAP\b/g)].length;
  chk("FIN_SNAP 只在定義與 snapUrl 兩處出現", uses === 2, String(uses));
}

console.log(`snapbatch: ${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
