-- =============================================================================
-- api.admin_* — catalogue: events, formats (categories), venues, cities, banners, FAQs, settings
--
-- Conventions for every admin function (here and in the next two migrations):
--   · first argument p_actor (the signed-in staff member, from a verified aal2 JWT)
--   · private.assert_perm(p_actor, '<perm>') before anything else (WS403)
--   · every change writes private.audit(...) in the same transaction
--   · edits take p_expected (the updated_at the editor loaded); a mismatch raises WSA09 (stale)
--   · rows go out as to_jsonb(row) — hq's API is snake_case end to end (_shared/admin-contract.ts)
--   · VOLATILE (assert_perm stamps last_seen_at)
-- =============================================================================

-- -----------------------------------------------------------------------------
-- helpers
-- -----------------------------------------------------------------------------

-- Money and seats for one event, for hq (never shown publicly).
create or replace function private.event_admin_stats(p_event uuid, p_capacity integer)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select jsonb_build_object(
    'confirmed', (select count(*) from public.bookings b where b.event_id = p_event and b.status = 'confirmed'),
    'held', (select count(*) from public.bookings b where b.event_id = p_event and b.status = 'held' and b.hold_expires_at > now()),
    'seats_left', greatest(p_capacity - private.seats_taken(p_event), 0),
    'released', (select count(*) from public.bookings b where b.event_id = p_event and b.status = 'released'),
    'voided', (select count(*) from public.bookings b where b.event_id = p_event and b.status = 'voided'),
    'attended', (select count(*) from public.bookings b where b.event_id = p_event and b.attendance = 'attended'),
    'no_show', (select count(*) from public.bookings b where b.event_id = p_event and b.attendance = 'no_show'),
    'interest', (select count(*) from public.event_interest i where i.event_id = p_event),
    'interest_waiting', (select count(*) from public.event_interest i where i.event_id = p_event and i.notified_at is null),
    'gross_paise', coalesce((select sum(p.amount_paise) from public.payments p join public.bookings b on b.id = p.booking_id
                             where b.event_id = p_event), 0),
    'refunded_paise', coalesce((select sum(p.amount_paise) from public.payments p join public.bookings b on b.id = p.booking_id
                                where b.event_id = p_event and p.status <> 'captured'), 0)
  )
$$;

create or replace function private.admin_event_json(e public.events)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select to_jsonb(e)
    || jsonb_build_object(
      'stats', private.event_admin_stats(e.id, e.capacity),
      'venue', (select jsonb_build_object('id', v.id, 'name', v.name, 'area', v.area, 'address', v.address,
                                          'map_url', v.map_url, 'status', v.status)
                from public.venues v where v.id = e.venue_id),
      'format_info', (select jsonb_build_object('key', f.key, 'label', f.label, 'emoji', f.emoji)
                      from public.event_formats f where f.key = e.format),
      'pods', (select jsonb_build_object('status', pl.status, 'version', pl.version, 'finalized_at', pl.finalized_at,
                                         'count', (select count(*) from public.pods pd where pd.event_id = e.id))
               from public.pod_layouts pl where pl.event_id = e.id)
    )
$$;

-- A keyset cursor "<timestamptz>|<uuid>"; WS422 when it doesn't parse.
create or replace function private.parse_cursor(p_cursor text, out ts timestamptz, out id uuid)
language plpgsql
immutable
set search_path = ''
as $$
begin
  if p_cursor is null then
    return;
  end if;
  ts := split_part(p_cursor, '|', 1)::timestamptz;
  id := split_part(p_cursor, '|', 2)::uuid;
exception when others then
  raise exception using errcode = 'WS422', message = 'invalid_cursor';
end;
$$;

create or replace function private.check_limit(p_limit integer)
returns integer
language plpgsql
immutable
set search_path = ''
as $$
begin
  if p_limit is null or p_limit < 1 or p_limit > 200 then
    raise exception using errcode = 'WS422', message = 'limit_out_of_range';
  end if;
  return p_limit;
end;
$$;

-- -----------------------------------------------------------------------------
-- events
-- -----------------------------------------------------------------------------
create or replace function api.admin_list_events(
  p_actor   uuid,
  p_q       text default null,
  p_status  text default null,
  p_city    text default null,
  p_format  text default null,
  p_from    timestamptz default null,
  p_to      timestamptz default null,
  p_order   text default 'desc',
  p_limit   integer default 50,
  p_cursor  text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  c       record;
  v_items jsonb;
  v_next  text;
  v_n     integer;
  v_asc   boolean := p_order = 'asc';
begin
  perform private.assert_perm(p_actor, 'events.read');
  perform private.check_limit(p_limit);
  select * into c from private.parse_cursor(p_cursor);

  with page as (
    select e as ev, e.starts_at as s, e.id as i
    from public.events e
    where (p_status is null or e.status = p_status)
      and (p_city is null or e.city_slug = p_city)
      and (p_format is null or e.format = p_format)
      and (p_from is null or e.starts_at >= p_from)
      and (p_to is null or e.starts_at < p_to)
      and (p_q is null or e.title ilike '%' || p_q || '%' or e.slug ilike '%' || p_q || '%' or e.area ilike '%' || p_q || '%')
      and (p_cursor is null
           or (v_asc and (e.starts_at, e.id) > (c.ts, c.id))
           or (not v_asc and (e.starts_at, e.id) < (c.ts, c.id)))
    order by case when v_asc then e.starts_at end asc, case when v_asc then e.id end asc,
             case when not v_asc then e.starts_at end desc, case when not v_asc then e.id end desc
    limit p_limit + 1
  ),
  numbered as (
    select page.*, row_number() over (
      order by case when v_asc then page.s end asc, case when v_asc then page.i end asc,
               case when not v_asc then page.s end desc, case when not v_asc then page.i end desc) as rn
    from page
  )
  select coalesce(jsonb_agg(private.admin_event_json(n.ev) order by n.rn) filter (where n.rn <= p_limit), '[]'::jsonb),
         max(case when n.rn = p_limit then n.s::text || '|' || n.i::text end),
         count(*)
  into v_items, v_next, v_n
  from numbered n;

  return jsonb_build_object('items', v_items, 'next_cursor', case when v_n > p_limit then v_next end);
end;
$$;

create or replace function api.admin_get_event(p_actor uuid, p_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  e public.events;
begin
  perform private.assert_perm(p_actor, 'events.read');
  select * into e from public.events where id = p_id;
  if not found then
    raise exception using errcode = 'WS404', message = 'event_not_found';
  end if;
  return private.admin_event_json(e) || jsonb_build_object(
    'funnel', coalesce((
      select jsonb_agg(jsonb_build_object('source', f.source, 'holds', f.holds, 'confirmed', f.confirmed) order by f.holds desc)
      from (
        select coalesce(b.source, 'unknown') as source, count(*) as holds,
               count(*) filter (where b.status = 'confirmed' or b.confirmed_at is not null) as confirmed
        from public.bookings b where b.event_id = e.id group by 1
      ) f
    ), '[]'::jsonb),
    'flags', jsonb_build_object(
      'below_min', e.status = 'published' and e.starts_at > now()
                   and (select count(*) from public.bookings b where b.event_id = e.id and b.status = 'confirmed') < e.min_seats,
      'closing_soon', e.status = 'published' and e.booking_closes_at between now() and now() + interval '24 hours',
      'pods_pending', e.kind = 'matched' and e.status = 'published' and e.venue_reveal_at is not null
                      and e.venue_reveal_at < now() + interval '24 hours' and e.starts_at > now()
                      and coalesce((select pl.status from public.pod_layouts pl where pl.event_id = e.id), 'none') <> 'final'
                      and exists (select 1 from public.bookings b where b.event_id = e.id and b.status = 'confirmed')
    ),
    'can_delete', not exists (select 1 from public.bookings b where b.event_id = e.id),
    'notes', coalesce((
      select jsonb_agg(jsonb_build_object('id', n.id, 'body', n.body, 'author_email', n.author_email, 'created_at', n.created_at)
                       order by n.created_at desc)
      from private.staff_notes n where n.event_id = e.id
    ), '[]'::jsonb)
  );
end;
$$;

-- The fields hq may set on an event (status changes have their own functions).
create or replace function private.event_from_json(p_base public.events, p_data jsonb)
returns public.events
language plpgsql
stable
set search_path = ''
as $$
declare
  v_allowed text[] := array[
    'slug', 'city_slug', 'kind', 'format', 'title', 'hook', 'description', 'area', 'venue_id', 'venue_name',
    'venue_address', 'venue_map_url', 'host_name', 'host_blurb', 'starts_at', 'ends_at', 'booking_closes_at',
    'venue_reveal_at', 'price_paise', 'price_note', 'spend_note', 'capacity', 'min_seats', 'pod_size', 'women_only',
    'languages', 'age_brackets', 'energy', 'depth', 'tags', 'for_archetypes', 'cover_url'];
  k text;
begin
  for k in select jsonb_object_keys(p_data) loop
    if not (k = any (v_allowed)) then
      raise exception using errcode = 'WS422', message = 'unknown_field', detail = k;
    end if;
  end loop;
  return jsonb_populate_record(p_base, p_data);
end;
$$;

create or replace function api.admin_create_event(p_actor uuid, p_data jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v public.events;
  e public.events;
begin
  perform private.assert_perm(p_actor, 'events.write');
  v := private.event_from_json(null::public.events, p_data);
  insert into public.events (
    slug, city_slug, kind, format, title, hook, description, area, venue_id, venue_name, venue_address, venue_map_url,
    host_name, host_blurb, starts_at, ends_at, booking_closes_at, venue_reveal_at, price_paise, price_note, spend_note,
    capacity, min_seats, pod_size, women_only, languages, age_brackets, energy, depth, tags, for_archetypes, cover_url, status)
  values (
    v.slug, v.city_slug, coalesce(v.kind, 'matched'), v.format, v.title, v.hook, v.description, v.area, v.venue_id,
    v.venue_name, v.venue_address, v.venue_map_url, v.host_name, v.host_blurb, v.starts_at, v.ends_at,
    v.booking_closes_at, v.venue_reveal_at,
    coalesce(v.price_paise, (private.setting('events.default_price_paise', '29900'::jsonb))::integer),
    v.price_note, v.spend_note,
    coalesce(v.capacity, (private.setting('events.default_capacity', '12'::jsonb))::smallint),
    coalesce(v.min_seats, (private.setting('events.default_min_seats', '4'::jsonb))::smallint),
    coalesce(v.pod_size, (private.setting('events.default_pod_size', '6'::jsonb))::smallint),
    coalesce(v.women_only, false), coalesce(v.languages, '{english,hindi}'), v.age_brackets,
    coalesce(v.energy, 0), coalesce(v.depth, 0), coalesce(v.tags, '{}'), coalesce(v.for_archetypes, '{}'), v.cover_url,
    'draft')
  returning * into e;
  perform private.audit(p_actor, 'event.create', 'event', e.id::text, e.title, null, to_jsonb(e));
  return private.admin_event_json(e);
end;
$$;

create or replace function api.admin_update_event(p_actor uuid, p_id uuid, p_patch jsonb, p_expected timestamptz default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  old_e  public.events;
  v      public.events;
  e      public.events;
  v_live integer;
begin
  perform private.assert_perm(p_actor, 'events.write');
  select * into old_e from public.events where id = p_id for update;
  if not found then
    raise exception using errcode = 'WS404', message = 'event_not_found';
  end if;
  perform private.check_fresh(old_e.updated_at, p_expected);
  if old_e.status = 'cancelled' then
    raise exception using errcode = 'WS422', message = 'event_cancelled';
  end if;
  v := private.event_from_json(old_e, p_patch);

  v_live := private.seats_taken(p_id);
  if v.capacity < v_live then
    raise exception using errcode = 'WS422', message = 'capacity_below_booked', detail = v_live::text;
  end if;
  if v.city_slug <> old_e.city_slug and exists (select 1 from public.bookings b where b.event_id = p_id) then
    raise exception using errcode = 'WS422', message = 'has_bookings', detail = 'city_slug';
  end if;

  update public.events set
    slug = v.slug, city_slug = v.city_slug, kind = v.kind, format = v.format, title = v.title, hook = v.hook,
    description = v.description, area = v.area, venue_id = v.venue_id, venue_name = v.venue_name,
    venue_address = v.venue_address, venue_map_url = v.venue_map_url, host_name = v.host_name, host_blurb = v.host_blurb,
    starts_at = v.starts_at, ends_at = v.ends_at, booking_closes_at = v.booking_closes_at,
    venue_reveal_at = v.venue_reveal_at, price_paise = v.price_paise, price_note = v.price_note,
    spend_note = v.spend_note, capacity = v.capacity, min_seats = v.min_seats, pod_size = v.pod_size,
    women_only = v.women_only, languages = v.languages, age_brackets = v.age_brackets, energy = v.energy,
    depth = v.depth, tags = v.tags, for_archetypes = v.for_archetypes, cover_url = v.cover_url
  where id = p_id
  returning * into e;

  perform private.audit(p_actor, 'event.update', 'event', e.id::text, e.title,
    (select jsonb_object_agg(k, to_jsonb(old_e) -> k) from jsonb_object_keys(p_patch) k),
    (select jsonb_object_agg(k, to_jsonb(e) -> k) from jsonb_object_keys(p_patch) k));
  return private.admin_event_json(e);
end;
$$;

create or replace function api.admin_publish_event(p_actor uuid, p_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  e public.events;
begin
  perform private.assert_perm(p_actor, 'events.publish');
  select * into e from public.events where id = p_id for update;
  if not found then
    raise exception using errcode = 'WS404', message = 'event_not_found';
  end if;
  if e.status <> 'draft' then
    raise exception using errcode = 'WS422', message = 'not_a_draft';
  end if;
  if e.starts_at <= now() then
    raise exception using errcode = 'WS422', message = 'starts_in_past';
  end if;
  if not exists (select 1 from public.event_formats f where f.key = e.format and f.active) then
    raise exception using errcode = 'WS422', message = 'format_inactive';
  end if;
  update public.events set status = 'published' where id = p_id returning * into e;
  perform private.audit(p_actor, 'event.publish', 'event', e.id::text, e.title);
  return private.admin_event_json(e);
end;
$$;

-- Back to draft: only while nobody holds or has a seat (otherwise cancel, which refunds).
create or replace function api.admin_unpublish_event(p_actor uuid, p_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  e public.events;
begin
  perform private.assert_perm(p_actor, 'events.publish');
  select * into e from public.events where id = p_id for update;
  if not found then
    raise exception using errcode = 'WS404', message = 'event_not_found';
  end if;
  if e.status <> 'published' then
    raise exception using errcode = 'WS422', message = 'not_published';
  end if;
  if private.seats_taken(p_id) > 0 then
    raise exception using errcode = 'WSA10', message = 'has_live_seats',
      hint = 'cancel the event instead: everyone is refunded';
  end if;
  update public.events set status = 'draft', published_at = null where id = p_id returning * into e;
  perform private.audit(p_actor, 'event.unpublish', 'event', e.id::text, e.title);
  return private.admin_event_json(e);
end;
$$;

-- Cancelling refunds every confirmed seat (the triggers in …_events_api.sql / …_ops.sql).
-- p_notify = false keeps the guests' cancellation message from being queued (you tell them yourself).
create or replace function api.admin_cancel_event(p_actor uuid, p_id uuid, p_reason text, p_notify boolean default true)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  e public.events;
begin
  perform private.assert_perm(p_actor, 'events.publish');
  if coalesce(trim(p_reason), '') = '' then
    raise exception using errcode = 'WS422', message = 'reason_required';
  end if;
  select * into e from public.events where id = p_id for update;
  if not found then
    raise exception using errcode = 'WS404', message = 'event_not_found';
  end if;
  if e.status = 'cancelled' then
    raise exception using errcode = 'WS422', message = 'already_cancelled';
  end if;
  if not p_notify then
    perform set_config('ws.suppress_notify', 'on', true);
  end if;
  update public.events set status = 'cancelled', cancel_reason = left(trim(p_reason), 300) where id = p_id returning * into e;
  perform private.audit(p_actor, 'event.cancel', 'event', e.id::text, e.title || ': ' || left(trim(p_reason), 200));
  return private.admin_event_json(e);
end;
$$;

create or replace function api.admin_duplicate_event(p_actor uuid, p_id uuid, p_starts_at timestamptz)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  s       public.events;
  e       public.events;
  v_base  text;
  v_slug  text;
  v_n     integer := 1;
begin
  perform private.assert_perm(p_actor, 'events.write');
  select * into s from public.events where id = p_id;
  if not found then
    raise exception using errcode = 'WS404', message = 'event_not_found';
  end if;
  if p_starts_at is null or p_starts_at <= now() then
    raise exception using errcode = 'WS422', message = 'starts_in_past';
  end if;
  v_base := left(regexp_replace(s.slug, '-[0-9]{1,2}[a-z]{3}(-[0-9]+)?$', ''), 50)
            || '-' || lower(to_char(p_starts_at at time zone 'Asia/Kolkata', 'FMDDmon'));
  v_slug := v_base;
  while exists (select 1 from public.events where slug = v_slug) loop
    v_n := v_n + 1;
    v_slug := v_base || '-' || v_n;
  end loop;

  insert into public.events (
    slug, city_slug, kind, format, title, hook, description, area, venue_id, venue_name, venue_address, venue_map_url,
    host_name, host_blurb, starts_at, ends_at, price_paise, price_note, spend_note, capacity, min_seats, pod_size,
    women_only, languages, age_brackets, energy, depth, tags, for_archetypes, cover_url, status)
  values (
    v_slug, s.city_slug, s.kind, s.format, s.title, s.hook, s.description, s.area, s.venue_id, s.venue_name,
    s.venue_address, s.venue_map_url, s.host_name, s.host_blurb, p_starts_at,
    case when s.ends_at is not null then p_starts_at + (s.ends_at - s.starts_at) end,
    s.price_paise, s.price_note, s.spend_note, s.capacity, s.min_seats, s.pod_size, s.women_only, s.languages,
    s.age_brackets, s.energy, s.depth, s.tags, s.for_archetypes, s.cover_url, 'draft')
  returning * into e;
  perform private.audit(p_actor, 'event.duplicate', 'event', e.id::text, s.slug || ' → ' || e.slug);
  return private.admin_event_json(e);
end;
$$;

-- Only an event nobody ever booked can be deleted (bookings and payments are the books).
create or replace function api.admin_delete_event(p_actor uuid, p_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  e public.events;
begin
  perform private.assert_perm(p_actor, 'events.delete');
  select * into e from public.events where id = p_id for update;
  if not found then
    raise exception using errcode = 'WS404', message = 'event_not_found';
  end if;
  if exists (select 1 from public.bookings b where b.event_id = p_id) then
    raise exception using errcode = 'WSA10', message = 'has_bookings', hint = 'cancel it instead';
  end if;
  delete from public.events where id = p_id;
  perform private.audit(p_actor, 'event.delete', 'event', e.id::text, e.title, to_jsonb(e), null);
end;
$$;

-- Who's coming (confirmed seats), for the roster, pods and WhatsApp groups.
create or replace function api.admin_event_roster(p_actor uuid, p_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_pii boolean;
begin
  perform private.assert_perm(p_actor, 'events.read');
  v_pii := private.has_perm(p_actor, 'users.pii');
  if not exists (select 1 from public.events where id = p_id) then
    raise exception using errcode = 'WS404', message = 'event_not_found';
  end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'booking_id', b.id,
      'user_id', b.user_id,
      'status', b.status,
      'confirmed_at', b.confirmed_at,
      'source', b.source,
      'attendance', b.attendance,
      'comp', b.comp_reason is not null,
      'display_name', p.display_name,
      'email', case when v_pii then u.email else private.mask_email(u.email) end,
      'whatsapp', case when v_pii then p.whatsapp_e164 else private.mask_phone(p.whatsapp_e164) end,
      'age_bracket', p.age_bracket,
      'gender', p.gender,
      'table_pref', p.table_pref,
      'languages', to_jsonb(coalesce(p.languages, '{}')),
      'archetype', q.result -> 'archetype',
      'traits', q.result -> 'traits',
      'pod_id', pm.pod_id,
      'pod_label', pd.label
    ) order by b.confirmed_at, b.id)
    from public.bookings b
    left join public.profiles p on p.user_id = b.user_id
    left join auth.users u on u.id = b.user_id
    left join lateral (select private.quiz_result(b.user_id) as result) q on true
    left join public.pod_members pm on pm.booking_id = b.id
    left join public.pods pd on pd.id = pm.pod_id
    where b.event_id = p_id and b.status = 'confirmed'
  ), '[]'::jsonb);
end;
$$;

-- Notify-me list for an event.
create or replace function api.admin_event_interest(p_actor uuid, p_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_pii boolean;
begin
  perform private.assert_perm(p_actor, 'events.read');
  v_pii := private.has_perm(p_actor, 'users.pii');
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'user_id', i.user_id,
      'display_name', p.display_name,
      'email', case when v_pii then u.email else private.mask_email(u.email) end,
      'created_at', i.created_at,
      'notified_at', i.notified_at,
      'booked', exists (select 1 from public.bookings b where b.event_id = i.event_id and b.user_id = i.user_id and b.status = 'confirmed')
    ) order by i.created_at)
    from public.event_interest i
    left join public.profiles p on p.user_id = i.user_id
    left join auth.users u on u.id = i.user_id
    where i.event_id = p_id
  ), '[]'::jsonb);
end;
$$;

-- -----------------------------------------------------------------------------
-- formats (categories)
-- -----------------------------------------------------------------------------
create or replace function api.admin_list_formats(p_actor uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.assert_perm(p_actor, 'events.read');
  return coalesce((
    select jsonb_agg(to_jsonb(f) || jsonb_build_object(
      'events', (select count(*) from public.events e where e.format = f.key),
      'builtin', f.key in ('dinner', 'drinks', 'cafe', 'activity', 'after_party')
    ) order by f.sort, f.key)
    from public.event_formats f
  ), '[]'::jsonb);
end;
$$;

create or replace function api.admin_save_format(p_actor uuid, p_key text, p_data jsonb, p_expected timestamptz default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  old_f public.event_formats;
  f     public.event_formats;
begin
  perform private.assert_perm(p_actor, 'content.write');
  select * into old_f from public.event_formats where key = p_key for update;
  if found then
    perform private.check_fresh(old_f.updated_at, p_expected);
    f := jsonb_populate_record(old_f, p_data - 'key');
    update public.event_formats
    set label = f.label, plural = f.plural, emoji = f.emoji, sort = f.sort, cover_url = f.cover_url, active = f.active
    where key = p_key returning * into f;
    perform private.audit(p_actor, 'format.update', 'format', p_key, f.label, to_jsonb(old_f), to_jsonb(f));
  else
    f := jsonb_populate_record(null::public.event_formats, p_data - 'key');
    insert into public.event_formats (key, label, plural, emoji, sort, cover_url, active)
    values (p_key, f.label, coalesce(f.plural, f.label), f.emoji, coalesce(f.sort, 100), f.cover_url, coalesce(f.active, true))
    returning * into f;
    perform private.audit(p_actor, 'format.create', 'format', p_key, f.label, null, to_jsonb(f));
  end if;
  return to_jsonb(f);
end;
$$;

create or replace function api.admin_delete_format(p_actor uuid, p_key text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.assert_perm(p_actor, 'content.write');
  if p_key in ('dinner', 'drinks', 'cafe', 'activity', 'after_party') then
    raise exception using errcode = 'WSA10', message = 'builtin_format', hint = 'switch it off instead';
  end if;
  if exists (select 1 from public.events e where e.format = p_key) then
    raise exception using errcode = 'WSA10', message = 'format_in_use', hint = 'switch it off instead';
  end if;
  delete from public.event_formats where key = p_key;
  if not found then
    raise exception using errcode = 'WS404', message = 'format_not_found';
  end if;
  perform private.audit(p_actor, 'format.delete', 'format', p_key);
end;
$$;

-- -----------------------------------------------------------------------------
-- venues
-- -----------------------------------------------------------------------------
create or replace function private.admin_venue_json(v public.venues)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select to_jsonb(v) || jsonb_build_object(
    'upcoming', (select count(*) from public.events e where (e.venue_id = v.id or exists (
                   select 1 from public.pods pd where pd.event_id = e.id and pd.venue_id = v.id))
                 and e.starts_at > now() and e.status <> 'cancelled'),
    'past', (select count(*) from public.events e where e.venue_id = v.id and e.starts_at <= now() and e.status = 'published')
  )
$$;

create or replace function api.admin_list_venues(p_actor uuid, p_q text default null, p_city text default null, p_status text default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.assert_perm(p_actor, 'events.read');
  return coalesce((
    select jsonb_agg(private.admin_venue_json(v) order by v.status, v.name)
    from public.venues v
    where (p_city is null or v.city_slug = p_city)
      and (p_status is null or v.status = p_status)
      and (p_q is null or v.name ilike '%' || p_q || '%' or v.area ilike '%' || p_q || '%')
  ), '[]'::jsonb);
end;
$$;

create or replace function api.admin_get_venue(p_actor uuid, p_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v public.venues;
begin
  perform private.assert_perm(p_actor, 'events.read');
  select * into v from public.venues where id = p_id;
  if not found then
    raise exception using errcode = 'WS404', message = 'venue_not_found';
  end if;
  return private.admin_venue_json(v) || jsonb_build_object('events', coalesce((
    select jsonb_agg(jsonb_build_object('id', e.id, 'slug', e.slug, 'title', e.title, 'starts_at', e.starts_at,
                                        'status', e.status, 'kind', e.kind) order by e.starts_at desc)
    from public.events e
    where e.venue_id = v.id or exists (select 1 from public.pods pd where pd.event_id = e.id and pd.venue_id = v.id)
  ), '[]'::jsonb));
end;
$$;

create or replace function api.admin_save_venue(p_actor uuid, p_id uuid, p_data jsonb, p_expected timestamptz default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_allowed text[] := array['city_slug', 'name', 'type', 'area', 'address', 'map_url', 'contact_name', 'contact_phone',
                            'contact_email', 'capacity_note', 'notes', 'cover_url', 'status'];
  k     text;
  old_v public.venues;
  v     public.venues;
begin
  perform private.assert_perm(p_actor, 'venues.write');
  for k in select jsonb_object_keys(p_data) loop
    if not (k = any (v_allowed)) then
      raise exception using errcode = 'WS422', message = 'unknown_field', detail = k;
    end if;
  end loop;
  if p_id is null then
    v := jsonb_populate_record(null::public.venues, p_data);
    insert into public.venues (city_slug, name, type, area, address, map_url, contact_name, contact_phone, contact_email,
                               capacity_note, notes, cover_url, status)
    values (v.city_slug, v.name, coalesce(v.type, 'cafe'), v.area, v.address, v.map_url, v.contact_name, v.contact_phone,
            v.contact_email, v.capacity_note, v.notes, v.cover_url, coalesce(v.status, 'active'))
    returning * into v;
    perform private.audit(p_actor, 'venue.create', 'venue', v.id::text, v.name, null, to_jsonb(v));
  else
    select * into old_v from public.venues where id = p_id for update;
    if not found then
      raise exception using errcode = 'WS404', message = 'venue_not_found';
    end if;
    perform private.check_fresh(old_v.updated_at, p_expected);
    v := jsonb_populate_record(old_v, p_data);
    update public.venues set
      city_slug = v.city_slug, name = v.name, type = v.type, area = v.area, address = v.address, map_url = v.map_url,
      contact_name = v.contact_name, contact_phone = v.contact_phone, contact_email = v.contact_email,
      capacity_note = v.capacity_note, notes = v.notes, cover_url = v.cover_url, status = v.status
    where id = p_id returning * into v;
    perform private.audit(p_actor, 'venue.update', 'venue', v.id::text, v.name, to_jsonb(old_v), to_jsonb(v));
  end if;
  return private.admin_venue_json(v);
end;
$$;

create or replace function api.admin_delete_venue(p_actor uuid, p_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v public.venues;
begin
  perform private.assert_perm(p_actor, 'venues.write');
  select * into v from public.venues where id = p_id for update;
  if not found then
    raise exception using errcode = 'WS404', message = 'venue_not_found';
  end if;
  if exists (select 1 from public.events e where e.venue_id = p_id)
     or exists (select 1 from public.pods pd where pd.venue_id = p_id) then
    raise exception using errcode = 'WSA10', message = 'venue_in_use', hint = 'archive it instead';
  end if;
  delete from public.venues where id = p_id;
  perform private.audit(p_actor, 'venue.delete', 'venue', p_id::text, v.name, to_jsonb(v), null);
end;
$$;

-- -----------------------------------------------------------------------------
-- cities
-- -----------------------------------------------------------------------------
create or replace function api.admin_list_cities(p_actor uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.assert_perm(p_actor, 'dashboard.read');
  return coalesce((
    select jsonb_agg(to_jsonb(c) || jsonb_build_object(
      'people', (select count(*) from public.profiles p where p.city_slug = c.slug),
      'events', (select count(*) from public.events e where e.city_slug = c.slug),
      'venues', (select count(*) from public.venues v where v.city_slug = c.slug)
    ) order by c.sort, c.name)
    from public.cities c
  ), '[]'::jsonb);
end;
$$;

create or replace function api.admin_save_city(p_actor uuid, p_slug text, p_data jsonb, p_expected timestamptz default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  old_c public.cities;
  c     public.cities;
begin
  perform private.assert_perm(p_actor, 'settings.write');
  select * into old_c from public.cities where slug = p_slug for update;
  if found then
    perform private.check_fresh(old_c.updated_at, p_expected);
    c := jsonb_populate_record(old_c, p_data - 'slug');
    update public.cities set name = c.name, status = c.status, sort = c.sort where slug = p_slug returning * into c;
    perform private.audit(p_actor, 'city.update', 'city', p_slug, c.name, to_jsonb(old_c), to_jsonb(c));
  else
    c := jsonb_populate_record(null::public.cities, p_data - 'slug');
    insert into public.cities (slug, name, status, sort)
    values (p_slug, c.name, coalesce(c.status, 'waitlist'), coalesce(c.sort, 100))
    returning * into c;
    perform private.audit(p_actor, 'city.create', 'city', p_slug, c.name, null, to_jsonb(c));
  end if;
  return to_jsonb(c);
end;
$$;

create or replace function api.admin_delete_city(p_actor uuid, p_slug text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.assert_perm(p_actor, 'settings.write');
  if exists (select 1 from public.events e where e.city_slug = p_slug)
     or exists (select 1 from public.venues v where v.city_slug = p_slug)
     or exists (select 1 from public.profiles p where p.city_slug = p_slug) then
    raise exception using errcode = 'WSA10', message = 'city_in_use';
  end if;
  delete from public.cities where slug = p_slug;
  if not found then
    raise exception using errcode = 'WS404', message = 'city_not_found';
  end if;
  perform private.audit(p_actor, 'city.delete', 'city', p_slug);
end;
$$;

-- -----------------------------------------------------------------------------
-- banners + FAQs
-- -----------------------------------------------------------------------------
create or replace function api.admin_list_content(p_actor uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.assert_perm(p_actor, 'dashboard.read');
  return jsonb_build_object(
    'banners', coalesce((select jsonb_agg(to_jsonb(b) order by b.status desc, b.sort, b.created_at desc) from public.site_banners b), '[]'::jsonb),
    'faqs', coalesce((select jsonb_agg(to_jsonb(f) order by f.placement, f.sort, f.created_at) from public.faqs f), '[]'::jsonb)
  );
end;
$$;

create or replace function api.admin_save_banner(p_actor uuid, p_id uuid, p_data jsonb, p_expected timestamptz default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  old_b public.site_banners;
  b     public.site_banners;
begin
  perform private.assert_perm(p_actor, 'content.write');
  if p_id is null then
    b := jsonb_populate_record(null::public.site_banners, p_data - 'id');
    insert into public.site_banners (message, link_url, link_label, tone, placement, city_slug, starts_at, ends_at, status, sort)
    values (b.message, b.link_url, b.link_label, coalesce(b.tone, 'info'), coalesce(b.placement, 'all'), b.city_slug,
            b.starts_at, b.ends_at, coalesce(b.status, 'draft'), coalesce(b.sort, 100))
    returning * into b;
    perform private.audit(p_actor, 'banner.create', 'banner', b.id::text, b.message, null, to_jsonb(b));
  else
    select * into old_b from public.site_banners where id = p_id for update;
    if not found then
      raise exception using errcode = 'WS404', message = 'banner_not_found';
    end if;
    perform private.check_fresh(old_b.updated_at, p_expected);
    b := jsonb_populate_record(old_b, p_data - 'id');
    update public.site_banners set message = b.message, link_url = b.link_url, link_label = b.link_label, tone = b.tone,
      placement = b.placement, city_slug = b.city_slug, starts_at = b.starts_at, ends_at = b.ends_at, status = b.status,
      sort = b.sort
    where id = p_id returning * into b;
    perform private.audit(p_actor, 'banner.update', 'banner', b.id::text, b.message, to_jsonb(old_b), to_jsonb(b));
  end if;
  return to_jsonb(b);
end;
$$;

create or replace function api.admin_delete_banner(p_actor uuid, p_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  b public.site_banners;
begin
  perform private.assert_perm(p_actor, 'content.write');
  delete from public.site_banners where id = p_id returning * into b;
  if not found then
    raise exception using errcode = 'WS404', message = 'banner_not_found';
  end if;
  perform private.audit(p_actor, 'banner.delete', 'banner', p_id::text, b.message, to_jsonb(b), null);
end;
$$;

create or replace function api.admin_save_faq(p_actor uuid, p_id uuid, p_data jsonb, p_expected timestamptz default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  old_f public.faqs;
  f     public.faqs;
begin
  perform private.assert_perm(p_actor, 'content.write');
  if p_id is null then
    f := jsonb_populate_record(null::public.faqs, p_data - 'id');
    insert into public.faqs (question, answer, placement, sort, status)
    values (f.question, f.answer, coalesce(f.placement, 'both'),
            coalesce(f.sort, (select coalesce(max(x.sort), 0) + 10 from public.faqs x)), coalesce(f.status, 'draft'))
    returning * into f;
    perform private.audit(p_actor, 'faq.create', 'faq', f.id::text, f.question, null, to_jsonb(f));
  else
    select * into old_f from public.faqs where id = p_id for update;
    if not found then
      raise exception using errcode = 'WS404', message = 'faq_not_found';
    end if;
    perform private.check_fresh(old_f.updated_at, p_expected);
    f := jsonb_populate_record(old_f, p_data - 'id');
    update public.faqs set question = f.question, answer = f.answer, placement = f.placement, sort = f.sort, status = f.status
    where id = p_id returning * into f;
    perform private.audit(p_actor, 'faq.update', 'faq', f.id::text, f.question, to_jsonb(old_f), to_jsonb(f));
  end if;
  return to_jsonb(f);
end;
$$;

create or replace function api.admin_delete_faq(p_actor uuid, p_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  f public.faqs;
begin
  perform private.assert_perm(p_actor, 'content.write');
  delete from public.faqs where id = p_id returning * into f;
  if not found then
    raise exception using errcode = 'WS404', message = 'faq_not_found';
  end if;
  perform private.audit(p_actor, 'faq.delete', 'faq', p_id::text, f.question, to_jsonb(f), null);
end;
$$;

-- New order for a set of FAQs: ids in the order they should appear.
create or replace function api.admin_reorder_faqs(p_actor uuid, p_ids uuid[])
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.assert_perm(p_actor, 'content.write');
  update public.faqs f set sort = (x.ord * 10)::smallint
  from unnest(p_ids) with ordinality as x (id, ord)
  where f.id = x.id;
  perform private.audit(p_actor, 'faq.reorder', 'faq', null, cardinality(p_ids) || ' questions');
end;
$$;

-- -----------------------------------------------------------------------------
-- settings (keys + types + defaults live in _shared/settings.ts; the Edge Function validates)
-- -----------------------------------------------------------------------------
create or replace function api.admin_get_settings(p_actor uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.assert_perm(p_actor, 'dashboard.read');
  return coalesce((
    select jsonb_object_agg(s.key, jsonb_build_object('value', s.value, 'updated_at', s.updated_at,
      'updated_by', (select u.email from auth.users u where u.id = s.updated_by)))
    from private.settings s
  ), '{}'::jsonb);
end;
$$;

create or replace function api.admin_update_settings(p_actor uuid, p_values jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_before jsonb;
begin
  perform private.assert_perm(p_actor, 'settings.write');
  if jsonb_typeof(p_values) <> 'object' then
    raise exception using errcode = 'WS422', message = 'invalid_settings';
  end if;
  select jsonb_object_agg(s.key, s.value) into v_before
  from private.settings s where s.key in (select jsonb_object_keys(p_values));
  insert into private.settings (key, value, updated_by, updated_at)
  select k, p_values -> k, p_actor, now() from jsonb_object_keys(p_values) k
  on conflict (key) do update set value = excluded.value, updated_by = excluded.updated_by, updated_at = excluded.updated_at;
  perform private.audit(p_actor, 'settings.update', 'settings', null,
    (select string_agg(k, ', ') from jsonb_object_keys(p_values) k), v_before, p_values);
  return api.admin_get_settings(p_actor);
end;
$$;

-- -----------------------------------------------------------------------------
-- notes (on people, bookings and events)
-- -----------------------------------------------------------------------------
create or replace function api.admin_add_note(p_actor uuid, p_entity text, p_id uuid, p_body text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  n private.staff_notes;
begin
  perform private.assert_perm(p_actor, case p_entity when 'event' then 'events.write' when 'user' then 'users.write'
                                                      else 'bookings.write' end);
  insert into private.staff_notes (user_id, booking_id, event_id, body, author_id, author_email)
  values (case when p_entity = 'user' then p_id end,
          case when p_entity = 'booking' then p_id end,
          case when p_entity = 'event' then p_id end,
          trim(p_body), p_actor, (select u.email from auth.users u where u.id = p_actor))
  returning * into n;
  perform private.audit(p_actor, 'note.add', p_entity, p_id::text, left(trim(p_body), 120));
  return jsonb_build_object('id', n.id, 'body', n.body, 'author_email', n.author_email, 'created_at', n.created_at);
end;
$$;

-- -----------------------------------------------------------------------------
-- privileges
-- -----------------------------------------------------------------------------
revoke all on all functions in schema api from public, anon, authenticated;
grant execute on all functions in schema api to service_role;
revoke all on all functions in schema private from public, anon, authenticated;
