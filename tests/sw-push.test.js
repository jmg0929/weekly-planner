// 실행: node tests/sw-push.test.js sw.js   (서비스워커의 알림 표시 · 알림 누르기)
// sw.js를 수정 없이 불러와서 가짜 self로 push · notificationclick 이벤트를 보냄
"use strict";
const fs = require("fs"), vm = require("vm");
const src = fs.readFileSync(process.argv[2] || "sw.js", "utf8");
const listeners = {}, shown = [], posted = [], opened = [];
let focused = 0, clientList = [];
const ctx = {
  self: {
    location: { origin: "https://jmg0929.github.io" },
    addEventListener: (t, f) => (listeners[t] = f), skipWaiting() {},
    registration: { showNotification: (title, opt) => { shown.push({ title, opt }); return Promise.resolve(); } },
    clients: { claim() {}, matchAll: () => Promise.resolve(clientList), openWindow: (u) => { opened.push(u); return Promise.resolve(); } },
  },
  caches: {}, fetch() {}, URL, console, Promise,
};
vm.createContext(ctx); vm.runInContext(src, ctx);

let fail = 0;
const ok = (name, c, d) => { if (!c) { fail++; console.log("FAIL  " + name + (d ? "  — " + d : "")); } else console.log("ok    " + name); };
async function push(data) {
  let p; shown.length = 0;
  listeners.push({ data: data === undefined ? null : { json: () => (typeof data === "string" ? JSON.parse(data) : data) }, waitUntil: (x) => (p = x) });
  await p; return shown[0];
}
async function click(date) {
  let p; let closed = false;
  listeners.notificationclick({ notification: { data: { date }, close: () => (closed = true) }, waitUntil: (x) => (p = x) });
  await p; return closed;
}
(async () => {
  let n = await push({ title: "내일 11월 19일 (목)", body: "D-1 중간고사\n할 일 2", date: "2026-11-19" });
  ok("SP-01 받은 요약을 그대로 알림으로 (제목 · 내용 · 같은 tag로 대체)", n.title === "내일 11월 19일 (목)" && n.opt.body === "D-1 중간고사\n할 일 2" && n.opt.tag === "daily" && n.opt.data.date === "2026-11-19");
  n = await push(undefined);
  ok("SP-02 내용이 없어도 알림은 띄움 (아이폰은 안 띄우면 구독을 끊음)", n && n.title === "주간 플래너");
  n = await push("not json{");
  ok("SP-03 형식이 깨진 내용 → 기본 알림", n && n.title === "주간 플래너" && n.opt.body === "");
  n = await push({ title: { x: 1 }, body: 5, date: "javascript:alert(1)" });
  ok("SP-04 문자열이 아닌 값 · 이상한 날짜는 버림", n.title === "주간 플래너" && n.opt.body === "" && n.opt.data.date === "");
  n = await push({ title: "가".repeat(200), body: "나".repeat(1000) });
  ok("SP-05 길이 제한 (제목 60 · 내용 700 — 12줄 요약이 안 잘림)", n.title.length === 60 && n.opt.body.length === 700);

  clientList = [];
  ok("SP-06 열린 앱이 없으면 그 날짜로 새로 열기", (await click("2026-11-19")) && opened.pop() === "./#d=2026-11-19");
  await click("");
  ok("SP-07 날짜 없으면 그냥 열기", opened.pop() === "./");
  clientList = [{ url: "https://evil.test/", focus: () => { focused++; }, postMessage: (m) => posted.push(["evil", m]) },
    { url: "https://jmg0929.github.io/weekly-planner/", focus: () => { focused++; return Promise.resolve(); }, postMessage: (m) => posted.push(["app", m]) }];
  await click("2026-11-19");
  ok("SP-08 열린 앱이 있으면 그 창으로 이동 메시지 (다른 출처 창은 건너뜀)", posted.length === 1 && posted[0][0] === "app" && posted[0][1].type === "goto" && posted[0][1].date === "2026-11-19" && focused === 1 && opened.length === 0);
  console.log(fail ? `sw-push: ${fail} 실패` : "sw-push: 모두 통과");
  process.exit(fail ? 1 : 0);
})();
