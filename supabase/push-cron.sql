-- 내일 알림: 15분마다 daily-push 함수를 부르는 스케줄 (Supabase 대시보드 → SQL Editor에서 한 번 실행)
-- 실행 전에 아래 두 곳을 바꿔 넣기:
--   <프로젝트-주소>   예) abcd1234.supabase.co   (대시보드 → Project Settings → API)
--   <CRON_SECRET>     scripts/gen-push-keys.js가 만든 파일의 CRON_SECRET 값 (함수 Secrets에 넣은 것과 같은 값)
-- 비밀값은 Vault(암호화 저장소)에 넣고 스케줄은 이름으로 꺼내 씀 → SQL 기록에 비밀값이 남지 않게, 실행 후 이 창은 저장하지 말기
create extension if not exists pg_cron;
create extension if not exists pg_net;

-- 아래 한 줄 대신 대시보드 → Integrations → Vault → Add new secret (이름 daily_push_secret)으로 넣어도 됨 — 그러면 SQL에 비밀값이 아예 안 들어감
select vault.create_secret('<CRON_SECRET>', 'daily_push_secret', '내일 알림 스케줄 → daily-push 함수 인증');

select cron.schedule(
  'daily-push',
  '*/15 * * * *',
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

-- 확인:   select * from cron.job_run_details where jobid = (select jobid from cron.job where jobname = 'daily-push') order by start_time desc limit 5;
-- 응답:   select status_code, content from net._http_response order by created desc limit 5;
-- 멈추기: select cron.unschedule('daily-push');
