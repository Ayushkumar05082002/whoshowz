-- hq insights: dashboard numbers + attention lists, analytics in Indian days, system status.

create temp table _i (k text primary key, v uuid);
grant all on _i to public;
create function pg_temp.i(p_key text) returns uuid language sql as $$ select v from _i where k = p_key $$;

insert into _i values ('ops', pg_temp.new_user('ops@whoshowz.in', false));
insert into _i values ('support', pg_temp.new_user('support@whoshowz.in', false));
insert into private.staff (user_id, role) values (pg_temp.i('ops'), 'ops'), (pg_temp.i('support'), 'support');

create function pg_temp.person() returns uuid
language plpgsql as $$
declare
  v_user uuid := pg_temp.new_user();
  v_resp uuid;
begin
  perform pg_temp.make_ready(v_user);
  perform api.start_response(v_user);
  select id into v_resp from public.responses where user_id = v_user;
  perform pg_temp.answer_all(v_user, v_resp, '{}');
  perform api.submit_response(v_user, v_resp);
  return v_user;
end;
$$;

-- a small table closing within 48 h with one seat (below its minimum of 4), venue drop within 24 h
with e as (
  insert into public.events (slug, city_slug, kind, format, title, area, starts_at, capacity, min_seats, status)
  values ('insight-soon', 'new-delhi-ncr', 'matched', 'drinks', 'soon table', 'saket', now() + interval '30 hours', 6, 4, 'published')
  returning id)
insert into _i select 'soon', id from e;
insert into _i values ('p1', pg_temp.person());
select api.hold_seat(pg_temp.i('p1'), pg_temp.i('soon'), 'instagram');
update public.bookings set status = 'confirmed', confirmed_at = now() where user_id = pg_temp.i('p1');

-- ---------------------------------------------------------------- dashboard
select pg_temp.throws($$ select api.admin_analytics(pg_temp.i('support'), now() - interval '7 days', now()) $$, 'WS403', 'support has no analytics');
select pg_temp.lives($$ select api.admin_dashboard(pg_temp.i('support')) $$, '… but sees the dashboard');
select pg_temp.is((api.admin_dashboard(pg_temp.i('ops')) -> 'kpis' -> 'seats_booked' ->> 'current')::int, 1, 'seats booked this week');
select pg_temp.is((api.admin_dashboard(pg_temp.i('ops')) -> 'kpis' -> 'quiz_completions' ->> 'current')::int, 1, 'quiz completions this week');
select pg_temp.is((api.admin_dashboard(pg_temp.i('ops')) -> 'kpis' -> 'upcoming' ->> 'events')::int, 1, 'upcoming events');
select pg_temp.is(jsonb_array_length(api.admin_dashboard(pg_temp.i('ops')) -> 'series'), 14, 'fourteen days of sparkline');
select pg_temp.is((api.admin_dashboard(pg_temp.i('ops')) -> 'series' -> 13 ->> 'day')::date, private.ist_day(now()), '… ending today (IST)');
select pg_temp.is((api.admin_dashboard(pg_temp.i('ops')) -> 'attention' -> 'below_min' -> 0 ->> 'title'), 'soon table',
  'attention: a table closing soon below its minimum');
select pg_temp.is((api.admin_dashboard(pg_temp.i('ops')) -> 'attention' -> 'pods_pending' -> 0 ->> 'pods'), 'none',
  'attention: a venue drop within 24 h without final pods');
select pg_temp.is((api.admin_dashboard(pg_temp.i('ops'), 'gurgaon') -> 'kpis' -> 'upcoming' ->> 'events')::int, 0, 'the city filter applies');
select pg_temp.ok(exists (select 1 from jsonb_array_elements(api.admin_dashboard(pg_temp.i('ops')) -> 'activity') a where a ->> 'kind' = 'booking'),
  'activity includes bookings');

-- ---------------------------------------------------------------- analytics
select pg_temp.is(private.ist_day('2026-12-07 20:00+00'), '2026-12-08'::date, '20:00 UTC is the next day in India');
select pg_temp.is((select count(*)::int from private.ist_days('2026-12-01 00:00+05:30', '2026-12-08 00:00+05:30')), 7, 'a week is seven IST days');
select pg_temp.throws($$ select api.admin_analytics(pg_temp.i('ops'), now(), now() - interval '1 day') $$, 'WS422', 'from must be before to');
select pg_temp.throws($$ select api.admin_analytics(pg_temp.i('ops'), now() - interval '2 years', now()) $$, 'WS422', 'ranges are capped');
select pg_temp.is((api.admin_analytics(pg_temp.i('ops'), now() - interval '7 days', now() + interval '7 days') -> 'funnel' ->> 'confirmed')::int, 1,
  'funnel: confirmed');
select pg_temp.is((api.admin_analytics(pg_temp.i('ops'), now() - interval '7 days', now() + interval '7 days') -> 'funnel' -> 'by_source' -> 0 ->> 'source'),
  'instagram', 'funnel: by source');
select pg_temp.is((api.admin_analytics(pg_temp.i('ops'), now() - interval '7 days', now() + interval '7 days') -> 'events' -> 'by_format' -> 0 ->> 'format'),
  'drinks', 'events by format');
select pg_temp.is((api.admin_analytics(pg_temp.i('ops'), now() - interval '7 days', now() + interval '7 days') -> 'audience' -> 'archetypes' -> 0 ->> 'count')::int, 1,
  'audience: archetypes');
select pg_temp.is(jsonb_array_length(api.admin_analytics(pg_temp.i('ops'), '2026-12-01 00:00+05:30', '2026-12-08 00:00+05:30') -> 'acquisition' -> 'daily'), 7,
  'daily series covers every day, empty ones too');

-- ---------------------------------------------------------------- system
select pg_temp.ok(api.admin_system(pg_temp.i('ops')) ? 'cron', 'system status works without pg_cron (PGlite)');
select pg_temp.is((api.admin_system(pg_temp.i('ops')) -> 'refunds' ->> 'failed')::int, 0, '… and counts refunds');
