-- =============================================================================
-- api.admin_* — insights: the dashboard, analytics and system status.
-- Days are Indian days (Asia/Kolkata); Postgres keeps timestamps in UTC.
-- Conventions as in …_admin_api_catalog.sql.
-- =============================================================================

create or replace function private.ist_day(p timestamptz)
returns date
language sql
immutable
set search_path = ''
as $$
  select (p at time zone 'Asia/Kolkata')::date
$$;

-- Every IST day in [p_from, p_to), oldest first.
create or replace function private.ist_days(p_from timestamptz, p_to timestamptz)
returns setof date
language sql
immutable
set search_path = ''
as $$
  select d::date
  from generate_series(private.ist_day(p_from)::timestamp, private.ist_day(p_to - interval '1 microsecond')::timestamp, interval '1 day') d
$$;

-- Money that stayed with us, as of now: captured, minus anything refunded or on its way back.
create or replace function private.net_paise(p_from timestamptz, p_to timestamptz, p_city text)
returns bigint
language sql
stable
set search_path = ''
as $$
  select coalesce(sum(p.amount_paise) filter (where p.status = 'captured'), 0)
  from public.payments p
  left join public.bookings b on b.id = p.booking_id
  left join public.events e on e.id = b.event_id
  where p.created_at >= p_from and p.created_at < p_to
    and (p_city is null or e.city_slug = p_city)
$$;

-- -----------------------------------------------------------------------------
-- dashboard
-- -----------------------------------------------------------------------------
create or replace function api.admin_dashboard(p_actor uuid, p_city text default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_pii   boolean;
  v_money boolean;
  v_now   timestamptz := now();
begin
  perform private.assert_perm(p_actor, 'dashboard.read');
  v_pii := private.has_perm(p_actor, 'users.pii');
  v_money := private.has_perm(p_actor, 'payments.read');

  return jsonb_build_object(
    'generated_at', v_now,
    'kpis', jsonb_build_object(
      'members', jsonb_build_object(
        'value', (select count(*) from auth.users u left join public.profiles p on p.user_id = u.id
                  where not u.is_anonymous and (p_city is null or p.city_slug = p_city)),
        'current', (select count(*) from auth.users u left join public.profiles p on p.user_id = u.id
                    where not u.is_anonymous and u.created_at >= v_now - interval '7 days'
                      and (p_city is null or p.city_slug = p_city)),
        'previous', (select count(*) from auth.users u left join public.profiles p on p.user_id = u.id
                     where not u.is_anonymous and u.created_at >= v_now - interval '14 days' and u.created_at < v_now - interval '7 days'
                       and (p_city is null or p.city_slug = p_city))),
      'quiz_completions', jsonb_build_object(
        'current', (select count(*) from public.responses r left join public.profiles p on p.user_id = r.user_id
                    where r.submitted_at >= v_now - interval '7 days' and (p_city is null or p.city_slug = p_city)),
        'previous', (select count(*) from public.responses r left join public.profiles p on p.user_id = r.user_id
                     where r.submitted_at >= v_now - interval '14 days' and r.submitted_at < v_now - interval '7 days'
                       and (p_city is null or p.city_slug = p_city))),
      'seats_booked', jsonb_build_object(
        'current', (select count(*) from public.bookings b join public.events e on e.id = b.event_id
                    where b.confirmed_at >= v_now - interval '7 days' and (p_city is null or e.city_slug = p_city)),
        'previous', (select count(*) from public.bookings b join public.events e on e.id = b.event_id
                     where b.confirmed_at >= v_now - interval '14 days' and b.confirmed_at < v_now - interval '7 days'
                       and (p_city is null or e.city_slug = p_city))),
      'net_revenue_paise', case when v_money then jsonb_build_object(
        'current', private.net_paise(v_now - interval '30 days', v_now, p_city),
        'previous', private.net_paise(v_now - interval '60 days', v_now - interval '30 days', p_city)) end,
      'upcoming', (
        select jsonb_build_object(
          'events', count(*),
          'seats', coalesce(sum(x.confirmed), 0),
          'capacity', coalesce(sum(x.capacity), 0),
          'avg_fill', case when sum(x.capacity) > 0 then round(sum(x.confirmed)::numeric / sum(x.capacity), 3) else 0 end)
        from (
          select e.capacity, (select count(*) from public.bookings b where b.event_id = e.id and b.status = 'confirmed') as confirmed
          from public.events e
          where e.status = 'published' and e.starts_at > v_now and (p_city is null or e.city_slug = p_city)
        ) x)
    ),
    -- last 14 IST days, for sparklines
    'series', (
      select jsonb_agg(jsonb_build_object(
        'day', d,
        'members', (select count(*) from auth.users u left join public.profiles p on p.user_id = u.id
                    where not u.is_anonymous and private.ist_day(u.created_at) = d and (p_city is null or p.city_slug = p_city)),
        'quiz', (select count(*) from public.responses r left join public.profiles p on p.user_id = r.user_id
                 where private.ist_day(r.submitted_at) = d and (p_city is null or p.city_slug = p_city)),
        'seats', (select count(*) from public.bookings b join public.events e on e.id = b.event_id
                  where private.ist_day(b.confirmed_at) = d and (p_city is null or e.city_slug = p_city)),
        'net_paise', case when v_money then (
          select coalesce(sum(p.amount_paise) filter (where p.status = 'captured'), 0)
          from public.payments p left join public.bookings b on b.id = p.booking_id left join public.events e on e.id = b.event_id
          where private.ist_day(p.created_at) = d and (p_city is null or e.city_slug = p_city)) end
      ) order by d)
      from private.ist_days(v_now - interval '13 days', v_now + interval '1 microsecond') d
    ),
    'attention', jsonb_build_object(
      -- published, closing within 48 h, below the minimum
      'below_min', coalesce((
        select jsonb_agg(jsonb_build_object('id', x.id, 'title', x.title, 'starts_at', x.starts_at,
                                            'booking_closes_at', x.booking_closes_at, 'confirmed', x.confirmed, 'min_seats', x.min_seats)
                         order by x.booking_closes_at)
        from (
          select e.*, (select count(*) from public.bookings b where b.event_id = e.id and b.status = 'confirmed') as confirmed
          from public.events e
          where e.status = 'published' and e.starts_at > v_now and e.booking_closes_at < v_now + interval '48 hours'
            and (p_city is null or e.city_slug = p_city)
        ) x
        where x.confirmed < x.min_seats
      ), '[]'::jsonb),
      -- matched events with confirmed guests whose venue drop is within 24 h and pods aren't final
      'pods_pending', coalesce((
        select jsonb_agg(jsonb_build_object('id', e.id, 'title', e.title, 'venue_reveal_at', e.venue_reveal_at,
                                            'urgent', e.venue_reveal_at < v_now + interval '2 hours',
                                            'pods', coalesce(pl.status, 'none')) order by e.venue_reveal_at)
        from public.events e
        left join public.pod_layouts pl on pl.event_id = e.id
        where e.kind = 'matched' and e.status = 'published' and e.starts_at > v_now
          and e.venue_reveal_at < v_now + interval '24 hours'
          and coalesce(pl.status, 'none') <> 'final'
          and exists (select 1 from public.bookings b where b.event_id = e.id and b.status = 'confirmed')
          and (p_city is null or e.city_slug = p_city)
      ), '[]'::jsonb),
      'payments', case when v_money then (
        select count(*) from public.payments x
        where x.status = 'refund_failed'
           or (x.status in ('refund_due', 'refund_pending') and x.updated_at < v_now - interval '1 day')
           or (x.status = 'captured' and x.booking_id is null)) end,
      -- past events nobody took attendance for (last 14 days)
      'attendance', coalesce((
        select jsonb_agg(jsonb_build_object('id', e.id, 'title', e.title, 'starts_at', e.starts_at) order by e.starts_at desc)
        from public.events e
        where e.status = 'published' and e.starts_at < v_now and e.starts_at > v_now - interval '14 days'
          and (p_city is null or e.city_slug = p_city)
          and exists (select 1 from public.bookings b where b.event_id = e.id and b.status = 'confirmed')
          and not exists (select 1 from public.bookings b where b.event_id = e.id and b.attendance is not null)
      ), '[]'::jsonb)
    ),
    'upcoming', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', e.id, 'slug', e.slug, 'title', e.title, 'format', e.format, 'kind', e.kind, 'starts_at', e.starts_at,
        'capacity', e.capacity, 'min_seats', e.min_seats,
        'confirmed', (select count(*) from public.bookings b where b.event_id = e.id and b.status = 'confirmed'),
        'held', (select count(*) from public.bookings b where b.event_id = e.id and b.status = 'held' and b.hold_expires_at > v_now),
        'pods', (select pl.status from public.pod_layouts pl where pl.event_id = e.id)
      ) order by e.starts_at)
      from (select * from public.events e2
            where e2.status = 'published' and e2.starts_at > v_now and (p_city is null or e2.city_slug = p_city)
            order by e2.starts_at limit 8) e
    ), '[]'::jsonb),
    'activity', coalesce((
      select jsonb_agg(a order by (a ->> 'at')::timestamptz desc)
      from (
        (select jsonb_build_object('at', b.confirmed_at, 'kind', 'booking', 'id', b.id, 'user_id', b.user_id,
                                   'who', coalesce(p.display_name, case when v_pii then u.email else private.mask_email(u.email) end),
                                   'what', e.title) as a
         from public.bookings b join public.events e on e.id = b.event_id
         left join public.profiles p on p.user_id = b.user_id left join auth.users u on u.id = b.user_id
         where b.confirmed_at is not null and (p_city is null or e.city_slug = p_city)
         order by b.confirmed_at desc limit 10)
        union all
        (select jsonb_build_object('at', r.submitted_at, 'kind', 'quiz', 'id', r.id, 'user_id', r.user_id,
                                   'who', coalesce(p.display_name, case when v_pii then u.email else private.mask_email(u.email) end),
                                   'what', r.result -> 'archetype' ->> 'name') as a
         from public.responses r left join public.profiles p on p.user_id = r.user_id left join auth.users u on u.id = r.user_id
         where r.submitted_at is not null and (p_city is null or p.city_slug = p_city)
         order by r.submitted_at desc limit 10)
        union all
        (select jsonb_build_object('at', al.at, 'kind', 'staff', 'id', al.id, 'who', al.actor_email, 'what', al.action,
                                   'summary', al.summary, 'entity_type', al.entity_type, 'entity_id', al.entity_id) as a
         from private.audit_log al
         where al.action not like 'note.%'
         order by al.at desc limit 10)
      ) x
    ), '[]'::jsonb)
  );
end;
$$;

-- -----------------------------------------------------------------------------
-- analytics: [p_from, p_to), optional city
-- -----------------------------------------------------------------------------
create or replace function api.admin_analytics(p_actor uuid, p_from timestamptz, p_to timestamptz, p_city text default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_money boolean;
begin
  perform private.assert_perm(p_actor, 'analytics.read');
  v_money := private.has_perm(p_actor, 'payments.read');
  if p_from is null or p_to is null or p_to <= p_from or p_to - p_from > interval '400 days' then
    raise exception using errcode = 'WS422', message = 'invalid_range';
  end if;

  return jsonb_build_object(
    'range', jsonb_build_object('from', p_from, 'to', p_to, 'city', p_city),

    -- people: sign-ups (accounts with email), quiz starts + submits per IST day
    'acquisition', jsonb_build_object(
      'daily', (
        select jsonb_agg(jsonb_build_object(
          'day', d,
          'quiz_started', (select count(*) from public.responses r left join public.profiles p on p.user_id = r.user_id
                           where private.ist_day(r.started_at) = d and (p_city is null or p.city_slug = p_city)),
          'quiz_submitted', (select count(*) from public.responses r left join public.profiles p on p.user_id = r.user_id
                             where private.ist_day(r.submitted_at) = d and (p_city is null or p.city_slug = p_city)),
          'members', (select count(*) from auth.users u left join public.profiles p on p.user_id = u.id
                      where not u.is_anonymous and private.ist_day(u.created_at) = d and (p_city is null or p.city_slug = p_city))
        ) order by d)
        from private.ist_days(p_from, p_to) d
      ),
      'totals', (
        select jsonb_build_object(
          'quiz_started', count(*),
          'quiz_submitted', count(*) filter (where r.submitted_at is not null),
          'with_account', count(*) filter (where not u.is_anonymous))
        from public.responses r join auth.users u on u.id = r.user_id left join public.profiles p on p.user_id = r.user_id
        where r.started_at >= p_from and r.started_at < p_to and (p_city is null or p.city_slug = p_city)
      ),
      'cities', coalesce((
        select jsonb_agg(jsonb_build_object('city', x.city, 'people', x.n) order by x.n desc)
        from (select coalesce(p.city_slug, case when p.city_other is not null then 'other' end, 'unknown') as city, count(*) as n
              from public.responses r left join public.profiles p on p.user_id = r.user_id
              where r.submitted_at >= p_from and r.submitted_at < p_to
              group by 1) x
      ), '[]'::jsonb)
    ),

    -- bookings started in the range: hold → confirmed → attended, overall and by source
    'funnel', (
      select jsonb_build_object(
        'quiz_submitted', (select count(*) from public.responses r left join public.profiles p on p.user_id = r.user_id
                           where r.submitted_at >= p_from and r.submitted_at < p_to and (p_city is null or p.city_slug = p_city)),
        'held', count(distinct b.user_id),
        'confirmed', count(distinct b.user_id) filter (where b.confirmed_at is not null),
        'attended', count(distinct b.user_id) filter (where b.attendance = 'attended'),
        'by_source', coalesce((
          select jsonb_agg(jsonb_build_object('source', s.source, 'holds', s.holds, 'confirmed', s.confirmed) order by s.holds desc)
          from (select coalesce(b2.source, 'unknown') as source, count(*) as holds,
                       count(*) filter (where b2.confirmed_at is not null) as confirmed
                from public.bookings b2 join public.events e2 on e2.id = b2.event_id
                where b2.created_at >= p_from and b2.created_at < p_to and (p_city is null or e2.city_slug = p_city)
                group by 1) s
        ), '[]'::jsonb))
      from public.bookings b join public.events e on e.id = b.event_id
      where b.created_at >= p_from and b.created_at < p_to and (p_city is null or e.city_slug = p_city)
    ),

    -- events that started (or start) in the range, not cancelled
    'events', (
      with ev as (
        select e.*, (select count(*) from public.bookings b where b.event_id = e.id and b.status = 'confirmed') as seated
        from public.events e
        where e.status = 'published' and e.starts_at >= p_from and e.starts_at < p_to and (p_city is null or e.city_slug = p_city)
      )
      select jsonb_build_object(
        'count', count(*),
        'capacity', coalesce(sum(capacity), 0),
        'seated', coalesce(sum(seated), 0),
        'fill', case when sum(capacity) > 0 then round(sum(seated)::numeric / sum(capacity), 3) else 0 end,
        'sold_out', count(*) filter (where seated >= capacity),
        'below_min', count(*) filter (where seated < min_seats),
        'by_format', coalesce((
          select jsonb_agg(jsonb_build_object('format', f.format, 'events', f.n, 'seated', f.seated, 'capacity', f.capacity,
                                              'fill', round(f.seated::numeric / nullif(f.capacity, 0), 3)) order by f.seated desc)
          from (select format, count(*) as n, sum(seated) as seated, sum(capacity) as capacity from ev group by format) f
        ), '[]'::jsonb),
        'by_weekday', coalesce((
          select jsonb_agg(jsonb_build_object('dow', w.dow, 'events', w.n, 'seated', w.seated,
                                              'fill', round(w.seated::numeric / nullif(w.capacity, 0), 3)) order by w.dow)
          from (select extract(isodow from starts_at at time zone 'Asia/Kolkata')::int as dow, count(*) as n,
                       sum(seated) as seated, sum(capacity) as capacity
                from ev group by 1) w
        ), '[]'::jsonb),
        'by_slot', coalesce((
          select jsonb_agg(jsonb_build_object('slot', s.slot, 'events', s.n, 'seated', s.seated,
                                              'fill', round(s.seated::numeric / nullif(s.capacity, 0), 3)) order by s.ord)
          from (select case when h < 12 then 'morning' when h < 17 then 'afternoon' when h < 21 then 'evening' else 'late' end as slot,
                       min(h) as ord, count(*) as n, sum(seated) as seated, sum(capacity) as capacity
                from (select ev.*, extract(hour from starts_at at time zone 'Asia/Kolkata')::int as h from ev) x
                group by 1) s
        ), '[]'::jsonb),
        'top', coalesce((
          select jsonb_agg(jsonb_build_object('id', t.id, 'title', t.title, 'starts_at', t.starts_at, 'seated', t.seated,
                                              'capacity', t.capacity) order by t.seated desc, t.starts_at)
          from (select * from ev order by seated desc, starts_at limit 10) t
        ), '[]'::jsonb)
      )
      from ev
    ),

    'attendance', (
      select jsonb_build_object(
        'attended', count(*) filter (where b.attendance = 'attended'),
        'no_show', count(*) filter (where b.attendance = 'no_show'),
        'unmarked', count(*) filter (where b.attendance is null))
      from public.bookings b join public.events e on e.id = b.event_id
      where b.status = 'confirmed' and e.starts_at >= p_from and e.starts_at < least(p_to, now())
        and (p_city is null or e.city_slug = p_city)
    ),

    'revenue', case when v_money then (
      select jsonb_build_object(
        'gross_paise', coalesce(sum(p.amount_paise), 0),
        'refunded_paise', coalesce(sum(p.amount_paise) filter (where p.status <> 'captured'), 0),
        'net_paise', coalesce(sum(p.amount_paise) filter (where p.status = 'captured'), 0),
        'reasons', coalesce((
          select jsonb_agg(jsonb_build_object('reason', r.reason, 'count', r.n, 'paise', r.paise) order by r.paise desc)
          from (select p2.refund_reason as reason, count(*) as n, sum(p2.amount_paise) as paise
                from public.payments p2 left join public.bookings b2 on b2.id = p2.booking_id left join public.events e2 on e2.id = b2.event_id
                where p2.refund_reason is not null and p2.created_at >= p_from and p2.created_at < p_to
                  and (p_city is null or e2.city_slug = p_city)
                group by 1) r
        ), '[]'::jsonb),
        'daily', (
          select jsonb_agg(jsonb_build_object(
            'day', d,
            'gross_paise', coalesce((select sum(p3.amount_paise) from public.payments p3
                                     left join public.bookings b3 on b3.id = p3.booking_id left join public.events e3 on e3.id = b3.event_id
                                     where private.ist_day(p3.created_at) = d and (p_city is null or e3.city_slug = p_city)), 0),
            'refunded_paise', coalesce((select sum(p3.amount_paise) from public.payments p3
                                        left join public.bookings b3 on b3.id = p3.booking_id left join public.events e3 on e3.id = b3.event_id
                                        where p3.status <> 'captured' and private.ist_day(p3.created_at) = d
                                          and (p_city is null or e3.city_slug = p_city)), 0)
          ) order by d)
          from private.ist_days(p_from, p_to) d
        ))
      from public.payments p
      left join public.bookings b on b.id = p.booking_id
      left join public.events e on e.id = b.event_id
      where p.created_at >= p_from and p.created_at < p_to and (p_city is null or e.city_slug = p_city)
    ) end,

    -- who took the quiz in the range
    'audience', (
      with people as (
        select p.*, r.result
        from public.responses r
        left join public.profiles p on p.user_id = r.user_id
        where r.submitted_at >= p_from and r.submitted_at < p_to and (p_city is null or p.city_slug = p_city)
      )
      select jsonb_build_object(
        'archetypes', coalesce((select jsonb_agg(jsonb_build_object('key', x.k, 'name', x.name, 'emoji', x.emoji, 'count', x.n) order by x.n desc)
                                from (select result -> 'archetype' ->> 'key' as k, min(result -> 'archetype' ->> 'name') as name,
                                             min(result -> 'archetype' ->> 'emoji') as emoji, count(*) as n
                                      from people where result is not null group by 1) x), '[]'::jsonb),
        'age', coalesce((select jsonb_agg(jsonb_build_object('key', x.k, 'count', x.n) order by x.k)
                         from (select coalesce(age_bracket, 'unknown') as k, count(*) as n from people group by 1) x), '[]'::jsonb),
        'gender', coalesce((select jsonb_agg(jsonb_build_object('key', x.k, 'count', x.n) order by x.n desc)
                            from (select coalesce(gender, 'unknown') as k, count(*) as n from people group by 1) x), '[]'::jsonb),
        'languages', coalesce((select jsonb_agg(jsonb_build_object('key', x.k, 'count', x.n) order by x.n desc)
                               from (select l as k, count(*) as n from people, unnest(languages) l group by 1) x), '[]'::jsonb),
        'table_pref', coalesce((select jsonb_agg(jsonb_build_object('key', x.k, 'count', x.n) order by x.n desc)
                                from (select coalesce(table_pref, 'unknown') as k, count(*) as n from people group by 1) x), '[]'::jsonb)
      )
    )
  );
end;
$$;

-- -----------------------------------------------------------------------------
-- system status (no secrets: the Edge Function adds which integrations are configured)
-- -----------------------------------------------------------------------------
create or replace function api.admin_system(p_actor uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_cron jsonb := '[]'::jsonb;
begin
  perform private.assert_perm(p_actor, 'dashboard.read');
  if to_regclass('cron.job_run_details') is not null then
    execute $q$
      select coalesce(jsonb_agg(x order by x ->> 'jobname'), '[]'::jsonb)
      from (
        select jsonb_build_object(
          'jobname', j.jobname, 'schedule', j.schedule, 'active', j.active,
          'last_run', (select jsonb_build_object('status', d.status, 'start_time', d.start_time, 'end_time', d.end_time,
                                                 'message', left(d.return_message, 200))
                       from cron.job_run_details d where d.jobid = j.jobid order by d.start_time desc limit 1),
          'failures_24h', (select count(*) from cron.job_run_details d
                           where d.jobid = j.jobid and d.status = 'failed' and d.start_time > now() - interval '24 hours')
        ) as x
        from cron.job j
      ) s
    $q$ into v_cron;
  end if;
  return jsonb_build_object(
    'cron', v_cron,
    'last_payment_webhook', (select max(pe.received_at) from private.payment_events pe),
    'refunds', jsonb_build_object(
      'due', (select count(*) from public.payments p where p.status = 'refund_due'),
      'pending', (select count(*) from public.payments p where p.status = 'refund_pending'),
      'failed', (select count(*) from public.payments p where p.status = 'refund_failed')),
    'holds_open', (select count(*) from public.bookings b where b.status = 'held' and b.hold_expires_at > now()),
    'database_time', now()
  );
end;
$$;

-- -----------------------------------------------------------------------------
-- privileges
-- -----------------------------------------------------------------------------
revoke all on all functions in schema api from public, anon, authenticated;
grant execute on all functions in schema api to service_role;
revoke all on all functions in schema private from public, anon, authenticated;
