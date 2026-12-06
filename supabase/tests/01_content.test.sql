-- Content: the published questionnaire, what the API returns, and publish-time validation.

select pg_temp.is(
  (select count(*)::int from public.questionnaires where slug = 'vibe' and status = 'published'),
  1, 'exactly one published vibe questionnaire');

select pg_temp.is(
  (select count(*)::int from public.questions q join public.questionnaires qn on qn.id = q.questionnaire_id
    where qn.slug = 'vibe' and qn.status = 'published'),
  14, 'it has 14 questions');

select pg_temp.is(
  (select string_agg(slug || ':' || status, ',' order by sort) from public.cities),
  'new-delhi-ncr:live,gurgaon:waitlist,jaipur:waitlist,bangalore:waitlist',
  'cities match the landing page: New Delhi NCR live, the rest coming soon');

select pg_temp.is(
  (select count(*)::int from public.questions q
    where q.kind <> 'scale'
      and (select count(*) from public.question_options o where o.question_id = q.id) < 2),
  0, 'every choice question has at least two options');

select pg_temp.is(
  jsonb_array_length(api.get_active_questionnaire('vibe') -> 'questions'),
  14, 'get_active_questionnaire returns all questions');

select pg_temp.ok(
  api.get_active_questionnaire('vibe')::text !~ '"(traits|tags|centroid)"',
  'scoring weights, tags and archetype centroids never leave the database');

select pg_temp.is(
  api.get_active_questionnaire('vibe') -> 'questions' -> 1 -> 'scale' ->> 'max',
  '100', 'the scale question carries its range');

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
                     "options":[{"key":"o1","label":"a"},{"key":"o2","label":"b"}]}]}') $$,
  'publish accepts version 2');
select pg_temp.is(
  (select string_agg(version || ':' || status, ',' order by version) from public.questionnaires where slug = 't4'),
  '1:archived,2:published', 'publishing v2 archives v1');
