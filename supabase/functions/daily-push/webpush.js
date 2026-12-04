// 웹 푸시 보내기 — 외부 라이브러리 없이 WebCrypto만 사용 (Deno · Node 18+ · 브라우저 공통)
// - 내용 암호화: RFC 8291 (aes128gcm) → 푸시 중계 서버(애플 · 구글)는 내용을 못 읽음
// - 보내는 서버 확인: RFC 8292 (VAPID, ES256 JWT)
// 의존성을 두지 않은 이유: 서버에서 비밀키를 다루는 코드라 공급망(패키지 바꿔치기) 위험을 줄이려고
const te = new TextEncoder();
const subtle = globalThis.crypto.subtle;

export function b64u(buf) {
  const b = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  let s = "";
  for (let i = 0; i < b.length; i++) s += String.fromCharCode(b[i]);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
export function unb64u(s) {
  if (typeof s !== "string" || !/^[A-Za-z0-9_-]*$/.test(s)) throw new Error("base64url 형식이 아니에요");
  const p = s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4);
  const bin = atob(p);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
function cat(...parts) {
  const n = parts.reduce((a, p) => a + p.length, 0);
  const out = new Uint8Array(n);
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}
async function hmac(key, data) {
  const k = await subtle.importKey("raw", key, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return new Uint8Array(await subtle.sign("HMAC", k, data));
}

// 푸시를 받아도 되는 곳 — 브라우저 회사의 푸시 서버만 (임의 주소로 요청을 보내게 만드는 SSRF 방지)
const PUSH_HOSTS = [/^web\.push\.apple\.com$/, /^fcm\.googleapis\.com$/, /^updates\.push\.services\.mozilla\.com$/, /^[a-z0-9-]+\.notify\.windows\.com$/];
export function allowedEndpoint(ep) {
  if (typeof ep !== "string" || ep.length > 1024) return false;
  let u;
  try { u = new URL(ep); } catch (e) { return false; }
  return u.protocol === "https:" && !u.port && !u.username && !u.password && PUSH_HOSTS.some((re) => re.test(u.hostname));
}

// VAPID 키: 공개키 = 압축 안 한 P-256 점 65바이트, 비밀키 = d 32바이트 (둘 다 base64url)
export async function importVapid(publicB64, privateB64) {
  const pub = unb64u(publicB64), d = unb64u(privateB64);
  if (pub.length !== 65 || pub[0] !== 4 || d.length !== 32) throw new Error("VAPID 키 형식이 달라요");
  const jwk = { kty: "EC", crv: "P-256", x: b64u(pub.slice(1, 33)), y: b64u(pub.slice(33)), d: b64u(d), ext: false };
  const key = await subtle.importKey("jwk", jwk, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
  return { key, publicB64: b64u(pub) };
}

// 보내는 서버 확인용 토큰 (푸시 서버 주소마다, 12시간 유효)
export async function vapidHeader(endpoint, vapid, subject, now = Date.now()) {
  const aud = new URL(endpoint).origin;
  const head = b64u(te.encode(JSON.stringify({ typ: "JWT", alg: "ES256" })));
  const body = b64u(te.encode(JSON.stringify({ aud, exp: Math.floor(now / 1000) + 12 * 3600, sub: subject })));
  const sig = await subtle.sign({ name: "ECDSA", hash: "SHA-256" }, vapid.key, te.encode(head + "." + body));
  return `vapid t=${head}.${body}.${b64u(sig)}, k=${vapid.publicB64}`;
}

// RFC 8291 암호화 — 받는 기기의 공개키(p256dh)와 인증값(auth)으로만 풀 수 있음
export async function encrypt(plain, p256dhB64, authB64, opts = {}) {
  const ua = unb64u(p256dhB64), authSecret = unb64u(authB64);
  if (ua.length !== 65 || ua[0] !== 4) throw new Error("p256dh 형식이 달라요");
  if (authSecret.length !== 16) throw new Error("auth 형식이 달라요");
  const uaKey = await subtle.importKey("raw", ua, { name: "ECDH", namedCurve: "P-256" }, false, []);
  const as = opts.asKeyPair || await subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
  const asPub = new Uint8Array(await subtle.exportKey("raw", as.publicKey));
  const ecdh = new Uint8Array(await subtle.deriveBits({ name: "ECDH", public: uaKey }, as.privateKey, 256));
  const prkKey = await hmac(authSecret, ecdh);
  const ikm = (await hmac(prkKey, cat(te.encode("WebPush: info\0"), ua, asPub, new Uint8Array([1])))).slice(0, 32);
  const salt = opts.salt || globalThis.crypto.getRandomValues(new Uint8Array(16));
  const prk = await hmac(salt, ikm);
  const cek = (await hmac(prk, cat(te.encode("Content-Encoding: aes128gcm\0"), new Uint8Array([1])))).slice(0, 16);
  const nonce = (await hmac(prk, cat(te.encode("Content-Encoding: nonce\0"), new Uint8Array([1])))).slice(0, 12);
  const data = typeof plain === "string" ? te.encode(plain) : plain;
  if (data.length > 3000) throw new Error("내용이 너무 길어요");
  const aes = await subtle.importKey("raw", cek, { name: "AES-GCM" }, false, ["encrypt"]);
  const ct = new Uint8Array(await subtle.encrypt({ name: "AES-GCM", iv: nonce }, aes, cat(data, new Uint8Array([2]))));
  const rs = new Uint8Array([0, 0, 0x10, 0]);   // 레코드 크기 4096
  return cat(salt, rs, new Uint8Array([asPub.length]), asPub, ct);
}

// 한 기기에 보내기. 결과: { ok, gone(구독이 없어짐 → 지워야 함), status }
export async function sendPush(sub, payload, vapid, subject, { ttl = 6 * 3600, fetchFn = fetch, topic } = {}) {
  if (!allowedEndpoint(sub.endpoint)) return { ok: false, gone: true, status: 0 };
  const body = await encrypt(JSON.stringify(payload), sub.p256dh, sub.auth);
  const headers = {
    Authorization: await vapidHeader(sub.endpoint, vapid, subject),
    "Content-Encoding": "aes128gcm",
    "Content-Type": "application/octet-stream",
    TTL: String(ttl),
    Urgency: "normal",
  };
  if (topic) headers.Topic = topic;   // 같은 topic이면 아직 안 받은 이전 알림을 대체
  const r = await fetchFn(sub.endpoint, { method: "POST", headers, body, redirect: "error" });
  const ok = r.status >= 200 && r.status < 300;
  // 거절 이유: 애플은 {"reason":"BadTopic"} 같은 이름을 줌 → 영문 이름만 꺼냄(그 외 본문은 버림)
  let reason = "";
  if (!ok && typeof r.text === "function") {
    const t = await r.text().catch(() => "");
    reason = (/"reason"\s*:\s*"([A-Za-z]{1,40})"/.exec(t) || [])[1] || "";
  }
  return { ok, gone: r.status === 404 || r.status === 410, status: r.status, reason };
}
