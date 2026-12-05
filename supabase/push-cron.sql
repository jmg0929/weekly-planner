-- 내일 알림: 매시 정각에 daily-push 함수를 부르는 예약 (Supabase 대시보드 → SQL Editor에서 한 번 실행)
-- 쉬운 설명: docs/12-알림-구조.md
--
-- 실행 전에 (순서 중요)
--   1) 비밀값은 SQL에 쓰지 말고 대시보드에서 넣기 → SQL 기록에 안 남음
--        Integrations → Vault → Add new secret   이름: daily_push_secret
--        Edge Functions → Secrets                이름: CRON_SECRET
--      두 값은 **똑같아야** 함 (다르면 함수가 401 {"error":"secret"})
--   2) 아래 <프로젝트-주소>를 바꿔 넣기   예) abcd1234.supabase.co   (Project Settings → API)
create extension if not exists pg_cron;   -- 예약 실행
create extension if not exists pg_net;    -- DB에서 HTTP 요청

-- 매시 정각: 알림 시각이 정시(18~23시)만이라 15분마다 돌 필요 없음 (하루 24번)
-- 정각 실행이 실패해도 함수의 "고른 시각부터 2시간 안" 규칙으로 다음 정각에 다시 시도
select cron.schedule(
  'daily-push',
  '0 * * * *',
  $$
  select net.http_post(
    url := 'https://<프로젝트-주소>/functions/v1/daily-push',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-cron-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'daily_push_secret')
    ),
    body := '{"mode":"cron"}'::jsonb,
    timeout_milliseconds := 30000
  );
  $$
);

-- 이미 만든 예약의 주기만 바꾸기 (예: 예전 15분 → 정각):   select cron.alter_job(<jobid>, schedule := '0 * * * *');
-- 예약 목록:   select jobid, jobname, schedule, active from cron.job;
-- 실행 기록:   select status, return_message, start_time from cron.job_run_details order by start_time desc limit 5;
-- 함수 응답:   select created, status_code, content from net._http_response order by created desc limit 5;
--              200 {}        = 정상 (이번 정각엔 보낼 기기 없음)
--              200 {"ok":1}  = 1대에 보냄,  {"empty":1} = 내일 일정 없어서 안 보냄,  {"fail":1} = 푸시 서버 거절 (함수 Logs에 이유)
--              401 {"error":"secret"} = Vault 값 ≠ 함수 Secrets 값
-- 멈추기:     select cron.unschedule('daily-push');
