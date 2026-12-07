-- Messages: what queues a message (booking confirmed, event cancelled or moved, refund, pods final,
-- new staff), hq keeping an action quiet, a broken message never blocking a payment, claim →
-- send → mark with retries, delivery receipts and bounces, consent (opt-in, unsubscribe, STOP,
-- quiet hours), the scheduler (venue drops, reminders, scheduled announcements), announcements,
-- templates and "seats open".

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

create function pg_temp.person(p_key text) returns void
language plpgsql as $$
declare
  v uuid := pg_temp.new_user();
  v_resp uuid;
begin
  perform pg_temp.make_ready(v);
  update public.profiles set display_name = initcap(p_key) where user_id = v;
  perform api.start_response(v);
  select id into v_resp from public.responses where user_id = v;
  perform pg_temp.answer_all(v, v_resp, '{}');
  perform api.submit_response(v, v_resp);
  insert into _o values (p_key, v);
end;
$$;

create function pg_temp.event(p_key text, p_starts interval, p_venue text default null) returns void
language plpgsql as $$
declare v uuid;
begin
  insert into public.events (slug, city_slug, kind, format, title, area, starts_at, capacity, min_seats, status, venue_name, venue_address)
  values ('msg-' || p_key, 'new-delhi-ncr', 'matched', 'dinner', 'table ' || p_key, 'hauz khas', now() + p_starts, 12, 1, 'published',
          p_venue, case when p_venue is not null then '1 main road' end)
  returning id into v;
  insert into _o values (p_key, v);
end;
$$;

create function pg_temp.captured(p_tag text) returns jsonb
language sql as $$
  select jsonb_build_object('payment', jsonb_build_object('entity', jsonb_build_object(
    'id', 'pay_' || p_tag, 'order_id', 'order_' || p_tag, 'amount', 29900, 'currency', 'INR', 'status', 'captured', 'notes', '[]'::jsonb)))
$$;

-- hold → order → captured webhook. Stored as b_<person>.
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

-- A confirmed seat straight in (events that have already closed for booking).
create function pg_temp.seat(p_person text, p_event text) returns uuid
language plpgsql as $$
declare v_b uuid;
begin
  insert into public.bookings (event_id, user_id, status, amount_paise, confirmed_at)
  values (pg_temp.o(p_event), pg_temp.o(p_person), 'confirmed', 0, now())
  returning id into v_b;
  insert into _o values ('s_' || p_person || '_' || p_event, v_b);
  return v_b;
end;
$$;

create function pg_temp.n(p_user uuid, p_template text, p_channel text default 'email') returns private.notifications
language sql as $$
  select * from private.notifications where user_id = p_user and template = p_template and channel = p_channel
  order by dedupe_key like 'test:%', created_at desc limit 1   -- now() is fixed in a transaction: prefer real ones
$$;

create function pg_temp.count(p_template text, p_event uuid default null) returns integer
language sql as $$
  select count(*)::int from private.notifications where template = p_template and (p_event is null or event_id = p_event)
$$;

-- never quiet unless a test says so
insert into private.settings (key, value) values ('notify.whatsapp_quiet_start', '"00:00"'), ('notify.whatsapp_quiet_end', '"00:00"')
on conflict (key) do update set value = excluded.value;

select pg_temp.staff('owner', 'owner');
select pg_temp.staff('ops', 'ops');
select pg_temp.staff('viewer', 'viewer');
select pg_temp.is(pg_temp.count('staff_invited'), 3, 'a new team member gets the hq invite');
select pg_temp.is((pg_temp.n(pg_temp.o('ops'), 'staff_invited')).vars ->> 'role', 'ops', '… naming their role');

select pg_temp.person('asha');
select pg_temp.person('ben');
select pg_temp.person('chen');
select pg_temp.person('dev');
select pg_temp.event('soon', interval '3 days');

-- ================================================================ queued by what happens
select pg_temp.paid('asha', 'soon', 'MSGA0001');
select pg_temp.is((select count(*)::int from private.notifications where user_id = pg_temp.o('asha') and template = 'booking_confirmed'), 1,
  'paying queues the confirmation (by email: WhatsApp templates start switched off)');
select pg_temp.is((pg_temp.n(pg_temp.o('asha'), 'booking_confirmed')).vars ->> 'amount', '₹299', '… with the amount');
select pg_temp.is((pg_temp.n(pg_temp.o('asha'), 'booking_confirmed')).vars ->> 'name', 'Asha', '… their name');
select pg_temp.ok((pg_temp.n(pg_temp.o('asha'), 'booking_confirmed')).vars ->> 'venue_line' like '%12 hrs before%', '… and when the venue drops');
update public.bookings set status = 'confirmed' where id = pg_temp.o('b_asha');
select pg_temp.is((select count(*)::int from private.notifications where user_id = pg_temp.o('asha') and template = 'booking_confirmed'), 1,
  'touching a confirmed seat queues nothing new');

update private.notification_templates set whatsapp_enabled = true where key = 'booking_confirmed';
select pg_temp.paid('ben', 'soon', 'MSGB0001');
select pg_temp.is((select count(*)::int from private.notifications where user_id = pg_temp.o('ben') and template = 'booking_confirmed'), 2,
  'with its WhatsApp template on: one email and one WhatsApp');

select set_config('ws.suppress_notify', 'on', true);
select api.admin_comp_booking(pg_temp.o('ops'), pg_temp.o('soon'), pg_temp.o('chen'), 'friend of the host');
select set_config('ws.suppress_notify', '', true);
select pg_temp.is((select count(*)::int from private.notifications where user_id = pg_temp.o('chen')), 0,
  'hq can keep one action quiet (ws.suppress_notify)');

alter table private.notifications add constraint _boom check (template <> 'booking_confirmed') not valid;
select pg_temp.lives($$ select pg_temp.paid('dev', 'soon', 'MSGD0001') $$, 'a message that can''t be queued never blocks a payment');
select pg_temp.is((pg_temp.n(pg_temp.o('dev'), 'booking_confirmed')).id, null::uuid, '… (nothing was queued)');
select pg_temp.is((select status from public.bookings where id = pg_temp.o('b_dev')), 'confirmed', '… and the seat is confirmed');
alter table private.notifications drop constraint _boom;

-- ================================================================ claim → send → mark
create temp table _c as select x from jsonb_array_elements(api.claim_notifications(array['email', 'whatsapp'], 100)) x;
select pg_temp.is((select count(*)::int from _c), 6, 'claim: every due message (3 invites, asha''s email, ben''s email + WhatsApp)');
select pg_temp.is((select count(*)::int from private.notifications where status = 'sending'), 6, '… now marked sending');
select pg_temp.is((select x ->> 'to' from _c where (x ->> 'user_id')::uuid = pg_temp.o('asha')),
  (select email from auth.users where id = pg_temp.o('asha')), 'the address is looked up when sending');
select pg_temp.is((select x ->> 'subject' from _c where (x ->> 'user_id')::uuid = pg_temp.o('asha')), 'you''re in: {{event_title}} 🐸',
  '… with the template''s words (the sender renders them)');
select pg_temp.is((select x ->> 'to' from _c where (x ->> 'user_id')::uuid = pg_temp.o('ben') and x ->> 'channel' = 'whatsapp'), '+919876543210',
  'WhatsApp goes to the number in their profile');
select pg_temp.is((select x -> 'wa_params' from _c where x ->> 'channel' = 'whatsapp'), '["name", "event_title", "event_when"]'::jsonb,
  '… filling the approved template''s parameters');
select pg_temp.is(jsonb_array_length(api.claim_notifications(array['email', 'whatsapp'])), 0, 'a claimed message isn''t claimed twice');

select pg_temp.is(api.mark_notification((pg_temp.n(pg_temp.o('asha'), 'booking_confirmed')).id, 'sent', 're_asha_1'), 'sent', 'mark sent');
select pg_temp.is((pg_temp.n(pg_temp.o('asha'), 'booking_confirmed')).provider_id, 're_asha_1', '… with the provider''s id');
select pg_temp.is(api.apply_delivery_status('email', 're_asha_1', 'delivered'), 'delivered', 'a delivery receipt');
select pg_temp.is((pg_temp.n(pg_temp.o('asha'), 'booking_confirmed')).status, 'delivered', '… marks it delivered');
select pg_temp.is(api.apply_delivery_status('email', 're_nobody', 'delivered'), 'unknown', 'a receipt for a message we don''t know is ignored');
select pg_temp.ok((select last_at is not null from private.delivery_webhooks where provider = 'resend'), '… but noted as a sign of life');

select pg_temp.is(api.mark_notification((pg_temp.n(pg_temp.o('ben'), 'booking_confirmed')).id, 'retry', null, '429 slow down'), 'retry',
  'a busy provider: try again later');
select pg_temp.ok((select status = 'queued' and scheduled_for > now() from private.notifications
                   where id = (pg_temp.n(pg_temp.o('ben'), 'booking_confirmed')).id), '… backed off');
update private.notifications set status = 'sending', attempts = 5 where id = (pg_temp.n(pg_temp.o('ben'), 'booking_confirmed')).id;
select pg_temp.is(api.mark_notification((pg_temp.n(pg_temp.o('ben'), 'booking_confirmed')).id, 'retry', null, '500'), 'failed',
  '… and given up on after five tries');

select api.mark_notification((pg_temp.n(pg_temp.o('ben'), 'booking_confirmed', 'whatsapp')).id, 'sent', 'wamid.BEN1');
select api.apply_delivery_status('whatsapp', 'wamid.BEN1', 'read');
select api.apply_delivery_status('whatsapp', 'wamid.BEN1', 'delivered');
select pg_temp.is((pg_temp.n(pg_temp.o('ben'), 'booking_confirmed', 'whatsapp')).status, 'read', 'a late "delivered" never undoes "read"');

select api.mark_notification((pg_temp.n(pg_temp.o('owner'), 'staff_invited')).id, 'sent', 're_owner_1');
select api.apply_delivery_status('email', 're_owner_1', 'bounced', 'mailbox does not exist');
select pg_temp.is((pg_temp.n(pg_temp.o('owner'), 'staff_invited')).status, 'failed', 'a bounce fails the message');
select pg_temp.is((select reason from private.email_suppressions where email = 'owner@whoshowz.in'), 'bounce', '… and the address is never emailed again');
select private.enqueue(pg_temp.o('owner'), 'staff_invited', '{}', 'test:owner-again');
select api.claim_notifications(array['email']);
select pg_temp.is((select skip_reason from private.notifications where dedupe_key = 'test:owner-again:email'), 'suppressed', '… (skipped: suppressed)');

-- ================================================================ consent
select private.enqueue(pg_temp.o('asha'), 'announcement', '{}', 'test:news-1', p_consent => 'marketing');
select api.claim_notifications(array['email']);
select pg_temp.is((select skip_reason from private.notifications where dedupe_key = 'test:news-1:email'), 'no_consent', 'news needs the opt-in');

select pg_temp.is(api.set_contact_prefs(pg_temp.o('asha'), true) ->> 'news', 'true', 'opting in');
select private.enqueue(pg_temp.o('asha'), 'announcement', '{}', 'test:news-2', p_consent => 'marketing');
select pg_temp.is(jsonb_array_length(api.claim_notifications(array['email'])), 1, '… then news goes out');

select api.unsubscribe_email(pg_temp.o('asha'));
select pg_temp.is(api.get_contact_prefs(pg_temp.o('asha')) ->> 'announcements', 'false', 'one-click unsubscribe');
select pg_temp.is(api.get_contact_prefs(pg_temp.o('asha')) ->> 'news', 'false', '… also ends the news opt-in');
select private.enqueue(pg_temp.o('asha'), 'city_launch', '{}', 'test:wait-1', p_consent => 'waitlist');
select private.enqueue(pg_temp.o('asha'), 'refund_processed', '{}', 'test:txn-1');
create temp table _c2 as select x from jsonb_array_elements(api.claim_notifications(array['email'])) x;
select pg_temp.is((select skip_reason from private.notifications where dedupe_key = 'test:wait-1:email'), 'unsubscribed',
  '… waitlist news stops');
select pg_temp.is((select x ->> 'template' from _c2), 'refund_processed', '… but messages about their own seat still go');

select pg_temp.is(api.whatsapp_opt_out('+919876543210'), 4, 'STOP on WhatsApp opts that number out');
select private.enqueue(pg_temp.o('ben'), 'booking_confirmed', '{}', 'test:wa-1', p_channels => array['whatsapp']);
select api.claim_notifications(array['whatsapp']);
select pg_temp.is((select skip_reason from private.notifications where dedupe_key = 'test:wa-1:whatsapp'), 'opted_out', '… and is respected');
select pg_temp.is(api.set_contact_prefs(pg_temp.o('ben'), null, true) ->> 'whatsapp', 'true', 'they can switch WhatsApp back on');
select pg_temp.is(api.set_contact_prefs(pg_temp.o('dev'), true) ->> 'announcements', 'true', 'news on');
select pg_temp.is(api.set_contact_prefs(pg_temp.o('dev'), false) ->> 'announcements', 'true', 'news off keeps city launches coming');
select pg_temp.is(api.set_contact_prefs(pg_temp.o('dev'), null, null, false) ->> 'news', 'false', 'everything optional off ends news too');
select pg_temp.is(api.set_contact_prefs(pg_temp.o('dev'), null, null, true) ->> 'announcements', 'true', '… and can be switched back on');

insert into private.settings (key, value) values
  ('notify.whatsapp_quiet_start', to_jsonb(to_char((now() at time zone 'Asia/Kolkata') - interval '1 hour', 'HH24:MI'))),
  ('notify.whatsapp_quiet_end', to_jsonb(to_char((now() at time zone 'Asia/Kolkata') + interval '1 hour', 'HH24:MI')))
on conflict (key) do update set value = excluded.value;
select private.enqueue(pg_temp.o('ben'), 'booking_confirmed', '{}', 'test:wa-2', p_channels => array['whatsapp']);
select pg_temp.is(jsonb_array_length(api.claim_notifications(array['whatsapp'])), 0, 'WhatsApp waits out the quiet hours');
select pg_temp.is((select status from private.notifications where dedupe_key = 'test:wa-2:whatsapp'), 'queued', '… still queued');
update private.settings set value = '"00:00"' where key in ('notify.whatsapp_quiet_start', 'notify.whatsapp_quiet_end');
select pg_temp.is(jsonb_array_length(api.claim_notifications(array['whatsapp'])), 1, '… and goes in the morning');

insert into _o values ('anon', pg_temp.new_user());
select private.enqueue(pg_temp.o('anon'), 'refund_processed', '{}', 'test:anon');
select api.claim_notifications(array['email']);
select pg_temp.is((select skip_reason from private.notifications where dedupe_key = 'test:anon:email'), 'no_address', 'no email address → skipped');

-- ================================================================ cancelled, moved, refunded
select pg_temp.event('doomed', interval '4 days');
select pg_temp.paid('asha', 'doomed', 'MSGA0002');
select pg_temp.paid('ben', 'doomed', 'MSGB0002');
select api.admin_cancel_event(pg_temp.o('ops'), pg_temp.o('doomed'), 'the venue flooded');
select pg_temp.is(pg_temp.count('event_cancelled', pg_temp.o('doomed')), 2, 'cancelling tells every guest');
select pg_temp.is((pg_temp.n(pg_temp.o('asha'), 'event_cancelled')).vars ->> 'reason', 'the venue flooded', '… why');
select pg_temp.ok((pg_temp.n(pg_temp.o('asha'), 'event_cancelled')).vars ->> 'refund_line' like '%₹299 back in full%', '… and about the refund');

select pg_temp.event('hushed', interval '4 days');
select pg_temp.paid('chen', 'hushed', 'MSGC0001');
select api.admin_cancel_event(pg_temp.o('ops'), pg_temp.o('hushed'), 'we''ll call them', false);
select pg_temp.is(pg_temp.count('event_cancelled', pg_temp.o('hushed')), 0, '"don''t tell guests" means no message');
-- (the quiet switch lasts for the rest of hq's transaction; each hq call is its own)
select set_config('ws.suppress_notify', '', true);

select pg_temp.event('moving', interval '5 days');
select pg_temp.paid('dev', 'moving', 'MSGD0002');
update public.events set starts_at = starts_at + interval '1 day' where id = pg_temp.o('moving');
select pg_temp.is(pg_temp.count('event_changed', pg_temp.o('moving')), 1, 'a new start time is sent to guests');
select pg_temp.ok((pg_temp.n(pg_temp.o('dev'), 'event_changed')).vars ->> 'old_when' is not null, '… with the old time');

select api.mark_refund((x ->> 'id')::uuid, 'rfnd_MSG00001', 'processed')
from jsonb_array_elements(api.claim_refunds(50)) x where x ->> 'paymentId' = 'pay_MSGA0002';
select pg_temp.is((pg_temp.n(pg_temp.o('asha'), 'refund_processed')).vars ->> 'refund_id', 'rfnd_MSG00001', 'a processed refund is confirmed');
select pg_temp.is((pg_temp.n(pg_temp.o('asha'), 'refund_processed')).vars ->> 'event_title', 'table doomed', '… naming the event');

-- ================================================================ scheduler
select pg_temp.event('drop', interval '6 hours', 'olive & oak');
select pg_temp.seat('asha', 'drop');
select pg_temp.event('podded', interval '6 hours', 'the perch');
select pg_temp.seat('ben', 'podded');
insert into public.pod_layouts (event_id) values (pg_temp.o('podded'));
with p as (insert into public.pods (event_id, label, table_label) values (pg_temp.o('podded'), 'pod a', 'table 3') returning id)
insert into _o select 'pod', id from p;
insert into public.pod_members (pod_id, event_id, booking_id) values (pg_temp.o('pod'), pg_temp.o('podded'), pg_temp.o('s_ben_podded'));
select pg_temp.event('novenue', interval '6 hours');
select pg_temp.seat('dev', 'novenue');
select pg_temp.event('later', interval '20 hours');
select pg_temp.seat('chen', 'later');
update public.bookings set confirmed_at = now() - interval '2 days' where id = pg_temp.o('s_chen_later');

create temp table _s as select api.run_notification_scheduler() as r;
select pg_temp.is(((select r from _s) ->> 'venue_drops')::int, 1, 'scheduler: one venue drop due (no pods, venue set)');
select pg_temp.is((pg_temp.n(pg_temp.o('asha'), 'venue_drop')).vars ->> 'venue_name', 'olive & oak', '… with the venue');
select pg_temp.is(pg_temp.count('venue_drop', pg_temp.o('podded')), 0, '… not while pods are a draft');
select pg_temp.is(pg_temp.count('venue_drop', pg_temp.o('novenue')), 0, '… not without a venue');
select pg_temp.is(((select r from _s) ->> 'reminders')::int, 1, 'scheduler: a reminder for a seat booked before the reminder point');
select pg_temp.is(pg_temp.count('event_reminder', pg_temp.o('drop')), 0, '… but not for one booked an hour ago');
select pg_temp.is(api.run_notification_scheduler(), '{"campaigns": 0, "reminders": 0, "venue_drops": 0}'::jsonb, 'running again queues nothing twice');

update public.pod_layouts set status = 'final', finalized_at = now(), version = version + 1 where event_id = pg_temp.o('podded');
select pg_temp.is(pg_temp.count('pod_assigned', pg_temp.o('podded')), 0, 'pods made final after the reveal: no separate "table set" message');
select api.run_notification_scheduler();
select pg_temp.is((pg_temp.n(pg_temp.o('ben'), 'venue_drop')).vars ->> 'table', 'table 3', 'final pods → venue drop with their table');
select pg_temp.is((pg_temp.n(pg_temp.o('ben'), 'venue_drop')).vars ->> 'venue_name', 'the perch', '… at the event''s venue (no pod venue)');

select pg_temp.event('future', interval '3 days');
select pg_temp.seat('dev', 'future');
insert into public.pod_layouts (event_id) values (pg_temp.o('future'));
with p as (insert into public.pods (event_id, label) values (pg_temp.o('future'), 'pod b') returning id)
insert into public.pod_members (pod_id, event_id, booking_id) select p.id, pg_temp.o('future'), pg_temp.o('s_dev_future') from p;
update public.pod_layouts set status = 'final', finalized_at = now(), version = version + 1 where event_id = pg_temp.o('future');
select pg_temp.is((pg_temp.n(pg_temp.o('dev'), 'pod_assigned')).vars ->> 'table', 'pod b', 'pods final before the reveal: "your table is set"');

update public.bookings set status = 'released', ended_at = now() where id = pg_temp.o('s_asha_drop');
update private.notifications set status = 'queued' where id = (pg_temp.n(pg_temp.o('asha'), 'venue_drop')).id;
select api.claim_notifications(array['email']);
select pg_temp.is((pg_temp.n(pg_temp.o('asha'), 'venue_drop')).skip_reason, 'seat_gone', 'a venue drop for a seat let go is skipped');

-- ================================================================ announcements
select api.set_contact_prefs(pg_temp.o('ben'), true);
select pg_temp.is((api.admin_campaign_audience(pg_temp.o('ops'), '{"type": "segment"}') ->> 'people')::int, 1,
  'news reaches only people who opted in (and didn''t unsubscribe)');
select pg_temp.is((api.admin_campaign_audience(pg_temp.o('ops'), '{"type": "waitlist", "city": "new-delhi-ncr"}') ->> 'people')::int, 4,
  'a city''s waitlist is everyone who picked it');
select pg_temp.throws($$ select api.admin_save_campaign(pg_temp.o('viewer'), null,
  '{"title": "x", "audience": {"type": "segment"}, "channels": ["email"], "subject": "s", "body": "b"}') $$, 'WS403', 'a viewer can''t write announcements');
select pg_temp.ok(pg_temp.error_of($$ select api.admin_save_campaign(pg_temp.o('ops'), null,
  '{"title": "x", "audience": {"type": "segment"}, "channels": ["email", "whatsapp"], "subject": "s", "body": "b", "wa_text": "w"}') $$)
  like 'WS422 news_is_email_only%', 'news is email only');
select pg_temp.ok(pg_temp.error_of($$ select api.admin_save_campaign(pg_temp.o('ops'), null,
  '{"title": "x", "audience": {"type": "waitlist", "city": "new-delhi-ncr"}, "channels": ["whatsapp"], "wa_text": "w"}') $$)
  like 'WS422 whatsapp_template_off%', 'WhatsApp needs its approved template switched on');

insert into _o select 'camp', (api.admin_save_campaign(pg_temp.o('ops'), null,
  '{"title": "december news", "audience": {"type": "segment"}, "channels": ["email"], "subject": "new tables", "body": "hey {{name}}"}') ->> 'id')::uuid;
select pg_temp.is(api.admin_send_campaign(pg_temp.o('ops'), pg_temp.o('camp')) ->> 'status', 'sent', 'send now');
select pg_temp.is((select count(*)::int from private.notifications where campaign_id = pg_temp.o('camp') and consent = 'marketing'), 1,
  '… one message per person, as news');
select pg_temp.throws($$ select api.admin_send_campaign(pg_temp.o('ops'), pg_temp.o('camp')) $$, 'WS422', '… and only once');

insert into _o select 'camp2', (api.admin_save_campaign(pg_temp.o('ops'), null,
  '{"title": "delhi weekend", "audience": {"type": "waitlist", "city": "new-delhi-ncr"}, "channels": ["email"], "subject": "it''s on", "body": "go"}') ->> 'id')::uuid;
select pg_temp.is(api.admin_send_campaign(pg_temp.o('ops'), pg_temp.o('camp2'), now() + interval '1 day') ->> 'status', 'scheduled', 'schedule for later');
update private.campaigns set scheduled_for = now() - interval '1 minute' where id = pg_temp.o('camp2');
select pg_temp.is((api.run_notification_scheduler() ->> 'campaigns')::int, 1, 'the scheduler sends it when it''s due');
select pg_temp.is((select recipients from private.campaigns where id = pg_temp.o('camp2')), 4, '… to the whole waitlist');
select pg_temp.is(api.admin_cancel_campaign(pg_temp.o('ops'), pg_temp.o('camp2')) ->> 'status', 'cancelled', 'stop a sent announcement');
select pg_temp.is((select count(*)::int from private.notifications where campaign_id = pg_temp.o('camp2') and status <> 'skipped'), 0,
  '… what hadn''t gone out is dropped');

-- ================================================================ templates
select pg_temp.throws($$ select api.admin_update_template(pg_temp.o('viewer'), 'venue_drop', '{"email_subject": "x"}') $$, 'WS403',
  'a viewer can''t edit templates');
select pg_temp.ok(pg_temp.error_of($$ select api.admin_update_template(pg_temp.o('ops'), 'venue_drop', '{"email_subject": "hi {{nope}}"}') $$)
  like 'WS422 unknown_variable / nope', 'only the template''s own variables');
select pg_temp.is(api.admin_update_template(pg_temp.o('ops'), 'venue_drop', '{"email_subject": "📍 {{venue_name}}"}') ->> 'email_subject',
  '📍 {{venue_name}}', 'ops edits a template');
select pg_temp.ok(exists (select 1 from private.audit_log where action = 'template.update' and entity_id = 'venue_drop' and before is not null),
  '… audited with before and after');
select pg_temp.throws($$ select api.admin_update_template(pg_temp.o('ops'), 'venue_drop', '{"email_subject": "x"}', '2000-01-01') $$, 'WSA09',
  'an edit over someone else''s → stale');
select pg_temp.throws($$ select api.admin_update_template(pg_temp.o('ops'), 'seats_open', '{"whatsapp_enabled": true}') $$, '23514',
  'WhatsApp can''t be switched on without a template name');

-- ================================================================ "seats open"
select pg_temp.event('full', interval '5 days');
update public.events set capacity = 1 where id = pg_temp.o('full');
select pg_temp.paid('chen', 'full', 'MSGC0002');
insert into public.event_interest (event_id, user_id) values (pg_temp.o('full'), pg_temp.o('ben')), (pg_temp.o('full'), pg_temp.o('dev'));
select pg_temp.ok(pg_temp.error_of($$ select api.admin_notify_interest(pg_temp.o('ops'), pg_temp.o('full')) $$) like 'WS422 event_full%',
  'no "seats open" while it''s full');
update public.events set capacity = 3 where id = pg_temp.o('full');
select pg_temp.is((api.admin_notify_interest(pg_temp.o('ops'), pg_temp.o('full')) ->> 'notified')::int, 2, 'tell everyone waiting');
select pg_temp.is(pg_temp.count('seats_open', pg_temp.o('full')), 2, '… one message each');
select pg_temp.is((api.admin_notify_interest(pg_temp.o('ops'), pg_temp.o('full')) ->> 'notified')::int, 0, '… and only once');

-- ================================================================ hq outbox
select pg_temp.ok((api.admin_list_notifications(pg_temp.o('viewer'), p_user => pg_temp.o('asha')) -> 'items' -> 0 -> 'user' ->> 'to') like '_•••@%',
  'a viewer sees masked addresses');
select pg_temp.ok((api.admin_list_notifications(pg_temp.o('ops'), p_user => pg_temp.o('asha')) -> 'items' -> 0 -> 'user' ->> 'to') like 'u-%@example.com',
  'ops sees them in full');
select pg_temp.is(jsonb_array_length(api.admin_list_notifications(pg_temp.o('ops'), p_status => 'failed') -> 'items'), 2, 'filter by status');
select pg_temp.is(api.admin_retry_notification(pg_temp.o('ops'), (pg_temp.n(pg_temp.o('owner'), 'staff_invited')).id) ->> 'status', 'queued',
  'retry a failed message');
select pg_temp.throws(format($$ select api.admin_retry_notification(pg_temp.o('viewer'), %L) $$, (pg_temp.n(pg_temp.o('asha'), 'venue_drop')).id),
  'WS403', 'a viewer can''t retry');
select pg_temp.ok((api.admin_message_stats(pg_temp.o('ops')) -> 'week' -> 'email' ->> 'delivered')::int >= 1, 'channel health counts the week');
select pg_temp.is(api.admin_message_attention(pg_temp.o('viewer')) ->> 'failed', '1', 'the dashboard hears about failed messages');
