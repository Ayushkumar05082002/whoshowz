-- =============================================================================
-- Events: scheduled jobs (hosted Supabase only)
--
--   events-expire-holds  every 5 min  unpaid holds past their 15 minutes → expired (SQL only)
--   events-run-jobs      every 5 min  POST /v1/internal/jobs/run on the `api` Edge Function:
--                                     sends queued refunds and asks Razorpay about holds that
--                                     ran out without a recorded payment (a missed webhook)
--
-- The HTTP job reads two Vault secrets, set once per project (docs/events-ops.md):
--   project_url      https://<project-ref>.supabase.co
--   internal_secret  the same value as the function's INTERNAL_SECRET
-- Until both exist it does nothing. Each block is skipped where its extensions aren't available
-- (e.g. the PGlite test harness).
-- =============================================================================

create or replace function private.call_jobs_endpoint()
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_url    text;
  v_secret text;
begin
  execute $q$select decrypted_secret from vault.decrypted_secrets where name = 'project_url'$q$ into v_url;
  execute $q$select decrypted_secret from vault.decrypted_secrets where name = 'internal_secret'$q$ into v_secret;
  if v_url is null or v_secret is null then
    return null; -- not configured yet
  end if;
  return net.http_post(
    url := rtrim(v_url, '/') || '/functions/v1/api/v1/internal/jobs/run',
    body := '{}'::jsonb,
    headers := jsonb_build_object('content-type', 'application/json', 'x-internal-secret', v_secret),
    timeout_milliseconds := 25000
  );
end;
$$;

revoke all on function private.call_jobs_endpoint() from public, anon, authenticated;

do $$
begin
  if exists (select 1 from pg_available_extensions where name = 'pg_cron') then
    create extension if not exists pg_cron with schema pg_catalog;
    perform cron.unschedule(jobid) from cron.job where jobname = 'events-expire-holds';
    perform cron.schedule('events-expire-holds', '*/5 * * * *', 'select private.expire_holds()');
  end if;
end;
$$;

do $$
begin
  if exists (select 1 from pg_available_extensions where name = 'pg_cron')
     and exists (select 1 from pg_available_extensions where name = 'pg_net')
     and exists (select 1 from pg_namespace where nspname = 'vault') then
    create extension if not exists pg_cron with schema pg_catalog;
    create extension if not exists pg_net with schema extensions;
    perform cron.unschedule(jobid) from cron.job where jobname = 'events-run-jobs';
    perform cron.schedule('events-run-jobs', '*/5 * * * *', 'select private.call_jobs_endpoint()');
  end if;
end;
$$;
