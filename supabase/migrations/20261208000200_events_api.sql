-- =============================================================================
-- api.* for events, bookings and payments (called by the `api` Edge Function as service_role)
--
-- Same rules as …_api_functions.sql: SECURITY DEFINER, empty search_path, the caller's user id
-- comes from a verified JWT. New SQLSTATEs (mapped in _shared/errors.ts):
--   WSB01 sold_out · WSB02 booking_closed · WSB03 not_eligible · WSB04 already_booked
--   WSB05 hold conflict (retry) · WSB06 quiz_required
--
-- Concurrency: every seat change for an event first locks that event's row (FOR UPDATE), then the
-- booking, then the payment — always in that order — so seats can't be oversold and two
-- deliveries of the same payment can't both seat someone.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- helpers
-- -----------------------------------------------------------------------------

-- A text → uuid cast that never throws (webhook payloads are not trusted).
create or replace function private.try_uuid(p text)
returns uuid
language sql
immutable
set search_path = ''
as $$
  select case when p ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then p::uuid end
$$;

-- The quiz result of the caller's submitted response to the published questionnaire
-- (null = no submitted quiz). The archetype emoji travels inside it.
create or replace function private.quiz_result(p_user uuid, p_slug text default 'vibe')
returns jsonb
language sql
stable
set search_path = ''
as $$
  select r.result
  from public.responses r
  join public.questionnaires qn on qn.id = r.questionnaire_id
  where r.user_id = p_user and qn.slug = p_slug and qn.status = 'published' and r.status = 'submitted'
$$;

-- Seats taken right now: confirmed + unexpired holds.
create or replace function private.seats_taken(p_event uuid)
returns integer
language sql
stable
set search_path = ''
as $$
  select count(*)::integer
  from public.bookings b
  where b.event_id = p_event
    and (b.status = 'confirmed' or (b.status = 'held' and b.hold_expires_at > now()))
$$;

create or replace function private.event_json(e public.events, p_with_venue boolean)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select jsonb_build_object(
    'id', e.id,
    'slug', e.slug,
    'citySlug', e.city_slug,
    'kind', e.kind,
    'format', e.format,
    'title', e.title,
    'hook', e.hook,
    'description', e.description,
    'area', e.area,
    'venue', case when p_with_venue and e.venue_name is not null then jsonb_build_object(
      'name', e.venue_name, 'address', e.venue_address, 'mapUrl', e.venue_map_url) end,
    'host', case when e.host_name is not null then jsonb_build_object('name', e.host_name, 'blurb', e.host_blurb) end,
    'startsAt', e.starts_at,
    'endsAt', e.ends_at,
    'bookingClosesAt', e.booking_closes_at,
    'venueRevealAt', e.venue_reveal_at,
    'pricePaise', e.price_paise,
    'priceNote', e.price_note,
    'spendNote', e.spend_note,
    'capacity', e.capacity,
    'minSeats', e.min_seats,
    'podSize', e.pod_size,
    'womenOnly', e.women_only,
    'languages', to_jsonb(e.languages),
    'ageBrackets', to_jsonb(e.age_brackets),
    'energy', e.energy,
    'depth', e.depth,
    'tags', to_jsonb(e.tags),
    'forArchetypes', to_jsonb(e.for_archetypes),
    'coverUrl', e.cover_url,
    'status', e.status,
    'publishedAt', e.published_at
  )
$$;

-- Live numbers for one event. The archetype mix stays hidden below 3 confirmed seats (K_ANON),
-- so nobody can work out who booked.
create or replace function private.event_stats(p_event uuid, p_capacity integer)
returns jsonb
language sql
stable
set search_path = ''
as $$
  with confirmed as (
    select b.user_id, b.confirmed_at
    from public.bookings b
    where b.event_id = p_event and b.status = 'confirmed'
  ),
  mix as (
    select a.result -> 'archetype' ->> 'key' as key,
           a.result -> 'archetype' ->> 'emoji' as emoji,
           count(*) as n
    from confirmed c
    cross join lateral (select private.quiz_result(c.user_id) as result) a
    where jsonb_typeof(a.result -> 'archetype') = 'object'
    group by 1, 2
  )
  select jsonb_build_object(
    'seatsLeft', greatest(p_capacity - private.seats_taken(p_event), 0),
    'booked', (select count(*) from confirmed),
    'booked24h', (select count(*) from confirmed where confirmed_at > now() - interval '24 hours'),
    'archetypeMix', case when (select count(*) from confirmed) >= 3 -- K_ANON
      then (select coalesce(jsonb_agg(jsonb_build_object('key', key, 'emoji', emoji, 'count', n) order by n desc, key), '[]'::jsonb) from mix)
    end
  )
$$;

create or replace function private.booking_json(p_booking uuid)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select jsonb_build_object(
    'id', b.id,
    'eventId', b.event_id,
    'status', case when b.status = 'held' and b.hold_expires_at <= now() then 'expired' else b.status end,
    'amountPaise', b.amount_paise,
    'holdExpiresAt', b.hold_expires_at,
    'orderId', b.rzp_order_id,
    'confirmedAt', b.confirmed_at,
    'createdAt', b.created_at,
    'refund', (
      select jsonb_build_object('status', p.status, 'reason', p.refund_reason, 'refundedAt', p.refunded_at)
      from public.payments p
      where p.booking_id = b.id and p.refund_reason is not null
      order by p.created_at desc
      limit 1
    )
  )
  from public.bookings b
  where b.id = p_booking
$$;

-- -----------------------------------------------------------------------------
-- reads
-- -----------------------------------------------------------------------------

-- Public: published, upcoming events with live seat numbers. Matched venues are never included.
create or replace function api.list_events(p_city text default null)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'generatedAt', now(),
    'events', coalesce((
      select jsonb_agg(x.j order by x.starts_at, x.id)
      from (
        select private.event_json(e, e.kind = 'partner') || private.event_stats(e.id, e.capacity) as j,
               e.starts_at,
               e.id
        from public.events e
        where e.status = 'published'
          and e.starts_at > now()
          and (p_city is null or e.city_slug = p_city)
        order by e.starts_at, e.id
        limit 200
      ) x
    ), '[]'::jsonb)
  )
$$;

-- The caller's bookings (recent + upcoming). A matched venue shows only to confirmed guests, from
-- its reveal time.
create or replace function api.my_bookings(p_user uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(jsonb_agg(x.j order by x.starts_at, x.created_at), '[]'::jsonb)
  from (
    select
      private.booking_json(b.id) || jsonb_build_object('event', private.event_json(e,
        e.kind = 'partner'
        or (b.status = 'confirmed' and e.venue_reveal_at is not null and now() >= e.venue_reveal_at))) as j,
      e.starts_at,
      b.created_at
    from public.bookings b
    join public.events e on e.id = b.event_id
    where b.user_id = p_user
      and e.starts_at > now() - interval '30 days'
      and (b.status <> 'expired' or b.updated_at > now() - interval '1 day')
    order by e.starts_at, b.created_at
    limit 50
  ) x
$$;

create or replace function api.get_booking(p_user uuid, p_booking uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not exists (select 1 from public.bookings where id = p_booking and user_id = p_user) then
    raise exception using errcode = 'WS404', message = 'booking_not_found';
  end if;
  return private.booking_json(p_booking);
end;
$$;

-- -----------------------------------------------------------------------------
-- holding a seat
-- -----------------------------------------------------------------------------
create or replace function api.hold_seat(p_user uuid, p_event uuid, p_source text default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  e  public.events;
  p  public.profiles;
  b  public.bookings;
begin
  -- 1. seats are for people who took the quiz (we match tables on it)
  if private.quiz_result(p_user) is null then
    raise exception using errcode = 'WSB06', message = 'quiz_required';
  end if;

  -- 2. lock the event: every seat change for it queues here
  select * into e from public.events where id = p_event for update;
  if not found or e.status = 'draft' then
    raise exception using errcode = 'WS404', message = 'event_not_found';
  end if;
  if e.status <> 'published' or now() >= e.booking_closes_at then
    raise exception using errcode = 'WSB02', message = 'booking_closed';
  end if;

  -- 3. who the table is for (site/src/events/rank.ts mirrors this)
  select * into p from public.profiles where user_id = p_user;
  if e.women_only and coalesce(p.gender, 'man') = 'man' then
    raise exception using errcode = 'WSB03', message = 'not_eligible', detail = 'women_only';
  end if;
  if e.age_brackets is not null and (p.age_bracket is null or not (p.age_bracket = any (e.age_brackets))) then
    raise exception using errcode = 'WSB03', message = 'not_eligible', detail = 'age';
  end if;
  if not (coalesce(p.languages, '{}') && e.languages) then
    raise exception using errcode = 'WSB03', message = 'not_eligible', detail = 'language';
  end if;

  -- 4. tidy the caller's own holds: stale ones expire; a live hold on another event is let go
  update public.bookings
  set status = 'expired', ended_at = now()
  where user_id = p_user
    and status = 'held'
    and (hold_expires_at <= now() or event_id <> p_event);

  -- 5. already in? (a retry gets the same hold back, with its order)
  select * into b from public.bookings
  where event_id = p_event and user_id = p_user and status in ('held', 'confirmed');
  if found then
    if b.status = 'confirmed' then
      raise exception using errcode = 'WSB04', message = 'already_booked';
    end if;
    return private.booking_json(b.id);
  end if;

  -- 6. a seat must be free
  if private.seats_taken(p_event) >= e.capacity then
    raise exception using errcode = 'WSB01', message = 'sold_out';
  end if;

  -- 7. hold it for 15 minutes (HOLD_MINUTES); a free event confirms straight away
  begin
    insert into public.bookings (event_id, user_id, status, amount_paise, hold_expires_at, source, confirmed_at)
    values (
      p_event, p_user,
      case when e.price_paise = 0 then 'confirmed' else 'held' end,
      e.price_paise,
      case when e.price_paise > 0 then now() + interval '15 minutes' end,
      p_source,
      case when e.price_paise = 0 then now() end
    )
    returning * into b;
  exception when unique_violation then
    -- the same person holding another event at the very same moment
    raise exception using errcode = 'WSB05', message = 'hold_conflict';
  end;
  return private.booking_json(b.id);
end;
$$;

-- Stores the Razorpay order made for a hold. Only the first order sticks: a retried request
-- gets the stored one back, so one hold never ends up with two live orders.
create or replace function api.attach_order(p_user uuid, p_booking uuid, p_order text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not exists (select 1 from public.bookings where id = p_booking and user_id = p_user) then
    raise exception using errcode = 'WS404', message = 'booking_not_found';
  end if;
  update public.bookings
  set rzp_order_id = p_order
  where id = p_booking and user_id = p_user and status = 'held' and rzp_order_id is null;
  return private.booking_json(p_booking);
end;
$$;

-- "let it go": the caller gives up an unpaid hold.
create or replace function api.release_hold(p_user uuid, p_booking uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not exists (select 1 from public.bookings where id = p_booking and user_id = p_user) then
    raise exception using errcode = 'WS404', message = 'booking_not_found';
  end if;
  update public.bookings
  set status = 'expired', ended_at = now()
  where id = p_booking and user_id = p_user and status = 'held';
  return private.booking_json(p_booking);
end;
$$;

-- "can't make it": a confirmed seat goes back to the pool. No refund (the policy shown before paying).
create or replace function api.release_seat(p_user uuid, p_booking uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  b  public.bookings;
  e  public.events;
begin
  select * into b from public.bookings where id = p_booking and user_id = p_user;
  if not found then
    raise exception using errcode = 'WS404', message = 'booking_not_found';
  end if;
  select * into e from public.events where id = b.event_id for update;
  select * into b from public.bookings where id = p_booking for update;
  if b.status <> 'confirmed' then
    raise exception using errcode = 'WS422', message = 'not_confirmed';
  end if;
  if now() >= e.starts_at then
    raise exception using errcode = 'WSB02', message = 'event_started';
  end if;
  update public.bookings set status = 'released', ended_at = now() where id = b.id;
  return private.booking_json(b.id);
end;
$$;

-- Account deletion (DPDP): gives up the person's live seats first, so they don't count against
-- nobody once the user id is nulled. Returns how many were released.
create or replace function api.release_user_seats(p_user uuid)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_n integer;
begin
  update public.bookings b
  set status = case when b.status = 'held' then 'expired' else 'released' end,
      ended_at = now()
  where b.user_id = p_user
    and (b.status = 'held'
         or (b.status = 'confirmed' and exists (select 1 from public.events e where e.id = b.event_id and e.starts_at > now())));
  get diagnostics v_n = row_count;
  return v_n;
end;
$$;

create or replace function api.notify_me(p_user uuid, p_event uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
begin
  if private.quiz_result(p_user) is null then
    raise exception using errcode = 'WSB06', message = 'quiz_required';
  end if;
  if not exists (select 1 from public.events where id = p_event and status = 'published') then
    raise exception using errcode = 'WS404', message = 'event_not_found';
  end if;
  insert into public.event_interest (event_id, user_id) values (p_event, p_user)
  on conflict (event_id, user_id) do nothing;
  return jsonb_build_object('ok', true);
end;
$$;

-- -----------------------------------------------------------------------------
-- payments
-- -----------------------------------------------------------------------------

-- Records one captured Razorpay payment and decides what it buys. Safe to call any number of
-- times for the same payment (webhook, Checkout verify, redirect callback, reconciliation):
-- the first call decides, later ones report. Never raises for a payment it can't use —
-- that money is queued for a refund instead, so Razorpay's retries always end.
--   outcome: seated · known (already recorded) · refund · unmatched (no booking: see the ops view)
create or replace function private.record_payment(
  p_payment       text,
  p_order         text,
  p_amount        integer,
  p_currency      text,
  p_booking_hint  uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  b         public.bookings;
  e         public.events;
  v_pay     public.payments;
  v_booking uuid;
  v_reason  text;
  v_other   public.bookings;
begin
  select * into v_pay from public.payments where rzp_payment_id = p_payment;
  if found then
    return jsonb_build_object('outcome', 'known', 'bookingId', v_pay.booking_id, 'payment', v_pay.status);
  end if;

  -- which booking: the one that owns the order, else the booking id Razorpay echoes in the notes
  select id into v_booking from public.bookings where rzp_order_id = p_order;
  if v_booking is null and p_booking_hint is not null then
    select id into v_booking from public.bookings
    where id = p_booking_hint and (rzp_order_id is null or rzp_order_id = p_order);
  end if;

  if v_booking is null then
    insert into public.payments (rzp_payment_id, rzp_order_id, amount_paise, currency)
    values (p_payment, p_order, p_amount, p_currency)
    on conflict (rzp_payment_id) do nothing;
    return jsonb_build_object('outcome', 'unmatched', 'bookingId', null, 'payment', 'captured');
  end if;

  -- lock order: event → booking → payment
  select e2.* into e from public.events e2 join public.bookings b2 on b2.event_id = e2.id where b2.id = v_booking for update of e2;
  select * into b from public.bookings where id = v_booking for update;

  -- a concurrent delivery may have recorded it while we waited for the lock
  select * into v_pay from public.payments where rzp_payment_id = p_payment;
  if found then
    return jsonb_build_object('outcome', 'known', 'bookingId', v_pay.booking_id, 'payment', v_pay.status);
  end if;

  if p_amount <> b.amount_paise or p_currency <> 'INR' then
    v_reason := 'mismatch';
  elsif b.status = 'confirmed' then
    v_reason := 'duplicate';               -- this seat was already paid for
  elsif b.status in ('released', 'voided') then
    v_reason := 'unseatable';
  elsif e.status = 'cancelled' then
    v_reason := 'event_cancelled';
  elsif e.status <> 'published' or now() >= e.starts_at then
    v_reason := 'unseatable';
  elsif b.status = 'held' and b.hold_expires_at > now() then
    v_reason := null;                      -- a live hold: the seat is waiting for this payment
  else
    -- the hold ran out before the money landed: seat them if booking is open and there's room
    select * into v_other from public.bookings
    where event_id = b.event_id and user_id = b.user_id and id <> b.id and status in ('held', 'confirmed');
    if found and v_other.status = 'confirmed' then
      v_reason := 'duplicate';
    else
      if found then
        -- they started again on this event; this payment wins, the newer hold is let go
        update public.bookings set status = 'expired', ended_at = now() where id = v_other.id;
      end if;
      if now() >= e.booking_closes_at or private.seats_taken(e.id) >= e.capacity then
        v_reason := 'unseatable';
      end if;
    end if;
  end if;

  begin
    if v_reason is null then
      update public.bookings
      set status = 'confirmed', confirmed_at = now(), hold_expires_at = coalesce(hold_expires_at, now()), ended_at = null
      where id = b.id;
      insert into public.payments (booking_id, user_id, rzp_payment_id, rzp_order_id, amount_paise, currency)
      values (b.id, b.user_id, p_payment, p_order, p_amount, p_currency);
    else
      insert into public.payments (booking_id, user_id, rzp_payment_id, rzp_order_id, amount_paise, currency, status, refund_reason)
      values (b.id, b.user_id, p_payment, p_order, p_amount, p_currency, 'refund_due', v_reason);
    end if;
  exception when unique_violation then
    -- whatever raced us, this money can't buy a seat: give it back
    v_reason := coalesce(v_reason, 'unseatable');
    insert into public.payments (booking_id, user_id, rzp_payment_id, rzp_order_id, amount_paise, currency, status, refund_reason)
    values (b.id, b.user_id, p_payment, p_order, p_amount, p_currency, 'refund_due', v_reason)
    on conflict (rzp_payment_id) do nothing;
  end;

  return jsonb_build_object(
    'outcome', case when v_reason is null then 'seated' else 'refund' end,
    'bookingId', b.id,
    'payment', case when v_reason is null then 'captured' else 'refund_due' end
  );
end;
$$;

-- Webhook: de-duplicates on Razorpay's event id and applies the event in ONE transaction, so a
-- failure rolls the de-dupe row back too and Razorpay's retry gets another go.
--   outcome: applied · duplicate · ignored (+ record_payment's outcomes)
create or replace function api.apply_payment_event(p_event_id text, p_type text, p_payload jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_out     jsonb;
  v_pay     jsonb := p_payload -> 'payment' -> 'entity';
  v_order   jsonb := p_payload -> 'order' -> 'entity';
  v_refund  jsonb := p_payload -> 'refund' -> 'entity';
  v_amount  text;
begin
  insert into private.payment_events (id, type) values (left(p_event_id, 100), left(coalesce(p_type, ''), 60))
  on conflict (id) do nothing;
  if not found then
    return jsonb_build_object('outcome', 'duplicate');
  end if;

  if p_type in ('payment.captured', 'order.paid') then
    v_amount := v_pay ->> 'amount';
    if jsonb_typeof(v_pay) is distinct from 'object'
       or v_pay ->> 'status' is distinct from 'captured'
       or coalesce(v_pay ->> 'id', '') !~ '^pay_[A-Za-z0-9]{6,40}$'
       or coalesce(v_pay ->> 'order_id', '') !~ '^order_[A-Za-z0-9]{6,40}$'
       or coalesce(v_amount, '') !~ '^[0-9]{1,9}$' then
      v_out := jsonb_build_object('outcome', 'ignored');
    else
      v_out := private.record_payment(
        v_pay ->> 'id',
        v_pay ->> 'order_id',
        v_amount::integer,
        upper(coalesce(v_pay ->> 'currency', 'INR')),
        private.try_uuid(coalesce(v_pay -> 'notes' ->> 'booking', v_order -> 'notes' ->> 'booking'))
      );
    end if;
  elsif p_type in ('refund.processed', 'refund.failed') then
    -- only refunds we asked for (a refund made by hand in the Razorpay dashboard is left alone)
    update public.payments
    set status = case when p_type = 'refund.processed' then 'refunded' else 'refund_failed' end,
        refund_id = case when coalesce(v_refund ->> 'id', '') ~ '^rfnd_[A-Za-z0-9]{6,40}$' then v_refund ->> 'id' else refund_id end,
        refunded_at = case when p_type = 'refund.processed' then now() else refunded_at end,
        refund_error = case when p_type = 'refund.failed' then 'razorpay: refund.failed' else refund_error end
    where rzp_payment_id = v_refund ->> 'payment_id'
      and refund_reason is not null
      and status in ('refund_due', 'refund_pending', 'refund_failed');
    v_out := jsonb_build_object('outcome', case when found then 'applied' else 'ignored' end);
  else
    v_out := jsonb_build_object('outcome', 'ignored');
  end if;

  update private.payment_events set outcome = v_out ->> 'outcome' where id = left(p_event_id, 100);
  return v_out;
end;
$$;

-- Checkout verify + redirect callback, after the Edge Function checked the signature and fetched
-- the payment from Razorpay (captured). p_user = null for the callback, where the signed
-- order id is the proof (there's no session on a redirect).
create or replace function api.confirm_verified_payment(
  p_user     uuid,
  p_booking  uuid,
  p_payment  text,
  p_order    text,
  p_amount   integer,
  p_currency text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not exists (
    select 1 from public.bookings
    where id = p_booking and rzp_order_id = p_order and (p_user is null or user_id = p_user)
  ) then
    raise exception using errcode = 'WS404', message = 'booking_not_found';
  end if;
  perform private.record_payment(p_payment, p_order, p_amount, upper(p_currency), p_booking);
  return private.booking_json(p_booking);
end;
$$;

-- Reconciliation: a captured payment found by asking Razorpay about an order (missed webhook).
create or replace function api.record_gateway_payment(
  p_payment  text,
  p_order    text,
  p_amount   integer,
  p_currency text,
  p_booking  uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
begin
  return private.record_payment(p_payment, p_order, p_amount, upper(p_currency), p_booking);
end;
$$;

-- Orders on holds that ran out without a recorded payment: worth asking Razorpay about (a webhook
-- may have been missed). Each is checked at most 3 times, 20+ minutes apart.
create or replace function api.reconcile_candidates(p_limit integer default 20)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v jsonb;
begin
  with picked as (
    select b.id
    from public.bookings b
    where b.rzp_order_id is not null
      and (b.status = 'expired' or (b.status = 'held' and b.hold_expires_at <= now()))
      and b.created_at > now() - interval '2 days'
      and b.reconcile_checks < 3
      and (b.reconciled_at is null or b.reconciled_at < now() - interval '20 minutes')
      and not exists (select 1 from public.payments p where p.rzp_order_id = b.rzp_order_id)
    order by b.created_at
    limit least(greatest(p_limit, 1), 100)
    for update skip locked
  ),
  touched as (
    update public.bookings b
    set reconciled_at = now(), reconcile_checks = b.reconcile_checks + 1
    from picked
    where b.id = picked.id
    returning b.id, b.rzp_order_id
  )
  select coalesce(jsonb_agg(jsonb_build_object('bookingId', id, 'orderId', rzp_order_id)), '[]'::jsonb)
  into v
  from touched;
  return v;
end;
$$;

-- -----------------------------------------------------------------------------
-- refunds (worker: POST /v1/internal/jobs/run, every 5 minutes)
-- -----------------------------------------------------------------------------

-- Claims refunds to send. A claim is a lease (refund_claimed_at), not a row lock: a row lock
-- would end when this call returns, long before the HTTP refund does. A stale lease is
-- re-claimed; Razorpay's idempotency key (the payment row id) makes the retry safe.
create or replace function api.claim_refunds(p_limit integer default 10, p_lease_seconds integer default 600)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v jsonb;
begin
  with picked as (
    select p.id
    from public.payments p
    where p.status = 'refund_due'
       or (p.status = 'refund_pending' and p.refund_claimed_at < now() - make_interval(secs => p_lease_seconds))
    order by p.created_at
    limit least(greatest(p_limit, 1), 50)
    for update skip locked
  ),
  claimed as (
    update public.payments p
    set status = 'refund_pending', refund_claimed_at = now()
    from picked
    where p.id = picked.id
    returning p.id, p.rzp_payment_id, p.amount_paise, p.refund_reason
  )
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', id, 'paymentId', rzp_payment_id, 'amountPaise', amount_paise, 'reason', refund_reason)), '[]'::jsonb)
  into v
  from claimed;
  return v;
end;
$$;

-- Records what Razorpay said about a refund request.
--   processed → refunded · pending → stays claimed until the refund.processed webhook (or the
--   lease runs out and it's asked again) · failed → refund_failed (see the ops view)
create or replace function api.mark_refund(p_payment uuid, p_refund_id text, p_status text, p_error text default null)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_status not in ('processed', 'pending', 'failed') then
    raise exception using errcode = 'WS422', message = 'unknown_refund_status';
  end if;
  update public.payments
  set refund_id = case when coalesce(p_refund_id, '') ~ '^rfnd_[A-Za-z0-9]{6,40}$' then p_refund_id else refund_id end,
      status = case p_status when 'processed' then 'refunded' when 'failed' then 'refund_failed' else 'refund_pending' end,
      refunded_at = case when p_status = 'processed' then now() else refunded_at end,
      refund_error = case when p_status = 'failed' then left(coalesce(p_error, 'failed'), 300) else refund_error end,
      refund_claimed_at = case when p_status = 'pending' then now() else refund_claimed_at end
  where id = p_payment and status = 'refund_pending';
end;
$$;

-- -----------------------------------------------------------------------------
-- triggers: cancelling an event (or voiding one seat) queues the refunds
-- -----------------------------------------------------------------------------

-- An event set to cancelled in Studio: every confirmed seat is voided (→ 100% back) and open holds end.
create or replace function private.on_event_cancelled()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.status = 'cancelled' and old.status is distinct from 'cancelled' then
    update public.bookings set status = 'voided', ended_at = now() where event_id = new.id and status = 'confirmed';
    update public.bookings set status = 'expired', ended_at = now() where event_id = new.id and status = 'held';
  end if;
  return null;
end;
$$;

create trigger events_cancel_refunds
  after update of status on public.events
  for each row execute function private.on_event_cancelled();

-- A confirmed seat set to voided (by the trigger above, or by hand when someone's table couldn't
-- form): its payment is queued for a full refund.
create or replace function private.on_booking_voided()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.status = 'voided' and old.status = 'confirmed' then
    update public.payments
    set status = 'refund_due',
        refund_reason = case
          when exists (select 1 from public.events e where e.id = new.event_id and e.status = 'cancelled') then 'event_cancelled'
          else 'table_not_formed' end
    where booking_id = new.id and status = 'captured';
  end if;
  return null;
end;
$$;

create trigger bookings_void_refunds
  after update of status on public.bookings
  for each row execute function private.on_booking_voided();

-- -----------------------------------------------------------------------------
-- housekeeping + views for the team (query from the SQL editor)
-- -----------------------------------------------------------------------------
create or replace function private.expire_holds()
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_n integer;
begin
  update public.bookings set status = 'expired', ended_at = now()
  where status = 'held' and hold_expires_at <= now();
  get diagnostics v_n = row_count;
  return v_n;
end;
$$;

-- Who's coming: for building tables and the WhatsApp groups.
create or replace view private.event_roster
with (security_invoker = true)
as
select
  e.slug,
  e.title,
  e.starts_at,
  b.confirmed_at,
  p.display_name,
  p.age_bracket,
  p.gender,
  p.table_pref,
  p.languages,
  p.whatsapp_e164,
  u.email,
  q.result -> 'archetype' ->> 'name' as archetype,
  q.result -> 'traits' as traits
from public.bookings b
join public.events e on e.id = b.event_id
left join public.profiles p on p.user_id = b.user_id
left join auth.users u on u.id = b.user_id
left join lateral (select private.quiz_result(b.user_id) as result) q on true
where b.status = 'confirmed';

-- Tables at risk: booking closes within a day (or has closed) and there aren't enough people.
create or replace view private.events_needing_attention
with (security_invoker = true)
as
select
  e.slug,
  e.title,
  e.starts_at,
  e.booking_closes_at,
  e.min_seats,
  e.capacity,
  (select count(*) from public.bookings b where b.event_id = e.id and b.status = 'confirmed') as confirmed
from public.events e
where e.status = 'published'
  and e.starts_at > now()
  and e.booking_closes_at < now() + interval '24 hours'
  and (select count(*) from public.bookings b where b.event_id = e.id and b.status = 'confirmed') < e.min_seats;

-- Money that needs a human: failed refunds, refunds stuck for a day, payments we couldn't match.
create or replace view private.payments_needing_attention
with (security_invoker = true)
as
select p.*, b.status as booking_status, e.slug as event_slug
from public.payments p
left join public.bookings b on b.id = p.booking_id
left join public.events e on e.id = b.event_id
where p.status = 'refund_failed'
   or (p.status in ('refund_due', 'refund_pending') and p.updated_at < now() - interval '1 day')
   or (p.status = 'captured' and p.booking_id is null);

-- Holds → seats, per event and where the booking started.
create or replace view private.events_funnel
with (security_invoker = true)
as
select
  e.slug,
  e.starts_at,
  coalesce(b.source, '—') as source,
  count(b.id) as holds,
  count(b.id) filter (where b.status = 'confirmed') as confirmed,
  count(b.id) filter (where b.status = 'expired') as expired,
  count(b.id) filter (where b.status = 'released') as released,
  count(b.id) filter (where b.status = 'voided') as voided
from public.events e
left join public.bookings b on b.event_id = e.id
group by e.slug, e.starts_at, coalesce(b.source, '—');

revoke all on private.event_roster, private.events_needing_attention, private.payments_needing_attention, private.events_funnel
  from public, anon, authenticated;

-- -----------------------------------------------------------------------------
-- privileges: only the service role (Edge Function) may call the API
-- -----------------------------------------------------------------------------
revoke all on all functions in schema api from public, anon, authenticated;
grant execute on all functions in schema api to service_role;
revoke all on all functions in schema private from public, anon, authenticated;
