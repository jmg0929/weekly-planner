// 내일 알림 보내기 (Supabase Edge Function: daily-push)
// - mode "cron": 15분마다 DB 스케줄러(pg_cron)가 부름 → 고른 시각이 된 기기에 "내일 요약" 푸시
// - mode "test": 앱의 [테스트] 버튼 → 로그인한 본인 기기에만, 1분에 한 번
// 필요한 비밀값(대시보드 → Edge Functions → Secrets): VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, CRON_SECRET
// SUPABASE_URL · 서버 키는 Supabase가 자동으로 넣어 줌 (코드 · 저장소에 키를 두지 않음)
import { importVapid, sendPush, allowedEndpoint } from "./webpush.js";
import { buildDigest, isDue, localNow, addDay } from "./digest.js";

const SB_URL = Deno.env.get("SUPABASE_URL") ?? "";
const SB_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || firstKey(Deno.env.get("SUPABASE_SECRET_KEYS"));
const CRON_SECRET = Deno.env.get("CRON_SECRET") ?? "";
const SUBJECT = Deno.env.get("VAPID_SUBJECT") || "https://jmg0929.github.io/weekly-planner/";
const ORIGINS = ["https://jmg0929.github.io", "http://localhost:8830", "http://127.0.0.1:8830"];
const TEST_GAP_MS = 60_000;

function firstKey(json?: string) {
  try { const o = JSON.parse(json || "{}"); return String(Object.values(o)[0] || ""); } catch { return ""; }
}
function sameSecret(a: string, b: string) {   // 길이가 같으면 끝까지 비교 (시간 차로 비밀값을 알아내는 공격 방지)
  if (!a || !b || a.length !== b.length) return false;
  let x = 0;
  for (let i = 0; i < a.length; i++) x |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return x === 0;
}
function cors(req: Request) {
  const o = req.headers.get("Origin") || "";
  return ORIGINS.includes(o)
    ? { "Access-Control-Allow-Origin": o, "Access-Control-Allow-Headers": "authorization, content-type, apikey", "Access-Control-Allow-Methods": "POST, OPTIONS", Vary: "Origin" }
    : {};
}
const json = (req: Request, status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", ...cors(req) } });

async function db(method: string, path: string, body?: unknown) {
  const h: Record<string, string> = { apikey: SB_KEY, "Content-Type": "application/json", Prefer: "return=minimal" };
  if (!SB_KEY.startsWith("sb_")) h.Authorization = "Bearer " + SB_KEY;   // 예전 형식(JWT) 서버 키
  const r = await fetch(SB_URL + "/rest/v1/" + path, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
  if (!r.ok) throw new Error(`db ${method} ${path.split("?")[0]} ${r.status}`);
  const t = await r.text();
  return t ? JSON.parse(t) : null;
}
const q = encodeURIComponent;

// 한 사용자의 그날 요약 (서버 키로 읽지만 user_id로 꼭 좁힘)
async function digestFor(userId: string, ds: string) {
  const u = "user_id=eq." + q(userId);
  const [ev, td, tc, pr] = await Promise.all([
    db("GET", `events?select=data&${u}&deleted=is.false&limit=5000`),
    db("GET", `todos?select=data&${u}&deleted=is.false&data->>date=eq.${q(ds)}&limit=1000`),
    db("GET", `todo_categories?select=data&${u}&deleted=is.false&limit=500`),
    db("GET", `prefs?select=data&${u}`),
  ]);
  const data = (rows: { data: unknown }[]) => (rows || []).map((r) => r.data);
  const hidden = pr?.[0]?.data && typeof pr[0].data === "object" ? pr[0].data : {};
  return buildDigest({ events: data(ev), todos: data(td), todoCats: data(tc), hidden }, ds);
}

type Sub = { user_id: string; endpoint: string; p256dh: string; auth: string; hour: number; tz: string; last_sent: string | null; last_test?: string | null };

async function deliver(vapid: Awaited<ReturnType<typeof importVapid>>, s: Sub, payload: unknown) {
  const where = `user_id=eq.${q(s.user_id)}&endpoint=eq.${q(s.endpoint)}`;
  if (!allowedEndpoint(s.endpoint)) { await db("DELETE", "push_subs?" + where); return "bad"; }
  // Topic 헤더는 안 씀: 애플이 400 BadWebPushTopic으로 거절(B-34). 덮어쓰기는 서비스워커 tag "daily"가 함
  const r = await sendPush(s, payload, vapid, SUBJECT);
  if (r.gone) { await db("DELETE", "push_subs?" + where); return "gone"; }   // 알림 끈 기기 · 앱 삭제
  return r.ok ? "ok" : "fail:" + r.status + (r.reason ? ":" + r.reason : "");
}

async function runCron(vapid: Awaited<ReturnType<typeof importVapid>>) {
  const subs: Sub[] = await db("GET", "push_subs?select=user_id,endpoint,p256dh,auth,hour,tz,last_sent&limit=10000") || [];
  const cache = new Map<string, unknown>();
  const stat: Record<string, number> = {};
  for (const s of subs) {
    const local = localNow(s.tz);
    if (!isDue(s, local)) continue;
    const ds = addDay(local.date), key = s.user_id + "|" + ds;
    let res = "empty";
    try {
      if (!cache.has(key)) cache.set(key, await digestFor(s.user_id, ds));
      const dg = cache.get(key);
      if (dg) res = await deliver(vapid, s, dg);
      if (res !== "gone" && res !== "bad" && !res.startsWith("fail")) {
        await db("PATCH", `push_subs?user_id=eq.${q(s.user_id)}&endpoint=eq.${q(s.endpoint)}`, { last_sent: local.date });
      }
    } catch (e) { res = "error"; console.error("cron", (e as Error).message); }
    const k = res.split(":")[0];
    stat[k] = (stat[k] || 0) + 1;
  }
  return stat;
}

async function runTest(req: Request, vapid: Awaited<ReturnType<typeof importVapid>>) {
  const tok = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
  if (!tok) return json(req, 401, { error: "login" });
  const ur = await fetch(SB_URL + "/auth/v1/user", { headers: { apikey: SB_KEY, Authorization: "Bearer " + tok } });
  if (!ur.ok) return json(req, 401, { error: "login" });
  const user = await ur.json();
  if (!user?.id) return json(req, 401, { error: "login" });
  const subs: Sub[] = await db("GET", `push_subs?select=user_id,endpoint,p256dh,auth,hour,tz,last_sent,last_test&user_id=eq.${q(user.id)}`) || [];
  if (!subs.length) return json(req, 404, { error: "no-device" });
  const lastTest = Math.max(...subs.map((s) => (s.last_test ? Date.parse(s.last_test) : 0)));
  if (Date.now() - lastTest < TEST_GAP_MS) return json(req, 429, { error: "wait" });
  await db("PATCH", `push_subs?user_id=eq.${q(user.id)}`, { last_test: new Date().toISOString() });
  const local = localNow(subs[0].tz), ds = addDay(local.date);
  const dg = await digestFor(user.id, ds)
    || { title: "알림 켜짐", body: `매일 ${subs[0].hour}시에 내일 일정을 알려 드려요`, date: ds };
  // 푸시 서버가 받았는지(sent)와 거절 이유(상태 코드만)를 앱에 돌려줌 — "보냈어요"는 실제로 받아 줬을 때만
  let sent = 0;
  const fail: string[] = [];
  for (const s of subs) { const r = await deliver(vapid, s, dg); if (r === "ok") sent++; else fail.push(r); }
  if (fail.length) console.warn("test", fail.join(","));
  return json(req, 200, { sent, fail });
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors(req) });
  if (req.method !== "POST") return json(req, 405, { error: "method" });
  if (!SB_URL || !SB_KEY) return json(req, 500, { error: "config" });
  let body: { mode?: string } = {};
  try { body = await req.json(); } catch { /* 빈 요청 */ }
  try {
    const vapid = await importVapid(Deno.env.get("VAPID_PUBLIC_KEY") ?? "", Deno.env.get("VAPID_PRIVATE_KEY") ?? "");
    if (body.mode === "cron") {
      if (!sameSecret(req.headers.get("x-cron-secret") || "", CRON_SECRET)) return json(req, 401, { error: "secret" });
      return json(req, 200, await runCron(vapid));
    }
    if (body.mode === "test") return await runTest(req, vapid);
    return json(req, 400, { error: "mode" });
  } catch (e) {
    console.error("daily-push", (e as Error).message);
    return json(req, 500, { error: "server" });
  }
});
