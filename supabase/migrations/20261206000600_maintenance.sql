-- =============================================================================
-- Maintenance: stale anonymous-user cleanup + a funnel view for the team
-- =============================================================================

-- Anonymous sessions are created the moment someone opens Froggy. Ones that went quiet for
-- 30 days without ever submitting are deleted (cascades to their profile/response/answers).
-- Anonymous users who DID submit are kept: their answers still matter on that device.
create or replace function private.cleanup_anonymous_users(p_idle interval default interval '30 days')
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_deleted integer;
begin
  with doomed as (
    select u.id
    from auth.users u
    where u.is_anonymous
      and coalesce(u.last_sign_in_at, u.created_at) < now() - p_idle
      and not exists (
        select 1 from public.responses r
        where r.user_id = u.id
          and (r.status = 'submitted' or r.last_activity_at >= now() - p_idle)
      )
  )
  delete from auth.users u
  using doomed d
  where u.id = d.id;

  get diagnostics v_deleted = row_count;
  return v_deleted;
end;
$$;

revoke all on function private.cleanup_anonymous_users(interval) from public, anon, authenticated;

-- Nightly at 02:47 IST (21:17 UTC). pg_cron is available on hosted Supabase; skipped where it
-- isn't (e.g. the PGlite test harness).
do $$
begin
  if exists (select 1 from pg_available_extensions where name = 'pg_cron') then
    create extension if not exists pg_cron with schema pg_catalog;
    perform cron.unschedule(jobid) from cron.job where jobname = 'froggy-cleanup-anonymous-users';
    perform cron.schedule(
      'froggy-cleanup-anonymous-users',
      '17 21 * * *',
      'select private.cleanup_anonymous_users()'
    );
  end if;
end;
$$;

-- Where do people drop off? One row per question of every questionnaire version.
--   answered      how many responses answered it
--   stalled_here  in-progress responses whose resume pointer sits on it, idle for > 1 hour
create or replace view private.funnel
with (security_invoker = true)
as
select
  qn.slug,
  qn.version,
  q.position,
  q.key,
  (select count(*) from public.answers a where a.question_id = q.id) as answered,
  (select count(*)
     from public.responses r
    where r.questionnaire_id = qn.id
      and r.status = 'in_progress'
      and r.current_question_key = q.key
      and r.last_activity_at < now() - interval '1 hour') as stalled_here
from public.questions q
join public.questionnaires qn on qn.id = q.questionnaire_id;

revoke all on private.funnel from public, anon, authenticated;
comment on view private.funnel is 'Per-question completion + drop-off. Query from the SQL editor: select * from private.funnel order by version, position;';
