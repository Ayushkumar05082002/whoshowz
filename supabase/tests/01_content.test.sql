-- Content: the published questionnaire, what the API returns, and publish-time validation.

select pg_temp.is(
  (select count(*)::int from public.questionnaires where slug = 'vibe' and status = 'published'),
  1, 'exactly one published vibe questionnaire');

select pg_temp.is(
  (select version from public.questionnaires where slug = 'vibe' and status = 'published'),
  2, 'it is version 2');

select pg_temp.is(
  (select string_agg(version || ':' || status, ',' order by version) from public.questionnaires where slug = 'vibe'),
  '1:archived,2:published', 'version 1 is archived, not deleted (its responses stay pinned to it)');

select pg_temp.is(
  (select count(*)::int from public.questions q join public.questionnaires qn on qn.id = q.questionnaire_id
    where qn.slug = 'vibe' and qn.version = 1),
  14, 'version 1 still has its 14 questions');

select pg_temp.is(
  (select count(*)::int from public.questions q join public.questionnaires qn on qn.id = q.questionnaire_id
    where qn.slug = 'vibe' and qn.status = 'published'),
  13, 'version 2 has 13 questions');

select pg_temp.is(
  (select string_agg(q.key || ':' || q.kind || case when q.required then '' else '?' end, ',' order by q.position)
     from public.questions q join public.questionnaires qn on qn.id = q.questionnaire_id
    where qn.slug = 'vibe' and qn.status = 'published'),
  'friends_describe:multi,stranger_room:single,ideal_weekend:single,talk_topics:multi,music_taste:multi,free_day:single,'
  || 'favourite_titles:search,hangout_scene:multi,job_title:text?,drinks_smoking:multi?,conversation_types:multi,'
  || 'group_role:single,vibe_with:multi',
  'v2 questions in order, with kinds and the two optional ones (job title, drinking & smoking)');

select pg_temp.is(
  (select string_agg(slug || ':' || status, ',' order by sort) from public.cities),
  'new-delhi-ncr:live,gurgaon:waitlist,jaipur:waitlist,bangalore:waitlist',
  'cities match the landing page (publishing v2 did not touch them)');

select pg_temp.is(
  (select count(*)::int from public.questions q
    where q.kind in ('single', 'multi', 'this_or_that')
      and (select count(*) from public.question_options o where o.question_id = q.id) < 2),
  0, 'every choice question has at least two options');

select pg_temp.is(
  jsonb_array_length(api.get_active_questionnaire('vibe') -> 'questions'),
  13, 'get_active_questionnaire returns all questions');

select pg_temp.ok(
  api.get_active_questionnaire('vibe')::text !~ '"(traits|tags|centroid|genres)"',
  'scoring weights, tags (incl. genres) and archetype centroids never leave the database');

-- the searchable title list
create temp table _q as select api.get_active_questionnaire('vibe') as doc;
create function pg_temp.question(p_key text) returns jsonb language sql as $$
  select x from _q, jsonb_array_elements(_q.doc -> 'questions') x where x ->> 'key' = p_key
$$;

select pg_temp.ok(
  jsonb_array_length(pg_temp.question('favourite_titles') -> 'options') >= 150,
  'favourite titles: a catalog of 150+ movies and shows');
select pg_temp.is(
  (pg_temp.question('favourite_titles') ->> 'maxSelect')::int, 3, '… up to three picks');
select pg_temp.is(
  (pg_temp.question('favourite_titles') ->> 'allowCustom')::boolean, true, '… own titles allowed');
select pg_temp.ok(
  (select count(distinct o -> 'meta' ->> 'origin') from jsonb_array_elements(pg_temp.question('favourite_titles') -> 'options') o) >= 8,
  '… spanning bollywood, regional cinema, hollywood, korean, anime and more');
select pg_temp.is(
  (select o -> 'meta' from jsonb_array_elements(pg_temp.question('favourite_titles') -> 'options') o where o ->> 'key' = 'ddlj'),
  '{"aka": ["DDLJ"], "type": "movie", "year": 1995, "origin": "bollywood"}'::jsonb,
  '… each with public display/search data (year, type, origin, aliases)');
select pg_temp.is(
  jsonb_array_length(pg_temp.question('favourite_titles') -> 'featured'), 8, '… and featured picks to start from');

select pg_temp.is(
  (pg_temp.question('job_title') ->> 'required')::boolean, false, 'job title is optional');
select pg_temp.is(
  (pg_temp.question('job_title') ->> 'maxLength')::int, 60, '… with a length limit');
select pg_temp.is(
  (select string_agg(o ->> 'key' || case when (o ->> 'exclusive')::boolean then '!' else '' end
                     || coalesce('@' || (o ->> 'group'), ''), ',')
     from jsonb_array_elements(pg_temp.question('drinks_smoking') -> 'options') o),
  'drinks_socially@drinking,drinks_regularly@drinking,smokes_occasionally@smoking,smokes_regularly@smoking,neither!,prefer_not_to_say!',
  'drinking & smoking: one per habit, and "neither" / "prefer not to say" stand alone');
select pg_temp.is(
  (pg_temp.question('stranger_room') ->> 'required')::boolean, true, 'everything else is required');

select pg_temp.is(
  jsonb_array_length(api.get_active_questionnaire('vibe') -> 'cities'),
  4, 'the questionnaire payload includes cities');

select pg_temp.throws(
  $$ select api.get_active_questionnaire('nope') $$,
  'WS404', 'unknown questionnaire → WS404');

-- publish validation
select pg_temp.throws(
  $$ select private.publish_questionnaire('{"slug":"t1","version":1,"title":"t","traits":["energy"],
       "chapters":[{"key":"a"}],"archetypes":[{"key":"x1","name":"x","emoji":"x","blurb":"x","centroid":{}}],
       "questions":[{"key":"q1","chapter":"zzz","kind":"single","prompt":"p",
                     "options":[{"key":"o1","label":"a"},{"key":"o2","label":"b"}]}]}') $$,
  'WS422', 'publish rejects an unknown chapter');

select pg_temp.throws(
  $$ select private.publish_questionnaire('{"slug":"t2","version":1,"title":"t","traits":["energy"],
       "chapters":[{"key":"a"}],"archetypes":[{"key":"x1","name":"x","emoji":"x","blurb":"x","centroid":{}}],
       "questions":[{"key":"q1","chapter":"a","kind":"single","prompt":"p",
                     "options":[{"key":"o1","label":"a","traits":{"energy":9}},{"key":"o2","label":"b"}]}]}') $$,
  'WS422', 'publish rejects out-of-range weights');

select pg_temp.throws(
  $$ select private.publish_questionnaire('{"slug":"t3","version":1,"title":"t","traits":["energy"],
       "chapters":[{"key":"a"}],"archetypes":[{"key":"x1","name":"x","emoji":"x","blurb":"x","centroid":{}}],
       "questions":[{"key":"q1","chapter":"a","kind":"this_or_that","prompt":"p",
                     "options":[{"key":"o1","label":"a"}]}]}') $$,
  'WS422', 'publish rejects a this-or-that with one option');

select pg_temp.throws(
  $$ select private.publish_questionnaire('{"slug":"t5","version":1,"title":"t","traits":["energy"],
       "chapters":[{"key":"a"}],"archetypes":[{"key":"x1","name":"x","emoji":"x","blurb":"x","centroid":{}}],
       "questions":[{"key":"q1","chapter":"a","kind":"text","prompt":"p",
                     "options":[{"key":"o1","label":"a"},{"key":"o2","label":"b"}]}]}') $$,
  'WS422', 'publish rejects a text question with options');

select pg_temp.throws(
  $$ select private.publish_questionnaire('{"slug":"t6","version":1,"title":"t","traits":["energy"],
       "chapters":[{"key":"a"}],"archetypes":[{"key":"x1","name":"x","emoji":"x","blurb":"x","centroid":{}}],
       "questions":[{"key":"q1","chapter":"a","kind":"single","prompt":"p",
                     "options":[{"key":"o1","label":"a","exclusive":true},{"key":"o2","label":"b"}]}]}') $$,
  'WS422', 'publish rejects exclusive options outside multi questions');

select pg_temp.throws(
  $$ select private.publish_questionnaire('{"slug":"t7","version":1,"title":"t","traits":["energy"],
       "chapters":[{"key":"a"}],"archetypes":[{"key":"x1","name":"x","emoji":"x","blurb":"x","centroid":{}}],
       "questions":[{"key":"q1","chapter":"a","kind":"search","prompt":"p","maxSelect":3,"featured":["nope"],
                     "options":[{"key":"o1","label":"a"}]}]}') $$,
  'WS422', 'publish rejects featured options that do not exist');

select pg_temp.throws(
  $$ select private.publish_questionnaire('{"slug":"t8","version":1,"title":"t","traits":["energy"],
       "chapters":[{"key":"a"}],"archetypes":[{"key":"x1","name":"x","emoji":"x","blurb":"x","centroid":{}}],
       "questions":[{"key":"q1","chapter":"a","kind":"search","prompt":"p","maxSelect":3,
                     "options":[{"key":"o1","label":"a","tags":{"genres":[1,2]}}]}]}') $$,
  'WS422', 'publish rejects non-string tag values');

select pg_temp.throws(
  $$ select private.publish_questionnaire('{"slug":"t9","version":1,"title":"t","traits":["energy"],
       "chapters":[{"key":"a"}],"archetypes":[{"key":"x1","name":"x","emoji":"x","blurb":"x","centroid":{}}],
       "questions":[{"key":"q1","chapter":"a","kind":"search","prompt":"p","maxSelect":3,"options":[]}]}') $$,
  'WS422', 'publish rejects a search question with nothing to pick and no own entries');

-- publishing v2 archives v1
select pg_temp.lives(
  $$ select private.publish_questionnaire('{"slug":"t4","version":1,"title":"t","traits":["energy"],
       "chapters":[{"key":"a"}],"archetypes":[{"key":"x1","name":"x","emoji":"x","blurb":"x","centroid":{}}],
       "questions":[{"key":"q1","chapter":"a","kind":"single","prompt":"p",
                     "options":[{"key":"o1","label":"a"},{"key":"o2","label":"b"}]}]}') $$,
  'publish accepts a valid document');
select pg_temp.lives(
  $$ select private.publish_questionnaire('{"slug":"t4","version":2,"title":"t","traits":["energy"],
       "chapters":[{"key":"a"}],"archetypes":[{"key":"x1","name":"x","emoji":"x","blurb":"x","centroid":{}}],
       "questions":[{"key":"q1","chapter":"a","kind":"single","prompt":"p2",
                     "options":[{"key":"o1","label":"a"},{"key":"o2","label":"b"}]},
                    {"key":"q2","chapter":"a","kind":"text","prompt":"p3","required":false,"maxLength":40},
                    {"key":"q3","chapter":"a","kind":"search","prompt":"p4","maxSelect":2,"allowCustom":true,
                     "options":[{"key":"o1","label":"a","meta":{"year":2020},"tags":{"genres":["x","y"]}}]}]}') $$,
  'publish accepts version 2 (with text and search questions)');
select pg_temp.is(
  (select string_agg(version || ':' || status, ',' order by version) from public.questionnaires where slug = 't4'),
  '1:archived,2:published', 'publishing v2 archives v1');
