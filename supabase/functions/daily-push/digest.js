// 내일 요약 만들기 — 앱(index.html)의 eventsForDate · 할 일 규칙과 같게
// 입력은 서버에 저장된 행의 data(jsonb) 그대로라 믿지 않고 형식을 다시 확인
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/, ID_RE = /^[A-Za-z0-9_-]{1,40}$/;
const WD = ["월", "화", "수", "목", "금", "토", "일"];
const str = (v, max) => (typeof v === "string" ? v.replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, max) : "");

// 시간대(tz) 기준 오늘 날짜 · 시 (예: "Asia/Seoul" → { date:"2026-11-18", hour:21 })
export function localNow(tz, now = new Date()) {
  let f;
  try { f = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23" }); }
  catch (e) { f = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Seoul", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23" }); }
  const p = {};
  for (const x of f.formatToParts(now)) p[x.type] = x.value;
  return { date: `${p.year}-${p.month}-${p.day}`, hour: +p.hour % 24 };
}
export function addDay(ds, n = 1) {
  const [y, m, d] = ds.split("-").map(Number);
  const t = new Date(Date.UTC(y, m - 1, d + n));
  return t.toISOString().slice(0, 10);
}
const wdOf = (ds) => (new Date(ds + "T00:00:00Z").getUTCDay() + 6) % 7;   // 월=0 … 일=6 (앱과 같음)
export const MAX_LINES = 12;
const hm = (m) => String(Math.floor(m / 60)).padStart(2, "0") + ":" + String(m % 60).padStart(2, "0");   // 540 → "09:00"
export const PIN_MARK = "[중요] ";   // 시험 · 마감 줄 앞 (앱 미리 보기와 같음)

// 이 시각(로컬 시)에 보낼 차례인지: 고른 시각부터 2시간 안, 오늘 아직 안 보냄 (한 번 놓쳐도 다음 실행에서 보냄)
export function isDue(sub, local) {
  const h = +sub.hour;
  return Number.isInteger(h) && local.hour >= h && local.hour <= h + 2 && sub.last_sent !== local.date;
}

export function eventsOn(events, ds, hidden = {}) {
  const wday = wdOf(ds), out = [];
  for (const e of events) {
    if (!e || typeof e !== "object") continue;
    if (ID_RE.test(e.cat) && hidden[e.cat] === true) continue;   // 숨긴 카테고리
    const st = +e.start, en = +e.end;
    if (!Number.isFinite(st) || !Number.isFinite(en) || st < 0 || en > 1440 || en <= st) continue;
    if (e.type === "lecture") {
      if (!Array.isArray(e.days) || !e.days.includes(wday)) continue;
      if (DATE_RE.test(e.from) && ds < e.from) continue;
      if (DATE_RE.test(e.until) && ds > e.until) continue;
      if (Array.isArray(e.skip) && e.skip.includes(ds)) continue;   // 이 날만 뺌 (휴강)
    } else if (e.type === "appointment") {
      if (!DATE_RE.test(e.date)) continue;
      const end = e.allDay === true && DATE_RE.test(e.endDate) ? e.endDate : e.date;
      if (!(ds >= e.date && ds <= end)) continue;
    } else continue;
    out.push({ title: str(e.title, 40) || "제목 없음", start: st, end: en, allDay: e.allDay === true });
  }
  return out.sort((a, b) => (b.allDay ? 1 : 0) - (a.allDay ? 1 : 0) || a.start - b.start);
}

// 알림 내용: 없으면 null (보내지 않음)
// 예) 제목 "내일 11월 19일 (목)" / 내용 "[중요] 중간고사\n09:00 – 10:30 운영체제\n13:00 – 14:30 자료구조" — 한 줄에 하나씩
// 일정 = 반복(요일) 일정 + 특정 날짜 일정, 할 일 = 달력에 표시하는 카테고리(시험 · 마감 등)만. 일반 할 일은 넣지 않음
export function buildDigest({ events = [], todos = [], todoCats = [], hidden = {} }, ds) {
  const pinCat = {};
  for (const c of todoCats) if (c && ID_RE.test(c.id) && c.pin === true) pinCat[c.id] = true;
  const evs = eventsOn(events, ds, hidden);
  const pins = [];
  for (const t of todos) {
    if (!t || typeof t !== "object" || t.date !== ds || t.done === true) continue;
    if (!(ID_RE.test(t.cat) && pinCat[t.cat])) continue;   // 달력 표시 카테고리만
    const title = str(t.title, 40);
    if (title) pins.push(title);
  }
  if (!evs.length && !pins.length) return null;

  // 한 줄에 하나씩: 시험 · 마감([중요]) 먼저, 그다음 일정(시작 – 끝) 시간순. 푸시 한 통 크기(4KB) 때문에 MAX_LINES 넘으면 마지막 줄 "외 n"
  const all = pins.map((t) => PIN_MARK + t).concat(evs.map((e) => (e.allDay ? "종일 " : hm(e.start) + " – " + hm(e.end) + " ") + e.title));
  const lines = all.length > MAX_LINES ? all.slice(0, MAX_LINES - 1).concat(`외 ${all.length - MAX_LINES + 1}`) : all;
  const [, m, d] = ds.split("-").map(Number);
  return { title: `내일 ${m}월 ${d}일 (${WD[wdOf(ds)]})`, body: lines.join("\n"), date: ds };
}
