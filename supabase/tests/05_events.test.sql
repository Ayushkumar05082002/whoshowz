-- Events: derived times, publishing, what the public list shows, seat counts and k-anonymity.

create temp table _ev (k text primary key, v uuid);
grant all on _ev to public;

-- A user who finished the quiz (verified email, full profile, submitted response).
create function pg_temp.quiz_user(p_gender text default 'woman', p_age text default '21_24', p_langs jsonb default '["english","hindi"]', p_picks jsonb default '{}')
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
  perform pg_temp.answer_all(v_user, v_resp, p_picks);
  perform api.submit_response(v_user, v_resp);
  return v_user;
end;
$$;

create function pg_temp.ev(p_key text) returns uuid language sql as $$ select v from _ev where k = p_key $$;

-- Two matched dinners, a partner event, a draft and a past event.
with x as (
  insert into public.events (slug, city_slug, format, title, area, starts_at, capacity, status, energy, depth, tags)
  values ('test-dinner', 'new-delhi-ncr', 'dinner', 'the overthinkers'' dinner', 'hauz khas', now() + interval '3 days', 6, 'published', -1, 2, '{books,food}')
  returning id)
insert into _ev select 'dinner', id from x;
with x as (
  insert into public.events (slug, city_slug, kind, format, title, area, venue_name, venue_address, host_name, starts_at, capacity, status)
  values ('test-partner', 'new-delhi-ncr', 'partner', 'activity', 'pottery & chai', 'shahpur jat', 'Clay Club', '12 Shahpur Jat', 'Asha', now() + interval '5 days', 12, 'published')
  returning id)
insert into _ev select 'partner', id from x;
with x as (
  insert into public.events (slug, city_slug, format, title, area, starts_at)
  values ('test-draft', 'new-delhi-ncr', 'drinks', 'secret draft', 'cp', now() + interval '4 days')
  returning id)
insert into _ev select 'draft', id from x;
with x as (
  insert into public.events (slug, city_slug, format, title, area, starts_at, status)
  values ('test-gurgaon', 'gurgaon', 'cafe', 'cyber hub coffee', 'cyber hub', now() + interval '6 days', 'published')
  returning id)
insert into _ev select 'gurgaon', id from x;

-- ---------------------------------------------------------------- derived times
select pg_temp.is(
  (select starts_at - booking_closes_at from public.events where id = pg_temp.ev('dinner')),
  interval '24 hours', 'matched tables close 24 h before the start');
select pg_temp.is(
  (select starts_at - venue_reveal_at from public.events where id = pg_temp.ev('dinner')),
  interval '12 hours', '… and reveal the venue 12 h before');
select pg_temp.is(
  (select starts_at - booking_closes_at from public.events where id = pg_temp.ev('partner')),
  interval '2 hours', 'partner events close 2 h before');
select pg_temp.ok(
  (select venue_reveal_at is null from public.events where id = pg_temp.ev('partner')),
  '… and show the venue from the start');
select pg_temp.ok((select published_at is not null from public.events where id = pg_temp.ev('dinner')), 'publishing stamps published_at');
select pg_temp.ok((select published_at is null from public.events where id = pg_temp.ev('draft')), 'drafts have no published_at');

update public.events set starts_at = starts_at + interval '1 day' where id = pg_temp.ev('dinner');
select pg_temp.is(
  (select starts_at - booking_closes_at from public.events where id = pg_temp.ev('dinner')),
  interval '24 hours', 'moving the start moves the default close time');
select pg_temp.is(
  (select starts_at - venue_reveal_at from public.events where id = pg_temp.ev('dinner')),
  interval '12 hours', '… and the default reveal time');

update public.events set booking_closes_at = starts_at - interval '3 hours' where id = pg_temp.ev('dinner');
update public.events set starts_at = starts_at + interval '1 day' where id = pg_temp.ev('dinner');
select pg_temp.is(
  (select starts_at - booking_closes_at from public.events where id = pg_temp.ev('dinner')),
  interval '27 hours', 'a close time set by hand stays put when the start moves');
update public.events set booking_closes_at = null where id = pg_temp.ev('dinner');
select pg_temp.is(
  (select starts_at - booking_closes_at from public.events where id = pg_temp.ev('dinner')),
  interval '24 hours', 'clearing it brings the default back');

select pg_temp.throws($$
  insert into public.events (slug, city_slug, format, title, area, starts_at, tags)
  values ('bad-tag', 'new-delhi-ncr', 'dinner', 'bad tag', 'cp', now() + interval '2 days', '{knitting}') $$,
  '23514', 'tags must come from the quiz vocabulary');
select pg_temp.throws($$
  insert into public.events (slug, city_slug, kind, format, title, area, starts_at, status)
  values ('no-venue', 'new-delhi-ncr', 'partner', 'activity', 'no venue', 'cp', now() + interval '2 days', 'published') $$,
  '23514', 'a published partner event needs a venue');
select pg_temp.throws($$
  insert into public.events (slug, city_slug, format, title, area, starts_at, booking_closes_at)
  values ('late-close', 'new-delhi-ncr', 'dinner', 'closes late', 'cp', now() + interval '2 days', now() + interval '3 days') $$,
  '23514', 'booking can''t close after the start');

-- ---------------------------------------------------------------- the public list
select pg_temp.is(
  (select array_agg(x ->> 'slug' order by x ->> 'slug') from jsonb_array_elements(api.list_events('new-delhi-ncr') -> 'events') x),
  array['test-dinner', 'test-partner'], 'list_events: published + upcoming in the city only (no drafts, no other cities)');
select pg_temp.is(
  jsonb_array_length(api.list_events(null) -> 'events'), 3, 'list_events(null) lists every city');
select pg_temp.ok(
  (select (x -> 'venue') = 'null'::jsonb from jsonb_array_elements(api.list_events('new-delhi-ncr') -> 'events') x where x ->> 'slug' = 'test-dinner'),
  'a matched table never shows its venue in the list');
select pg_temp.is(
  (select x -> 'venue' ->> 'name' from jsonb_array_elements(api.list_events('new-delhi-ncr') -> 'events') x where x ->> 'slug' = 'test-partner'),
  'Clay Club', 'a partner event shows its venue');

update public.events set starts_at = now() - interval '1 hour', booking_closes_at = now() - interval '2 hours'
where id = pg_temp.ev('gurgaon');
select pg_temp.is(jsonb_array_length(api.list_events('gurgaon') -> 'events'), 0, 'events that started are off the list');

-- ---------------------------------------------------------------- seat counts + k-anonymity
insert into _ev values ('u1', pg_temp.quiz_user());
insert into _ev values ('u2', pg_temp.quiz_user());
insert into _ev values ('u3', pg_temp.quiz_user());
insert into _ev values ('u4', pg_temp.quiz_user());

create function pg_temp.dinner() returns jsonb language sql as $$
  select x from jsonb_array_elements(api.list_events('new-delhi-ncr') -> 'events') x where x ->> 'slug' = 'test-dinner'
$$;

select pg_temp.is((pg_temp.dinner() ->> 'seatsLeft')::int, 6, 'an empty table has every seat left');
select pg_temp.ok(pg_temp.dinner() -> 'archetypeMix' = 'null'::jsonb, 'no archetype mix for an empty table');

insert into public.bookings (event_id, user_id, status, amount_paise, confirmed_at)
values (pg_temp.ev('dinner'), pg_temp.ev('u1'), 'confirmed', 29900, now()),
       (pg_temp.ev('dinner'), pg_temp.ev('u2'), 'confirmed', 29900, now());
insert into public.bookings (event_id, user_id, status, amount_paise, hold_expires_at)
values (pg_temp.ev('dinner'), pg_temp.ev('u3'), 'held', 29900, now() + interval '10 minutes');
insert into public.bookings (event_id, user_id, status, amount_paise, hold_expires_at)
values (pg_temp.ev('dinner'), pg_temp.ev('u4'), 'held', 29900, now() - interval '1 minute');

select pg_temp.is((pg_temp.dinner() ->> 'seatsLeft')::int, 3, 'seats left = capacity − confirmed − live holds (a stale hold frees its seat)');
select pg_temp.is((pg_temp.dinner() ->> 'booked')::int, 2, 'booked counts confirmed seats only');
select pg_temp.ok(pg_temp.dinner() -> 'archetypeMix' = 'null'::jsonb, 'two confirmed seats: the mix stays hidden (k-anonymity)');

update public.bookings set status = 'expired' where user_id = pg_temp.ev('u4');
update public.bookings set status = 'confirmed', confirmed_at = now() where user_id = pg_temp.ev('u3');
select pg_temp.is(
  (select sum((m ->> 'count')::int)::int from jsonb_array_elements(pg_temp.dinner() -> 'archetypeMix') m),
  3, 'three confirmed seats: the mix appears and adds up');
select pg_temp.ok(
  (select bool_and(m ->> 'emoji' <> '' and m ->> 'key' ~ '^the_') from jsonb_array_elements(pg_temp.dinner() -> 'archetypeMix') m),
  '… with each archetype''s key and emoji');
select pg_temp.is((pg_temp.dinner() ->> 'booked24h')::int, 3, 'booked24h counts recent confirmations');

-- ---------------------------------------------------------------- cancelling can't be undone
update public.events set status = 'cancelled' where id = pg_temp.ev('partner');
select pg_temp.ok((select cancelled_at is not null from public.events where id = pg_temp.ev('partner')), 'cancelling stamps cancelled_at');
select pg_temp.throws($$ update public.events set status = 'published' where slug = 'test-partner' $$,
  'WS422', 'a cancelled event can''t be reopened');

-- ---------------------------------------------------------------- clients can't touch any of it
set local role anon;
select set_config('request.jwt.claims', '{"role":"anon"}', true);
select pg_temp.throws($$ select count(*) from public.events $$, '42501', 'anon cannot read events (venues stay secret)');
select pg_temp.throws($$ select count(*) from public.bookings $$, '42501', 'anon cannot read bookings');
select pg_temp.throws($$ select api.list_events(null) $$, '42501', 'anon cannot call api.list_events directly');
reset role;

select set_config('request.jwt.claims', json_build_object('sub', pg_temp.ev('u1'), 'role', 'authenticated')::text, true);
set local role authenticated;
select pg_temp.throws($$ select count(*) from public.events $$, '42501', 'signed-in users cannot read events directly');
select pg_temp.throws($$ select count(*) from public.payments $$, '42501', '… nor payments');
select pg_temp.throws($$ insert into public.bookings (event_id, user_id, amount_paise, hold_expires_at) values (gen_random_uuid(), gen_random_uuid(), 1, now()) $$,
  '42501', '… nor write bookings');
select pg_temp.throws($$ select api.hold_seat(gen_random_uuid(), gen_random_uuid()) $$, '42501', '… nor call api.hold_seat');
reset role;
