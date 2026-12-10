// 第九期：離線提醒——事件判定/去重/通道 離線單元測試（無需 token，mock KV/fetch）
// 執行：cd worker && node test/alerts.mjs
import { detectIdxEvent, detectSubEvents, dedupAlerts, webhookRequest, sendAlert, runAlerts,
  lineRequest, handleLineWebhook, parseLevels, prevTradingDayISO, levelsFresh, detectLevelEvents, LEVELS_URL, parseHolidayCal, _resetLevelsMemo, alertLines, lvMinKinds } from "../src/index.js";

let pass = 0, fail = 0;
function chk(name, ok, detail) {
  if (ok) { pass++; } else { fail++; console.log(`  x ${name}  ${detail || ""}`); }
}

// ---- 事件①：加權指數 5 分變動 ----
{
  const cfg = { idx5: 40, subpp: 3 };
  const mk = (pts) => pts.map(([t, idx]) => ({ t, amt: 1, idx, chg: null }));
  // 情境 A：5 分漲 45 點 ≥ 40 → 觸發 up
  let ev = detectIdxEvent(mk([["09:25", 23000], ["09:30", 23000.0], ["09:35", 23045.0]]), "09:35", cfg);
  chk("idx5 漲45點觸發", ev.length === 1 && ev[0].id === "idx5-up", JSON.stringify(ev));
  chk("idx5 訊息含起訖", ev.length === 1 && ev[0].msg.includes("09:30") && ev[0].msg.includes("09:35"), ev[0] && ev[0].msg);
  // 情境 B：5 分跌 42 點 → 觸發 dn
  ev = detectIdxEvent(mk([["09:30", 23000], ["09:35", 22958.0]]), "09:35", cfg);
  chk("idx5 跌42點觸發 dn", ev.length === 1 && ev[0].id === "idx5-dn", JSON.stringify(ev));
  // 未達門檻不觸發
  ev = detectIdxEvent(mk([["09:30", 23000], ["09:35", 23035.0]]), "09:35", cfg);
  chk("idx5 35點未達門檻不觸發", ev.length === 0, JSON.stringify(ev));
  // 門檻 KV 可調：門檻改 30 → 35 點觸發
  ev = detectIdxEvent(mk([["09:30", 23000], ["09:35", 23035.0]]), "09:35", { idx5: 30 });
  chk("idx5 門檻可調(30→觸發)", ev.length === 1, JSON.stringify(ev));
  // 斷檔防護：參考點超過 8 分鐘前 → 不判
  ev = detectIdxEvent(mk([["09:20", 23000], ["09:35", 23100.0]]), "09:35", cfg);
  chk("idx5 參考點過舊(>8分)不判", ev.length === 0, JSON.stringify(ev));
  // 最新點非本分鐘（本分鐘 frame 沒存進 series）→ 不判
  ev = detectIdxEvent(mk([["09:30", 23000], ["09:34", 23100.0]]), "09:35", cfg);
  chk("idx5 最新點非本分鐘不判", ev.length === 0, JSON.stringify(ev));
  chk("idx5 空 series 不炸", detectIdxEvent([], "09:35", cfg).length === 0);
}

// ---- 事件②：連湧次產業近30分佔比 − 全日佔比 ≥ 3pp ----
{
  const cfg = { idx5: 40, subpp: 3 };
  const cl = {
    A1: { p: [["油品鏈", "加油站"]] }, A2: { p: [["油品鏈", "加油站"]] },
    B1: { p: [["其他鏈", "其他業"]] },
  };
  // 情境 A：加油站全日佔 10%（100/1000）、近30分佔 25%（Δ50/Δ200）→ +15pp ≥ 3pp 觸發
  const old1 = { A1: [30, 10], A2: [20, 20], B1: [750, 30], _ts: "2026-07-20 09:05:00" };
  const cur1 = { A1: [60, 11], A2: [40, 21], B1: [900, 29], _ts: "2026-07-20 09:35:00" };
  let ev = detectSubEvents(cur1, old1, cl, ["加油站"], cfg);
  chk("sub 佔比躍升觸發", ev.length === 1 && ev[0].id === "sub-加油站", JSON.stringify(ev));
  chk("sub 訊息含佔比數字", ev.length === 1 && ev[0].msg.includes("25%") && ev[0].msg.includes("10%"), ev[0] && ev[0].msg);
  // 情境 B：同數據但該次產業不在連湧清單 → 不觸發
  ev = detectSubEvents(cur1, old1, cl, ["其他業"], cfg);
  chk("sub 不在連湧清單不觸發", ev.length === 0, JSON.stringify(ev));
  // 佔比未躍升（近30分佔比≈全日佔比）不觸發
  const cur2 = { A1: [33, 11], A2: [22, 21], B1: [935, 29], _ts: "2026-07-20 09:35:00" };
  ev = detectSubEvents(cur2, old1, cl, ["加油站"], cfg);
  chk("sub 佔比未躍升不觸發", ev.length === 0, JSON.stringify(ev));
  // stale 防護：上游時戳停滯（cur._ts === old._ts）→ 不判
  ev = detectSubEvents({ ...cur1, _ts: old1._ts }, old1, cl, ["加油站"], cfg);
  chk("sub 時戳停滯不判", ev.length === 0, JSON.stringify(ev));
  chk("sub 空清單不判", detectSubEvents(cur1, old1, cl, [], cfg).length === 0);
  chk("sub 缺 frame 不炸", detectSubEvents(null, old1, cl, ["加油站"], cfg).length === 0);
}

// ---- 30 分去重 ----
{
  const now = Date.now();
  const events = [{ id: "idx5-up", msg: "m" }, { id: "sub-加油站", msg: "m2" }];
  // 20 分鐘前發過 idx5-up → 濾掉；sub 沒發過 → 保留
  let log = [{ ts: now - 20 * 60e3, id: "idx5-up" }];
  let fresh = dedupAlerts(events, log, now);
  chk("30分內同事件濾掉", fresh.length === 1 && fresh[0].id === "sub-加油站", JSON.stringify(fresh));
  // 35 分鐘前發過 → 可再發
  log = [{ ts: now - 35 * 60e3, id: "idx5-up" }];
  fresh = dedupAlerts(events, log, now);
  chk("超過30分可再發", fresh.length === 2, JSON.stringify(fresh.map((e) => e.id)));
  // 同 id 多筆取最近一筆判定
  log = [{ ts: now - 90 * 60e3, id: "idx5-up" }, { ts: now - 5 * 60e3, id: "idx5-up" }];
  fresh = dedupAlerts(events, log, now);
  chk("同id多筆取最近判定", fresh.length === 1, JSON.stringify(fresh.map((e) => e.id)));
  chk("空log全放行", dedupAlerts(events, [], now).length === 2);
}

// ---- 通道：webhook 請求格式（Discord/Telegram）----
{
  const d = webhookRequest("https://discord.com/api/webhooks/123/abc", "hi");
  chk("Discord 格式 {content}", JSON.parse(d.init.body).content === "hi", d.init.body);
  const t = webhookRequest("https://api.telegram.org/botTOKEN/sendMessage?chat_id=99", "hi");
  const tb = JSON.parse(t.init.body);
  chk("Telegram 格式 {chat_id,text}", tb.chat_id === "99" && tb.text === "hi", t.init.body);
  chk("POST + JSON header", d.init.method === "POST" && d.init.headers["Content-Type"] === "application/json");
}

// ---- 無 secret 靜默：不打任何外部請求、回明確 reason ----
{
  let called = 0;
  const fetchFn = async () => { called++; return { ok: true }; };
  const r = await sendAlert({}, "msg", fetchFn);
  chk("無 secret 不外送", r.sent === false && called === 0, JSON.stringify(r));
  chk("無 secret 回設定指引", (r.reason || "").includes("ALERT_WEBHOOK"), r.reason);
  const r2 = await sendAlert({ ALERT_WEBHOOK: "https://discord.com/api/webhooks/1/a" }, "msg", fetchFn);
  chk("有 secret 走 webhook", r2.sent === true && called === 1, JSON.stringify(r2));
}

// ---- LINE 通道：兩 secret 齊全才發、payload 格式、與 webhook 並存雙發、單通道失敗不擋 ----
{
  const calls = [];
  const fetchFn = async (url, init) => { calls.push({ url, init }); return { ok: true }; };
  let r = await sendAlert({ LINE_TOKEN: "tok" }, "hi", fetchFn);
  chk("LINE 只有 token 不發（靜默）", r.sent === false && calls.length === 0, JSON.stringify(r));
  r = await sendAlert({ LINE_USER_ID: "U123" }, "hi", fetchFn);
  chk("LINE 只有 userId 不發（靜默）", r.sent === false && calls.length === 0, JSON.stringify(r));
  r = await sendAlert({ LINE_TOKEN: "tok", LINE_USER_ID: "U123" }, "hi", fetchFn);
  chk("LINE 兩 secret 齊全發送", r.sent === true && calls.length === 1 && r.channels.join() === "line", JSON.stringify(r));
  const b = JSON.parse(calls[0].init.body);
  chk("LINE push URL/payload", calls[0].url === "https://api.line.me/v2/bot/message/push"
    && b.to === "U123" && b.messages.length === 1 && b.messages[0].type === "text" && b.messages[0].text === "hi",
    calls[0].url + " " + calls[0].init.body);
  chk("LINE Bearer 認證", calls[0].init.headers.Authorization === "Bearer tok", JSON.stringify(calls[0].init.headers));
  calls.length = 0;
  r = await sendAlert({ ALERT_WEBHOOK: "https://discord.com/api/webhooks/1/a",
    LINE_TOKEN: "tok", LINE_USER_ID: "U123" }, "hi", fetchFn);
  chk("webhook+LINE 並存雙發", r.sent === true && calls.length === 2
    && r.channels.join() === "webhook,line", JSON.stringify(r));
  // 單通道失敗（webhook 500）不擋 LINE，errors 帶回
  const fetchHalf = async (url, init) => ({ ok: !url.includes("discord.com"), status: 500 });
  r = await sendAlert({ ALERT_WEBHOOK: "https://discord.com/api/webhooks/1/a",
    LINE_TOKEN: "tok", LINE_USER_ID: "U123" }, "hi", fetchHalf);
  chk("單通道失敗不擋另一通道", r.sent === true && r.channels.join() === "line"
    && r.errors.length === 1 && r.errors[0].startsWith("webhook:"), JSON.stringify(r));
}

// ---- /line/webhook：uid 擷取寫 KV（變化才寫）----
{
  const store = new Map(); const puts = [];
  const kv = {
    async get(k) { const v = store.get(k); return v === undefined ? null : v; },
    async put(k, v) { store.set(k, v); puts.push(k); },
  };
  const env = { FLOW_KV: kv };
  let r = await handleLineWebhook(env, { events: [{ type: "message", source: { type: "user", userId: "U9" } }] });
  chk("webhook 事件寫入 uid", r.ok === true && r.uid === "U9" && store.get("line:uid") === "U9", JSON.stringify(r));
  r = await handleLineWebhook(env, { events: [{ source: { userId: "U9" } }] });
  chk("同 uid 再進不重寫（變化才寫）", r.uid === "U9" && puts.length === 1, String(puts.length));
  r = await handleLineWebhook(env, { events: [{ source: { userId: "U10" } }] });
  chk("uid 變化時覆寫", r.uid === "U10" && store.get("line:uid") === "U10" && puts.length === 2, String(puts.length));
  const before = puts.length;
  r = await handleLineWebhook(env, { events: [] });
  chk("空事件回 200 不寫", r.ok === true && r.uid === null && puts.length === before, JSON.stringify(r));
  r = await handleLineWebhook(env, null);
  chk("空 body 不炸", r.ok === true && r.uid === null, JSON.stringify(r));
}

// ---- runAlerts 整合（mock KV + mock fetch）：偵測→去重→寫 log 一次 ----
{
  const store = new Map();
  const puts = [];
  const kv = {
    async get(k, ty) { const v = store.get(k); return v === undefined ? null : (ty === "json" ? JSON.parse(v) : v); },
    async put(k, v, o) { store.set(k, v); puts.push(k); },
  };
  const d = "2026-07-20";
  store.set("alerts:cfg", JSON.stringify({ idx5_on: true }));   // 事件①自 2026-12-09 起預設關，本段測的是開啟後的既有行為
  store.set(`series:${d}`, JSON.stringify([
    { t: "09:30", amt: 100, idx: 23000, chg: 0 }, { t: "09:35", amt: 120, idx: 23050, chg: 50 },
  ]));
  // morning.json/classify.json fetch 會失敗（本測試無網路 stub globalThis.fetch）→ 事件②自然跳過
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => ({ ok: false, status: 599 });
  try {
    const env = { FLOW_KV: kv, DATA_BASE: "https://x.invalid" };
    const tp = { date: d, hour: 9, minute: 35, dow: 1 };
    const r1x = await runAlerts(env, tp, `f:${d}:09:35`);
    chk("runAlerts 偵測到 idx5 事件並寫 log", r1x.events === 1 && puts.filter((k) => k === "alerts:log").length === 1, JSON.stringify(r1x));
    chk("runAlerts 無 secret → sent=false 但事件照記", r1x.sent === false, JSON.stringify(r1x));
    const lg = JSON.parse(store.get("alerts:log"));
    chk("log 內容含事件", lg.ev.length === 1 && lg.ev[0].id === "idx5-up" && lg.ev[0].sent === 0, JSON.stringify(lg));
    // 同分鐘再跑（或 5 分後同向再觸發）→ 30 分去重，不再寫
    const r2x = await runAlerts(env, tp, `f:${d}:09:35`);
    chk("runAlerts 30分內去重不重寫", r2x.deduped === 1 && puts.filter((k) => k === "alerts:log").length === 1, JSON.stringify(r2x));
    // 盤外時段直接 skip（不讀不寫）
    const before = puts.length;
    const r3x = await runAlerts(env, { date: d, hour: 14, minute: 0, dow: 1 }, null);
    chk("盤外時段 skip", r3x.skipped === true && puts.length === before, JSON.stringify(r3x));
  } finally {
    globalThis.fetch = realFetch;
  }
}

// ---- 事件③：加權指數穿越技術分析點位（docs/level-alerts.md）----
const LV_DOC = { schema: 1, generated_at: "2026-12-08T13:10:00Z", symbol: "TAIEX", date: "2026-12-08", prov: false, close: 38976.1,
  tol: 120, span: 240, per: "D", opt: true, foreign: true, zones: [
    { side: "S", lo: 37000, hi: 37000, kinds: 1, kind_names: ["選擇權未平倉"], items: [{ p: 37000, label: "x" }] },
    { side: "S", lo: 37815, hi: 38660, kinds: 6, kind_names: ["樞軸點", "轉折高低", "選擇權未平倉", "整數關卡", "黃金分割", "分價成交"], items: [] },
    { side: "A", lo: 38900, hi: 39100, kinds: 2, kind_names: ["均線", "樞軸點"], items: [] },
    { side: "R", lo: 39500, hi: 39800, kinds: 3, kind_names: ["均線", "缺口", "整數關卡"], items: [] },
  ] };
{
  const lv = parseLevels(LV_DOC);
  chk("parseLevels 正常檔", lv && lv.date === "2026-12-08" && lv.close === 38976.1 && lv.zones.length === 4, JSON.stringify(lv));
  for (const [nm, bad] of [["null", null], ["schema 2", { ...LV_DOC, schema: 2 }], ["schema 字串", { ...LV_DOC, schema: "1" }], ["symbol 不符", { ...LV_DOC, symbol: "TPEx" }],
    ["date 壞", { ...LV_DOC, date: "20261208" }], ["close 非數值", { ...LV_DOC, close: "38976" }], ["close 0", { ...LV_DOC, close: 0 }],
    ["zones 非陣列", { ...LV_DOC, zones: {} }], ["zones 空", { ...LV_DOC, zones: [] }], ["zones 全壞", { ...LV_DOC, zones: [{ lo: "a", hi: 1 }, { lo: 5, hi: 4 }, null] }]])
    chk(`parseLevels 拒收：${nm}`, parseLevels(bad) === null);
  const mixed = parseLevels({ ...LV_DOC, zones: [{ lo: NaN, hi: 1 }, { side: "X", lo: 100, hi: 200, kinds: 0, kind_names: [1, "均線"] }] });
  chk("parseLevels 壞的那筆丟掉、side 不明當 A、kinds 缺用名稱數", mixed && mixed.zones.length === 1 && mixed.zones[0].side === "A" && mixed.zones[0].kinds === 1 && mixed.zones[0].names[0] === "均線", JSON.stringify(mixed));

  const proto = parseLevels({ ...LV_DOC, zones: [{ side: "constructor", lo: 100, hi: 200, kinds: 1, kind_names: ["x".repeat(500)] }] });
  chk("parseLevels side 原型鍵當 A、方法名截 20 字", proto && proto.zones[0].side === "A" && proto.zones[0].names[0].length === 20, JSON.stringify(proto));
  const dup = detectLevelEvents([{ t: "10:05", idx: 210 }, { t: "10:06", idx: 190 }], "10:06",
    parseLevels({ ...LV_DOC, close: 300, zones: [{ side: "S", lo: 100, hi: 200, kinds: 2, kind_names: ["a", "b"] }, { side: "S", lo: 200, hi: 200, kinds: 1, kind_names: ["c"] }] }));
  chk("兩個帶共用同一個邊只報一次", dup.length === 1 && dup[0].id === "lv:2026-12-08:dn:200", JSON.stringify(dup));
  chk("prevTradingDayISO 週三→週二", prevTradingDayISO("2026-12-09", null) === "2026-12-08");
  chk("prevTradingDayISO 週一→上週五", prevTradingDayISO("2026-12-07", null) === "2026-12-04");
  const cal = parseHolidayCal({ schema: 1, years: [2026], closed: ["2026-12-08"] });
  chk("prevTradingDayISO 跳過行事曆休市日", cal && prevTradingDayISO("2026-12-09", cal) === "2026-12-07", String(cal && prevTradingDayISO("2026-12-09", cal)));
  chk("休市日隔天：點位檔資料日為休市前一交易日才新鮮", levelsFresh({ ...lv, date: "2026-12-07" }, "2026-12-09", cal) === true && levelsFresh(lv, "2026-12-09", cal) === false);
  chk("levelsFresh 前一交易日＝新鮮", levelsFresh(lv, "2026-12-09", null) === true);
  chk("levelsFresh 當日檔（晚間已重算）不算新鮮", levelsFresh(lv, "2026-12-08", null) === false);
  chk("levelsFresh 落後兩日＝過期", levelsFresh(lv, "2026-12-10", null) === false);
  chk("levelsFresh null", levelsFresh(null, "2026-12-09", null) === false);

  const mk = (pts) => pts.map(([t, idx]) => ({ t, amt: 1, idx, chg: null }));
  const ids = (ev) => ev.map((e) => e.id).join(",");
  // 向下穿越支撐帶上緣
  let ev = detectLevelEvents(mk([["10:05", 38700.1], ["10:06", 38650.2]]), "10:06", lv);
  chk("向下穿越上緣", ev.length === 1 && ev[0].id === "lv:2026-12-08:dn:38660" && ev[0].once === true, JSON.stringify(ev));
  chk("訊息含方向、邊、帶、方法數、起訖", ev.length === 1 && ev[0].msg === "加權指數向下穿越 38,660（支撐帶 37,815–38,660 上緣，6 種方法）：10:05 38700.1 → 10:06 38650.2", ev[0] && ev[0].msg);
  // 向上穿越壓力帶下緣、再穿越上緣
  ev = detectLevelEvents(mk([["11:00", 39490], ["11:01", 39510]]), "11:01", lv);
  chk("向上穿越壓力帶下緣", ids(ev) === "lv:2026-12-08:up:39500" && ev[0].msg.includes("向上穿越 39,500（壓力帶 39,500–39,800 下緣，3 種方法）"), JSON.stringify(ev));
  ev = detectLevelEvents(mk([["11:00", 39790], ["11:01", 39801]]), "11:01", lv);
  chk("向上穿越壓力帶上緣", ids(ev) === "lv:2026-12-08:up:39800", JSON.stringify(ev));
  // 跌破整個帶（下緣）；站回（向上穿越支撐帶下緣）也通知
  ev = detectLevelEvents(mk([["12:00", 37820], ["12:01", 37810]]), "12:01", lv);
  chk("向下穿越下緣", ids(ev) === "lv:2026-12-08:dn:37815", JSON.stringify(ev));
  ev = detectLevelEvents(mk([["12:00", 37810], ["12:01", 37820]]), "12:01", lv);
  chk("向上穿越支撐帶下緣", ids(ev) === "lv:2026-12-08:up:37815", JSON.stringify(ev));
  // 單一價位：只有一個邊、訊息帶方法名
  ev = detectLevelEvents(mk([["12:30", 37001], ["12:31", 36990]]), "12:31", lv);
  chk("單一價位", ev.length === 1 && ev[0].id === "lv:2026-12-08:dn:37000" && ev[0].msg.includes("向下穿越 37,000（支撐價位，1 種方法：選擇權未平倉）"), JSON.stringify(ev));
  // 前收所在帶
  ev = detectLevelEvents(mk([["09:30", 38950], ["09:31", 38890]]), "09:31", lv);
  chk("前收所在帶下緣", ev.length === 1 && ev[0].msg.includes("前收所在帶 38,900–39,100 下緣"), JSON.stringify(ev));
  // 沒穿越
  chk("同側移動不觸發", detectLevelEvents(mk([["10:05", 38700], ["10:06", 38670]]), "10:06", lv).length === 0);
  chk("剛好落在邊上不算向下穿越", detectLevelEvents(mk([["10:05", 38700], ["10:06", 38660]]), "10:06", lv).length === 0);
  ev = detectLevelEvents(mk([["10:06", 38660], ["10:07", 38659.9]]), "10:07", lv);
  chk("從邊上再往下才算（參考點 ≥ 邊）", ids(ev) === "lv:2026-12-08:dn:38660", JSON.stringify(ev));
  // 一分鐘跨多個邊
  ev = detectLevelEvents(mk([["10:05", 38950], ["10:06", 38600]]), "10:06", lv);
  chk("一分鐘跨兩個邊各一則", ids(ev) === "lv:2026-12-08:dn:38660,lv:2026-12-08:dn:38900", JSON.stringify(ev));
  // 當日第一點：以前收為參考（跳空開低）
  ev = detectLevelEvents(mk([["09:00", 38500]]), "09:00", lv);
  chk("開盤跳空以前收為參考", ids(ev) === "lv:2026-12-08:dn:38660,lv:2026-12-08:dn:38900" && ev[0].msg.includes("前收 38976.1 → 09:00 38500"), JSON.stringify(ev));
  chk("開盤在前收同一格不觸發", detectLevelEvents(mk([["09:00", 38980]]), "09:00", lv).length === 0);
  // 參考點取本分鐘之前最後一個有值的點（中間漏格或 idx 為 null 不影響）
  ev = detectLevelEvents([{ t: "10:00", idx: 38700 }, { t: "10:03", idx: null }, { t: "10:09", idx: 38600 }], "10:09", lv);
  chk("漏格仍以最後有值點為參考", ids(ev) === "lv:2026-12-08:dn:38660" && ev[0].msg.includes("10:00 38700 → 10:09 38600"), JSON.stringify(ev));
  // 防護
  chk("最新點非本分鐘不判", detectLevelEvents(mk([["10:05", 38700], ["10:06", 38600]]), "10:07", lv).length === 0);
  chk("最新點 idx 為 null 不判", detectLevelEvents([{ t: "10:05", idx: 38700 }, { t: "10:06", idx: null }], "10:06", lv).length === 0);
  chk("空 series／無點位不炸", detectLevelEvents([], "10:06", lv).length === 0 && detectLevelEvents(mk([["10:06", 1]]), "10:06", null).length === 0);
}

// ---- 事件③調整（2026-12-10 裁定）：方法數門檻、同分鐘同方向併成一行 ----
{
  const lv = parseLevels(LV_DOC);
  const mk = (pts) => pts.map(([t, idx]) => ({ t, amt: 1, idx, chg: null }));
  const ids = (ev) => ev.map((e) => e.id).join(",");
  // 門檻 3：1 種方法的 37,000 與 2 種方法的 38,900–39,100 不看
  chk("門檻 3：單一方法價位不通知", detectLevelEvents(mk([["12:30", 37001], ["12:31", 36990]]), "12:31", lv, 3).length === 0);
  chk("門檻 3：2 種方法的帶不通知", detectLevelEvents(mk([["09:30", 38950], ["09:31", 38890]]), "09:31", lv, 3).length === 0);
  chk("門檻 3：6 種方法的帶照常", ids(detectLevelEvents(mk([["10:05", 38700], ["10:06", 38650]]), "10:06", lv, 3)) === "lv:2026-12-08:dn:38660");
  chk("門檻 3：恰 3 種方法的帶照常", ids(detectLevelEvents(mk([["11:00", 39490], ["11:01", 39510]]), "11:01", lv, 3)) === "lv:2026-12-08:up:39500");
  chk("門檻 2：2 種方法的帶通知", detectLevelEvents(mk([["09:30", 38950], ["09:31", 38890]]), "09:31", lv, 2).length === 1);
  chk("門檻省略＝全部（舊行為）", detectLevelEvents(mk([["12:30", 37001], ["12:31", 36990]]), "12:31", lv).length === 1);
  // 併行：12/10 實際情境（前收 38,633.29，開盤 39,394.38 一次越過三個邊）
  const lv2 = parseLevels({ ...LV_DOC, date: "2026-12-09", close: 38633.29, zones: [
    { side: "A", lo: 37837.05, hi: 38659.85, kinds: 6, kind_names: ["a", "b", "c", "d", "e", "f"] },
    { side: "R", lo: 38959.35, hi: 39384.85, kinds: 3, kind_names: ["a", "b", "c"] }] });
  const open = detectLevelEvents(mk([["09:00", 39394.38]]), "09:00", lv2, 3);
  const L = alertLines(open, "09:00");
  chk("開盤跳空三個邊併成一行", open.length === 3 && L.length === 1 && L[0] === "[台股提醒 09:00] 加權指數向上穿越 3 個邊：38,659.85／38,959.35／39,384.85（前收 38633.29 → 09:00 39394.38）", L.join(" | "));
  const one = detectLevelEvents(mk([["09:00", 39394.38], ["09:01", 39291.97]]), "09:01", lv2, 3);
  const L1 = alertLines(one, "09:01");
  chk("單一穿越維持原格式", L1.length === 1 && L1[0] === "[台股提醒 09:01] 加權指數向下穿越 39,384.85（壓力帶 38,959.35–39,384.85 上緣，3 種方法）：09:00 39394.38 → 09:01 39291.97", L1.join(" | "));
  const dn = alertLines(detectLevelEvents(mk([["10:00", 39400], ["10:01", 38600]]), "10:01", lv2, 3), "10:01");
  chk("向下多邊依穿越順序由高到低", dn.length === 1 && dn[0].includes("向下穿越 3 個邊：39,384.85／38,959.35／38,659.85"), dn.join(" | "));
  const mix = alertLines(open.concat([{ id: "sub:x", msg: "其他事件" }]), "09:00");
  chk("與其他事件並列不受影響", mix.length === 2 && mix[1] === "[台股提醒 09:00] 其他事件", mix.join(" | "));
  chk("空清單", alertLines([], "09:00").length === 0);
  // 門檻設定防呆：只收 ≥1 的整數，其餘退回 3
  const mkv = [[undefined, 3], [null, 3], [3, 3], [1, 1], [2, 2], ["2", 2], [6, 6], [0, 3], [-5, 3], ["abc", 3], ["", 3], [false, 3], [true, 3], [{}, 3], [[], 3], [2.5, 3], [NaN, 3], [Infinity, 3]];
  chk("lvMinKinds 正規化", mkv.every(([v, want]) => lvMinKinds(v) === want), JSON.stringify(mkv.map(([v]) => lvMinKinds(v))));
}

// ---- runAlerts 整合：事件③（mock KV + 依網址回應的 fetch）----
{
  const mkEnv = () => {
    const store = new Map(), puts = [];
    const kv = {
      async get(k, ty) { const v = store.get(k); return v === undefined ? null : (ty === "json" ? JSON.parse(v) : v); },
      async put(k, v) { store.set(k, v); puts.push(k); },
    };
    return { store, puts, env: { FLOW_KV: kv, DATA_BASE: "https://x.invalid" } };
  };
  const realFetch = globalThis.fetch;
  let lvBody = LV_DOC, lvHits = 0;
  globalThis.fetch = async (u) => {
    if (String(u) === LEVELS_URL) { lvHits++; return lvBody === "ERR" ? { ok: false, status: 404 } : { ok: true, status: 200, json: async () => lvBody }; }
    return { ok: false, status: 599 };   // morning.json、行事曆等一律失敗（行事曆 fail-open＝只排週末）
  };
  try {
    const d = "2026-12-09";   // 週三；前一交易日 12-08
    const { store, puts, env } = mkEnv();
    const setSeries = (pts) => store.set(`series:${d}`, JSON.stringify(pts.map(([t, idx]) => ({ t, amt: 1, idx, chg: 0 }))));
    setSeries([["10:05", 38700], ["10:06", 38650]]);
    let r = await runAlerts(env, { date: d, hour: 10, minute: 6, dow: 3 }, null);
    chk("runAlerts 事件③觸發並寫 log", r.events === 1 && puts.filter((k) => k === "alerts:log").length === 1 && lvHits >= 1, JSON.stringify(r));
    let lg = JSON.parse(store.get("alerts:log"));
    chk("log id 含資料日與邊", lg.ev.length === 1 && lg.ev[0].id === "lv:2026-12-08:dn:38660", JSON.stringify(lg));
    // 預設不再送 5 分急漲急跌：5 分跌 500 點也只有點位事件
    setSeries([["10:10", 38655], ["10:15", 38155]]);
    r = await runAlerts(env, { date: d, hour: 10, minute: 15, dow: 3 }, null);
    lg = JSON.parse(store.get("alerts:log"));
    chk("事件①預設關閉", !lg.ev.some((e) => String(e.id).startsWith("idx5")), JSON.stringify(lg));
    // 同一個邊、同方向，隔 3 小時再穿越 → 當日不重送（超過 30 分去重窗也一樣）
    for (const e of lg.ev) e.ts -= 3 * 3600e3;
    store.set("alerts:log", JSON.stringify(lg));
    const n0 = puts.length;
    setSeries([["13:00", 38700], ["13:01", 38650]]);
    r = await runAlerts(env, { date: d, hour: 13, minute: 1, dow: 3 }, null);
    chk("同邊同向當日只一次", r.events === 0 && r.deduped === 1 && puts.length === n0, JSON.stringify(r));
    // 同一個邊反方向 → 另計一次
    setSeries([["13:05", 38650], ["13:06", 38700]]);
    r = await runAlerts(env, { date: d, hour: 13, minute: 6, dow: 3 }, null);
    chk("同邊反向另計", r.events === 1 && JSON.parse(store.get("alerts:log")).ev.some((e) => e.id === "lv:2026-12-08:up:38660"), JSON.stringify(r));
    // 09:00 第一點即可判（舊窗 09:06 前 skip）
    {
      const b = mkEnv();
      b.store.set(`series:${d}`, JSON.stringify([{ t: "09:00", amt: 1, idx: 38500, chg: 0 }]));
      const rr = await runAlerts(b.env, { date: d, hour: 9, minute: 0, dow: 3 }, null);
      chk("09:00 開盤跳空即判（預設門檻 3：2 種方法的 38,900 不計）", rr.events === 1, JSON.stringify(rr));
      const r0 = await runAlerts(b.env, { date: d, hour: 8, minute: 59, dow: 3 }, null);
      chk("09:00 前 skip", r0.skipped === true);
    }
    // 點位檔過期（資料日不是前一交易日）→ 不判穿越、當日提示一次
    {
      const b = mkEnv();
      b.store.set(`series:${d}`, JSON.stringify([{ t: "10:05", amt: 1, idx: 38700, chg: 0 }, { t: "10:06", amt: 1, idx: 38650, chg: 0 }]));
      lvBody = { ...LV_DOC, date: "2026-12-07" };
      let rr = await runAlerts(b.env, { date: d, hour: 10, minute: 6, dow: 3 }, null);
      const e1 = JSON.parse(b.store.get("alerts:log")).ev;
      chk("過期：只有未就緒提示、沒有穿越事件", rr.events === 1 && e1.length === 1 && e1[0].id === `lv-stale:${d}` && e1[0].msg.includes("資料日 2026-12-07"), JSON.stringify(e1));
      rr = await runAlerts(b.env, { date: d, hour: 10, minute: 7, dow: 3 }, null);
      chk("過期提示當日一次", rr.events === 0, JSON.stringify(rr));
    }
    // 今日稍早讀成功過 → 之後某分鐘讀取失敗時沿用記住的那份，穿越不漏
    {
      const b = mkEnv();
      _resetLevelsMemo(); lvBody = LV_DOC;
      b.store.set(`series:${d}`, JSON.stringify([{ t: "10:00", amt: 1, idx: 38700, chg: 0 }]));
      await runAlerts(b.env, { date: d, hour: 10, minute: 0, dow: 3 }, null);
      lvBody = "ERR";
      b.store.set(`series:${d}`, JSON.stringify([{ t: "10:00", amt: 1, idx: 38700, chg: 0 }, { t: "10:01", amt: 1, idx: 38650, chg: 0 }]));
      const rr = await runAlerts(b.env, { date: d, hour: 10, minute: 1, dow: 3 }, null);
      chk("讀取失敗沿用今日稍早那份", rr.events === 1 && JSON.parse(b.store.get("alerts:log")).ev.some((e) => e.id === "lv:2026-12-08:dn:38660"), JSON.stringify(rr));
      // 隔日不沿用昨天記住的
      const c = mkEnv();
      c.store.set("series:2026-12-10", JSON.stringify([{ t: "10:00", amt: 1, idx: 38700, chg: 0 }, { t: "10:01", amt: 1, idx: 38650, chg: 0 }]));
      const r2 = await runAlerts(c.env, { date: "2026-12-10", hour: 10, minute: 1, dow: 4 }, null);
      chk("記住的點位不跨日", r2.events === 0, JSON.stringify(r2));
      _resetLevelsMemo();
    }
    // 讀取失敗：一般分鐘靜默；09:05／10:05 取樣點才提示
    {
      const b = mkEnv();
      _resetLevelsMemo();
      b.store.set(`series:${d}`, JSON.stringify([{ t: "10:05", amt: 1, idx: 38700, chg: 0 }, { t: "10:06", amt: 1, idx: 38650, chg: 0 }]));
      lvBody = "ERR";
      let rr = await runAlerts(b.env, { date: d, hour: 10, minute: 6, dow: 3 }, null);
      chk("讀取失敗一般分鐘靜默", rr.events === 0 && b.puts.length === 0, JSON.stringify(rr));
      rr = await runAlerts(b.env, { date: d, hour: 10, minute: 5, dow: 3 }, null);
      chk("讀取失敗在取樣點提示", rr.events === 1 && JSON.parse(b.store.get("alerts:log")).ev[0].id === `lv-stale:${d}`, JSON.stringify(rr));
      lvBody = { schema: 2 };
      const c = mkEnv();
      c.store.set(`series:${d}`, JSON.stringify([{ t: "09:05", amt: 1, idx: 38700, chg: 0 }]));
      rr = await runAlerts(c.env, { date: d, hour: 9, minute: 5, dow: 3 }, null);
      chk("格式不符視同讀取失敗", rr.events === 1, JSON.stringify(rr));
    }
    // cfg 關閉事件③ → 不抓點位檔
    {
      const b = mkEnv();
      b.store.set("alerts:cfg", JSON.stringify({ lv_on: false }));
      b.store.set(`series:${d}`, JSON.stringify([{ t: "10:05", amt: 1, idx: 38700, chg: 0 }, { t: "10:06", amt: 1, idx: 38650, chg: 0 }]));
      lvBody = LV_DOC; const h0 = lvHits;
      const rr = await runAlerts(b.env, { date: d, hour: 10, minute: 6, dow: 3 }, null);
      chk("lv_on=false 不抓不判", rr.events === 0 && lvHits === h0, JSON.stringify(rr));
    }
  } finally {
    globalThis.fetch = realFetch;
  }
}

// ---- 防迴歸：無 .list( 依賴 ----
{
  const src = await (await import("node:fs/promises")).readFile(
    new URL("../src/index.js", import.meta.url), "utf-8");
  chk("worker 原始碼無 .list( 呼叫", !src.includes(".list("));
}

console.log(`\n${fail === 0 ? "PASS" : "FAIL"}  ${pass} 通過 / ${fail} 失敗`);
process.exit(fail === 0 ? 0 : 1);
