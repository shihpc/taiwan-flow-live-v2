// LINE 月額度監控離線測試（2026-12-13）。無 token、不打真實網路。執行：cd worker && node test/linequota.mjs
import { lineQuotaVerdict, lineQuotaKey, runLineQuotaCheck, dispatchRoleForCron, LINE_QUOTA_TTL } from "../src/index.js";

let pass = 0, fail = 0;
function chk(name, ok, detail) { if (ok) pass++; else { fail++; console.log(`  x ${name}  ${detail || ""}`); } }

const L = (v) => ({ type: "limited", value: v });
const U = (n) => ({ totalUsage: n });

// ---- 判定（純函式）----
chk("100/200 ok", lineQuotaVerdict(L(200), U(100)).ok === true);
chk("179/200 ok", lineQuotaVerdict(L(200), U(179)).ok === true);
chk("180/200 warn", lineQuotaVerdict(L(200), U(180)).level === "warn");
chk("199/200 warn", lineQuotaVerdict(L(200), U(199)).level === "warn");
chk("200/200 full", lineQuotaVerdict(L(200), U(200)).level === "full");
chk("215/200 full", lineQuotaVerdict(L(200), U(215)).level === "full");
chk("type none 永遠 ok", lineQuotaVerdict({ type: "none" }, U(5000)).ok === true);
chk("壞回應 ok+unknown", ["x", null, {}, { totalUsage: "abc" }].every((c) => {
  const v = lineQuotaVerdict(L(200), c); return v.ok === true && v.unknown === true; }));
chk("上限 0／壞值不告警", lineQuotaVerdict(L(0), U(5)).ok && lineQuotaVerdict({ type: "limited", value: "x" }, U(5)).ok);
chk("key 依台北月份", lineQuotaKey("2026-12-31", "warn") === "lineq:202612:warn" && lineQuotaKey("2027-01-01", "full") === "lineq:202701:full");

// ---- 執行（mock fetch／KV）----
function fakeKV() {
  const m = new Map();
  return { m, puts: [], async get(k) { return m.has(k) ? m.get(k) : null; },
    async put(k, v, o) { m.set(k, v); this.puts.push({ k, o }); } };
}
const TP = { date: "2026-12-14", dow: 1, hour: 23, minute: 50 };
function mkFetch(used, limit = 200, opts = {}) {
  const calls = [], hooks = [];
  const f = async (u, init) => {
    const s = String(u); calls.push({ s, init });
    if (s.startsWith("https://hook.test/")) { hooks.push(JSON.parse(init.body).content); return { ok: true, status: 200 }; }
    if (s.startsWith("https://api.line.me/v2/bot/message/push")) return { ok: true, status: 200 };
    if (opts.fail) return { ok: false, status: 500, json: async () => ({}) };
    if (s.endsWith("/quota")) return { ok: true, status: 200, json: async () => L(limit) };
    if (s.endsWith("/quota/consumption")) return { ok: true, status: 200, json: async () => U(used) };
    return { ok: false, status: 404 };
  };
  return { f, calls, hooks };
}
const ENV = (kv) => ({ FLOW_KV: kv, LINE_TOKEN: "t", ALERT_WEBHOOK: "https://hook.test/x" });

{
  const r = await runLineQuotaCheck({}, TP, mkFetch(190).f);
  chk("無 token 跳過", r.skipped === "no-token");
}
{
  const kv = fakeKV(), m = mkFetch(120);
  const r = await runLineQuotaCheck(ENV(kv), TP, m.f);
  chk("未達門檻不告警", r.ok === true && m.hooks.length === 0 && kv.puts.length === 0, JSON.stringify(r));
  chk("只查兩支唯讀 API（不 push）", m.calls.length === 2 && m.calls.every((c) => !c.s.includes("/push")));
  chk("帶 Bearer token", m.calls.every((c) => c.init.headers.Authorization === "Bearer t"));
}
{
  const kv = fakeKV(), m = mkFetch(185);
  const r1 = await runLineQuotaCheck(ENV(kv), TP, m.f);
  chk("90% 告警一次", r1.level === "warn" && m.hooks.length === 1 && /185\/200/.test(m.hooks[0]), JSON.stringify(m.hooks));
  chk("告警 key 寫入且 TTL", kv.puts.some((p) => p.k === "lineq:202612:warn" && p.o.expirationTtl === LINE_QUOTA_TTL));
  const r2 = await runLineQuotaCheck(ENV(kv), { ...TP, date: "2026-12-15" }, m.f);
  chk("同月同等級不重發", r2.skipped === "already-alerted-this-month" && m.hooks.length === 1);
  const m3 = mkFetch(200);
  const r3 = await runLineQuotaCheck(ENV(kv), { ...TP, date: "2026-12-20" }, m3.f);
  chk("用完再告警一次", r3.level === "full" && m3.hooks.length === 1 && /已用完/.test(m3.hooks[0]));
  const m4 = mkFetch(185);
  const r4 = await runLineQuotaCheck(ENV(kv), { ...TP, date: "2027-01-25" }, m4.f);
  chk("隔月重新計", r4.level === "warn" && m4.hooks.length === 1);
}
{
  const kv = fakeKV(), m = mkFetch(190);
  const r = await runLineQuotaCheck(ENV(kv), TP, m.f, { dry: true });
  chk("dry 不告警不寫 KV", r.level === "warn" && m.hooks.length === 0 && kv.puts.length === 0);
}
{
  const kv = fakeKV(), m = mkFetch(190, 200, { fail: true });
  const r = await runLineQuotaCheck(ENV(kv), TP, m.f);
  chk("查詢失敗只回 error 不告警", !!r.error && m.hooks.length === 0 && kv.puts.length === 0, JSON.stringify(r));
}
{
  const r = await runLineQuotaCheck(ENV(fakeKV()), TP, async () => { throw new Error("net"); });
  chk("fetch 例外不拋", r.error === "net");
}
chk("eve 健檢 cron 仍路由到 health/eve", JSON.stringify(dispatchRoleForCron("50 15 * * 2-6")) === JSON.stringify({ kind: "health", slot: "eve" }));

console.log(`linequota: ${pass} pass, ${fail} fail`);
if (fail) process.exit(1);
