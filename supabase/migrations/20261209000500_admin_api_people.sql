-- =============================================================================
-- api.admin_* — people and operations: users, bookings, payments + refunds, pods, staff, audit,
-- search. Conventions as in …_admin_api_catalog.sql.
--
-- Seat and money changes lock in the same order as the rest of the system: event (FOR UPDATE) →
-- booking → payment. Transfers lock both events in id order.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- helpers
-- -----------------------------------------------------------------------------

-- One person as hq lists them. Contact details are masked without users.pii.
create or replace function private.admin_person_json(p_user uuid, p_pii boolean)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select jsonb_build_object(
    'user_id', u.id,
    'email', case when p_pii then u.email else private.mask_email(u.email) end,
    'is_anonymous', u.is_anonymous,
    'created_at', u.created_at,
    'last_sign_in_at', u.last_sign_in_at,
    'display_name', p.display_name,
    'city_slug', p.city_slug,
    'city_other', p.city_other,
    'age_bracket', p.age_bracket,
    'gender', p.gender,
    'table_pref', p.table_pref,
    'languages', to_jsonb(coalesce(p.languages, '{}')),
    'whatsapp', case when p_pii then p.whatsapp_e164 else private.mask_phone(p.whatsapp_e164) end,
    'suspended_at', p.suspended_at,
    'suspended_reason', p.suspended_reason,
    'quiz_status', (select r.status from public.responses r join public.questionnaires qn on qn.id = r.questionnaire_id
                    where r.user_id = u.id and qn.status = 'published' limit 1),
    'archetype', private.quiz_result(u.id) -> 'archetype',
    'bookings', (select count(*) from public.bookings b where b.user_id = u.id and b.status = 'confirmed'),
    'staff_role', (select s.role from private.staff s where s.user_id = u.id)
  )
  from auth.users u
  left join public.profiles p on p.user_id = u.id
  where u.id = p_user
$$;

create or replace function private.admin_booking_json(p_booking uuid, p_pii boolean)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select to_jsonb(b) - 'reconcile_checks' - 'reconciled_at'
    || jsonb_build_object(
      'live_status', case when b.status = 'held' and b.hold_expires_at <= now() then 'expired' else b.status end,
      'event', jsonb_build_object('id', e.id, 'slug', e.slug, 'title', e.title, 'starts_at', e.starts_at,
                                  'status', e.status, 'kind', e.kind, 'format', e.format, 'price_paise', e.price_paise),
      'person', case when b.user_id is not null then jsonb_build_object(
        'user_id', b.user_id,
        'display_name', p.display_name,
        'email', case when p_pii then u.email else private.mask_email(u.email) end,
        'whatsapp', case when p_pii then p.whatsapp_e164 else private.mask_phone(p.whatsapp_e164) end) end,
      'payment', (select jsonb_build_object('id', pay.id, 'rzp_payment_id', pay.rzp_payment_id, 'status', pay.status,
                                            'amount_paise', pay.amount_paise, 'refund_reason', pay.refund_reason)
                  from public.payments pay where pay.booking_id = b.id order by pay.created_at desc limit 1),
      'pod_label', (select pd.label from public.pod_members pm join public.pods pd on pd.id = pm.pod_id where pm.booking_id = b.id)
    )
  from public.bookings b
  join public.events e on e.id = b.event_id
  left join public.profiles p on p.user_id = b.user_id
  left join auth.users u on u.id = b.user_id
  where b.id = p_booking
$$;

create or replace function private.admin_payment_json(p public.payments, p_pii boolean)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select to_jsonb(p) || jsonb_build_object(
    'booking', (select jsonb_build_object('id', b.id, 'status', b.status, 'event_id', b.event_id) from public.bookings b where b.id = p.booking_id),
    'event', (select jsonb_build_object('id', e.id, 'slug', e.slug, 'title', e.title, 'starts_at', e.starts_at)
              from public.bookings b join public.events e on e.id = b.event_id where b.id = p.booking_id),
    'person', (select jsonb_build_object('user_id', u.id, 'display_name', pr.display_name,
                                         'email', case when p_pii then u.email else private.mask_email(u.email) end)
               from auth.users u left join public.profiles pr on pr.user_id = u.id where u.id = p.user_id),
    'requested_by_email', (select u.email from auth.users u where u.id = p.refund_requested_by),
    'needs_attention', p.status = 'refund_failed'
                       or (p.status in ('refund_due', 'refund_pending') and p.updated_at < now() - interval '1 day')
                       or (p.status = 'captured' and p.booking_id is null)
  )
$$;

-- -----------------------------------------------------------------------------
-- users
-- -----------------------------------------------------------------------------
create or replace function api.admin_list_users(
  p_actor         uuid,
  p_q             text default null,
  p_city          text default null,
  p_quiz          text default null,     -- none | in_progress | submitted
  p_account       text default 'permanent',  -- permanent | anonymous | all
  p_status        text default null,     -- active | suspended
  p_has_bookings  boolean default null,
  p_limit         integer default 50,
  p_cursor        text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  c       record;
  v_pii   boolean;
  v_items jsonb;
  v_next  text;
  v_n     integer;
  v_q     text := nullif(trim(p_q), '');
  v_digits text := nullif(regexp_replace(coalesce(p_q, ''), '[^0-9]', '', 'g'), '');
begin
  perform private.assert_perm(p_actor, 'users.read');
  v_pii := private.has_perm(p_actor, 'users.pii');
  perform private.check_limit(p_limit);
  select * into c from private.parse_cursor(p_cursor);

  with page as (
    select u.id, u.created_at
    from auth.users u
    left join public.profiles p on p.user_id = u.id
    left join lateral (
      select r.status from public.responses r join public.questionnaires qn on qn.id = r.questionnaire_id
      where r.user_id = u.id and qn.status = 'published' limit 1
    ) q on true
    where (p_account = 'all' or (p_account = 'anonymous') = u.is_anonymous)
      and (p_city is null
           or (p_city = 'other' and p.city_other is not null)
           or p.city_slug = p_city)
      and (p_quiz is null or (p_quiz = 'none' and q.status is null) or q.status = p_quiz)
      and (p_status is null or (p_status = 'suspended') = (p.suspended_at is not null))
      and (p_has_bookings is null or p_has_bookings = exists (
             select 1 from public.bookings b where b.user_id = u.id and b.status in ('confirmed', 'released', 'voided')))
      and (v_q is null
           or u.email ilike '%' || v_q || '%'
           or p.display_name ilike '%' || v_q || '%'
           or (v_digits is not null and length(v_digits) >= 4 and p.whatsapp_e164 like '%' || v_digits || '%')
           or u.id::text = v_q)
      and (p_cursor is null or (u.created_at, u.id) < (c.ts, c.id))
    order by u.created_at desc, u.id desc
    limit p_limit + 1
  ),
  numbered as (
    select page.*, row_number() over (order by page.created_at desc, page.id desc) as rn from page
  )
  select coalesce(jsonb_agg(private.admin_person_json(n.id, v_pii) order by n.rn) filter (where n.rn <= p_limit), '[]'::jsonb),
         max(case when n.rn = p_limit then n.created_at::text || '|' || n.id::text end),
         count(*)
  into v_items, v_next, v_n
  from numbered n;

  return jsonb_build_object('items', v_items, 'next_cursor', case when v_n > p_limit then v_next end);
end;
$$;

create or replace function api.admin_get_user(p_actor uuid, p_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_pii  boolean;
  r      public.responses;
begin
  perform private.assert_perm(p_actor, 'users.read');
  v_pii := private.has_perm(p_actor, 'users.pii');
  if not exists (select 1 from auth.users where id = p_id) then
    raise exception using errcode = 'WS404', message = 'user_not_found';
  end if;
  select r2.* into r from public.responses r2 join public.questionnaires qn on qn.id = r2.questionnaire_id
  where r2.user_id = p_id and qn.status = 'published' limit 1;

  return private.admin_person_json(p_id, v_pii) || jsonb_build_object(
    'profile', (select to_jsonb(p) - 'whatsapp_e164' || jsonb_build_object(
                  'whatsapp', case when v_pii then p.whatsapp_e164 else private.mask_phone(p.whatsapp_e164) end)
                from public.profiles p where p.user_id = p_id),
    'quiz', case when r.id is null then null else jsonb_build_object(
      'response_id', r.id, 'status', r.status, 'started_at', r.started_at, 'submitted_at', r.submitted_at,
      'last_activity_at', r.last_activity_at, 'locked_at', r.locked_at, 'result', r.result,
      'answers', coalesce((
        select jsonb_agg(jsonb_build_object(
          'key', q.key, 'chapter', q.chapter, 'prompt', q.prompt, 'kind', q.kind, 'scale', a.scale_value,
          'options', coalesce((select jsonb_agg(coalesce(o.emoji || ' ', '') || o.label order by o.position)
                               from public.answer_options ao join public.question_options o on o.id = ao.option_id
                               where ao.response_id = a.response_id and ao.question_id = a.question_id), '[]'::jsonb)
        ) order by q.position)
        from public.answers a join public.questions q on q.id = a.question_id
        where a.response_id = r.id
      ), '[]'::jsonb)) end,
    'bookings', coalesce((
      select jsonb_agg(private.admin_booking_json(b.id, v_pii) order by b.created_at desc)
      from public.bookings b where b.user_id = p_id
    ), '[]'::jsonb),
    'payments', coalesce((
      select jsonb_agg(private.admin_payment_json(p, v_pii) order by p.created_at desc)
      from public.payments p where p.user_id = p_id
    ), '[]'::jsonb),
    'interest', coalesce((
      select jsonb_agg(jsonb_build_object('event_id', e.id, 'title', e.title, 'starts_at', e.starts_at,
                                          'created_at', i.created_at, 'notified_at', i.notified_at) order by i.created_at desc)
      from public.event_interest i join public.events e on e.id = i.event_id where i.user_id = p_id
    ), '[]'::jsonb),
    'notes', coalesce((
      select jsonb_agg(jsonb_build_object('id', n.id, 'body', n.body, 'author_email', n.author_email, 'created_at', n.created_at)
                       order by n.created_at desc)
      from private.staff_notes n where n.user_id = p_id
    ), '[]'::jsonb),
    'activity', coalesce((
      select jsonb_agg(jsonb_build_object('at', a.at, 'action', a.action, 'summary', a.summary, 'actor_email', a.actor_email)
                       order by a.at desc)
      from (select * from private.audit_log al where al.entity_type = 'user' and al.entity_id = p_id::text
            order by al.at desc limit 30) a
    ), '[]'::jsonb)
  );
end;
$$;

-- Edits a person's profile with the same rules as the quiz (api.upsert_profile, camelCase keys).
create or replace function api.admin_update_profile(p_actor uuid, p_user uuid, p_patch jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_before jsonb;
  v_after  jsonb;
begin
  perform private.assert_perm(p_actor, 'users.write');
  if p_patch ? 'acceptRules' then
    raise exception using errcode = 'WS422', message = 'unknown_profile_field', detail = 'acceptRules';
  end if;
  v_before := private.profile_json(p_user);
  v_after := api.upsert_profile(p_user, p_patch);
  perform private.audit(p_actor, 'user.update_profile', 'user', p_user::text,
    (select string_agg(k, ', ') from jsonb_object_keys(p_patch) k), v_before, v_after);
  return api.admin_get_user(p_actor, p_user);
end;
$$;

-- Suspending blocks booking (hold_seat) and ends any open hold. The Edge Function also bans the
-- account in Auth, so they're signed out at the next token refresh.
create or replace function api.admin_set_suspended(p_actor uuid, p_user uuid, p_suspended boolean, p_reason text default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.assert_perm(p_actor, 'users.suspend');
  if p_user = p_actor or exists (select 1 from private.staff s where s.user_id = p_user) then
    raise exception using errcode = 'WS422', message = 'is_staff', hint = 'remove them from staff first';
  end if;
  if not exists (select 1 from auth.users where id = p_user) then
    raise exception using errcode = 'WS404', message = 'user_not_found';
  end if;
  if p_suspended and coalesce(trim(p_reason), '') = '' then
    raise exception using errcode = 'WS422', message = 'reason_required';
  end if;
  insert into public.profiles (user_id) values (p_user) on conflict (user_id) do nothing;
  update public.profiles
  set suspended_at = case when p_suspended then coalesce(suspended_at, now()) end,
      suspended_reason = case when p_suspended then left(trim(p_reason), 300) end
  where user_id = p_user;
  if p_suspended then
    update public.bookings set status = 'expired', ended_at = now() where user_id = p_user and status = 'held';
  end if;
  perform private.audit(p_actor, case when p_suspended then 'user.suspend' else 'user.unsuspend' end, 'user', p_user::text, p_reason);
  return api.admin_get_user(p_actor, p_user);
end;
$$;

create or replace function api.admin_unlock_quiz(p_actor uuid, p_user uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.assert_perm(p_actor, 'users.write');
  update public.responses set locked_at = null where user_id = p_user and locked_at is not null;
  perform private.audit(p_actor, 'user.unlock_quiz', 'user', p_user::text);
  return api.admin_get_user(p_actor, p_user);
end;
$$;

-- DPDP access request: everything we hold about one person.
create or replace function api.admin_export_user(p_actor uuid, p_user uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v jsonb;
begin
  perform private.assert_perm(p_actor, 'data.export');
  perform private.assert_perm(p_actor, 'users.pii');
  v := api.admin_get_user(p_actor, p_user) - 'activity' - 'notes' || jsonb_build_object('exported_at', now());
  perform private.audit(p_actor, 'user.export', 'user', p_user::text);
  return v;
end;
$$;

-- First half of deleting an account (the Edge Function then deletes the Auth user, which cascades):
-- live seats go back to the pool, as with DELETE /v1/me.
create or replace function api.admin_prepare_delete_user(p_actor uuid, p_user uuid)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_n integer;
begin
  perform private.assert_perm(p_actor, 'users.delete');
  if exists (select 1 from private.staff s where s.user_id = p_user) then
    raise exception using errcode = 'WS422', message = 'is_staff', hint = 'remove them from staff first';
  end if;
  if not exists (select 1 from auth.users where id = p_user) then
    raise exception using errcode = 'WS404', message = 'user_not_found';
  end if;
  v_n := api.release_user_seats(p_user);
  perform private.audit(p_actor, 'user.delete', 'user', p_user::text, v_n || ' live seats released',
    private.admin_person_json(p_user, false), null);
  return v_n;
end;
$$;

-- -----------------------------------------------------------------------------
-- bookings
-- -----------------------------------------------------------------------------
create or replace function api.admin_list_bookings(
  p_actor       uuid,
  p_event       uuid default null,
  p_status      text default null,
  p_source      text default null,
  p_attendance  text default null,
  p_q           text default null,
  p_from        timestamptz default null,
  p_to          timestamptz default null,
  p_limit       integer default 50,
  p_cursor      text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  c       record;
  v_pii   boolean;
  v_items jsonb;
  v_next  text;
  v_n     integer;
  v_q     text := nullif(trim(p_q), '');
begin
  perform private.assert_perm(p_actor, 'bookings.read');
  v_pii := private.has_perm(p_actor, 'users.pii');
  perform private.check_limit(p_limit);
  select * into c from private.parse_cursor(p_cursor);

  with page as (
    select b.id, b.created_at
    from public.bookings b
    left join public.profiles p on p.user_id = b.user_id
    left join auth.users u on u.id = b.user_id
    where (p_event is null or b.event_id = p_event)
      and (p_status is null
           or (p_status = 'expired' and (b.status = 'expired' or (b.status = 'held' and b.hold_expires_at <= now())))
           or (p_status = 'held' and b.status = 'held' and b.hold_expires_at > now())
           or (p_status not in ('expired', 'held') and b.status = p_status))
      and (p_source is null or b.source = p_source)
      and (p_attendance is null or (p_attendance = 'unmarked' and b.attendance is null) or b.attendance = p_attendance)
      and (p_from is null or b.created_at >= p_from)
      and (p_to is null or b.created_at < p_to)
      and (v_q is null or u.email ilike '%' || v_q || '%' or p.display_name ilike '%' || v_q || '%'
           or b.id::text = v_q or b.rzp_order_id = v_q)
      and (p_cursor is null or (b.created_at, b.id) < (c.ts, c.id))
    order by b.created_at desc, b.id desc
    limit p_limit + 1
  ),
  numbered as (
    select page.*, row_number() over (order by page.created_at desc, page.id desc) as rn from page
  )
  select coalesce(jsonb_agg(private.admin_booking_json(n.id, v_pii) order by n.rn) filter (where n.rn <= p_limit), '[]'::jsonb),
         max(case when n.rn = p_limit then n.created_at::text || '|' || n.id::text end),
         count(*)
  into v_items, v_next, v_n
  from numbered n;

  return jsonb_build_object('items', v_items, 'next_cursor', case when v_n > p_limit then v_next end);
end;
$$;

create or replace function api.admin_get_booking(p_actor uuid, p_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_pii boolean;
  v     jsonb;
begin
  perform private.assert_perm(p_actor, 'bookings.read');
  v_pii := private.has_perm(p_actor, 'users.pii');
  v := private.admin_booking_json(p_id, v_pii);
  if v is null then
    raise exception using errcode = 'WS404', message = 'booking_not_found';
  end if;
  return v || jsonb_build_object(
    'payments', coalesce((select jsonb_agg(private.admin_payment_json(p, v_pii) order by p.created_at)
                          from public.payments p where p.booking_id = p_id), '[]'::jsonb),
    'notes', coalesce((select jsonb_agg(jsonb_build_object('id', n.id, 'body', n.body, 'author_email', n.author_email,
                                                           'created_at', n.created_at) order by n.created_at desc)
                       from private.staff_notes n where n.booking_id = p_id), '[]'::jsonb),
    'activity', coalesce((select jsonb_agg(jsonb_build_object('at', a.at, 'action', a.action, 'summary', a.summary,
                                                              'actor_email', a.actor_email) order by a.at desc)
                          from private.audit_log a where a.entity_type = 'booking' and a.entity_id = p_id::text), '[]'::jsonb)
  );
end;
$$;

-- A seat given by hq (a guest of the venue, a fix-up, a friend of the house): confirmed, ₹0.
-- p_override skips the capacity and booking-window checks.
create or replace function api.admin_comp_booking(p_actor uuid, p_event uuid, p_user uuid, p_reason text, p_override boolean default false)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  e public.events;
  b public.bookings;
begin
  perform private.assert_perm(p_actor, 'bookings.write');
  if coalesce(trim(p_reason), '') = '' then
    raise exception using errcode = 'WS422', message = 'reason_required';
  end if;
  if not exists (select 1 from auth.users u where u.id = p_user and not u.is_anonymous) then
    raise exception using errcode = 'WS404', message = 'user_not_found';
  end if;
  select * into e from public.events where id = p_event for update;
  if not found then
    raise exception using errcode = 'WS404', message = 'event_not_found';
  end if;
  if e.status <> 'published' or now() >= e.starts_at then
    raise exception using errcode = 'WSB02', message = 'booking_closed';
  end if;
  if not p_override and private.seats_taken(p_event) >= e.capacity then
    raise exception using errcode = 'WSB01', message = 'sold_out';
  end if;
  if exists (select 1 from public.bookings x where x.event_id = p_event and x.user_id = p_user and x.status = 'confirmed') then
    raise exception using errcode = 'WSB04', message = 'already_booked';
  end if;
  -- an open hold on this event is replaced by the comp seat
  update public.bookings set status = 'expired', ended_at = now() where event_id = p_event and user_id = p_user and status = 'held';
  insert into public.bookings (event_id, user_id, status, amount_paise, source, confirmed_at, created_by, comp_reason)
  values (p_event, p_user, 'confirmed', 0, 'hq', now(), p_actor, left(trim(p_reason), 200))
  returning * into b;
  perform private.audit(p_actor, 'booking.comp', 'booking', b.id::text, e.title || ': ' || left(trim(p_reason), 200));
  return api.admin_get_booking(p_actor, b.id);
end;
$$;

-- Cancels a seat. p_refund = true voids it (its payment is refunded in full, for p_reason);
-- false releases it (no refund — the published policy). p_notify = false skips the guest message.
create or replace function api.admin_cancel_booking(
  p_actor   uuid,
  p_id      uuid,
  p_refund  boolean,
  p_reason  text default 'goodwill',
  p_note    text default null,
  p_notify  boolean default true
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  b       public.bookings;
  e       public.events;
  v_event uuid;
begin
  perform private.assert_perm(p_actor, 'bookings.write');
  if p_refund then
    perform private.assert_perm(p_actor, 'refunds.write');
    if p_reason not in ('goodwill', 'table_not_formed', 'event_cancelled') then
      raise exception using errcode = 'WS422', message = 'invalid_reason';
    end if;
  end if;
  select event_id into v_event from public.bookings where id = p_id;
  if v_event is null then
    raise exception using errcode = 'WS404', message = 'booking_not_found';
  end if;
  select * into e from public.events where id = v_event for update;
  select * into b from public.bookings where id = p_id for update;
  if not p_notify then
    perform set_config('ws.suppress_notify', 'on', true);
  end if;

  if b.status = 'held' then
    update public.bookings set status = 'expired', ended_at = now() where id = p_id;
  elsif b.status <> 'confirmed' then
    raise exception using errcode = 'WS422', message = 'not_confirmed';
  elsif p_refund then
    update public.bookings set status = 'voided', void_reason = p_reason, ended_at = now() where id = p_id;
    update public.payments
    set refund_requested_by = p_actor, refund_note = left(nullif(trim(p_note), ''), 300)
    where booking_id = p_id and status = 'refund_due' and refund_claimed_at is null;
  else
    update public.bookings set status = 'released', ended_at = now() where id = p_id;
  end if;

  perform private.audit(p_actor, case when p_refund then 'booking.cancel_refund' else 'booking.cancel' end,
    'booking', p_id::text, e.title || coalesce(': ' || nullif(trim(p_note), ''), ''));
  return api.admin_get_booking(p_actor, p_id);
end;
$$;

-- Moves a confirmed seat to another event at the same price: a new confirmed booking takes the
-- payment; the old one is released. p_override skips the price, capacity and window checks.
create or replace function api.admin_transfer_booking(p_actor uuid, p_id uuid, p_to_event uuid, p_override boolean default false)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  b      public.bookings;
  src    public.events;
  dst    public.events;
  nb     public.bookings;
  v_from uuid;
begin
  perform private.assert_perm(p_actor, 'bookings.write');
  select event_id into v_from from public.bookings where id = p_id;
  if v_from is null then
    raise exception using errcode = 'WS404', message = 'booking_not_found';
  end if;
  if v_from = p_to_event then
    raise exception using errcode = 'WS422', message = 'same_event';
  end if;
  -- both events, always in id order (no deadlock with a transfer the other way)
  perform 1 from public.events where id in (v_from, p_to_event) order by id for update;
  select * into src from public.events where id = v_from;
  select * into dst from public.events where id = p_to_event;
  if dst.id is null then
    raise exception using errcode = 'WS404', message = 'event_not_found';
  end if;
  select * into b from public.bookings where id = p_id for update;
  if b.status <> 'confirmed' then
    raise exception using errcode = 'WS422', message = 'not_confirmed';
  end if;
  if dst.status <> 'published' or now() >= dst.starts_at then
    raise exception using errcode = 'WSB02', message = 'booking_closed';
  end if;
  if not p_override then
    if dst.price_paise <> b.amount_paise and b.comp_reason is null then
      raise exception using errcode = 'WS422', message = 'price_differs';
    end if;
    if private.seats_taken(dst.id) >= dst.capacity then
      raise exception using errcode = 'WSB01', message = 'sold_out';
    end if;
  end if;
  if exists (select 1 from public.bookings x where x.event_id = dst.id and x.user_id = b.user_id and x.status = 'confirmed') then
    raise exception using errcode = 'WSB04', message = 'already_booked';
  end if;
  update public.bookings set status = 'expired', ended_at = now() where event_id = dst.id and user_id = b.user_id and status = 'held';

  update public.bookings set status = 'released', ended_at = now() where id = b.id;
  insert into public.bookings (event_id, user_id, status, amount_paise, source, confirmed_at, created_by, transferred_from, comp_reason)
  values (dst.id, b.user_id, 'confirmed', b.amount_paise, 'transfer', now(), p_actor, b.id, b.comp_reason)
  returning * into nb;
  update public.payments set booking_id = nb.id where booking_id = b.id and status = 'captured';

  perform private.audit(p_actor, 'booking.transfer', 'booking', b.id::text, src.title || ' → ' || dst.title,
    jsonb_build_object('event_id', src.id), jsonb_build_object('event_id', dst.id, 'booking_id', nb.id));
  return api.admin_get_booking(p_actor, nb.id);
end;
$$;

-- Attendance for confirmed seats, from 3 hours before the start. [{booking_id, attendance}] with
-- attendance = attended | no_show | null (clear).
create or replace function api.admin_set_attendance(p_actor uuid, p_items jsonb)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_n integer;
begin
  perform private.assert_perm(p_actor, 'bookings.write');
  if exists (select 1 from jsonb_array_elements(p_items) x
             where coalesce(x ->> 'attendance', 'attended') not in ('attended', 'no_show')) then
    raise exception using errcode = 'WS422', message = 'invalid_attendance';
  end if;
  update public.bookings b
  set attendance = x ->> 'attendance', attendance_marked_at = now(), attendance_marked_by = p_actor
  from jsonb_array_elements(p_items) x, public.events e
  where b.id = (x ->> 'booking_id')::uuid
    and e.id = b.event_id
    and b.status = 'confirmed'
    and now() >= e.starts_at - interval '3 hours';
  get diagnostics v_n = row_count;
  if v_n < jsonb_array_length(p_items) then
    raise exception using errcode = 'WS422', message = 'attendance_not_open',
      hint = 'only confirmed seats, from 3 hours before the start';
  end if;
  perform private.audit(p_actor, 'booking.attendance', 'booking', case when v_n = 1 then p_items -> 0 ->> 'booking_id' end,
    v_n || ' seats marked', null, p_items);
  return v_n;
end;
$$;

-- -----------------------------------------------------------------------------
-- payments + refunds
-- -----------------------------------------------------------------------------
create or replace function api.admin_list_payments(
  p_actor      uuid,
  p_status     text default null,
  p_reason     text default null,
  p_q          text default null,
  p_from       timestamptz default null,
  p_to         timestamptz default null,
  p_attention  boolean default false,
  p_limit      integer default 50,
  p_cursor     text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  c       record;
  v_pii   boolean;
  v_items jsonb;
  v_next  text;
  v_n     integer;
  v_q     text := nullif(trim(p_q), '');
begin
  perform private.assert_perm(p_actor, 'payments.read');
  v_pii := private.has_perm(p_actor, 'users.pii');
  perform private.check_limit(p_limit);
  select * into c from private.parse_cursor(p_cursor);

  with page as (
    select p as pay, p.created_at as s, p.id as i
    from public.payments p
    left join auth.users u on u.id = p.user_id
    where (p_status is null or p.status = p_status)
      and (p_reason is null or p.refund_reason = p_reason)
      and (p_from is null or p.created_at >= p_from)
      and (p_to is null or p.created_at < p_to)
      and (not coalesce(p_attention, false)
           or p.status = 'refund_failed'
           or (p.status in ('refund_due', 'refund_pending') and p.updated_at < now() - interval '1 day')
           or (p.status = 'captured' and p.booking_id is null))
      and (v_q is null or p.rzp_payment_id = v_q or p.rzp_order_id = v_q or p.refund_id = v_q
           or u.email ilike '%' || v_q || '%' or p.id::text = v_q)
      and (p_cursor is null or (p.created_at, p.id) < (c.ts, c.id))
    order by p.created_at desc, p.id desc
    limit p_limit + 1
  ),
  numbered as (
    select page.*, row_number() over (order by page.s desc, page.i desc) as rn from page
  )
  select coalesce(jsonb_agg(private.admin_payment_json(n.pay, v_pii) order by n.rn) filter (where n.rn <= p_limit), '[]'::jsonb),
         max(case when n.rn = p_limit then n.s::text || '|' || n.i::text end),
         count(*)
  into v_items, v_next, v_n
  from numbered n;

  return jsonb_build_object('items', v_items, 'next_cursor', case when v_n > p_limit then v_next end);
end;
$$;

create or replace function api.admin_payment_summary(p_actor uuid, p_from timestamptz default null, p_to timestamptz default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.assert_perm(p_actor, 'payments.read');
  return (
    select jsonb_build_object(
      'gross_paise', coalesce(sum(p.amount_paise), 0),
      'refunded_paise', coalesce(sum(p.amount_paise) filter (where p.status = 'refunded'), 0),
      'refunding_paise', coalesce(sum(p.amount_paise) filter (where p.status in ('refund_due', 'refund_pending')), 0),
      'failed_paise', coalesce(sum(p.amount_paise) filter (where p.status = 'refund_failed'), 0),
      'net_paise', coalesce(sum(p.amount_paise) filter (where p.status = 'captured'), 0),
      'payments', count(*),
      'refunds', count(*) filter (where p.status <> 'captured'),
      'attention', (select count(*) from public.payments x
                    where x.status = 'refund_failed'
                       or (x.status in ('refund_due', 'refund_pending') and x.updated_at < now() - interval '1 day')
                       or (x.status = 'captured' and x.booking_id is null))
    )
    from public.payments p
    where (p_from is null or p.created_at >= p_from) and (p_to is null or p.created_at < p_to)
  );
end;
$$;

-- A goodwill refund of a captured payment. p_keep_seat = false also cancels the seat.
create or replace function api.admin_refund_payment(p_actor uuid, p_id uuid, p_keep_seat boolean, p_note text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  p  public.payments;
  b  public.bookings;
begin
  perform private.assert_perm(p_actor, 'refunds.write');
  if coalesce(trim(p_note), '') = '' then
    raise exception using errcode = 'WS422', message = 'reason_required';
  end if;
  select * into p from public.payments where id = p_id;
  if not found then
    raise exception using errcode = 'WS404', message = 'payment_not_found';
  end if;
  if p.booking_id is not null then
    perform 1 from public.events e join public.bookings bb on bb.event_id = e.id where bb.id = p.booking_id for update of e;
    select * into b from public.bookings where id = p.booking_id for update;
  end if;
  select * into p from public.payments where id = p_id for update;
  if p.status <> 'captured' then
    raise exception using errcode = 'WS422', message = 'not_captured';
  end if;

  if not p_keep_seat and b.id is not null and b.status = 'confirmed' then
    update public.bookings set status = 'voided', void_reason = 'goodwill', ended_at = now() where id = b.id;
  end if;
  update public.payments
  set status = 'refund_due', refund_reason = coalesce(refund_reason, 'goodwill'),
      refund_requested_by = p_actor, refund_note = left(trim(p_note), 300)
  where id = p_id and status in ('captured', 'refund_due');

  perform private.audit(p_actor, 'payment.refund', 'payment', p_id::text,
    case when p_keep_seat then 'seat kept: ' else 'seat cancelled: ' end || left(trim(p_note), 200));
  return private.admin_payment_json((select x from public.payments x where x.id = p_id), private.has_perm(p_actor, 'users.pii'));
end;
$$;

-- A refund Razorpay refused: try again (a new attempt, so a new idempotency key).
create or replace function api.admin_retry_refund(p_actor uuid, p_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.assert_perm(p_actor, 'refunds.write');
  update public.payments
  set status = 'refund_due', refund_attempt = refund_attempt + 1, refund_error = null, refund_claimed_at = null
  where id = p_id and status = 'refund_failed';
  if not found then
    raise exception using errcode = 'WS422', message = 'not_failed';
  end if;
  perform private.audit(p_actor, 'payment.retry_refund', 'payment', p_id::text);
  return private.admin_payment_json((select x from public.payments x where x.id = p_id), private.has_perm(p_actor, 'users.pii'));
end;
$$;

-- Records a refund made outside the system (in the Razorpay dashboard). An unmatched captured
-- payment gets the reason mismatch.
create or replace function api.admin_mark_refunded(p_actor uuid, p_id uuid, p_refund_id text, p_note text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.assert_perm(p_actor, 'refunds.write');
  if coalesce(trim(p_note), '') = '' then
    raise exception using errcode = 'WS422', message = 'reason_required';
  end if;
  update public.payments
  set status = 'refunded', refunded_at = now(),
      refund_reason = coalesce(refund_reason, 'mismatch'),
      refund_id = case when coalesce(p_refund_id, '') ~ '^rfnd_[A-Za-z0-9]{6,40}$' then p_refund_id else refund_id end,
      refund_note = left(trim(p_note), 300), refund_requested_by = coalesce(refund_requested_by, p_actor), refund_error = null
  where id = p_id
    and (status in ('refund_due', 'refund_pending', 'refund_failed') or (status = 'captured' and booking_id is null));
  if not found then
    raise exception using errcode = 'WS422', message = 'not_refundable_here';
  end if;
  perform private.audit(p_actor, 'payment.mark_refunded', 'payment', p_id::text, left(trim(p_note), 200));
  return private.admin_payment_json((select x from public.payments x where x.id = p_id), private.has_perm(p_actor, 'users.pii'));
end;
$$;

-- An unmatched captured payment (no booking found for it) that the team has traced to a booking:
-- seats it when the seat can still be had; otherwise says why (refund it instead).
create or replace function api.admin_attach_payment(p_actor uuid, p_id uuid, p_booking uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  p        public.payments;
  b        public.bookings;
  e        public.events;
  v_event  uuid;
begin
  perform private.assert_perm(p_actor, 'refunds.write');
  select event_id into v_event from public.bookings where id = p_booking;
  if v_event is null then
    raise exception using errcode = 'WS404', message = 'booking_not_found';
  end if;
  select * into e from public.events where id = v_event for update;
  select * into b from public.bookings where id = p_booking for update;
  select * into p from public.payments where id = p_id for update;
  if not found or p.status <> 'captured' or p.booking_id is not null then
    raise exception using errcode = 'WS422', message = 'not_unmatched';
  end if;
  if b.status not in ('held', 'expired') then
    raise exception using errcode = 'WS422', message = 'cannot_seat', detail = 'booking_' || b.status;
  end if;
  if p.amount_paise <> b.amount_paise or p.currency <> 'INR' then
    raise exception using errcode = 'WS422', message = 'cannot_seat', detail = 'amount_mismatch';
  end if;
  if e.status <> 'published' or now() >= e.starts_at then
    raise exception using errcode = 'WS422', message = 'cannot_seat', detail = 'event_closed';
  end if;
  if b.status = 'expired' and private.seats_taken(e.id) >= e.capacity then
    raise exception using errcode = 'WS422', message = 'cannot_seat', detail = 'sold_out';
  end if;
  if exists (select 1 from public.bookings x where x.event_id = e.id and x.user_id = b.user_id and x.id <> b.id and x.status = 'confirmed') then
    raise exception using errcode = 'WS422', message = 'cannot_seat', detail = 'already_booked';
  end if;
  update public.bookings set status = 'expired', ended_at = now()
  where event_id = e.id and user_id = b.user_id and id <> b.id and status = 'held';
  update public.bookings set status = 'confirmed', confirmed_at = now(), hold_expires_at = coalesce(hold_expires_at, now()), ended_at = null
  where id = b.id;
  update public.payments set booking_id = b.id, user_id = b.user_id where id = p_id;
  perform private.audit(p_actor, 'payment.attach', 'payment', p_id::text, 'seated booking ' || b.id);
  return private.admin_payment_json((select x from public.payments x where x.id = p_id), private.has_perm(p_actor, 'users.pii'));
end;
$$;

-- -----------------------------------------------------------------------------
-- pods
-- -----------------------------------------------------------------------------
create or replace function api.admin_get_pods(p_actor uuid, p_event uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  e public.events;
begin
  perform private.assert_perm(p_actor, 'events.read');
  select * into e from public.events where id = p_event;
  if not found then
    raise exception using errcode = 'WS404', message = 'event_not_found';
  end if;
  return jsonb_build_object(
    'event', jsonb_build_object('id', e.id, 'slug', e.slug, 'title', e.title, 'kind', e.kind, 'city_slug', e.city_slug, 'starts_at', e.starts_at,
                                'venue_reveal_at', e.venue_reveal_at, 'pod_size', e.pod_size, 'women_only', e.women_only,
                                'capacity', e.capacity, 'status', e.status, 'venue', private.venue_json(e)),
    'layout', (select to_jsonb(pl) || jsonb_build_object('finalized_by_email', (select u.email from auth.users u where u.id = pl.finalized_by))
               from public.pod_layouts pl where pl.event_id = p_event),
    'pods', coalesce((
      select jsonb_agg(to_jsonb(pd) || jsonb_build_object(
        'venue_name', (select v.name from public.venues v where v.id = pd.venue_id),
        'members', coalesce((select jsonb_agg(pm.booking_id order by pm.created_at) from public.pod_members pm where pm.pod_id = pd.id), '[]'::jsonb)
      ) order by pd.sort, pd.label)
      from public.pods pd where pd.event_id = p_event
    ), '[]'::jsonb),
    'guests', api.admin_event_roster(p_actor, p_event)
  );
end;
$$;

-- Replaces an event's whole pod layout (hq sends the board as it looks). p_version is the layout
-- version the board was loaded at (0 = none yet); someone else saving in between → WSA09.
-- p_pods: [{id?, label, table_label?, venue_id?, meet_note?, internal_note?, members: [booking_id…]}]
create or replace function api.admin_save_pods(p_actor uuid, p_event uuid, p_version integer, p_pods jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  pl      public.pod_layouts;
  x       jsonb;
  v_pod   uuid;
  v_ord   integer := 0;
  v_ids   uuid[];
begin
  perform private.assert_perm(p_actor, 'pods.write');
  -- lock order: event → its confirmed seats → the layout
  perform 1 from public.events where id = p_event for update;
  if not found then
    raise exception using errcode = 'WS404', message = 'event_not_found';
  end if;
  perform 1 from public.bookings where event_id = p_event and status = 'confirmed' order by id for share;

  select * into pl from public.pod_layouts where event_id = p_event for update;
  if coalesce(pl.version, 0) <> coalesce(p_version, 0) then
    raise exception using errcode = 'WSA09', message = 'stale';
  end if;
  if pl.status = 'final' then
    raise exception using errcode = 'WS422', message = 'pods_final', hint = 'unlock the pods first';
  end if;
  if jsonb_typeof(p_pods) <> 'array' or jsonb_array_length(p_pods) > 100 then
    raise exception using errcode = 'WS422', message = 'invalid_pods';
  end if;

  select array_agg(m::uuid) into v_ids
  from jsonb_array_elements(p_pods) pod, jsonb_array_elements_text(pod -> 'members') m;
  if v_ids is not null then
    if cardinality(v_ids) <> (select count(distinct u) from unnest(v_ids) u) then
      raise exception using errcode = 'WS422', message = 'guest_in_two_pods';
    end if;
    if exists (select 1 from unnest(v_ids) u where not exists (
                 select 1 from public.bookings b where b.id = u and b.event_id = p_event and b.status = 'confirmed')) then
      raise exception using errcode = 'WS422', message = 'not_confirmed';
    end if;
  end if;

  if pl.event_id is null then
    insert into public.pod_layouts (event_id, status, version, updated_by) values (p_event, 'draft', 1, p_actor) returning * into pl;
  else
    update public.pod_layouts set version = version + 1, updated_by = p_actor, updated_at = now()
    where event_id = p_event returning * into pl;
  end if;

  delete from public.pods where event_id = p_event;
  for x in select * from jsonb_array_elements(p_pods) loop
    v_ord := v_ord + 1;
    insert into public.pods (id, event_id, label, table_label, venue_id, meet_note, internal_note, sort)
    values (coalesce(private.try_uuid(x ->> 'id'), gen_random_uuid()), p_event,
            coalesce(nullif(trim(x ->> 'label'), ''), 'pod ' || v_ord),
            nullif(trim(x ->> 'table_label'), ''), private.try_uuid(x ->> 'venue_id'),
            nullif(trim(x ->> 'meet_note'), ''), nullif(trim(x ->> 'internal_note'), ''), v_ord)
    returning id into v_pod;
    insert into public.pod_members (booking_id, pod_id, event_id)
    select m::uuid, v_pod, p_event from jsonb_array_elements_text(x -> 'members') m;
  end loop;

  perform private.audit(p_actor, 'pods.save', 'event', p_event::text,
    jsonb_array_length(p_pods) || ' pods, ' || coalesce(cardinality(v_ids), 0) || ' guests seated');
  return api.admin_get_pods(p_actor, p_event);
end;
$$;

-- Locks the layout: guests see their table (and its venue) at the reveal. Everyone confirmed
-- must have a pod unless p_force.
create or replace function api.admin_finalize_pods(p_actor uuid, p_event uuid, p_version integer, p_force boolean default false, p_notify boolean default true)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  pl     public.pod_layouts;
  v_left integer;
begin
  perform private.assert_perm(p_actor, 'pods.write');
  perform 1 from public.events where id = p_event for update;
  select * into pl from public.pod_layouts where event_id = p_event for update;
  if pl.event_id is null then
    raise exception using errcode = 'WS422', message = 'no_pods';
  end if;
  if pl.version <> p_version then
    raise exception using errcode = 'WSA09', message = 'stale';
  end if;
  select count(*) into v_left from public.bookings b
  where b.event_id = p_event and b.status = 'confirmed'
    and not exists (select 1 from public.pod_members pm where pm.booking_id = b.id);
  if v_left > 0 and not p_force then
    raise exception using errcode = 'WS422', message = 'unseated_guests', detail = v_left::text;
  end if;
  if not p_notify then
    perform set_config('ws.suppress_notify', 'on', true);
  end if;
  update public.pod_layouts set status = 'final', finalized_at = now(), finalized_by = p_actor, version = version + 1, updated_at = now()
  where event_id = p_event;
  perform private.audit(p_actor, 'pods.finalize', 'event', p_event::text, case when v_left > 0 then v_left || ' guests without a pod' end);
  return api.admin_get_pods(p_actor, p_event);
end;
$$;

create or replace function api.admin_unfinalize_pods(p_actor uuid, p_event uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.assert_perm(p_actor, 'pods.write');
  update public.pod_layouts set status = 'draft', finalized_at = null, finalized_by = null, version = version + 1, updated_at = now()
  where event_id = p_event and status = 'final';
  if not found then
    raise exception using errcode = 'WS422', message = 'not_final';
  end if;
  perform private.audit(p_actor, 'pods.unfinalize', 'event', p_event::text);
  return api.admin_get_pods(p_actor, p_event);
end;
$$;

-- -----------------------------------------------------------------------------
-- staff
-- -----------------------------------------------------------------------------
create or replace function api.admin_list_staff(p_actor uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.assert_perm(p_actor, 'staff.manage');
  return coalesce((
    select jsonb_agg(to_jsonb(s) || jsonb_build_object(
      'email', u.email, 'display_name', p.display_name, 'last_sign_in_at', u.last_sign_in_at,
      'created_by_email', (select x.email from auth.users x where x.id = s.created_by)
    ) order by case s.role when 'owner' then 0 when 'admin' then 1 else 2 end, u.email)
    from private.staff s
    join auth.users u on u.id = s.user_id
    left join public.profiles p on p.user_id = s.user_id
  ), '[]'::jsonb);
end;
$$;

-- The account behind an email (null when there's none yet: the Edge Function creates it).
create or replace function api.admin_find_user_by_email(p_actor uuid, p_email text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.assert_perm(p_actor, 'staff.manage');
  return (select u.id from auth.users u where lower(u.email) = lower(trim(p_email)) and not u.is_anonymous limit 1);
end;
$$;

-- Adds or changes a staff member. Nobody changes their own role or status; only owners touch owners.
create or replace function api.admin_save_staff(p_actor uuid, p_user uuid, p_role text, p_status text default 'active')
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_me    text;
  old_s   private.staff;
  s       private.staff;
begin
  v_me := private.assert_perm(p_actor, 'staff.manage');
  if p_user = p_actor then
    raise exception using errcode = 'WS403', message = 'cannot_change_self';
  end if;
  select * into old_s from private.staff where user_id = p_user for update;
  if (p_role = 'owner' or old_s.role = 'owner') and v_me <> 'owner' then
    raise exception using errcode = 'WS403', message = 'owners_only';
  end if;
  if not exists (select 1 from auth.users u where u.id = p_user and not u.is_anonymous) then
    raise exception using errcode = 'WS404', message = 'user_not_found';
  end if;
  insert into private.staff (user_id, role, status, created_by) values (p_user, p_role, coalesce(p_status, 'active'), p_actor)
  on conflict (user_id) do update set role = excluded.role, status = excluded.status
  returning * into s;
  perform private.audit(p_actor, case when old_s.user_id is null then 'staff.add' else 'staff.update' end, 'staff', p_user::text,
    (select u.email from auth.users u where u.id = p_user) || ' → ' || s.role || ' (' || s.status || ')',
    to_jsonb(old_s), to_jsonb(s));
  return to_jsonb(s);
end;
$$;

create or replace function api.admin_remove_staff(p_actor uuid, p_user uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_me  text;
  s     private.staff;
begin
  v_me := private.assert_perm(p_actor, 'staff.manage');
  if p_user = p_actor then
    raise exception using errcode = 'WS403', message = 'cannot_change_self';
  end if;
  select * into s from private.staff where user_id = p_user for update;
  if not found then
    raise exception using errcode = 'WS404', message = 'staff_not_found';
  end if;
  if s.role = 'owner' and v_me <> 'owner' then
    raise exception using errcode = 'WS403', message = 'owners_only';
  end if;
  delete from private.staff where user_id = p_user;
  perform private.audit(p_actor, 'staff.remove', 'staff', p_user::text,
    (select u.email from auth.users u where u.id = p_user), to_jsonb(s), null);
end;
$$;

-- -----------------------------------------------------------------------------
-- audit log
-- -----------------------------------------------------------------------------
create or replace function api.admin_list_audit(
  p_actor        uuid,
  p_by           uuid default null,
  p_entity_type  text default null,
  p_entity_id    text default null,
  p_action       text default null,
  p_from         timestamptz default null,
  p_to           timestamptz default null,
  p_limit        integer default 50,
  p_cursor       text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_items  jsonb;
  v_cursor bigint;
  v_n      integer;
begin
  perform private.assert_perm(p_actor, 'audit.read');
  perform private.check_limit(p_limit);
  if p_cursor is not null and p_cursor !~ '^[0-9]{1,18}$' then
    raise exception using errcode = 'WS422', message = 'invalid_cursor';
  end if;
  with page as (
    select a.* from private.audit_log a
    where (p_by is null or a.actor_id = p_by)
      and (p_entity_type is null or a.entity_type = p_entity_type)
      and (p_entity_id is null or a.entity_id = p_entity_id)
      and (p_action is null or a.action like p_action || '%')
      and (p_from is null or a.at >= p_from)
      and (p_to is null or a.at < p_to)
      and (p_cursor is null or a.id < p_cursor::bigint)
    order by a.id desc
    limit p_limit + 1
  ),
  numbered as (select page.*, row_number() over (order by page.id desc) as rn from page)
  select coalesce(jsonb_agg(to_jsonb(n) - 'rn' order by n.rn) filter (where n.rn <= p_limit), '[]'::jsonb),
         max(case when n.rn = p_limit then n.id end),
         count(*)
  into v_items, v_cursor, v_n
  from numbered n;
  return jsonb_build_object('items', v_items, 'next_cursor', case when v_n > p_limit then v_cursor::text end);
end;
$$;

-- -----------------------------------------------------------------------------
-- search (⌘K): a few of each kind, filtered by what the caller may see
-- -----------------------------------------------------------------------------
create or replace function api.admin_search(p_actor uuid, p_q text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_q    text := nullif(trim(p_q), '');
  v_pii  boolean;
  v_dig  text := nullif(regexp_replace(coalesce(p_q, ''), '[^0-9]', '', 'g'), '');
begin
  perform private.assert_perm(p_actor, 'dashboard.read');
  v_pii := private.has_perm(p_actor, 'users.pii');
  if v_q is null or length(v_q) < 2 then
    return jsonb_build_object('users', '[]'::jsonb, 'events', '[]'::jsonb, 'bookings', '[]'::jsonb, 'payments', '[]'::jsonb);
  end if;
  return jsonb_build_object(
    'users', case when private.has_perm(p_actor, 'users.read') then coalesce((
      select jsonb_agg(jsonb_build_object('user_id', x.id, 'display_name', x.display_name,
                                          'email', case when v_pii then x.email else private.mask_email(x.email) end))
      from (
        select u.id, u.email, p.display_name from auth.users u left join public.profiles p on p.user_id = u.id
        where not u.is_anonymous
          and (u.email ilike '%' || v_q || '%' or p.display_name ilike '%' || v_q || '%'
               or (v_dig is not null and length(v_dig) >= 4 and p.whatsapp_e164 like '%' || v_dig || '%'))
        order by u.created_at desc limit 6
      ) x), '[]'::jsonb) else '[]'::jsonb end,
    'events', case when private.has_perm(p_actor, 'events.read') then coalesce((
      select jsonb_agg(jsonb_build_object('id', x.id, 'title', x.title, 'slug', x.slug, 'starts_at', x.starts_at, 'status', x.status))
      from (select e.* from public.events e where e.title ilike '%' || v_q || '%' or e.slug ilike '%' || v_q || '%'
            order by e.starts_at desc limit 6) x), '[]'::jsonb) else '[]'::jsonb end,
    'bookings', case when private.has_perm(p_actor, 'bookings.read') then coalesce((
      select jsonb_agg(jsonb_build_object('id', b.id, 'status', b.status, 'event_title', e.title))
      from public.bookings b join public.events e on e.id = b.event_id
      where b.id::text = v_q or b.rzp_order_id = v_q), '[]'::jsonb) else '[]'::jsonb end,
    'payments', case when private.has_perm(p_actor, 'payments.read') then coalesce((
      select jsonb_agg(jsonb_build_object('id', p.id, 'rzp_payment_id', p.rzp_payment_id, 'status', p.status, 'amount_paise', p.amount_paise))
      from public.payments p
      where p.rzp_payment_id = v_q or p.rzp_order_id = v_q or p.refund_id = v_q or p.id::text = v_q), '[]'::jsonb) else '[]'::jsonb end
  );
end;
$$;

-- -----------------------------------------------------------------------------
-- privileges
-- -----------------------------------------------------------------------------
revoke all on all functions in schema api from public, anon, authenticated;
grant execute on all functions in schema api to service_role;
revoke all on all functions in schema private from public, anon, authenticated;
