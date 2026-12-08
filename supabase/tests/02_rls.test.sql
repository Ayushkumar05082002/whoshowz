-- RLS + privileges: users see only their own rows, clients can't write or call the API directly.

create temp table _ids (name text primary key, id uuid);
grant all on _ids to public;

insert into _ids values ('alice', pg_temp.new_user('alice@example.com', false));
insert into _ids values ('bob', pg_temp.new_user(null, true));
insert into _ids values ('admin', pg_temp.new_user('team@example.com', false, '{"role":"admin"}'));

-- seed data as the service (postgres)
select api.start_response((select id from _ids where name = 'alice'));
select api.start_response((select id from _ids where name = 'bob'));
select api.upsert_profile((select id from _ids where name = 'alice'), '{"displayName":"Alice","citySlug":"gurgaon"}');
select api.upsert_profile((select id from _ids where name = 'bob'), '{"displayName":"Bob"}');
select api.save_answer((select id from _ids where name = 'alice'),
  (select r.id from public.responses r where r.user_id = (select id from _ids where name = 'alice')),
  'stranger_room', array['start_conversations'], null, 'ideal_weekend');

-- ---------------------------------------------------------------- anon
set local role anon;
select set_config('request.jwt.claims', '{"role":"anon"}', true);

select pg_temp.is((select count(*)::int from public.questionnaires), 1, 'anon sees the published questionnaire only');
select pg_temp.ok((select count(*) from public.question_options) > 0, 'anon can read published options');
select pg_temp.throws($$ select count(*) from public.profiles $$, '42501', 'anon cannot read profiles');
select pg_temp.throws($$ select count(*) from public.answers $$, '42501', 'anon cannot read answers');
select pg_temp.throws($$ select count(*) from private.option_scoring $$, '42501', 'anon cannot read scoring weights');
select pg_temp.throws($$ select api.get_active_questionnaire('vibe') $$, '42501', 'anon cannot call api.* directly');

reset role;

-- ---------------------------------------------------------------- alice (signed in)
select set_config('request.jwt.claims',
  json_build_object('sub', (select id from _ids where name = 'alice'), 'role', 'authenticated')::text, true);
set local role authenticated;

select pg_temp.is((select count(*)::int from public.profiles), 1, 'alice sees exactly one profile');
select pg_temp.is((select display_name from public.profiles), 'Alice', '… and it is hers');
select pg_temp.is((select count(*)::int from public.responses), 1, 'alice sees only her response');
select pg_temp.is((select count(*)::int from public.answers), 1, 'alice sees only her answers');
select pg_temp.is((select count(*)::int from public.answer_options), 1, 'alice sees only her selections');

select pg_temp.throws(
  $$ insert into public.profiles (user_id, display_name) values (auth.uid(), 'Hacker') $$,
  '42501', 'alice cannot insert profiles directly');
select pg_temp.throws(
  $$ update public.responses set status = 'submitted', submitted_at = now() $$,
  '42501', 'alice cannot update her response directly');
select pg_temp.throws(
  $$ delete from public.answers $$,
  '42501', 'alice cannot delete answers directly');
select pg_temp.throws(
  $$ select api.save_answer(auth.uid(), gen_random_uuid(), 'stranger_room', array['observe_first']) $$,
  '42501', 'alice cannot call api.save_answer directly');
select pg_temp.throws(
  $$ select private.compute_result(gen_random_uuid()) $$,
  '42501', 'alice cannot call private functions');
select pg_temp.throws(
  $$ select * from private.archetypes $$,
  '42501', 'alice cannot read archetype centroids');

reset role;

-- ---------------------------------------------------------------- bob (anonymous user)
select set_config('request.jwt.claims',
  json_build_object('sub', (select id from _ids where name = 'bob'), 'role', 'authenticated', 'is_anonymous', true)::text, true);
set local role authenticated;

select pg_temp.is((select display_name from public.profiles), 'Bob', 'bob sees his own profile');
select pg_temp.is((select count(*)::int from public.answers), 0, 'bob cannot see alice''s answers');
select pg_temp.is(
  (select count(*)::int from public.profiles where display_name = 'Alice'),
  0, 'bob cannot see alice''s profile');

reset role;

-- ---------------------------------------------------------------- admin
select set_config('request.jwt.claims',
  json_build_object('sub', (select id from _ids where name = 'admin'), 'role', 'authenticated',
                    'app_metadata', json_build_object('role', 'admin'))::text, true);
set local role authenticated;

-- The old JWT-claim admin path is closed: staff work through hq (audited), never PostgREST.
select pg_temp.is((select count(*)::int from public.profiles), 0, 'an app_metadata admin claim no longer reads other profiles');
select pg_temp.is((select count(*)::int from public.responses), 0, '… nor other responses');
select pg_temp.throws($$ update public.profiles set display_name = 'x' $$, '42501', 'and still cannot write directly');

reset role;
