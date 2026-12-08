-- Bookings + payments: holds, capacity, eligibility, every payment outcome, webhook de-dupe,
-- refunds (lease), cancelling, releasing, account deletion and the venue reveal.
-- now() is fixed inside a test transaction, so "time passing" is simulated by back-dating rows.

create temp table _b (k text primary key, v uuid);
grant all on _b to public;

create function pg_temp.quiz_user(p_gender text default 'woman', p_age text default '21_24', p_langs jsonb default '["english","hindi"]')
returns uuid
language plpgsql as $$
declare
  v_user uuid := pg_temp.new_user();
  v_resp uuid;
begin
  perform pg_temp.make_ready(v_user);
  perform api.upsert_profile(v_user, jsonb_build_object('gender', p_gender, 'ageBracket', p_age, 'languages', p_langs));
  perform api.start_response(v_user);
  select id into v_resp from public.responses where user_id = v_user;
  perform pg_temp.answer_all(v_user, v_resp, '{}');
  perform api.submit_response(v_user, v_resp);
  return v_user;
end;
$$;

create function pg_temp.k(p_key text) returns uuid language sql as $$ select v from _b where k = p_key $$;

create function pg_temp.event(p_slug text, p_extra jsonb default '{}') returns uuid
language plpgsql as $$
declare v uuid;
begin
  insert into public.events (slug, city_slug, kind, format, title, area, starts_at, capacity, min_seats, status,
                             women_only, age_brackets, languages, price_paise, venue_name, venue_address,
                             booking_closes_at, venue_reveal_at)
  values (p_slug, 'new-delhi-ncr', coalesce(p_extra ->> 'kind', 'matched'), 'dinner', 'table ' || p_slug, 'hauz khas',
          coalesce((p_extra ->> 'starts')::timestamptz, now() + interval '3 days'),
          coalesce((p_extra ->> 'capacity')::smallint, 6), least(4, coalesce((p_extra ->> 'capacity')::smallint, 6)),
          coalesce(p_extra ->> 'status', 'published'),
          coalesce((p_extra ->> 'women_only')::boolean, false),
          case when p_extra ? 'ages' then array(select jsonb_array_elements_text(p_extra -> 'ages')) end,
          case when p_extra ? 'langs' then array(select jsonb_array_elements_text(p_extra -> 'langs')) else '{english,hindi}' end,
          coalesce((p_extra ->> 'price')::integer, 29900),
          'Secret Spot', '1 Hidden Lane',
          (p_extra ->> 'closes')::timestamptz, (p_extra ->> 'reveal')::timestamptz)
  returning id into v;
  insert into _b values (p_slug, v);
  return v;
end;
$$;

create function pg_temp.hold(p_user uuid, p_event uuid, p_order text default null) returns uuid
language plpgsql as $$
declare v jsonb;
begin
  v := api.hold_seat(p_user, p_event, 'test');
  if p_order is not null then
    perform api.attach_order(p_user, (v ->> 'id')::uuid, p_order);
  end if;
  return (v ->> 'id')::uuid;
end;
$$;

create function pg_temp.captured(p_pay text, p_order text, p_amount integer default 29900, p_booking uuid default null)
returns jsonb
language sql as $$
  select jsonb_build_object('payment', jsonb_build_object('entity', jsonb_build_object(
    'id', p_pay, 'order_id', p_order, 'amount', p_amount, 'currency', 'INR', 'status', 'captured',
    'notes', case when p_booking is null then '[]'::jsonb else jsonb_build_object('booking', p_booking) end)))
$$;

create function pg_temp.status(p_booking uuid) returns text language sql as $$ select status from public.bookings where id = p_booking $$;
create function pg_temp.pay(p_pay text) returns public.payments language sql as $$ select * from public.payments where rzp_payment_id = p_pay $$;

select pg_temp.event('small', '{"capacity": 2}');
select pg_temp.event('roomy', '{"capacity": 10}');
select pg_temp.event('women', '{"women_only": true}');
select pg_temp.event('over25', '{"ages": ["25_29","30_34","35_plus"]}');
select pg_temp.event('tamil', '{"langs": ["tamil"]}');
select pg_temp.event('free', '{"price": 0}');
select pg_temp.event('draft', '{"status": "draft"}');
select pg_temp.event('closed', format('{"closes": "%s"}', now() - interval '1 hour')::jsonb);

insert into _b values ('w1', pg_temp.quiz_user('woman'));
insert into _b values ('w2', pg_temp.quiz_user('woman'));
insert into _b values ('w3', pg_temp.quiz_user('woman'));
insert into _b values ('m1', pg_temp.quiz_user('man', '25_29'));
insert into _b values ('nb', pg_temp.quiz_user('non_binary'));
insert into _b values ('noquiz', pg_temp.new_user('noquiz@example.com', false));

-- ---------------------------------------------------------------- hold_seat checks
select pg_temp.throws($$ select api.hold_seat(pg_temp.k('noquiz'), pg_temp.k('roomy')) $$, 'WSB06', 'no submitted quiz → WSB06 quiz_required');
select pg_temp.throws($$ select api.hold_seat(pg_temp.k('w1'), gen_random_uuid()) $$, 'WS404', 'unknown event → WS404');
select pg_temp.throws($$ select api.hold_seat(pg_temp.k('w1'), pg_temp.k('draft')) $$, 'WS404', 'a draft looks like it doesn''t exist');
select pg_temp.throws($$ select api.hold_seat(pg_temp.k('w1'), pg_temp.k('closed')) $$, 'WSB02', 'booking closed → WSB02');
select pg_temp.throws($$ select api.hold_seat(pg_temp.k('m1'), pg_temp.k('women')) $$, 'WSB03', 'a man on a women-only table → WSB03');
select pg_temp.is(pg_temp.error_of($$ select api.hold_seat(pg_temp.k('m1'), pg_temp.k('women')) $$),
  'WSB03 not_eligible / women_only', '… and the reason travels in the detail');
select pg_temp.throws($$ select api.hold_seat(pg_temp.k('w1'), pg_temp.k('over25')) $$, 'WSB03', 'outside the age brackets → WSB03');
select pg_temp.lives($$ select api.hold_seat(pg_temp.k('w1'), pg_temp.k('tamil')) $$, 'no shared language still holds (language only ranks, never blocks)');
select pg_temp.lives($$ select api.hold_seat(pg_temp.k('m1'), pg_temp.k('over25')) $$, 'inside the age brackets holds fine');
select pg_temp.lives($$ select api.hold_seat(pg_temp.k('nb'), pg_temp.k('women')) $$, 'women-only tables are open to everyone but men');

-- a hold lasts 15 minutes and a retry returns the same one
insert into _b values ('h_w1', pg_temp.hold(pg_temp.k('w1'), pg_temp.k('small')));
select pg_temp.is(pg_temp.status(pg_temp.k('h_w1')), 'held', 'hold_seat places a held booking');
select pg_temp.is((select hold_expires_at - now() from public.bookings where id = pg_temp.k('h_w1')), interval '15 minutes', '… for 15 minutes');
select pg_temp.is(pg_temp.hold(pg_temp.k('w1'), pg_temp.k('small')), pg_temp.k('h_w1'), 'holding again returns the same hold (safe to retry)');

-- one live hold per person: a new hold lets the old one go
select pg_temp.hold(pg_temp.k('w3'), pg_temp.k('roomy'));
insert into _b values ('h_w3', pg_temp.hold(pg_temp.k('w3'), pg_temp.k('small')));
select pg_temp.is((select count(*)::int from public.bookings where user_id = pg_temp.k('w3') and status = 'held'), 1, 'one live hold per person at a time');
select pg_temp.is((select status from public.bookings where user_id = pg_temp.k('w3') and event_id = pg_temp.k('roomy')), 'expired', '… the earlier hold was let go');

-- capacity: small (2 seats) is now full with two live holds
select pg_temp.throws($$ select api.hold_seat(pg_temp.k('w2'), pg_temp.k('small')) $$, 'WSB01', 'full (2 live holds on 2 seats) → WSB01 sold_out');
update public.bookings set hold_expires_at = now() - interval '1 second' where id = pg_temp.k('h_w3');
insert into _b values ('h_w2', pg_temp.hold(pg_temp.k('w2'), pg_temp.k('small')));
select pg_temp.is(pg_temp.status(pg_temp.k('h_w2')), 'held', 'a hold that ran out frees its seat');
select pg_temp.is((api.get_booking(pg_temp.k('w3'), pg_temp.k('h_w3')) ->> 'status'), 'expired', 'a stale hold reads as expired');

-- the order: only the first one sticks
select api.attach_order(pg_temp.k('w1'), pg_temp.k('h_w1'), 'order_SMALLW1A');
select pg_temp.is(api.attach_order(pg_temp.k('w1'), pg_temp.k('h_w1'), 'order_SMALLW1B') ->> 'orderId', 'order_SMALLW1A',
  'attach_order keeps the first order (a retried request reuses it)');
select pg_temp.throws($$ select api.attach_order(pg_temp.k('w2'), pg_temp.k('h_w1'), 'order_STEALING1') $$, 'WS404', 'someone else''s booking → WS404');

-- free events confirm straight away
select pg_temp.is((api.hold_seat(pg_temp.k('w3'), pg_temp.k('free')) ->> 'status'), 'confirmed', 'a free event confirms without payment');

-- ---------------------------------------------------------------- payments
select pg_temp.is(api.apply_payment_event('evt_0000001', 'payment.captured', pg_temp.captured('pay_SMALLW1P1', 'order_SMALLW1A')) ->> 'outcome',
  'seated', 'webhook: a captured payment on a live hold seats it');
select pg_temp.is(pg_temp.status(pg_temp.k('h_w1')), 'confirmed', '… the booking is confirmed');
select pg_temp.is((pg_temp.pay('pay_SMALLW1P1')).status, 'captured', '… and the payment is on the ledger');
select pg_temp.is(api.apply_payment_event('evt_0000001', 'payment.captured', pg_temp.captured('pay_SMALLW1P1', 'order_SMALLW1A')) ->> 'outcome',
  'duplicate', 'the same webhook event twice → duplicate (no effect)');
select pg_temp.is(api.apply_payment_event('evt_0000002', 'order.paid', pg_temp.captured('pay_SMALLW1P1', 'order_SMALLW1A')) ->> 'outcome',
  'known', 'the same payment from another event (order.paid) → known');
select pg_temp.is(api.apply_payment_event('evt_0000003', 'payment.captured', pg_temp.captured('pay_SMALLW1P2', 'order_SMALLW1A')) ->> 'outcome',
  'refund', 'a second payment for a seat already paid for → refund');
select pg_temp.is((pg_temp.pay('pay_SMALLW1P2')).refund_reason, 'duplicate', '… reason duplicate');
select pg_temp.throws($$ select api.hold_seat(pg_temp.k('w1'), pg_temp.k('small')) $$, 'WSB04', 'holding a seat you already have → WSB04 already_booked');

-- amount mismatch
select api.attach_order(pg_temp.k('w2'), pg_temp.k('h_w2'), 'order_SMALLW2A');
select pg_temp.is(api.apply_payment_event('evt_0000004', 'payment.captured', pg_temp.captured('pay_SMALLW2P1', 'order_SMALLW2A', 100)) ->> 'outcome',
  'refund', 'the wrong amount → refund');
select pg_temp.is((pg_temp.pay('pay_SMALLW2P1')).refund_reason, 'mismatch', '… reason mismatch');
select pg_temp.is(pg_temp.status(pg_temp.k('h_w2')), 'held', '… and the hold is untouched');

-- the hold ran out and the table filled up meanwhile → refund
update public.bookings set hold_expires_at = now() - interval '1 minute' where id = pg_temp.k('h_w2');
insert into _b values ('h_nb', pg_temp.hold(pg_temp.k('nb'), pg_temp.k('small')));
select api.attach_order(pg_temp.k('nb'), pg_temp.k('h_nb'), 'order_SMALLNBA');
select api.apply_payment_event('evt_0000005', 'payment.captured', pg_temp.captured('pay_SMALLNBP1', 'order_SMALLNBA'));
select pg_temp.is(api.apply_payment_event('evt_0000006', 'payment.captured', pg_temp.captured('pay_SMALLW2P2', 'order_SMALLW2A')) ->> 'outcome',
  'refund', 'paid after the hold ran out and the seat went → refund');
select pg_temp.is((pg_temp.pay('pay_SMALLW2P2')).refund_reason, 'unseatable', '… reason unseatable');

-- the hold ran out but there's still room → seated anyway
insert into _b values ('h_late', pg_temp.hold(pg_temp.k('w2'), pg_temp.k('roomy'), 'order_ROOMYW2A'));
update public.bookings set status = 'expired', hold_expires_at = now() - interval '5 minutes' where id = pg_temp.k('h_late');
select pg_temp.is(api.apply_payment_event('evt_0000007', 'payment.captured', pg_temp.captured('pay_ROOMYW2P1', 'order_ROOMYW2A')) ->> 'outcome',
  'seated', 'paid after the hold ran out, but a seat is free → seated');

-- an order we don't know → kept for a human, not refunded blindly
select pg_temp.is(api.apply_payment_event('evt_0000008', 'payment.captured', pg_temp.captured('pay_NOBODY0001', 'order_NOBODY0001')) ->> 'outcome',
  'unmatched', 'a payment for an unknown order → unmatched');
select pg_temp.ok((select count(*) = 1 from private.payments_needing_attention where rzp_payment_id = 'pay_NOBODY0001'), '… and listed for the team');

-- the order id lost, but the booking id came back in the notes
insert into _b values ('h_hint', pg_temp.hold(pg_temp.k('w3'), pg_temp.k('roomy')));
select pg_temp.is(api.apply_payment_event('evt_0000009', 'payment.captured', pg_temp.captured('pay_HINTED0001', 'order_HINTED0001', 29900, pg_temp.k('h_hint'))) ->> 'outcome',
  'seated', 'the booking id in the payment notes is used when the order isn''t on the booking yet');

-- junk never errors (so Razorpay's retries end)
select pg_temp.is(api.apply_payment_event('evt_0000010', 'payment.captured', '{"payment":{"entity":{"id":"pay_X","amount":"lots"}}}') ->> 'outcome',
  'ignored', 'a malformed payload is ignored, not an error');
select pg_temp.is(api.apply_payment_event('evt_0000011', 'payment.authorized', '{}') ->> 'outcome', 'ignored', 'other event types are ignored');

-- a failure rolls the de-dupe row back, so Razorpay's retry gets another go
-- (a real schema, not pg_temp: a trigger on a real table can't depend on a temp function;
-- the whole file is rolled back anyway)
create function private._test_boom() returns trigger language plpgsql as $$
begin
  if new.rzp_payment_id = 'pay_BOOMBOOM01' then raise exception 'boom'; end if;
  return new;
end;
$$;
create trigger t_boom before insert on public.payments for each row execute function private._test_boom();
select pg_temp.throws($$ select api.apply_payment_event('evt_0000012', 'payment.captured', pg_temp.captured('pay_BOOMBOOM01', 'order_NOBODY0002')) $$,
  'P0001', 'a failing apply raises (→ 5xx, Razorpay retries)');
select pg_temp.ok(not exists (select 1 from private.payment_events where id = 'evt_0000012'), '… and leaves no de-dupe row behind');
drop trigger t_boom on public.payments;
select pg_temp.is(api.apply_payment_event('evt_0000012', 'payment.captured', pg_temp.captured('pay_BOOMBOOM01', 'order_NOBODY0002')) ->> 'outcome',
  'unmatched', '… so the retry is applied');

-- verify/callback path: ownership + order checks
insert into _b values ('h_v', pg_temp.hold(pg_temp.k('m1'), pg_temp.k('roomy'), 'order_VERIFYM1A'));
select pg_temp.throws($$ select api.confirm_verified_payment(pg_temp.k('w1'), pg_temp.k('h_v'), 'pay_VERIFYM1P', 'order_VERIFYM1A', 29900, 'INR') $$,
  'WS404', 'verify: someone else''s booking → WS404');
select pg_temp.throws($$ select api.confirm_verified_payment(pg_temp.k('m1'), pg_temp.k('h_v'), 'pay_VERIFYM1P', 'order_OTHER0001', 29900, 'INR') $$,
  'WS404', 'verify: an order that isn''t this booking''s → WS404');
select pg_temp.is(api.confirm_verified_payment(null, pg_temp.k('h_v'), 'pay_VERIFYM1P', 'order_VERIFYM1A', 29900, 'inr') ->> 'status',
  'confirmed', 'callback (no session, signed order) confirms the seat');

-- ---------------------------------------------------------------- reconciliation
insert into _b values ('h_rec', pg_temp.hold(pg_temp.k('nb'), pg_temp.k('roomy'), 'order_RECONNB01'));
update public.bookings set status = 'expired', hold_expires_at = now() - interval '30 minutes' where id = pg_temp.k('h_rec');
select pg_temp.ok((select api.reconcile_candidates(20) @> jsonb_build_array(jsonb_build_object('orderId', 'order_RECONNB01'))),
  'an expired hold with an order and no payment is a reconcile candidate');
select pg_temp.ok(not (select api.reconcile_candidates(20) @> jsonb_build_array(jsonb_build_object('orderId', 'order_RECONNB01'))),
  '… and isn''t asked about again straight away');

-- ---------------------------------------------------------------- refunds (lease)
select pg_temp.is(jsonb_array_length(api.claim_refunds(50)), 3, 'claim_refunds picks up every refund_due payment');
select pg_temp.is((pg_temp.pay('pay_SMALLW1P2')).status, 'refund_pending', '… and marks them pending (leased)');
select pg_temp.is(jsonb_array_length(api.claim_refunds(50)), 0, 'a fresh lease isn''t claimed twice');
update public.payments set refund_claimed_at = now() - interval '11 minutes' where rzp_payment_id = 'pay_SMALLW1P2';
select pg_temp.is((select x ->> 'paymentId' from jsonb_array_elements(api.claim_refunds(50)) x), 'pay_SMALLW1P2', 'a lease that ran out is claimed again');
select api.mark_refund((pg_temp.pay('pay_SMALLW1P2')).id, 'rfnd_TESTREF001', 'processed');
select pg_temp.is((pg_temp.pay('pay_SMALLW1P2')).status, 'refunded', 'mark_refund(processed) → refunded');
select api.mark_refund((pg_temp.pay('pay_SMALLW2P1')).id, null, 'failed', 'BAD_REQUEST_ERROR: something');
select pg_temp.is((pg_temp.pay('pay_SMALLW2P1')).status, 'refund_failed', 'mark_refund(failed) → refund_failed …');
select pg_temp.ok((select count(*) = 1 from private.payments_needing_attention where rzp_payment_id = 'pay_SMALLW2P1'), '… which the team sees');
select pg_temp.is(api.apply_payment_event('evt_0000013', 'refund.processed',
  jsonb_build_object('refund', jsonb_build_object('entity', jsonb_build_object('id', 'rfnd_TESTREF002', 'payment_id', 'pay_SMALLW2P2')))) ->> 'outcome',
  'applied', 'webhook refund.processed completes a pending refund');
select pg_temp.is((pg_temp.pay('pay_SMALLW2P2')).status, 'refunded', '… → refunded');
select pg_temp.is(api.apply_payment_event('evt_0000014', 'refund.processed',
  jsonb_build_object('refund', jsonb_build_object('entity', jsonb_build_object('id', 'rfnd_TESTREF003', 'payment_id', 'pay_SMALLW1P1')))) ->> 'outcome',
  'ignored', 'a refund we didn''t ask for (Razorpay dashboard) is left alone');

-- ---------------------------------------------------------------- the guest cancels: no refund
select pg_temp.throws($$ select api.release_seat(pg_temp.k('w2'), pg_temp.k('h_w1')) $$, 'WS404', 'release_seat: only your own seat');
select pg_temp.is(api.release_seat(pg_temp.k('w1'), pg_temp.k('h_w1')) ->> 'status', 'released', 'release_seat frees a confirmed seat');
select pg_temp.is((pg_temp.pay('pay_SMALLW1P1')).status, 'captured', '… and there is no refund (the stated policy)');
select pg_temp.throws($$ select api.release_seat(pg_temp.k('w1'), pg_temp.k('h_w1')) $$, 'WS422', 'releasing twice → WS422');

-- ---------------------------------------------------------------- we cancel: everyone gets 100% back
insert into _b values ('h_open', pg_temp.hold(pg_temp.k('w1'), pg_temp.k('roomy')));
update public.events set status = 'cancelled' where id = pg_temp.k('roomy');
select pg_temp.is((select count(*)::int from public.bookings where event_id = pg_temp.k('roomy') and status = 'confirmed'), 0,
  'cancelling an event voids every confirmed seat');
select pg_temp.is(pg_temp.status(pg_temp.k('h_open')), 'expired', '… and ends open holds');
select pg_temp.is((select array_agg(distinct refund_reason) from public.payments p join public.bookings b on b.id = p.booking_id
                   where b.event_id = pg_temp.k('roomy') and p.status = 'refund_due'),
  array['event_cancelled'], '… and queues a full refund for each payment');
select pg_temp.is(
  (select x -> 'refund' ->> 'reason' from jsonb_array_elements(api.my_bookings(pg_temp.k('w2'))) x where x ->> 'id' = pg_temp.k('h_late')::text),
  'event_cancelled', 'the guest sees why the money is coming back');

-- one table couldn't form: void one seat by hand
insert into _b values ('h_pod', pg_temp.hold(pg_temp.k('w3'), pg_temp.k('women'), 'order_PODW3A001'));
select api.apply_payment_event('evt_0000015', 'payment.captured', pg_temp.captured('pay_PODW3P0001', 'order_PODW3A001'));
update public.bookings set status = 'voided' where id = pg_temp.k('h_pod');
select pg_temp.is((pg_temp.pay('pay_PODW3P0001')).refund_reason, 'table_not_formed', 'voiding one seat by hand refunds it (table_not_formed)');

-- paying for a cancelled event
select pg_temp.is(api.apply_payment_event('evt_0000016', 'payment.captured', pg_temp.captured('pay_LATECAN001', 'order_RECONNB01')) ->> 'outcome',
  'refund', 'a payment that lands after the event was cancelled → refund');
select pg_temp.is((pg_temp.pay('pay_LATECAN001')).refund_reason, 'event_cancelled', '… reason event_cancelled');

-- ---------------------------------------------------------------- the venue reveal
insert into _b values ('h_rv', pg_temp.hold(pg_temp.k('w2'), pg_temp.k('women'), 'order_REVEALW2A'));
select api.apply_payment_event('evt_0000017', 'payment.captured', pg_temp.captured('pay_REVEALW2P1', 'order_REVEALW2A'));
select pg_temp.ok((select x -> 'event' -> 'venue' = 'null'::jsonb from jsonb_array_elements(api.my_bookings(pg_temp.k('w2'))) x where x ->> 'id' = pg_temp.k('h_rv')::text),
  'a confirmed guest doesn''t see the venue before the reveal');
update public.events set venue_reveal_at = now() - interval '1 minute' where id = pg_temp.k('women');
select pg_temp.is((select x -> 'event' -> 'venue' ->> 'name' from jsonb_array_elements(api.my_bookings(pg_temp.k('w2'))) x where x ->> 'id' = pg_temp.k('h_rv')::text),
  'Secret Spot', '… and does once it''s time');
select pg_temp.ok((select x -> 'venue' = 'null'::jsonb from jsonb_array_elements(api.list_events(null) -> 'events') x where x ->> 'slug' = 'women'),
  '… while the public list still hides it');

-- ---------------------------------------------------------------- account deletion
select pg_temp.is(api.release_user_seats(pg_temp.k('w2')), 1, 'release_user_seats frees the person''s live seats before deletion');
select pg_temp.is(pg_temp.status(pg_temp.k('h_rv')), 'released', '… as released');
