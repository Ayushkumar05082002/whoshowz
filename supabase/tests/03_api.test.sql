-- api.* behaviour: validation, ownership, locking, submit, profile rules, write cap, admin paging.

create temp table _ctx (k text primary key, v uuid);
grant all on _ctx to public;

insert into _ctx values ('u', pg_temp.new_user());
insert into _ctx values ('other', pg_temp.new_user());
select api.start_response((select v from _ctx where k = 'u'));
select api.start_response((select v from _ctx where k = 'other'));
insert into _ctx values ('r', (select id from public.responses where user_id = (select v from _ctx where k = 'u')));
insert into _ctx values ('r_other', (select id from public.responses where user_id = (select v from _ctx where k = 'other')));

create function pg_temp.u() returns uuid language sql as $$ select v from _ctx where k = 'u' $$;
create function pg_temp.r() returns uuid language sql as $$ select v from _ctx where k = 'r' $$;

-- ---------------------------------------------------------------- start
select pg_temp.is(
  (api.start_response(pg_temp.u()) -> 'response' ->> 'id')::uuid,
  pg_temp.r(), 'start_response is idempotent (same response id)');
select pg_temp.is(
  (api.get_state(pg_temp.u()) -> 'response' -> 'progress' ->> 'total')::int,
  14, 'progress total counts the required questions');

-- ---------------------------------------------------------------- save_answer validation
select pg_temp.lives(
  $$ select api.save_answer(pg_temp.u(), pg_temp.r(), 'friday_invite', array['shoes_on'], null, 'social_battery') $$,
  'a valid single answer is saved');
select pg_temp.is(
  (select current_question_key from public.responses where id = pg_temp.r()),
  'social_battery', 'the resume pointer moves to the next question');
select pg_temp.lives(
  $$ select api.save_answer(pg_temp.u(), pg_temp.r(), 'friday_invite', array['blanket']) $$,
  'changing an answer works');
select pg_temp.is(
  (api.get_state(pg_temp.u()) -> 'response' -> 'answers' -> 'friday_invite' -> 'options' ->> 0),
  'blanket', '… and the new option replaces the old one');
select pg_temp.is(
  (select revision from public.answers a join public.questions q on q.id = a.question_id
    where a.response_id = pg_temp.r() and q.key = 'friday_invite'),
  2, '… and bumps the revision');

select pg_temp.throws($$ select api.save_answer(pg_temp.u(), pg_temp.r(), 'friday_invite', array['nope']) $$,
  'WS422', 'unknown option → WS422');
select pg_temp.throws($$ select api.save_answer(pg_temp.u(), pg_temp.r(), 'friday_invite', array['shoes_on','blanket']) $$,
  'WS422', 'two options on a single-choice question → WS422');
select pg_temp.throws($$ select api.save_answer(pg_temp.u(), pg_temp.r(), 'friday_invite', array[]::text[]) $$,
  'WS422', 'no option → WS422');
select pg_temp.throws($$ select api.save_answer(pg_temp.u(), pg_temp.r(), 'side_quests', array['food','music','games','books']) $$,
  'WS422', 'four picks on a pick-3 question → WS422');
select pg_temp.throws($$ select api.save_answer(pg_temp.u(), pg_temp.r(), 'side_quests', array['food','food']) $$,
  'WS422', 'duplicate picks → WS422');
select pg_temp.lives($$ select api.save_answer(pg_temp.u(), pg_temp.r(), 'side_quests', array['food','music','games']) $$,
  'three picks on a pick-3 question are fine');
select pg_temp.throws($$ select api.save_answer(pg_temp.u(), pg_temp.r(), 'social_battery', null, 101) $$,
  'WS422', 'scale value above max → WS422');
select pg_temp.throws($$ select api.save_answer(pg_temp.u(), pg_temp.r(), 'social_battery', null, 33) $$,
  'WS422', 'scale value off the step → WS422');
select pg_temp.throws($$ select api.save_answer(pg_temp.u(), pg_temp.r(), 'social_battery', array['x']) $$,
  'WS422', 'options on a scale question → WS422');
select pg_temp.lives($$ select api.save_answer(pg_temp.u(), pg_temp.r(), 'social_battery', null, 35) $$,
  'a valid scale value is saved');
select pg_temp.throws($$ select api.save_answer(pg_temp.u(), pg_temp.r(), 'not_a_question', array['x']) $$,
  'WS404', 'unknown question → WS404');
select pg_temp.throws($$ select api.save_answer(pg_temp.u(), pg_temp.r(), 'humour', array['puns'], null, 'not_a_question') $$,
  'WS422', 'unknown next pointer → WS422');
select pg_temp.throws(
  $$ select api.save_answer(pg_temp.u(), (select v from _ctx where k = 'r_other'), 'humour', array['puns']) $$,
  'WS404', 'someone else''s response → WS404 (no existence leak)');

-- ---------------------------------------------------------------- progress pointer
select pg_temp.lives($$ select api.set_progress(pg_temp.u(), pg_temp.r(), 'humour') $$, 'set_progress moves the pointer');
select pg_temp.throws($$ select api.set_progress(pg_temp.u(), pg_temp.r(), 'zzz') $$, 'WS404', 'set_progress rejects unknown keys');

-- ---------------------------------------------------------------- submit
select pg_temp.throws($$ select api.submit_response(pg_temp.u(), pg_temp.r()) $$,
  'WS412', 'submitting an incomplete response → WS412');

select pg_temp.answer_all(pg_temp.u(), pg_temp.r(), '{"side_quests":["travel","art"],"hoping_for":["friends"],"social_battery":80}');
select pg_temp.is(
  (api.get_state(pg_temp.u()) -> 'response' -> 'progress' ->> 'answered')::int,
  14, 'all 14 answered');

select pg_temp.is(
  pg_temp.error_of($$ select api.submit_response(pg_temp.u(), pg_temp.r()) $$),
  'WS412 profile_incomplete / account.email,profile.displayName,profile.city,profile.ageBracket,profile.gender,profile.languages,profile.whatsapp,profile.rules',
  'an anonymous user without basics cannot submit (and learns exactly what is missing)');
select pg_temp.make_ready(pg_temp.u());

select pg_temp.lives($$ select api.submit_response(pg_temp.u(), pg_temp.r()) $$, 'a complete response submits');
select pg_temp.is((select status from public.responses where id = pg_temp.r()), 'submitted', 'status is submitted');
select pg_temp.ok((select result -> 'archetype' ->> 'key' from public.responses where id = pg_temp.r()) is not null,
  'the result has an archetype');
select pg_temp.ok(
  (select bool_and((v)::numeric between -1 and 1) from public.responses r, jsonb_each_text(r.result -> 'traits') as t(k, v)
    where r.id = pg_temp.r()),
  'every trait score lies in [-1, 1]');
select pg_temp.is(
  (select jsonb_array_length(result -> 'tags' -> 'interests') from public.responses where id = pg_temp.r()),
  2, 'interest tags are collected');

create temp table _before as select result from public.responses where id = (select v from _ctx where k = 'r');
select api.save_answer(pg_temp.u(), pg_temp.r(), 'social_battery', null, 0);
select pg_temp.ok(
  (select result -> 'traits' ->> 'energy' from public.responses where id = pg_temp.r())
    is distinct from (select result -> 'traits' ->> 'energy' from _before),
  'editing a submitted answer recomputes the result');
select pg_temp.lives($$ select api.submit_response(pg_temp.u(), pg_temp.r()) $$, 're-submitting is idempotent');

-- ---------------------------------------------------------------- locking + write cap
update public.responses set locked_at = now() where id = pg_temp.r();
select pg_temp.throws($$ select api.save_answer(pg_temp.u(), pg_temp.r(), 'humour', array['puns']) $$,
  'WS409', 'a locked response rejects edits → WS409');
update public.responses set locked_at = null, write_count = 2000 where id = pg_temp.r();
select pg_temp.throws($$ select api.save_answer(pg_temp.u(), pg_temp.r(), 'humour', array['puns']) $$,
  'WS429', 'the per-response write cap → WS429');
update public.responses set write_count = 0 where id = pg_temp.r();

-- ---------------------------------------------------------------- profile
select pg_temp.is(
  api.upsert_profile(pg_temp.u(), '{"displayName":"  Riya  ","citySlug":"gurgaon"}') ->> 'displayName',
  'Riya', 'names are trimmed');
select pg_temp.throws($$ select api.upsert_profile(pg_temp.u(), '{"isAdmin":true}') $$, 'WS422', 'unknown profile fields → WS422');
select pg_temp.throws($$ select api.upsert_profile(pg_temp.u(), '{"citySlug":"atlantis"}') $$, 'WS422', 'unknown city → WS422');
select pg_temp.throws($$ select api.upsert_profile(pg_temp.u(), '{"whatsapp":"12345"}') $$, '23514', 'bad phone numbers violate the check');
select pg_temp.throws($$ select api.upsert_profile(pg_temp.u(), '{"ageBracket":"12_15"}') $$, '23514', 'bad age brackets violate the check');
select pg_temp.throws($$ select api.upsert_profile(pg_temp.u(), '{"languages":["klingon"]}') $$, '23514', 'unknown languages violate the check');
select pg_temp.is(
  api.upsert_profile(pg_temp.u(), '{"cityOther":"Indore"}') ->> 'citySlug',
  null, 'setting cityOther clears citySlug');
select pg_temp.is(
  api.upsert_profile(pg_temp.u(), '{"gender":"woman","tablePref":"women_only"}') ->> 'tablePref',
  'women_only', 'women can pick women-only tables');
select pg_temp.is(
  api.upsert_profile(pg_temp.u(), '{"gender":"man"}') ->> 'tablePref',
  null, 'switching gender to man clears the women-only preference');
select pg_temp.is(
  api.upsert_profile(pg_temp.u(), '{"acceptRules":true}') ->> 'rulesVersion',
  'v1', 'accepting the house rules stamps the version server-side');
select pg_temp.is(
  jsonb_array_length(api.upsert_profile(pg_temp.u(), '{"languages":["hindi","english","hindi"]}') -> 'languages'),
  2, 'languages are de-duplicated');

-- ---------------------------------------------------------------- admin paging (staff only)
insert into _ctx values ('staff', pg_temp.new_user('team@example.com', false));
insert into private.staff (user_id, role) values ((select v from _ctx where k = 'staff'), 'viewer');
create function pg_temp.st() returns uuid language sql as $$ select v from _ctx where k = 'staff' $$;

select pg_temp.is(jsonb_array_length(api.admin_list_responses(pg_temp.st(), 'vibe', 1) -> 'items'), 1, 'admin list honours the limit');
select pg_temp.ok(api.admin_list_responses(pg_temp.st(), 'vibe', 1) ->> 'nextCursor' is not null, 'admin list returns a cursor when more rows exist');
select pg_temp.ok(
  (api.admin_list_responses(pg_temp.st(), 'vibe', 1, api.admin_list_responses(pg_temp.st(), 'vibe', 1) ->> 'nextCursor') -> 'items' -> 0 ->> 'responseId')
    is distinct from (api.admin_list_responses(pg_temp.st(), 'vibe', 1) -> 'items' -> 0 ->> 'responseId'),
  'the cursor moves to the next page');
select pg_temp.ok(
  (select bool_and(i ->> 'status' = 'submitted')
     from jsonb_array_elements(api.admin_list_responses(pg_temp.st(), 'vibe', 50, null, null, 'submitted') -> 'items') as i),
  'admin list filters by status');
select pg_temp.ok(
  (select bool_and(i ->> 'email' is null or i ->> 'email' like '_•••@%')
     from jsonb_array_elements(api.admin_list_responses(pg_temp.st(), 'vibe', 50) -> 'items') as i),
  'a viewer sees masked emails');
select pg_temp.throws($$ select api.admin_list_responses(pg_temp.st(), 'vibe', 500) $$, 'WS422', 'admin list caps the page size');
select pg_temp.throws($$ select api.admin_list_responses(pg_temp.st(), 'vibe', 10, 'garbage') $$, 'WS422', 'admin list rejects bad cursors');
select pg_temp.throws($$ select api.admin_list_responses(pg_temp.u(), 'vibe', 10) $$, 'WS403', 'non-staff are refused');

-- ---------------------------------------------------------------- cleanup job
update auth.users set created_at = now() - interval '40 days' where id = (select v from _ctx where k = 'other');
update public.responses set last_activity_at = now() - interval '40 days' where user_id = (select v from _ctx where k = 'other');
select pg_temp.ok(private.cleanup_anonymous_users() >= 1, 'stale anonymous users without a submission are cleaned up');
select pg_temp.is((select count(*)::int from public.responses where id = (select v from _ctx where k = 'r_other')), 0,
  '… and their data cascades away');
select pg_temp.is((select count(*)::int from public.responses where id = pg_temp.r()), 1,
  'verified users who submitted are kept');
