-- 주간 플래너: 서버 저장용 테이블 + "본인 데이터만" 접근 규칙
-- Supabase 대시보드 → SQL Editor 에 붙여넣고 Run. 여러 번 실행해도 안전함.

-- 일정 / 카테고리: 한 줄 = 한 항목. data 에 앱의 일정·카테고리 객체를 그대로 저장
create table if not exists public.events (
  user_id    uuid    not null default auth.uid() references auth.users (id) on delete cascade,
  id         text    not null check (char_length(id) between 1 and 40),
  data       jsonb   not null check (pg_column_size(data) < 8192),
  deleted    boolean not null default false,   -- 지운 일정도 표시만 남겨서 다른 기기에서도 지워지게
  updated_at bigint  not null,                 -- 기기에서 고친 시각 (ms)
  primary key (user_id, id)
);

create table if not exists public.categories (
  user_id    uuid    not null default auth.uid() references auth.users (id) on delete cascade,
  id         text    not null check (char_length(id) between 1 and 40),
  data       jsonb   not null check (pg_column_size(data) < 8192),
  deleted    boolean not null default false,
  updated_at bigint  not null,
  primary key (user_id, id)
);

-- 숨긴 카테고리 같은 설정 (사용자당 한 줄)
create table if not exists public.prefs (
  user_id    uuid   primary key default auth.uid() references auth.users (id) on delete cascade,
  data       jsonb  not null default '{}'::jsonb check (pg_column_size(data) < 8192),
  updated_at bigint not null default 0
);

-- 본인 것만 읽고 쓰기 (RLS)
alter table public.events     enable row level security;
alter table public.categories enable row level security;
alter table public.prefs      enable row level security;

drop policy if exists "own rows" on public.events;
drop policy if exists "own rows" on public.categories;
drop policy if exists "own rows" on public.prefs;
create policy "own rows" on public.events     for all to authenticated
  using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
create policy "own rows" on public.categories for all to authenticated
  using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
create policy "own rows" on public.prefs      for all to authenticated
  using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);

-- 오래된 기기가 더 새 내용을 덮어쓰지 않게: 예전 시각의 수정이면 무시
create or replace function public.keep_newer() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.updated_at < old.updated_at then
    return old;
  end if;
  return new;
end $$;

drop trigger if exists keep_newer on public.events;
drop trigger if exists keep_newer on public.categories;
drop trigger if exists keep_newer on public.prefs;
create trigger keep_newer before update on public.events     for each row execute function public.keep_newer();
create trigger keep_newer before update on public.categories for each row execute function public.keep_newer();
create trigger keep_newer before update on public.prefs      for each row execute function public.keep_newer();

-- ============================================================
-- 할 일(체크리스트) — 2026-11-04 추가. 이 부분만 따로 실행해도 됨
-- ============================================================
create table if not exists public.todos (
  user_id    uuid    not null default auth.uid() references auth.users (id) on delete cascade,
  id         text    not null check (char_length(id) between 1 and 40),
  data       jsonb   not null check (pg_column_size(data) < 8192),   -- {id,title,cat,date,done,doneAt,at}
  deleted    boolean not null default false,
  updated_at bigint  not null,
  primary key (user_id, id)
);
alter table public.todos enable row level security;
drop policy if exists "own rows" on public.todos;
create policy "own rows" on public.todos for all to authenticated
  using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
drop trigger if exists keep_newer on public.todos;
create trigger keep_newer before update on public.todos for each row execute function public.keep_newer();

-- 할 일 카테고리 (일정 카테고리와 따로) — 2026-11-04 추가
create table if not exists public.todo_categories (
  user_id    uuid    not null default auth.uid() references auth.users (id) on delete cascade,
  id         text    not null check (char_length(id) between 1 and 40),
  data       jsonb   not null check (pg_column_size(data) < 8192),   -- {id,name,color,emoji,pin}
  deleted    boolean not null default false,
  updated_at bigint  not null,
  primary key (user_id, id)
);
alter table public.todo_categories enable row level security;
drop policy if exists "own rows" on public.todo_categories;
create policy "own rows" on public.todo_categories for all to authenticated
  using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
drop trigger if exists keep_newer on public.todo_categories;
create trigger keep_newer before update on public.todo_categories for each row execute function public.keep_newer();

-- ============================================================
-- 내일 알림(웹 푸시) 받을 기기 — 2026-11-18 추가. 이 부분만 따로 실행해도 됨
-- 한 줄 = 한 기기의 푸시 구독. 일정 내용은 여기 없고, 보낼 때 서버 함수(daily-push)가 만듦
-- ============================================================
create table if not exists public.push_subs (
  user_id    uuid        not null default auth.uid() references auth.users (id) on delete cascade,
  -- 브라우저 회사의 푸시 서버 주소만 (서버가 이 주소로 요청을 보내므로 임의 주소 차단 — SSRF 방지)
  endpoint   text        not null check (char_length(endpoint) <= 1024 and endpoint ~ '^https://(web\.push\.apple\.com|fcm\.googleapis\.com|updates\.push\.services\.mozilla\.com|[a-z0-9-]+\.notify\.windows\.com)/'),
  p256dh     text        not null check (p256dh ~ '^[A-Za-z0-9_-]{87}$'),   -- 기기 공개키 65바이트
  auth       text        not null check (auth ~ '^[A-Za-z0-9_-]{22}$'),     -- 기기 인증값 16바이트
  hour       smallint    not null default 21 check (hour between 0 and 23), -- 몇 시에 받을지 (기기 시간대 기준)
  tz         text        not null default 'Asia/Seoul' check (tz ~ '^[A-Za-z_]+(/[A-Za-z0-9_+-]+){0,2}$'),
  last_sent  date,                                                          -- 서버만 씀: 마지막으로 보낸 날
  last_test  timestamptz,                                                   -- 서버만 씀: 테스트 버튼 1분 제한
  created_at timestamptz not null default now(),
  primary key (user_id, endpoint)
);
alter table public.push_subs enable row level security;
drop policy if exists "own rows" on public.push_subs;
create policy "own rows" on public.push_subs for all to authenticated
  using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);

-- 열 단위 권한: 앱은 구독 정보와 시각만 쓸 수 있음. 보낸 기록(last_sent · last_test)은 못 바꿈 → 테스트 제한 우회 불가
revoke all on public.push_subs from anon, authenticated;
grant select, delete on public.push_subs to authenticated;
grant insert (endpoint, p256dh, auth, hour, tz) on public.push_subs to authenticated;
grant update (endpoint, p256dh, auth, hour, tz) on public.push_subs to authenticated;

-- 한 사람당 기기 10대까지 (표를 무한히 채우는 남용 방지)
create or replace function public.push_subs_limit() returns trigger
language plpgsql set search_path = '' as $$
begin
  if (select count(*) from public.push_subs where user_id = new.user_id and endpoint <> new.endpoint) >= 10 then
    raise exception 'push_subs: 기기는 10대까지' using errcode = 'P0001';
  end if;
  return new;
end $$;
drop trigger if exists push_subs_limit on public.push_subs;
create trigger push_subs_limit before insert on public.push_subs for each row execute function public.push_subs_limit();
