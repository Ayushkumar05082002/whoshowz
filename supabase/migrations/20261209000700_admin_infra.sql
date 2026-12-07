-- =============================================================================
-- hq infrastructure (hosted Supabase only; each block is skipped where it can't run, e.g. PGlite)
--
--   storage bucket `media`  public images hq uploads: event, venue, banner and category covers.
--                           1 MB, WebP/JPEG/PNG only. Uploads go through one-time signed URLs that
--                           the Edge Function hands out (POST /v1/admin/uploads, staff only), so
--                           there are no client upload policies.
--   events-run-jobs         now every minute (it will also send messages; each sub-job is cheap
--                           when there's nothing to do)
-- =============================================================================

do $$
begin
  if to_regclass('storage.buckets') is not null then
    execute $q$
      insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
      values ('media', 'media', true, 1048576, array['image/webp', 'image/jpeg', 'image/png'])
      on conflict (id) do update
        set public = excluded.public,
            file_size_limit = excluded.file_size_limit,
            allowed_mime_types = excluded.allowed_mime_types
    $q$;
  end if;
end;
$$;

do $$
begin
  if exists (select 1 from pg_available_extensions where name = 'pg_cron')
     and exists (select 1 from pg_available_extensions where name = 'pg_net')
     and exists (select 1 from pg_namespace where nspname = 'vault') then
    create extension if not exists pg_cron with schema pg_catalog;
    perform cron.unschedule(jobid) from cron.job where jobname = 'events-run-jobs';
    perform cron.schedule('events-run-jobs', '* * * * *', 'select private.call_jobs_endpoint()');
  end if;
end;
$$;
