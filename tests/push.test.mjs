// 내일 알림(daily-push) 테스트 — 네트워크 없이 실행
// 실행: node tests/push.test.mjs
// 1) 암호화: 받는 기기 쪽 복호화(RFC 8291)를 따로 구현해서 원문이 그대로 나오는지
// 2) VAPID 서명이 공개키로 검증되는지  3) 푸시 주소 허용 목록(SSRF)  4) 내일 요약 규칙  5) 보낼 시각 판단
import { b64u, unb64u, encrypt, importVapid, vapidHeader, allowedEndpoint, sendPush } from "../supabase/functions/daily-push/webpush.js";
import { buildDigest, eventsOn, isDue, localNow, addDay, MAX_LINES } from "../supabase/functions/daily-push/digest.js";

const subtle = globalThis.crypto.subtle, te = new TextEncoder(), td = new TextDecoder();
let pass = 0, fail = 0;
function ok(name, cond, detail = "") {
  if (cond) pass++; else { fail++; console.log("FAIL  " + name + (detail ? "  — " + detail : "")); }
}
const cat = (...p) => { const o = new Uint8Array(p.reduce((a, x) => a + x.length, 0)); let i = 0; for (const x of p) { o.set(x, i); i += x.length; } return o; };
async function hmac(k, d) { return new Uint8Array(await subtle.sign("HMAC", await subtle.importKey("raw", k, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]), d)); }

// 받는 기기(브라우저)가 하는 복호화 — 보내는 코드와 따로 구현
async function decrypt(body, ua, authSecret) {
  const salt = body.slice(0, 16), rs = new DataView(body.buffer, body.byteOffset + 16, 4).getUint32(0), idlen = body[20];
  const asPub = body.slice(21, 21 + idlen), ct = body.slice(21 + idlen);
  const asKey = await subtle.importKey("raw", asPub, { name: "ECDH", namedCurve: "P-256" }, false, []);
  const uaPub = new Uint8Array(await subtle.exportKey("raw", ua.publicKey));
  const ecdh = new Uint8Array(await subtle.deriveBits({ name: "ECDH", public: asKey }, ua.privateKey, 256));
  const ikm = await hmac(await hmac(authSecret, ecdh), cat(te.encode("WebPush: info\0"), uaPub, asPub, new Uint8Array([1])));
  const prk = await hmac(salt, ikm);
  const cek = (await hmac(prk, cat(te.encode("Content-Encoding: aes128gcm\0"), new Uint8Array([1])))).slice(0, 16);
  const nonce = (await hmac(prk, cat(te.encode("Content-Encoding: nonce\0"), new Uint8Array([1])))).slice(0, 12);
  const pt = new Uint8Array(await subtle.decrypt({ name: "AES-GCM", iv: nonce }, await subtle.importKey("raw", cek, { name: "AES-GCM" }, false, ["decrypt"]), ct));
  let end = pt.length - 1; while (end >= 0 && pt[end] === 0) end--;   // 뒤쪽 0 패딩 제거
  if (pt[end] !== 2) throw new Error("마지막 레코드 표시(0x02)가 없어요");
  return { text: td.decode(pt.slice(0, end)), rs, idlen };
}

// ---- 1) 암호화 왕복 ----
const ua = await subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
const uaPubB64 = b64u(await subtle.exportKey("raw", ua.publicKey));
const authSecret = globalThis.crypto.getRandomValues(new Uint8Array(16));
const msg = JSON.stringify({ title: "내일 11월 19일 (목)", body: "D-1 중간고사\n9:00 운영체제 외 2\n할 일 3" });
const enc = await encrypt(msg, uaPubB64, b64u(authSecret));
const dec = await decrypt(enc, ua, authSecret);
ok("PU-01 암호화 → 기기 복호화하면 원문 그대로 (한글 포함)", dec.text === msg, dec.text);
ok("PU-02 헤더: 레코드 크기 4096 · 키 길이 65", dec.rs === 4096 && dec.idlen === 65);
const enc2 = await encrypt(msg, uaPubB64, b64u(authSecret));
ok("PU-03 같은 내용도 보낼 때마다 다른 암호문 (salt · 임시키 새로)", b64u(enc) !== b64u(enc2));
let threw = false;
try { await decrypt(enc, ua, globalThis.crypto.getRandomValues(new Uint8Array(16))); } catch { threw = true; }
ok("PU-04 다른 기기의 auth로는 못 품", threw);
threw = false; try { await encrypt(msg, uaPubB64.slice(0, 40), b64u(authSecret)); } catch { threw = true; }
ok("PU-05 잘못된 p256dh는 거부", threw);
threw = false; try { await encrypt("x".repeat(3001), uaPubB64, b64u(authSecret)); } catch { threw = true; }
ok("PU-06 너무 긴 내용은 거부", threw);

// 표준 문서의 예시 값(RFC 8291 부록 A)과 한 바이트도 다르지 않은지 — 내 복호화와 같은 실수를 하는 경우까지 잡음
{
  const asPub = unb64u("BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8");
  const privateKey = await subtle.importKey("jwk", { kty: "EC", crv: "P-256", x: b64u(asPub.slice(1, 33)), y: b64u(asPub.slice(33)), d: "yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw" }, { name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
  const publicKey = await subtle.importKey("raw", asPub, { name: "ECDH", namedCurve: "P-256" }, true, []);
  const out = await encrypt("When I grow up, I want to be a watermelon",
    "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4", "BTBZMqHH6r4Tts7J_aSIgg",
    { asKeyPair: { privateKey, publicKey }, salt: unb64u("DGv6ra1nlYgDCS1FRnbzlw") });
  ok("PU-07 RFC 8291 부록 A 예시와 똑같은 암호문", b64u(out) === "DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN");
}

// ---- 2) VAPID ----
const vk = await subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
const jwk = await subtle.exportKey("jwk", vk.privateKey);
const pubRaw = new Uint8Array(await subtle.exportKey("raw", vk.publicKey));
const vapid = await importVapid(b64u(pubRaw), jwk.d);
const ep = "https://web.push.apple.com/QAbc123";
const hdr = await vapidHeader(ep, vapid, "https://example.test/", Date.UTC(2026, 10, 18) );
const m = /^vapid t=([^.]+)\.([^.]+)\.([^,]+), k=(.+)$/.exec(hdr);
ok("PV-01 Authorization 형식 (vapid t=…, k=…)", !!m, hdr.slice(0, 40));
if (m) {
  const claims = JSON.parse(td.decode(unb64u(m[2])));
  ok("PV-02 aud = 푸시 서버 origin, sub 있음, 12시간 유효", claims.aud === "https://web.push.apple.com" && claims.sub === "https://example.test/" && claims.exp === Date.UTC(2026, 10, 18) / 1000 + 43200);
  const valid = await subtle.verify({ name: "ECDSA", hash: "SHA-256" }, vk.publicKey, unb64u(m[3]), te.encode(m[1] + "." + m[2]));
  ok("PV-03 서명이 VAPID 공개키로 검증됨", valid);
  ok("PV-04 k = 공개키(65바이트)", m[4] === b64u(pubRaw));
}
threw = false; try { await importVapid(b64u(pubRaw.slice(1)), jwk.d); } catch { threw = true; }
ok("PV-05 형식이 다른 키는 거부", threw);

// ---- 3) 푸시 주소 허용 목록 (SSRF) ----
const good = ["https://web.push.apple.com/abc", "https://fcm.googleapis.com/fcm/send/x", "https://updates.push.services.mozilla.com/wpush/v2/x", "https://wns2-par02p.notify.windows.com/w/?token=x"];
const bad = ["http://web.push.apple.com/abc", "https://web.push.apple.com.evil.test/x", "https://evil.test/web.push.apple.com", "https://169.254.169.254/latest", "https://localhost/x",
  "https://user:pw@web.push.apple.com/x", "https://web.push.apple.com:8443/x", "https://x.notify.windows.com.evil.test/", "javascript:alert(1)", "", null, "https://web.push.apple.com/" + "a".repeat(1100)];
ok("PS-01 브라우저 푸시 서버 4곳은 허용", good.every(allowedEndpoint), good.filter((x) => !allowedEndpoint(x)).join(" "));
ok("PS-02 그 밖의 주소(내부 IP · 비슷한 이름 · http · 포트 · 계정 포함)는 거부", bad.every((x) => !allowedEndpoint(x)), bad.filter(allowedEndpoint).join(" "));
let called = 0;
const r = await sendPush({ endpoint: "https://169.254.169.254/x", p256dh: uaPubB64, auth: b64u(authSecret) }, {}, vapid, "https://example.test/", { fetchFn: () => { called++; } });
ok("PS-03 허용 안 된 주소는 요청 자체를 안 보냄 (지울 대상으로 표시)", called === 0 && r.gone === true);
let seen;
const r2 = await sendPush({ endpoint: ep, p256dh: uaPubB64, auth: b64u(authSecret) }, { t: 1 }, vapid, "https://example.test/", { topic: "daily", fetchFn: async (u, o) => { seen = { u, o }; return { status: 201 }; } });
ok("PS-04 보낼 때 헤더 (aes128gcm · TTL · Topic · 리다이렉트 금지)", r2.ok && seen.o.headers["Content-Encoding"] === "aes128gcm" && seen.o.headers.TTL === "21600" && seen.o.headers.Topic === "daily" && seen.o.redirect === "error");
const r3 = await sendPush({ endpoint: ep, p256dh: uaPubB64, auth: b64u(authSecret) }, {}, vapid, "x", { fetchFn: async () => ({ status: 410 }) });
ok("PS-05 410(구독 끝남)이면 지울 대상", r3.gone && !r3.ok);

// ---- 4) 내일 요약 ----
const D = "2026-11-19";   // 목요일 (월=0 → 3)
const events = [
  { type: "lecture", title: "운영체제", days: [3], start: 540, end: 630 },
  { type: "lecture", title: "자료구조", days: [3], start: 780, end: 870, cat: "c2" },
  { type: "lecture", title: "끝난 강의", days: [3], start: 600, end: 660, until: "2026-11-01" },
  { type: "lecture", title: "아직 전", days: [3], start: 600, end: 660, from: "2026-12-01" },
  { type: "lecture", title: "다른 요일", days: [0], start: 600, end: 660 },
  { type: "appointment", title: "여행", date: "2026-11-18", endDate: "2026-11-20", allDay: true, start: 0, end: 1440 },
  { type: "appointment", title: "약속", date: D, start: 1140, end: 1200 },
  { type: "appointment", title: "다른 날", date: "2026-11-20", start: 600, end: 660 },
  { type: "appointment", title: "끝날짜 무시(종일 아님)", date: "2026-11-18", endDate: "2026-11-20", start: 600, end: 660 },
  { type: "hack", title: "형식 다름", date: D, start: 0, end: 60 }, null, "x",
  { type: "appointment", title: "시간 이상", date: D, start: 600, end: 500 },
];
const evs = eventsOn(events, D);
ok("PD-01 그날 일정: 요일 반복 · 기간 · 여러 날 종일 · 특정 날짜만", evs.map((e) => e.title).join(",") === "여행,운영체제,자료구조,약속", evs.map((e) => e.title).join(","));
ok("PD-02 숨긴 카테고리는 빠짐", eventsOn(events, D, { c2: true }).every((e) => e.title !== "자료구조"));
const todoCats = [{ id: "exam", pin: true }, { id: "home" }];
const todos = [
  { title: "중간고사", date: D, cat: "exam" }, { title: "과제 마감", date: D, cat: "exam" }, { title: "퀴즈", date: D, cat: "exam" },
  { title: "빨래", date: D, cat: "home" }, { title: "장보기", date: D }, { title: "끝냄", date: D, done: true }, { title: "다른 날", date: "2026-11-20" },
  { title: "\u0000줄\n바꿈\u0007", date: D },
];
const dg = buildDigest({ events, todos, todoCats }, D);
ok("PD-03 제목 = 내일 날짜 · 요일", dg.title === "내일 11월 19일 (목)", dg.title);
const lines = dg.body.split("\n");
ok("PD-04 시험 · 마감은 맨 위, 한 줄에 하나씩 [중요]", lines.slice(0, 3).join("|") === "[중요] 중간고사|[중요] 과제 마감|[중요] 퀴즈", lines.slice(0, 3).join("|"));
ok("PD-05 일정은 종일 먼저 · 시간순, 시작 – 끝, 한 줄에 하나씩 전부", lines.slice(3).join("|") === "종일 여행|09:00 – 10:30 운영체제|13:00 – 14:30 자료구조|19:00 – 20:00 약속", lines.slice(3).join("|"));
ok("PD-06 일반 할 일은 알림에 안 나옴 (달력 표시 카테고리만)", lines.length === 7 && !/할 일|빨래|장보기/.test(dg.body), dg.body);
ok("PD-07 제목의 제어 문자 · 줄바꿈은 공백으로 (알림 줄 깨짐 방지)", !/[\u0000-\u001f]/.test(buildDigest({ todos: [{ title: "a\nb\u0000c", date: D, cat: "exam" }], todoCats }, D).body.split("\n")[0].replace(/^\[중요\] /, "")));
ok("PD-08 아무것도 없으면 null (알림 안 보냄)", buildDigest({ events: [], todos: [{ title: "x", date: D, done: true }] }, D) === null);
ok("PD-09 일정만 1개", buildDigest({ events: [events[6]] }, D).body === "19:00 – 20:00 약속");
ok("PD-10 일반 할 일만 있으면 null (알림 안 보냄)", buildDigest({ todos: [{ title: "빨래", date: D, cat: "home" }, { title: "장보기", date: D }], todoCats }, D) === null);
ok("PD-11 반복 일정만 있어도 보냄", buildDigest({ events: [events[0]] }, D).body === "09:00 – 10:30 운영체제");
const skipLec = (skip) => buildDigest({ events: [{ ...events[0], skip }] }, D);
ok("PD-15 그 날만 뺀 반복 일정(휴강)은 알림에 안 나옴", skipLec([D]) === null);
ok("PD-16 다른 날을 뺐거나 값이 이상하면 그대로 나옴", [["2026-11-26"], "x", null, { a: 1 }].every((v) => skipLec(v)?.body === "09:00 – 10:30 운영체제"));
const many = Array.from({ length: 30 }, (_, i) => ({ type: "appointment", title: "일정".repeat(20) + i, date: D, start: i * 30, end: i * 30 + 20 }));
const big = buildDigest({ events: many }, D);
const bl = big.body.split("\n");
ok("PD-12 많으면 12줄까지, 마지막 줄 외 n", bl.length === MAX_LINES && bl[MAX_LINES - 1] === "외 19", `${bl.length} ${bl[bl.length - 1]}`);
ok("PD-14 가장 긴 본문도 서비스워커 표시 한도(700자) 안", big.body.length <= 700, String(big.body.length));
ok("PD-13 가장 긴 알림도 푸시 한 통(4KB)에 들어감", Buffer.byteLength(JSON.stringify(big)) < 3000, String(Buffer.byteLength(JSON.stringify(big))));

// ---- 5) 보낼 시각 · 시간대 ----
const at = (iso) => new Date(iso);
ok("PT-01 서울 21시", JSON.stringify(localNow("Asia/Seoul", at("2026-11-18T12:05:00Z"))) === JSON.stringify({ date: "2026-11-18", hour: 21 }));
ok("PT-02 서울 자정 넘김 (UTC는 전날)", localNow("Asia/Seoul", at("2026-11-18T15:30:00Z")).date === "2026-11-19");
ok("PT-03 이상한 시간대는 서울로", localNow("Not/AZone';--", at("2026-11-18T12:05:00Z")).hour === 21);
ok("PT-04 내일 날짜 (달 · 해 넘김)", addDay("2026-11-30") === "2026-12-01" && addDay("2026-12-31") === "2027-01-01" && addDay("2028-02-28") === "2028-02-29");
const L = { date: "2026-11-18", hour: 21 };
ok("PT-05 고른 시각이면 보냄", isDue({ hour: 21, last_sent: "2026-11-17" }, L));
ok("PT-06 오늘 이미 보냈으면 안 보냄", !isDue({ hour: 21, last_sent: "2026-11-18" }, L));
ok("PT-07 한 번 놓쳐도 2시간 안이면 보냄 · 그 뒤는 안 보냄", isDue({ hour: 19, last_sent: null }, L) && !isDue({ hour: 18, last_sent: null }, L));
ok("PT-08 고른 시각 전이면 안 보냄", !isDue({ hour: 22, last_sent: null }, L));

// 애플 실제 거절(B-34): Topic 헤더 → 400 BadWebPushTopic. 발송 함수는 Topic을 넘기지 않아야 함
const idx = (await import("node:fs")).readFileSync(new URL("../supabase/functions/daily-push/index.ts", import.meta.url), "utf8");
ok("PS-10 발송 함수가 Topic 헤더를 안 보냄 (애플 400 방지)", !/topic\s*:/i.test(idx.replace(/\/\/.*$/gm, "")));
const r5 = await sendPush({ endpoint: ep, p256dh: uaPubB64, auth: b64u(authSecret) }, {}, vapid, "x", { fetchFn: async () => new Response(JSON.stringify({ reason: "BadWebPushTopic" }), { status: 400 }) });
const r6 = await sendPush({ endpoint: ep, p256dh: uaPubB64, auth: b64u(authSecret) }, {}, vapid, "x", { fetchFn: async () => new Response("\"reason\":\"<b>x\"", { status: 400 }) });
ok("PS-11 거절 이유는 영문 이름만 꺼냄", r5.reason === "BadWebPushTopic" && !r5.ok && r6.reason === "");
console.log(`push 테스트: ${pass} 통과, ${fail} 실패`);
if (fail) process.exit(1);
