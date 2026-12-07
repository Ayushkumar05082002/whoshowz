-- hq operations: people (search, profile, suspend, export, delete), bookings (comp, cancel with
-- and without refund, transfer, attendance), payments (goodwill refunds, retry, mark refunded,
-- attach an unmatched payment), pods (save, stale, finalize, reveal in my_bookings), search.

create temp table _o (k text primary key, v uuid);
grant all on _o to public;
create function pg_temp.o(p_key text) returns uuid language sql as $$ select v from _o where k = p_key $$;

create function pg_temp.staff(p_key text, p_role text) returns void
language plpgsql as $$
declare v uuid := pg_temp.new_user(p_key || '@whoshowz.in', false);
begin
  insert into private.staff (user_id, role) values (v, p_role);
  insert into _o values (p_key, v);
end;
$$;

create function pg_temp.person(p_key text, p_gender text) returns void
language plpgsql as $$
declare
  v_user uuid := pg_temp.new_user();
  v_resp uuid;
begin
  perform pg_temp.make_ready(v_user);
  perform api.upsert_profile(v_user, jsonb_build_object('gender', p_gender, 'languages', '["english","hindi"]'::jsonb));
  perform api.start_response(v_user);
  select id into v_resp from public.responses where user_id = v_user;
  perform pg_temp.answer_all(v_user, v_resp, '{}');
  perform api.submit_response(v_user, v_resp);
  insert into _o values (p_key, v_user);
end;
$$;

create function pg_temp.event(p_key text, p_price integer default 29900) returns void
language plpgsql as $$
declare v uuid;
begin
  insert into public.events (slug, city_slug, kind, format, title, area, starts_at, capacity, min_seats, status, price_paise)
  values ('ops-' || p_key, 'new-delhi-ncr', 'matched', 'dinner', 'table ' || p_key, 'hauz khas', now() + interval '3 days',
          12, 2, 'published', p_price)
  returning id into v;
  insert into _o values (p_key, v);
end;
$$;

create function pg_temp.captured(p_tag text, p_order text default null) returns jsonb
language sql as $$
  select jsonb_build_object('payment', jsonb_build_object('entity', jsonb_build_object(
    'id', 'pay_' || p_tag, 'order_id', coalesce(p_order, 'order_' || p_tag), 'amount', 29900, 'currency', 'INR',
    'status', 'captured', 'notes', '[]'::jsonb)))
$$;

-- hold → order → captured webhook: a paid, confirmed seat. Stored as b_<person>.
create function pg_temp.paid(p_person text, p_event text, p_tag text) returns uuid
language plpgsql as $$
declare v_b uuid;
begin
  v_b := (api.hold_seat(pg_temp.o(p_person), pg_temp.o(p_event), 'test') ->> 'id')::uuid;
  perform api.attach_order(pg_temp.o(p_person), v_b, 'order_' || p_tag);
  perform api.apply_payment_event('evt_' || p_tag, 'payment.captured', pg_temp.captured(p_tag));
  insert into _o values ('b_' || p_person, v_b) on conflict (k) do update set v = excluded.v;
  return v_b;
end;
$$;

create function pg_temp.pay(p_tag text) returns public.payments
language sql as $$ select * from public.payments where rzp_payment_id = 'pay_' || p_tag $$;
create function pg_temp.bk(p_id uuid) returns public.bookings language sql as $$ select * from public.bookings where id = p_id $$;

select pg_temp.staff('owner', 'owner');
select pg_temp.staff('ops', 'ops');
select pg_temp.staff('finance', 'finance');
select pg_temp.staff('support', 'support');
select pg_temp.staff('viewer', 'viewer');
select pg_temp.event('pods');
select pg_temp.event('other');
select pg_temp.event('pricy', 49900);
select pg_temp.person('w1', 'woman');
select pg_temp.person('w2', 'woman');
select pg_temp.person('w3', 'woman');
select pg_temp.person('w4', 'woman');
select pg_temp.person('w5', 'woman');
select pg_temp.person('m1', 'man');
select pg_temp.person('m2', 'man');
select pg_temp.person('m3', 'man');
select pg_temp.paid('w1', 'pods', 'OPSW1AAA');
select pg_temp.paid('w2', 'pods', 'OPSW2AAA');
select pg_temp.paid('w3', 'pods', 'OPSW3AAA');
select pg_temp.paid('m1', 'pods', 'OPSM1AAA');
select pg_temp.paid('m2', 'pods', 'OPSM2AAA');
select pg_temp.paid('m3', 'other', 'OPSM3AAA');
select pg_temp.is((select count(*)::int from public.bookings where event_id = pg_temp.o('pods') and status = 'confirmed'), 5, 'fixture: five paid seats');

-- ================================================================ people
select pg_temp.is(jsonb_array_length(api.admin_list_users(pg_temp.o('ops'),
    p_q => (select upper(email) from auth.users where id = pg_temp.o('w1'))) -> 'items'), 1, 'find a person by email (any case)');
select pg_temp.is(jsonb_array_length(api.admin_list_users(pg_temp.o('ops'), p_q => '9876543210') -> 'items'), 8,
  'find people by phone digits');
select pg_temp.is(jsonb_array_length(api.admin_list_users(pg_temp.o('ops'), p_has_bookings => true, p_limit => 200) -> 'items'), 6,
  'filter: has bookings');
select pg_temp.is(jsonb_array_length(api.admin_list_users(pg_temp.o('ops'), p_quiz => 'submitted', p_limit => 200) -> 'items'), 8,
  'filter: quiz submitted');
select pg_temp.ok(
  (select a.page1 -> 'items' -> 1 ->> 'user_id' <> (api.admin_list_users(pg_temp.o('ops'), p_limit => 2, p_cursor => a.page1 ->> 'next_cursor') -> 'items' -> 0 ->> 'user_id')
   from (select api.admin_list_users(pg_temp.o('ops'), p_limit => 2) as page1) a),
  'people page with a cursor');
select pg_temp.ok((api.admin_get_user(pg_temp.o('ops'), pg_temp.o('w1')) -> 'quiz' -> 'answers' -> 0 ->> 'prompt') is not null,
  'a person''s page shows every quiz answer');
select pg_temp.is(jsonb_array_length(api.admin_get_user(pg_temp.o('ops'), pg_temp.o('w1')) -> 'bookings'), 1, '… their bookings');
select pg_temp.is(jsonb_array_length(api.admin_get_user(pg_temp.o('ops'), pg_temp.o('w1')) -> 'payments'), 1, '… and payments');
select pg_temp.throws($$ select api.admin_get_user(pg_temp.o('ops'), gen_random_uuid()) $$, 'WS404', 'unknown person → WS404');

select pg_temp.is(api.admin_update_profile(pg_temp.o('support'), pg_temp.o('w1'), '{"displayName": "Wanda"}') ->> 'display_name', 'Wanda',
  'support edits a profile');
select pg_temp.ok(exists (select 1 from private.audit_log where action = 'user.update_profile' and entity_id = pg_temp.o('w1')::text
                          and before ->> 'displayName' = 'Test' and after ->> 'displayName' = 'Wanda'), '… audited');
select pg_temp.throws($$ select api.admin_update_profile(pg_temp.o('support'), pg_temp.o('w1'), '{"acceptRules": true}') $$, 'WS422',
  'staff can''t accept the rules for someone');
select pg_temp.throws($$ select api.admin_update_profile(pg_temp.o('viewer'), pg_temp.o('w1'), '{"displayName": "x"}') $$, 'WS403',
  'viewers can''t edit');

update public.responses set locked_at = now() where user_id = pg_temp.o('w1');
select pg_temp.lives($$ select api.admin_unlock_quiz(pg_temp.o('support'), pg_temp.o('w1')) $$, 'unlock a locked quiz');
select pg_temp.ok((select locked_at is null from public.responses where user_id = pg_temp.o('w1')), '… answers editable again');

-- suspend (w5 holds a seat with an order, used again for "attach" below)
insert into _o select 'b_w5', (api.hold_seat(pg_temp.o('w5'), pg_temp.o('other'), 'test') ->> 'id')::uuid;
select api.attach_order(pg_temp.o('w5'), pg_temp.o('b_w5'), 'order_OPSW5AAA');
select pg_temp.throws($$ select api.admin_set_suspended(pg_temp.o('ops'), pg_temp.o('w5'), true, 'spam') $$, 'WS403', 'ops can''t suspend');
select pg_temp.throws($$ select api.admin_set_suspended(pg_temp.o('owner'), pg_temp.o('w5'), true, ' ') $$, 'WS422', 'suspending needs a reason');
select pg_temp.lives($$ select api.admin_set_suspended(pg_temp.o('owner'), pg_temp.o('w5'), true, 'spam') $$, 'suspend a person');
select pg_temp.is((pg_temp.bk(pg_temp.o('b_w5'))).status, 'expired', '… their open hold ends');
select pg_temp.throws($$ select api.hold_seat(pg_temp.o('w5'), pg_temp.o('pods')) $$, 'WSB08', '… and they can''t book (WSB08)');
select pg_temp.is(jsonb_array_length(api.admin_list_users(pg_temp.o('ops'), p_status => 'suspended') -> 'items'), 1, 'filter: suspended');
select pg_temp.lives($$ select api.admin_set_suspended(pg_temp.o('owner'), pg_temp.o('w5'), false) $$, 'lift the suspension');
select pg_temp.is((select suspended_at from public.profiles where user_id = pg_temp.o('w5')), null::timestamptz, '… cleared');

select pg_temp.throws($$ select api.admin_export_user(pg_temp.o('viewer'), pg_temp.o('w1')) $$, 'WS403', 'viewers can''t export a person');
select pg_temp.ok(api.admin_export_user(pg_temp.o('ops'), pg_temp.o('w1')) ? 'exported_at', 'ops exports a person (DPDP request)');
select pg_temp.ok(not (api.admin_export_user(pg_temp.o('ops'), pg_temp.o('w1')) ? 'notes'), '… without staff notes');
select pg_temp.ok(exists (select 1 from private.audit_log where action = 'user.export'), '… audited');

select pg_temp.throws($$ select api.admin_prepare_delete_user(pg_temp.o('ops'), pg_temp.o('m3')) $$, 'WS403', 'ops can''t delete accounts');
select pg_temp.is(pg_temp.error_of($$ select api.admin_prepare_delete_user(pg_temp.o('owner'), pg_temp.o('ops')) $$),
  'WS422 is_staff', 'staff accounts can''t be deleted from here');
select pg_temp.is(api.admin_prepare_delete_user(pg_temp.o('owner'), pg_temp.o('m3')), 1, 'deleting releases the person''s live seats');
select pg_temp.is((pg_temp.bk(pg_temp.o('b_m3'))).status, 'released', '… as released (no refund, like DELETE /v1/me)');

-- ================================================================ bookings
select pg_temp.is(jsonb_array_length(api.admin_list_bookings(pg_temp.o('ops'), p_event => pg_temp.o('pods')) -> 'items'), 5, 'bookings by event');
select pg_temp.is(jsonb_array_length(api.admin_list_bookings(pg_temp.o('ops'), p_q => 'order_OPSW1AAA') -> 'items'), 1, '… by order id');
select pg_temp.is(jsonb_array_length(api.admin_list_bookings(pg_temp.o('ops'), p_status => 'expired') -> 'items'), 1, '… by status');
select pg_temp.ok((api.admin_list_bookings(pg_temp.o('viewer'), p_event => pg_temp.o('pods')) -> 'items' -> 0 -> 'person' ->> 'email') like '_•••@%',
  'viewers see masked guests');
select pg_temp.is((api.admin_get_booking(pg_temp.o('ops'), pg_temp.o('b_w1')) -> 'payments' -> 0 ->> 'rzp_payment_id'), 'pay_OPSW1AAA',
  'a booking shows its payment');

-- comp seats
select pg_temp.throws($$ select api.admin_comp_booking(pg_temp.o('support'), pg_temp.o('pods'), pg_temp.o('w4'), '') $$, 'WS422', 'a comp seat needs a reason');
select pg_temp.lives($$ insert into _o select 'b_w4', (api.admin_comp_booking(pg_temp.o('support'), pg_temp.o('pods'), pg_temp.o('w4'), 'venue owner''s friend') ->> 'id')::uuid $$,
  'support gives a comp seat');
select pg_temp.is((select status || '/' || amount_paise || '/' || source from public.bookings where id = pg_temp.o('b_w4')), 'confirmed/0/hq',
  '… confirmed, free, from hq');
select pg_temp.throws($$ select api.admin_comp_booking(pg_temp.o('support'), pg_temp.o('pods'), pg_temp.o('w4'), 'again') $$, 'WSB04', 'one seat per person');
select pg_temp.throws($$ select api.admin_comp_booking(pg_temp.o('support'), pg_temp.o('pods'), gen_random_uuid(), 'x') $$, 'WS404', 'unknown person → WS404');

-- cancel
select pg_temp.lives($$ select api.admin_cancel_booking(pg_temp.o('support'), pg_temp.o('b_w4'), false) $$, 'support cancels a seat without refund');
select pg_temp.is((pg_temp.bk(pg_temp.o('b_w4'))).status, 'released', '… released');
select pg_temp.throws($$ select api.admin_cancel_booking(pg_temp.o('support'), pg_temp.o('b_w3'), true) $$, 'WS403', 'support can''t refund');
select pg_temp.throws($$ select api.admin_cancel_booking(pg_temp.o('owner'), pg_temp.o('b_w3'), true, 'duplicate') $$, 'WS422', 'refund reasons are limited');
select pg_temp.lives($$ select api.admin_cancel_booking(pg_temp.o('owner'), pg_temp.o('b_w3'), true, 'goodwill', 'felt unwell') $$,
  'cancel with a goodwill refund');
select pg_temp.is((select b.status || '/' || b.void_reason from public.bookings b where b.id = pg_temp.o('b_w3')), 'voided/goodwill', '… seat voided');
select pg_temp.is((select status || '/' || refund_reason || '/' || refund_note from pg_temp.pay('OPSW3AAA')), 'refund_due/goodwill/felt unwell',
  '… money queued back with the reason and note');
select pg_temp.is((pg_temp.pay('OPSW3AAA')).refund_requested_by, pg_temp.o('owner'), '… and who asked');
select pg_temp.throws($$ select api.admin_cancel_booking(pg_temp.o('owner'), pg_temp.o('b_w3'), false) $$, 'WS422', 'a voided seat can''t be cancelled again');

-- transfer
select pg_temp.is(pg_temp.error_of($$ select api.admin_transfer_booking(pg_temp.o('ops'), pg_temp.o('b_w1'), pg_temp.o('pricy')) $$),
  'WS422 price_differs', 'transfers keep the price');
select pg_temp.lives($$ insert into _o select 'b_w1_moved', (api.admin_transfer_booking(pg_temp.o('ops'), pg_temp.o('b_w1'), pg_temp.o('other')) ->> 'id')::uuid $$,
  'move a seat to another table');
select pg_temp.is((select status || '/' || source || '/' || (transferred_from = pg_temp.o('b_w1'))::text from public.bookings where id = pg_temp.o('b_w1_moved')),
  'confirmed/transfer/true', '… a new confirmed seat linked to the old one');
select pg_temp.is((pg_temp.bk(pg_temp.o('b_w1'))).status, 'released', '… the old seat is released');
select pg_temp.is((pg_temp.pay('OPSW1AAA')).booking_id, pg_temp.o('b_w1_moved'), '… and the payment moves with them');
select pg_temp.is((pg_temp.pay('OPSW1AAA')).status, 'captured', '… still captured (no refund)');
select pg_temp.is(pg_temp.error_of($$ select api.admin_transfer_booking(pg_temp.o('ops'), pg_temp.o('b_w1_moved'), pg_temp.o('other')) $$),
  'WS422 same_event', 'not to the same table');

-- ================================================================ pods
-- confirmed at 'pods' now: w2, m1, m2
with v as (
  insert into public.venues (city_slug, name, type, area, address) values ('new-delhi-ncr', 'Rooftop Ops', 'restaurant', 'Saket', '9 Ops Rd')
  returning id)
insert into _o select 'venue', id from v;
select pg_temp.is(jsonb_array_length(api.admin_get_pods(pg_temp.o('ops'), pg_temp.o('pods')) -> 'guests'), 3, 'the pods board lists confirmed guests');
select pg_temp.is(api.admin_get_pods(pg_temp.o('ops'), pg_temp.o('pods')) -> 'layout', 'null'::jsonb, '… and no layout yet');
select pg_temp.throws(format($$ select api.admin_save_pods(pg_temp.o('support'), pg_temp.o('pods'), 0, '[]') $$), 'WS403', 'support can''t arrange pods');
select pg_temp.is(
  (api.admin_save_pods(pg_temp.o('ops'), pg_temp.o('pods'), 0, jsonb_build_array(
     jsonb_build_object('label', 'table a', 'members', jsonb_build_array(pg_temp.o('b_w2'), pg_temp.o('b_m1'))))) -> 'layout' ->> 'version')::int,
  1, 'save a first draft (version 1)');
select pg_temp.throws($$ select api.admin_save_pods(pg_temp.o('ops'), pg_temp.o('pods'), 0, '[]') $$, 'WSA09', 'saving an older board → WSA09');
select pg_temp.is(pg_temp.error_of(format($$ select api.admin_save_pods(pg_temp.o('ops'), pg_temp.o('pods'), 1, %L) $$, jsonb_build_array(
    jsonb_build_object('label', 'a', 'members', jsonb_build_array(pg_temp.o('b_w2'))),
    jsonb_build_object('label', 'b', 'members', jsonb_build_array(pg_temp.o('b_w2')))))),
  'WS422 guest_in_two_pods', 'a guest sits in one pod');
select pg_temp.is(pg_temp.error_of(format($$ select api.admin_save_pods(pg_temp.o('ops'), pg_temp.o('pods'), 1, %L) $$, jsonb_build_array(
    jsonb_build_object('label', 'a', 'members', jsonb_build_array(pg_temp.o('b_w3')))))),
  'WS422 not_confirmed', 'only confirmed seats go in pods');
select pg_temp.is(pg_temp.error_of($$ select api.admin_finalize_pods(pg_temp.o('ops'), pg_temp.o('pods'), 1) $$),
  'WS422 unseated_guests / 1', 'finalising with someone left over needs force');
select pg_temp.lives(format($$ select api.admin_save_pods(pg_temp.o('ops'), pg_temp.o('pods'), 1, %L) $$, jsonb_build_array(
    jsonb_build_object('label', 'table a', 'table_label', 'T4', 'venue_id', pg_temp.o('venue'), 'meet_note', 'ask for the whoshowz table',
                       'members', jsonb_build_array(pg_temp.o('b_w2'), pg_temp.o('b_m1'))),
    jsonb_build_object('label', 'table b', 'members', jsonb_build_array(pg_temp.o('b_m2'))))),
  'seat everyone (version 2)');
select pg_temp.is((select count(*)::int from public.pod_members where event_id = pg_temp.o('pods')), 3, '… three members');
select pg_temp.is((api.admin_finalize_pods(pg_temp.o('ops'), pg_temp.o('pods'), 2) -> 'layout' ->> 'status'), 'final', 'finalise');
select pg_temp.is(pg_temp.error_of($$ select api.admin_save_pods(pg_temp.o('ops'), pg_temp.o('pods'), 3, '[]') $$),
  'WS422 pods_final', 'a final layout can''t be edited');

create function pg_temp.mine(p_person text) returns jsonb language sql as $$
  select x from jsonb_array_elements(api.my_bookings(pg_temp.o(p_person))) x where x ->> 'id' = pg_temp.o('b_' || p_person)::text
$$;
select pg_temp.is(pg_temp.mine('w2') -> 'pod' ->> 'tableLabel', 'T4', 'the guest sees their table once pods are final');
select pg_temp.is(pg_temp.mine('w2') -> 'pod' ->> 'meetNote', null, '… but not the meet note before the reveal');
select pg_temp.ok(coalesce(pg_temp.mine('w2') -> 'event' -> 'venue' ->> 'name', '') <> 'Rooftop Ops', '… or the venue');
update public.events set venue_reveal_at = now() - interval '1 minute' where id = pg_temp.o('pods');
select pg_temp.is(pg_temp.mine('w2') -> 'event' -> 'venue' ->> 'name', 'Rooftop Ops', 'after the reveal: their pod''s venue');
select pg_temp.is(pg_temp.mine('w2') -> 'pod' ->> 'meetNote', 'ask for the whoshowz table', '… and the meet note');
select pg_temp.is(pg_temp.mine('m2') -> 'event' -> 'venue', 'null'::jsonb, 'a pod without a venue keeps the event''s (none here)');
select pg_temp.lives($$ select api.admin_cancel_booking(pg_temp.o('support'), pg_temp.o('b_m2'), false) $$, 'a podded guest cancels');
select pg_temp.ok(not exists (select 1 from public.pod_members where booking_id = pg_temp.o('b_m2')), '… and leaves their pod');
select pg_temp.is((api.admin_unfinalize_pods(pg_temp.o('ops'), pg_temp.o('pods')) -> 'layout' ->> 'status'), 'draft', 'unlock the pods');
select pg_temp.is(pg_temp.mine('w2') -> 'pod', 'null'::jsonb, '… guests stop seeing a draft table');
select pg_temp.ok(exists (select 1 from private.audit_log where action = 'pods.finalize' and entity_id = pg_temp.o('pods')::text), 'pods changes are audited');

-- ================================================================ attendance
select pg_temp.is(pg_temp.error_of(format($$ select api.admin_set_attendance(pg_temp.o('ops'), %L) $$,
    jsonb_build_array(jsonb_build_object('booking_id', pg_temp.o('b_w2'), 'attendance', 'attended')))),
  'WS422 attendance_not_open', 'attendance opens 3 hours before the start');
update public.events set starts_at = now() + interval '1 hour', booking_closes_at = now() where id = pg_temp.o('pods');
select pg_temp.is(api.admin_set_attendance(pg_temp.o('ops'), jsonb_build_array(
    jsonb_build_object('booking_id', pg_temp.o('b_w2'), 'attendance', 'attended'),
    jsonb_build_object('booking_id', pg_temp.o('b_m1'), 'attendance', 'no_show'))), 2, 'mark who came');
select pg_temp.is((select string_agg(attendance, ',' order by attendance) from public.bookings where id in (pg_temp.o('b_w2'), pg_temp.o('b_m1'))),
  'attended,no_show', '… recorded');
select pg_temp.is((pg_temp.bk(pg_temp.o('b_w2'))).attendance_marked_by, pg_temp.o('ops'), '… with who marked it');
select pg_temp.throws(format($$ select api.admin_set_attendance(pg_temp.o('ops'), %L) $$,
    jsonb_build_array(jsonb_build_object('booking_id', pg_temp.o('b_w2'), 'attendance', 'maybe'))), 'WS422', 'only attended / no_show');
select pg_temp.throws(format($$ select api.admin_set_attendance(pg_temp.o('ops'), %L) $$,
    jsonb_build_array(jsonb_build_object('booking_id', pg_temp.o('b_w3'), 'attendance', 'attended'))), 'WS422', 'only confirmed seats');
select pg_temp.lives(format($$ select api.admin_set_attendance(pg_temp.o('ops'), %L) $$,
    jsonb_build_array(jsonb_build_object('booking_id', pg_temp.o('b_m1'), 'attendance', null))), 'clear a mark');
select pg_temp.is((pg_temp.bk(pg_temp.o('b_m1'))).attendance, null, '… cleared');

-- ================================================================ payments
select pg_temp.is((api.admin_payment_summary(pg_temp.o('finance')) ->> 'refunding_paise')::int, 29900, 'summary: refunds on the way');
select pg_temp.is((api.admin_payment_summary(pg_temp.o('finance')) ->> 'payments')::int, 6, 'summary: payments');
select pg_temp.throws($$ select api.admin_refund_payment(pg_temp.o('ops'), (pg_temp.pay('OPSW2AAA')).id, true, 'x') $$, 'WS403', 'ops can''t refund');
select pg_temp.throws($$ select api.admin_refund_payment(pg_temp.o('finance'), (pg_temp.pay('OPSW2AAA')).id, true, '') $$, 'WS422', 'a refund needs a note');
select pg_temp.is(api.admin_refund_payment(pg_temp.o('finance'), (pg_temp.pay('OPSW2AAA')).id, true, 'late venue') ->> 'status', 'refund_due',
  'refund and keep the seat');
select pg_temp.is((pg_temp.bk(pg_temp.o('b_w2'))).status, 'confirmed', '… the seat stays');
select pg_temp.is((pg_temp.pay('OPSW2AAA')).refund_reason, 'goodwill', '… goodwill');
select pg_temp.throws($$ select api.admin_refund_payment(pg_temp.o('finance'), (pg_temp.pay('OPSW2AAA')).id, true, 'again') $$, 'WS422', 'refund once');
select pg_temp.lives($$ select api.admin_refund_payment(pg_temp.o('finance'), (pg_temp.pay('OPSM1AAA')).id, false, 'bad match') $$,
  'refund and cancel the seat');
select pg_temp.is((select b.status || '/' || b.void_reason from public.bookings b where b.id = pg_temp.o('b_m1')), 'voided/goodwill', '… voided');

update public.payments set status = 'refund_failed', refund_error = 'BAD_REQUEST_ERROR' where rzp_payment_id = 'pay_OPSW3AAA';
select pg_temp.is(jsonb_array_length(api.admin_list_payments(pg_temp.o('finance'), p_attention => true) -> 'items'), 1, 'a failed refund needs attention');
select pg_temp.lives($$ select api.admin_retry_refund(pg_temp.o('finance'), (pg_temp.pay('OPSW3AAA')).id) $$, 'retry it');
select pg_temp.is((select status || '/' || refund_attempt || '/' || coalesce(refund_error, '-') from pg_temp.pay('OPSW3AAA')), 'refund_due/1/-',
  '… queued as attempt 1');
select pg_temp.ok(exists (select 1 from jsonb_array_elements(api.claim_refunds(50)) r
                          where r ->> 'paymentId' = 'pay_OPSW3AAA' and (r ->> 'attempt')::int = 1),
  '… the refund job sees the new attempt (new idempotency key)');
select pg_temp.throws($$ select api.admin_retry_refund(pg_temp.o('finance'), (pg_temp.pay('OPSW1AAA')).id) $$, 'WS422', 'only failed refunds retry');
select pg_temp.lives($$ select api.admin_mark_refunded(pg_temp.o('finance'), (pg_temp.pay('OPSW2AAA')).id, 'rfnd_OPSW2REF', 'refunded in dashboard') $$,
  'record a refund made in the Razorpay dashboard');
select pg_temp.is((select status || '/' || refund_id from pg_temp.pay('OPSW2AAA')), 'refunded/rfnd_OPSW2REF', '… refunded, with its id');

select pg_temp.is(api.apply_payment_event('evt_OPSLOSTP1', 'payment.captured', pg_temp.captured('OPSLOSTP1', 'order_OPSNOWHERE')) ->> 'outcome',
  'unmatched', 'fixture: a payment for an unknown order');
select pg_temp.ok(exists (select 1 from jsonb_array_elements(api.admin_list_payments(pg_temp.o('finance'), p_attention => true) -> 'items') x
                          where x ->> 'rzp_payment_id' = 'pay_OPSLOSTP1' and (x ->> 'needs_attention')::boolean),
  '… which needs attention');
select pg_temp.lives($$ select api.admin_attach_payment(pg_temp.o('finance'), (pg_temp.pay('OPSLOSTP1')).id, pg_temp.o('b_w5')) $$,
  'attach it to the booking it was for');
select pg_temp.is((pg_temp.bk(pg_temp.o('b_w5'))).status, 'confirmed', '… which seats them');
select pg_temp.is((pg_temp.pay('OPSLOSTP1')).user_id, pg_temp.o('w5'), '… and links the payment to them');
select pg_temp.is(pg_temp.error_of($$ select api.admin_attach_payment(pg_temp.o('finance'), (pg_temp.pay('OPSLOSTP1')).id, pg_temp.o('b_w5')) $$),
  'WS422 not_unmatched', 'only an unmatched payment can be attached');

-- ================================================================ search
select pg_temp.is(jsonb_array_length(api.admin_search(pg_temp.o('support'), 'order_OPSW2AAA') -> 'bookings'), 1, 'search finds a booking by order id');
select pg_temp.is(jsonb_array_length(api.admin_search(pg_temp.o('support'), 'pay_OPSW2AAA') -> 'payments'), 1, '… a payment by id');
select pg_temp.is(jsonb_array_length(api.admin_search(pg_temp.o('support'), 'ops-pod') -> 'events'), 1, '… an event by slug');
select pg_temp.is(jsonb_array_length(api.admin_search(pg_temp.o('support'), 'x') -> 'users'), 0, 'one letter searches nothing');
