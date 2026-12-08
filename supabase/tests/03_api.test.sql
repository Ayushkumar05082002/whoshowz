-- api.* behaviour: validation, ownership, locking, submit, profile rules, write cap, admin paging,
-- the v2 question kinds (search, text, optional, exclusive options) and people who answered v1.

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
create function pg_temp.ans(p_key text) returns jsonb language sql as $$
  select api.get_state(pg_temp.u()) -> 'response' -> 'answers' -> p_key
$$;

-- ---------------------------------------------------------------- start
select pg_temp.is(
  (api.start_response(pg_temp.u()) -> 'response' ->> 'id')::uuid,
  pg_temp.r(), 'start_response is idempotent (same response id)');
select pg_temp.is(
  (api.get_state(pg_temp.u()) -> 'response' ->> 'version')::int,
  2, 'new responses answer the current version (2)');
select pg_temp.is(
  (api.get_state(pg_temp.u()) -> 'response' -> 'progress' ->> 'total')::int,
  11, 'progress total counts the required questions (13 minus the two optional ones)');
select pg_temp.is(api.get_state(pg_temp.u()) -> 'previous', 'null'::jsonb, 'a new person has no previous quiz');

-- ---------------------------------------------------------------- single + multi
select pg_temp.lives(
  $$ select api.save_answer(pg_temp.u(), pg_temp.r(), 'stranger_room', array['start_conversations'], null, 'ideal_weekend') $$,
  'a valid single answer is saved');
select pg_temp.is(
  (select current_question_key from public.responses where id = pg_temp.r()),
  'ideal_weekend', 'the resume pointer moves to the next question');
select pg_temp.lives(
  $$ select api.save_answer(pg_temp.u(), pg_temp.r(), 'stranger_room', array['observe_first']) $$,
  'changing an answer works');
select pg_temp.is(pg_temp.ans('stranger_room') -> 'options' ->> 0, 'observe_first', '… and the new option replaces the old one');
select pg_temp.is(
  (select revision from public.answers a join public.questions q on q.id = a.question_id
    where a.response_id = pg_temp.r() and q.key = 'stranger_room'),
  2, '… and bumps the revision');

select pg_temp.throws($$ select api.save_answer(pg_temp.u(), pg_temp.r(), 'stranger_room', array['nope']) $$,
  'WS422', 'unknown option → WS422');
select pg_temp.throws($$ select api.save_answer(pg_temp.u(), pg_temp.r(), 'stranger_room', array['observe_first','stick_together']) $$,
  'WS422', 'two options on a single-choice question → WS422');
select pg_temp.throws($$ select api.save_answer(pg_temp.u(), pg_temp.r(), 'stranger_room', array[]::text[]) $$,
  'WS422', 'no option → WS422');
select pg_temp.throws($$ select api.save_answer(pg_temp.u(), pg_temp.r(), 'talk_topics', array['food_cafes','music_concerts','anime_gaming','travel']) $$,
  'WS422', 'four picks on a pick-3 question → WS422');
select pg_temp.throws($$ select api.save_answer(pg_temp.u(), pg_temp.r(), 'talk_topics', array['food_cafes','food_cafes']) $$,
  'WS422', 'duplicate picks → WS422');
select pg_temp.lives($$ select api.save_answer(pg_temp.u(), pg_temp.r(), 'talk_topics', array['food_cafes','music_concerts','anime_gaming']) $$,
  'three picks on a pick-3 question are fine');
select pg_temp.throws($$ select api.save_answer(pg_temp.u(), pg_temp.r(), 'talk_topics', null, 50) $$,
  'WS422', 'a scale value on a choice question → WS422');
select pg_temp.throws($$ select api.save_answer(pg_temp.u(), pg_temp.r(), 'not_a_question', array['x']) $$,
  'WS404', 'unknown question → WS404');
select pg_temp.throws($$ select api.save_answer(pg_temp.u(), pg_temp.r(), 'group_role', array['storyteller'], null, 'not_a_question') $$,
  'WS422', 'unknown next pointer → WS422');
select pg_temp.throws(
  $$ select api.save_answer(pg_temp.u(), (select v from _ctx where k = 'r_other'), 'group_role', array['storyteller']) $$,
  'WS404', 'someone else''s response → WS404 (no existence leak)');

-- ---------------------------------------------------------------- exclusive options + groups
select pg_temp.is(
  pg_temp.error_of($$ select api.save_answer(pg_temp.u(), pg_temp.r(), 'drinks_smoking', array['neither','drinks_socially']) $$),
  'WS422 exclusive_option', '"i don''t drink or smoke" can''t be combined with anything');
select pg_temp.is(
  pg_temp.error_of($$ select api.save_answer(pg_temp.u(), pg_temp.r(), 'drinks_smoking', array['drinks_socially','prefer_not_to_say']) $$),
  'WS422 exclusive_option', '… nor can "prefer not to say"');
select pg_temp.is(
  pg_temp.error_of($$ select api.save_answer(pg_temp.u(), pg_temp.r(), 'drinks_smoking', array['drinks_socially','drinks_regularly']) $$),
  'WS422 option_group_conflict', 'one drinking habit at a time');
select pg_temp.lives($$ select api.save_answer(pg_temp.u(), pg_temp.r(), 'drinks_smoking', array['drinks_socially','smokes_occasionally']) $$,
  'a drinking and a smoking habit together are fine');
select pg_temp.lives($$ select api.save_answer(pg_temp.u(), pg_temp.r(), 'drinks_smoking', array['neither']) $$,
  '"i don''t drink or smoke" on its own is fine');
select pg_temp.is(
  pg_temp.error_of($$ select api.save_answer(pg_temp.u(), pg_temp.r(), 'music_taste', array['everything','indie']) $$),
  'WS422 exclusive_option', '"honestly, everything" stands alone too');
select pg_temp.is(
  pg_temp.error_of($$ select api.save_answer(pg_temp.u(), pg_temp.r(), 'friends_describe', array['introvert','extrovert']) $$),
  'WS422 option_group_conflict', 'introvert + extrovert → pick one');
select pg_temp.lives($$ select api.save_answer(pg_temp.u(), pg_temp.r(), 'friends_describe', array['introvert','funny']) $$,
  'introvert + funny is fine');

-- ---------------------------------------------------------------- text + optional (skip)
select pg_temp.lives($$ select api.save_answer(pg_temp.u(), pg_temp.r(), 'job_title', p_text => '  Product   designer ') $$,
  'a job title is saved');
select pg_temp.is(pg_temp.ans('job_title') ->> 'text', 'Product designer', '… trimmed, spaces collapsed');
select pg_temp.is(pg_temp.ans('job_title') ->> 'skipped', 'false', '… and not marked skipped');
select pg_temp.throws($$ select api.save_answer(pg_temp.u(), pg_temp.r(), 'job_title', p_text => '   ') $$,
  'WS422', 'a blank job title → WS422 (skip instead)');
select pg_temp.throws($$ select api.save_answer(pg_temp.u(), pg_temp.r(), 'job_title', p_text => repeat('x', 61)) $$,
  'WS422', 'a job title over 60 characters → WS422');
select pg_temp.throws($$ select api.save_answer(pg_temp.u(), pg_temp.r(), 'job_title', array['x']) $$,
  'WS422', 'options on a text question → WS422');
select pg_temp.throws($$ select api.save_answer(pg_temp.u(), pg_temp.r(), 'stranger_room', p_text => 'hi') $$,
  'WS422', 'text on a choice question → WS422');

select pg_temp.lives($$ select api.save_answer(pg_temp.u(), pg_temp.r(), 'job_title', p_skip => true) $$,
  'an optional question can be skipped');
select pg_temp.is(pg_temp.ans('job_title') ->> 'skipped', 'true', '… recorded as an explicit skip (so the flow moves on)');
select pg_temp.is(pg_temp.ans('job_title') ->> 'text', null, '… and the earlier text is cleared');
select pg_temp.lives($$ select api.save_answer(pg_temp.u(), pg_temp.r(), 'drinks_smoking', p_skip => true) $$,
  'drinking & smoking can be skipped too');
select pg_temp.is(
  pg_temp.error_of($$ select api.save_answer(pg_temp.u(), pg_temp.r(), 'stranger_room', p_skip => true) $$),
  'WS422 answer_required', 'a required question can''t be skipped');
select pg_temp.is(
  pg_temp.error_of($$ select api.save_answer(pg_temp.u(), pg_temp.r(), 'job_title', p_text => 'CA', p_skip => true) $$),
  'WS422 skip_conflict', 'skipping and answering at once → WS422');

-- ---------------------------------------------------------------- search: catalog + own titles
select pg_temp.is(
  pg_temp.error_of($$ select api.save_answer(pg_temp.u(), pg_temp.r(), 'favourite_titles', array['three_idiots','rrr','dark','friends']) $$),
  'WS422 selection_count_invalid / pick between 1 and 3', 'at most three titles');
select pg_temp.lives(
  $$ select api.save_answer(pg_temp.u(), pg_temp.r(), 'favourite_titles', array['three_idiots'], p_custom => array['  Delhi   6 ']) $$,
  'a listed title plus an own one');
select pg_temp.is(pg_temp.ans('favourite_titles') -> 'options', '["three_idiots"]'::jsonb, '… the listed title is a pick');
select pg_temp.is(pg_temp.ans('favourite_titles') -> 'custom', '["Delhi 6"]'::jsonb, '… the own title is kept, tidied');
create temp table _saved as
  select api.save_answer(pg_temp.u(), pg_temp.r(), 'favourite_titles', array['rrr'], p_custom => array['ddlj', '3 IDIOTS!!']) -> 'answer' as a;
select pg_temp.is((select a from _saved), pg_temp.ans('favourite_titles'), 'save_answer returns the stored answer');
select pg_temp.is(pg_temp.ans('favourite_titles') -> 'options', '["three_idiots", "ddlj", "rrr"]'::jsonb,
  'own entries that are in the list (by name or alias) become picks, so their genres count');
select pg_temp.is(pg_temp.ans('favourite_titles') -> 'custom', '[]'::jsonb, '… and are not kept as own titles');
select pg_temp.lives(
  $$ select api.save_answer(pg_temp.u(), pg_temp.r(), 'favourite_titles', array[]::text[], p_custom => array['Delhi 6', 'delhi-6', 'Udta Punjab']) $$,
  'own titles only (no list pick) are fine');
select pg_temp.is(pg_temp.ans('favourite_titles') -> 'custom', '["Delhi 6", "Udta Punjab"]'::jsonb, '… repeats are dropped');
select pg_temp.is(
  pg_temp.error_of($$ select api.save_answer(pg_temp.u(), pg_temp.r(), 'favourite_titles', array['rrr','dark'], p_custom => array['Delhi 6','Udta Punjab']) $$),
  'WS422 selection_count_invalid / pick between 1 and 3', 'list picks + own titles share the limit of three');
select pg_temp.throws(
  $$ select api.save_answer(pg_temp.u(), pg_temp.r(), 'favourite_titles', array[]::text[], p_custom => array[repeat('x', 81)]) $$,
  'WS422', 'an own title over 80 characters → WS422');
select pg_temp.throws(
  $$ select api.save_answer(pg_temp.u(), pg_temp.r(), 'favourite_titles', array[]::text[], p_custom => array['   ']) $$,
  'WS422', 'blank own titles don''t count (nothing picked → WS422)');
select pg_temp.is(
  pg_temp.error_of($$ select api.save_answer(pg_temp.u(), pg_temp.r(), 'talk_topics', array['travel'], p_custom => array['knitting']) $$),
  'WS422 custom_not_allowed', 'own entries only where the question allows them');

-- ---------------------------------------------------------------- progress pointer
select pg_temp.lives($$ select api.set_progress(pg_temp.u(), pg_temp.r(), 'group_role') $$, 'set_progress moves the pointer');
select pg_temp.throws($$ select api.set_progress(pg_temp.u(), pg_temp.r(), 'zzz') $$, 'WS404', 'set_progress rejects unknown keys');

-- ---------------------------------------------------------------- submit
select pg_temp.throws($$ select api.submit_response(pg_temp.u(), pg_temp.r()) $$,
  'WS412', 'submitting an incomplete response → WS412');

-- optional questions left unanswered never block (job title + drinking were skipped above;
-- clear them entirely to prove "not answered at all" is fine too)
delete from public.answers a using public.questions q
where a.question_id = q.id and a.response_id = pg_temp.r() and q.key in ('job_title', 'drinks_smoking');
select pg_temp.answer_all(pg_temp.u(), pg_temp.r(),
  '{"talk_topics":["travel","food_cafes"],"vibe_with":["funny"],"job_title":null,"drinks_smoking":null,
    "favourite_titles":{"options":["three_idiots","dark"],"custom":["Delhi 6"]}}');
select pg_temp.is(
  (api.get_state(pg_temp.u()) -> 'response' -> 'progress' ->> 'answered')::int,
  11, 'all 11 required questions answered (the optional two skipped)');

select pg_temp.is(
  pg_temp.error_of($$ select api.submit_response(pg_temp.u(), pg_temp.r()) $$),
  'WS412 profile_incomplete / account.email,profile.displayName,profile.city,profile.ageBracket,profile.gender,profile.languages,profile.whatsapp,profile.rules',
  'an anonymous user without basics cannot submit (and learns exactly what is missing)');
select pg_temp.make_ready(pg_temp.u());

select pg_temp.lives($$ select api.submit_response(pg_temp.u(), pg_temp.r()) $$, 'a complete response submits, optional questions skipped');
select pg_temp.is((select status from public.responses where id = pg_temp.r()), 'submitted', 'status is submitted');
select pg_temp.ok((select result -> 'archetype' ->> 'key' from public.responses where id = pg_temp.r()) is not null,
  'the result has an archetype');
select pg_temp.ok(
  (select bool_and((v)::numeric between -1 and 1) from public.responses r, jsonb_each_text(r.result -> 'traits') as t(k, v)
    where r.id = pg_temp.r()),
  'every trait score lies in [-1, 1]');
select pg_temp.is(
  (select result -> 'tags' -> 'interests' from public.responses where id = pg_temp.r()),
  '["travel", "food"]'::jsonb, 'interest tags are collected (in the events vocabulary)');
select pg_temp.is(
  (select result -> 'favourites' from public.responses where id = pg_temp.r()),
  '["3 Idiots", "Dark", "Delhi 6"]'::jsonb, 'favourite titles are in the result (list picks, then own titles)');
select pg_temp.is(
  (select result -> 'tags' -> 'genres' ->> 0 from public.responses where id = pg_temp.r()),
  'comedy', 'genres of the listed titles are tagged (most common, then first picked)');
select pg_temp.is(
  (select result -> 'tags' -> 'screen' from public.responses where id = pg_temp.r()),
  '["bollywood", "international"]'::jsonb, '… and where they are from');
select pg_temp.is(
  (select result -> 'tags' -> 'drinks' from public.responses where id = pg_temp.r()),
  null, 'a skipped drinking question leaves no drinking tag');

create temp table _before as select result from public.responses where id = (select v from _ctx where k = 'r');
select api.save_answer(pg_temp.u(), pg_temp.r(), 'stranger_room', array['wait_to_be_approached']);
select pg_temp.ok(
  (select result -> 'traits' ->> 'energy' from public.responses where id = pg_temp.r())
    is distinct from (select result -> 'traits' ->> 'energy' from _before),
  'editing a submitted answer recomputes the result');
select api.save_answer(pg_temp.u(), pg_temp.r(), 'drinks_smoking', array['drinks_socially', 'smokes_occasionally']);
select pg_temp.is(
  (select result -> 'tags' -> 'drinks' ->> 0 || '/' || (result -> 'tags' -> 'smokes' ->> 0) from public.responses where id = pg_temp.r()),
  'social/occasional', 'drinking & smoking answers become structured tags');
select pg_temp.lives($$ select api.submit_response(pg_temp.u(), pg_temp.r()) $$, 're-submitting is idempotent');

-- ---------------------------------------------------------------- locking + write cap
update public.responses set locked_at = now() where id = pg_temp.r();
select pg_temp.throws($$ select api.save_answer(pg_temp.u(), pg_temp.r(), 'group_role', array['storyteller']) $$,
  'WS409', 'a locked response rejects edits → WS409');
update public.responses set locked_at = null, write_count = 2000 where id = pg_temp.r();
select pg_temp.throws($$ select api.save_answer(pg_temp.u(), pg_temp.r(), 'group_role', array['storyteller']) $$,
  'WS429', 'the per-response write cap → WS429');
update public.responses set write_count = 0 where id = pg_temp.r();

-- ---------------------------------------------------------------- people who took v1
insert into _ctx values ('legacy', pg_temp.new_user());
insert into _ctx values ('legacy_r', pg_temp.legacy_response((select v from _ctx where k = 'legacy'), 1,
  '{"side_quests":["travel","art"],"hoping_for":["friends"],"social_battery":80}'));
create function pg_temp.l() returns uuid language sql as $$ select v from _ctx where k = 'legacy' $$;

select pg_temp.is(api.get_state(pg_temp.l()) -> 'response', 'null'::jsonb, 'v1 takers have no response to the current version yet');
select pg_temp.is((api.get_state(pg_temp.l()) -> 'previous' ->> 'version')::int, 1, '… and their v1 quiz comes back as `previous`');
select pg_temp.ok(api.get_state(pg_temp.l()) -> 'previous' -> 'result' -> 'archetype' ->> 'key' is not null, '… with its result');
select pg_temp.ok(private.quiz_result(pg_temp.l()) is not null, 'their v1 result still counts (booking, archetype mix, pods)');
select pg_temp.is(private.quiz_status(pg_temp.l()), 'submitted', '… and hq sees them as having taken the quiz');
select pg_temp.is(
  (select count(*)::int from public.answers where response_id = (select v from _ctx where k = 'legacy_r')),
  14, 'their 14 v1 answers are untouched');
select pg_temp.throws(
  $$ select api.save_answer(pg_temp.l(), (select v from _ctx where k = 'legacy_r'), 'social_battery', null, 33) $$,
  'WS422', 'v1 rules still apply to v1 responses (scale off the step → WS422)');

select api.start_response(pg_temp.l());
select pg_temp.is((api.get_state(pg_temp.l()) -> 'response' ->> 'version')::int, 2, 'starting again creates a v2 response');
select pg_temp.is((api.get_state(pg_temp.l()) -> 'previous' ->> 'version')::int, 1, '… while v1 stays `previous` until v2 is submitted');
select pg_temp.is(private.quiz_result(pg_temp.l()) -> 'archetype', (select result -> 'archetype' from public.responses where id = (select v from _ctx where k = 'legacy_r')),
  '… and the v1 result keeps counting meanwhile');
select pg_temp.answer_all(pg_temp.l(), (api.get_state(pg_temp.l()) -> 'response' ->> 'id')::uuid, '{}');
select api.submit_response(pg_temp.l(), (api.get_state(pg_temp.l()) -> 'response' ->> 'id')::uuid);
select pg_temp.is(api.get_state(pg_temp.l()) -> 'previous', 'null'::jsonb, 'once v2 is submitted, `previous` goes away');
select pg_temp.ok(private.quiz_result(pg_temp.l()) ? 'favourites', '… and the v2 result is the one that counts');
select pg_temp.is(
  (select count(*)::int from public.responses where user_id = pg_temp.l()), 2, 'both responses are kept');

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

-- hq's person view shows the answers that count, from either version
select pg_temp.is((api.admin_get_user(pg_temp.st(), pg_temp.u()) -> 'quiz' ->> 'version')::int, 2, 'hq sees the v2 quiz');
select pg_temp.is(
  (select a -> 'custom' from jsonb_array_elements(api.admin_get_user(pg_temp.st(), pg_temp.u()) -> 'quiz' -> 'answers') a
    where a ->> 'key' = 'favourite_titles'),
  '["Delhi 6"]'::jsonb, '… with own titles');
select pg_temp.is(
  (select (a ->> 'skipped')::boolean from jsonb_array_elements(api.admin_get_user(pg_temp.st(), pg_temp.u()) -> 'quiz' -> 'answers') a
    where a ->> 'key' = 'job_title'),
  true, '… and skipped questions marked');
insert into _ctx values ('legacy2', pg_temp.new_user());
select pg_temp.legacy_response((select v from _ctx where k = 'legacy2'));
select api.start_response((select v from _ctx where k = 'legacy2'));
select pg_temp.is(
  (api.admin_get_user(pg_temp.st(), (select v from _ctx where k = 'legacy2')) -> 'quiz' ->> 'version')::int,
  1, 'for someone mid-way through v2, hq sees the v1 quiz that still counts');
select pg_temp.is(
  api.admin_get_user(pg_temp.st(), (select v from _ctx where k = 'legacy2')) ->> 'quiz_status',
  'submitted', '… and their quiz status stays "submitted"');
select pg_temp.ok(
  (select bool_or(i ->> 'user_id' = (select v::text from _ctx where k = 'legacy2'))
     from jsonb_array_elements(api.admin_list_users(pg_temp.st(), p_quiz => 'submitted', p_account => 'all', p_limit => 200) -> 'items') i),
  '… including in the people list filter');

insert into _ctx values ('ops', pg_temp.new_user('ops@example.com', false));
insert into private.staff (user_id, role) values ((select v from _ctx where k = 'ops'), 'ops');
select pg_temp.is(
  (select string_agg(x ->> 'version' || ':' || (x ->> 'status'), ',')
     from jsonb_array_elements(api.admin_export_user((select v from _ctx where k = 'ops'), pg_temp.l()) -> 'quiz_responses') x),
  '1:submitted,2:submitted', 'a data export carries every quiz the person answered, each version');

-- ---------------------------------------------------------------- cleanup job
update auth.users set created_at = now() - interval '40 days' where id = (select v from _ctx where k = 'other');
update public.responses set last_activity_at = now() - interval '40 days' where user_id = (select v from _ctx where k = 'other');
select pg_temp.ok(private.cleanup_anonymous_users() >= 1, 'stale anonymous users without a submission are cleaned up');
select pg_temp.is((select count(*)::int from public.responses where id = (select v from _ctx where k = 'r_other')), 0,
  '… and their data cascades away');
select pg_temp.is((select count(*)::int from public.responses where id = pg_temp.r()), 1,
  'verified users who submitted are kept');
