// 주간 플래너 서비스워커 — 오프라인 지원
// 앱을 바꿀 때는 아래 버전 숫자를 올리면 캐시가 갱신됩니다.
const CACHE = "planner-v74";
const ASSETS = [
  "./",
  "./index.html",
  "./manifest.webmanifest",
  "./icon-192.png",
  "./icon-512.png",
  "./apple-touch-icon.png",
  "./favicon-32.png",
  "./fonts/PretendardVariable.woff2"
];

// 설치: 앱 기본 파일을 캐시에 저장
self.addEventListener("install", (e) => {
  // cache: "reload" = 브라우저 HTTP 캐시(최대 10분)의 옛 파일을 새 캐시에 담지 않게 (v74)
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(ASSETS.map((u) => new Request(u, { cache: "reload" })))));
  self.skipWaiting();
});

// 활성화: 이전 버전 캐시 정리
self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))
    )
  );
  self.clients.claim();
});

// 요청 처리: 캐시 우선, 없으면 네트워크(성공 시 캐시에 저장)
self.addEventListener("fetch", (e) => {
  if (e.request.method !== "GET") return;
  // 앱 파일과 글꼴만 캐시. 서버(동기화)·공휴일 API 같은 다른 곳 요청은 항상 네트워크로
  const url = new URL(e.request.url);
  if (url.origin !== self.location.origin && url.hostname !== "cdn.jsdelivr.net") return;
  e.respondWith(
    caches.match(e.request).then((cached) => {
      if (cached) return cached;
      return fetch(e.request)
        .then((resp) => {
          const copy = resp.clone();
          caches.open(CACHE).then((c) => c.put(e.request, copy)).catch(() => {});
          return resp;
        })
        .catch(() => caches.match("./index.html"));
    })
  );
});

// 내일 알림: 서버(daily-push)가 보낸 요약을 알림으로 띄움 (내용은 이 기기 키로만 풀림)
self.addEventListener("push", (e) => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch (err) { d = {}; }
  const s = (v, n) => (typeof v === "string" ? v.slice(0, n) : "");
  const date = /^\d{4}-\d{2}-\d{2}$/.test(d.date) ? d.date : "";
  e.waitUntil(self.registration.showNotification(s(d.title, 60) || "주간 플래너", {
    body: s(d.body, 700),   // 한 줄에 하나씩 최대 12줄(줄당 54자 이하: "09:00 – 11:00 " + 제목 40자) 들어가는 길이
    icon: "./icon-192.png",
    tag: "daily", // 새 요약이 오면 이전 것을 대체
    data: { date },
  }));
});

// 알림을 누르면: 열린 앱이 있으면 그 날짜로 이동, 없으면 새로 열기
self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  const date = (e.notification.data && e.notification.data.date) || "";
  e.waitUntil(self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((list) => {
    for (const c of list) {
      if (new URL(c.url).origin === self.location.origin && "focus" in c) {
        c.postMessage({ type: "goto", date });
        return c.focus();
      }
    }
    return self.clients.openWindow("./" + (date ? "#d=" + date : ""));
  }));
});
