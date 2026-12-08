-- =============================================================================
-- Questionnaire v2 support (the v2 content itself is published by …_content_vibe_v2.sql)
--
--   · two new question kinds
--       search  pick up to max_select catalog options (a searchable list, e.g. favourite titles)
--               and, with allow_custom, add your own entries (answers.custom_values)
--       text    a short free-text answer (answers.text_value), e.g. a job title
--   · optional questions (questions.required = false): skipping saves an explicit, empty answer
--     so the flow can move on; submit only waits for required questions
--   · option rules: `exclusive` options can't be combined with anything else ("prefer not to
--     say"), and options sharing a `select_group` are mutually exclusive (one drinking habit)
--   · option `meta` (public): display and search data for catalog options (year, type, aka…)
--   · tag values may be arrays (a title's genres), and results gain `favourites`
--
-- Backward compatibility: responses stay pinned to the version they answered. A submitted
-- response to an older version keeps counting as "took the quiz" (booking, archetype mix, pods,
-- hq), and GET /v1/me reports it as `previous` until the person answers the current version.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- schema
-- -----------------------------------------------------------------------------
alter table public.questions drop constraint if exists questions_kind_check;
alter table public.questions add constraint questions_kind_check
  check (kind in ('single', 'multi', 'this_or_that', 'scale', 'search', 'text'));

-- "only multi-pick kinds pick more than one" now includes search (the unnamed CHECK from the core schema)
do $$
declare
  c record;
begin
  for c in
    select conname from pg_constraint
    where conrelid = 'public.questions'::regclass and contype = 'c'
      and pg_get_constraintdef(oid) like '%min_select = 1%'
  loop
    execute format('alter table public.questions drop constraint %I', c.conname);
  end loop;
end;
$$;
alter table public.questions add constraint questions_select_range_check
  check (kind in ('multi', 'scale', 'search') or (min_select = 1 and max_select = 1));

alter table public.questions
  add column allow_custom boolean not null default false,
  add column max_length smallint check (max_length between 1 and 200);
alter table public.questions add constraint questions_custom_check check (not allow_custom or kind = 'search');
comment on column public.questions.allow_custom is 'search: people may add entries that are not in the catalog (answers.custom_values).';
comment on column public.questions.max_length is 'text / search custom entries: the longest answer accepted (characters).';

alter table public.question_options
  add column meta jsonb not null default '{}'::jsonb check (jsonb_typeof(meta) = 'object'),
  add column exclusive boolean not null default false,
  add column select_group text check (select_group ~ '^[a-z0-9_]{2,40}$');
comment on column public.question_options.meta is 'Public display/search data, e.g. {"year":2009,"type":"movie","origin":"bollywood","aka":["…"]}.';
comment on column public.question_options.exclusive is 'Can only be picked on its own ("prefer not to say").';
comment on column public.question_options.select_group is 'Options in the same group are mutually exclusive (at most one per group).';

alter table public.answers
  add column text_value text check (char_length(text_value) between 1 and 200),
  add column custom_values text[] not null default '{}'
    check (cardinality(custom_values) <= 12 and array_position(custom_values, null) is null);
comment on column public.answers.text_value is 'text questions: the answer, trimmed.';
comment on column public.answers.custom_values is 'search questions: entries the person typed that are not in the catalog.';

-- -----------------------------------------------------------------------------
-- helpers
-- -----------------------------------------------------------------------------

-- A forgiving match key for titles: lower case, no spaces or punctuation ("K.G.F: Chapter 1" →
-- "kgfchapter1"). Mirrored by titleKey() in site/src/froggy/answers.ts.
create or replace function private.title_key(p text)
returns text
language sql
immutable
set search_path = ''
as $$
  select regexp_replace(lower(coalesce(p, '')), '[[:space:][:punct:]]+', '', 'g')
$$;

-- Trims and collapses whitespace; strips control characters. '' → null.
create or replace function private.clean_text(p text)
returns text
language sql
immutable
set search_path = ''
as $$
  select nullif(btrim(regexp_replace(regexp_replace(coalesce(p, ''), '[[:cntrl:]]', ' ', 'g'), '\s+', ' ', 'g')), '')
$$;

-- Tag values are a string or a non-empty array of strings ({"genres": ["comedy", "drama"]}).
create or replace function private.tag_values(p jsonb)
returns setof text
language sql
immutable
set search_path = ''
as $$
  select jsonb_array_elements_text(case when jsonb_typeof(p) = 'array' then p else jsonb_build_array(p) end)
$$;

-- -----------------------------------------------------------------------------
-- private.publish_questionnaire(doc) — as before, plus: search/text kinds, optional questions,
-- allowCustom / maxLength / placeholder / help / skipLabel / featured, option meta /
-- exclusive / group, and array-valued tags.
-- -----------------------------------------------------------------------------
create or replace function private.publish_questionnaire(p_doc jsonb)
returns uuid
language plpgsql
set search_path = ''
as $$
declare
  v_id       uuid;
  v_slug     text := p_doc ->> 'slug';
  v_version  integer := (p_doc ->> 'version')::integer;
  v_traits   text[];
  v_q        jsonb;
  v_o        jsonb;
  v_a        jsonb;
  v_qid      uuid;
  v_oid      uuid;
  v_kind     text;
  v_multi    boolean;
  v_custom   boolean;
  v_pos      integer := 0;
  v_opos     integer;
  v_nopts    integer;
  v_max      integer;
begin
  if v_slug is null or v_version is null then
    raise exception using errcode = 'WS422', message = 'publish: slug and version are required';
  end if;
  if jsonb_typeof(p_doc -> 'questions') is distinct from 'array' or jsonb_array_length(p_doc -> 'questions') = 0 then
    raise exception using errcode = 'WS422', message = 'publish: questions must be a non-empty array';
  end if;
  if jsonb_typeof(p_doc -> 'archetypes') is distinct from 'array' or jsonb_array_length(p_doc -> 'archetypes') = 0 then
    raise exception using errcode = 'WS422', message = 'publish: archetypes must be a non-empty array';
  end if;

  select coalesce(array_agg(t), '{}') into v_traits from jsonb_array_elements_text(p_doc -> 'traits') as t;

  insert into public.questionnaires (slug, version, title, estimated_minutes, traits, chapters)
  values (v_slug, v_version, p_doc ->> 'title', coalesce((p_doc ->> 'estimatedMinutes')::smallint, 4),
          v_traits, coalesce(p_doc -> 'chapters', '[]'::jsonb))
  returning id into v_id;

  for v_q in select value from jsonb_array_elements(p_doc -> 'questions') loop
    v_pos := v_pos + 1;
    v_kind := v_q ->> 'kind';
    v_multi := v_kind in ('multi', 'search');
    v_custom := coalesce((v_q ->> 'allowCustom')::boolean, false);

    if not exists (select 1 from jsonb_array_elements(p_doc -> 'chapters') c where c ->> 'key' = v_q ->> 'chapter') then
      raise exception using errcode = 'WS422', message = format('publish: question %s has unknown chapter %s', v_q ->> 'key', v_q ->> 'chapter');
    end if;

    v_max := case when v_multi then coalesce((v_q ->> 'maxSelect')::integer, 1) else 1 end;

    insert into public.questions (questionnaire_id, key, position, chapter, kind, prompt, min_select, max_select,
                                  scale_min, scale_max, scale_step, required, allow_custom, max_length, presentation)
    values (
      v_id, v_q ->> 'key', v_pos, v_q ->> 'chapter', v_kind, v_q ->> 'prompt',
      case when v_multi then coalesce((v_q ->> 'minSelect')::smallint, 1) else 1 end,
      v_max,
      (v_q -> 'scale' ->> 'min')::smallint, (v_q -> 'scale' ->> 'max')::smallint, (v_q -> 'scale' ->> 'step')::smallint,
      coalesce((v_q ->> 'required')::boolean, true),
      v_custom,
      case when v_kind in ('text', 'search') then coalesce((v_q ->> 'maxLength')::smallint, 80) end,
      jsonb_strip_nulls(jsonb_build_object(
        'lead', v_q -> 'lead',
        'leadAction', v_q -> 'leadAction',
        'reaction', v_q -> 'reaction',
        'placeholder', v_q -> 'placeholder',
        'help', v_q -> 'help',
        'skipLabel', v_q -> 'skipLabel',
        'featured', v_q -> 'featured',
        'scale', case when v_kind = 'scale' then jsonb_build_object(
          'initial', v_q -> 'scale' -> 'initial',
          'left', v_q -> 'scale' -> 'left',
          'right', v_q -> 'scale' -> 'right',
          'reactions', coalesce(v_q -> 'scale' -> 'reactions', '[]'::jsonb)) end
      ))
    )
    returning id into v_qid;

    v_nopts := coalesce(jsonb_array_length(v_q -> 'options'), 0);

    if v_kind = 'scale' then
      if v_nopts > 0 then
        raise exception using errcode = 'WS422', message = format('publish: scale question %s must not have options', v_q ->> 'key');
      end if;
      insert into private.question_scoring (question_id, traits)
      values (v_qid, coalesce(v_q -> 'scale' -> 'traits', '{}'::jsonb));
    elsif v_kind = 'text' then
      if v_nopts > 0 then
        raise exception using errcode = 'WS422', message = format('publish: text question %s must not have options', v_q ->> 'key');
      end if;
    else
      if (v_kind = 'this_or_that' and v_nopts <> 2)
         or (v_kind = 'single' and v_nopts < 2)
         or (v_kind = 'multi' and v_nopts < greatest(v_max, 2))
         or (v_kind = 'search' and v_nopts = 0 and not v_custom) then
        raise exception using errcode = 'WS422', message = format('publish: question %s has the wrong number of options', v_q ->> 'key');
      end if;
      v_opos := 0;
      for v_o in select value from jsonb_array_elements(v_q -> 'options') loop
        v_opos := v_opos + 1;
        if v_kind <> 'multi' and (coalesce((v_o ->> 'exclusive')::boolean, false) or v_o ? 'group') then
          raise exception using errcode = 'WS422', message = format('publish: %s.%s: exclusive options and groups need a multi question', v_q ->> 'key', v_o ->> 'key');
        end if;
        insert into public.question_options (question_id, key, position, label, emoji, reaction, action, meta, exclusive, select_group)
        values (v_qid, v_o ->> 'key', v_opos, v_o ->> 'label', v_o ->> 'emoji', v_o ->> 'reaction', v_o ->> 'action',
                coalesce(v_o -> 'meta', '{}'::jsonb), coalesce((v_o ->> 'exclusive')::boolean, false), v_o ->> 'group')
        returning id into v_oid;
        insert into private.option_scoring (option_id, traits, tags)
        values (v_oid, coalesce(v_o -> 'traits', '{}'::jsonb), coalesce(v_o -> 'tags', '{}'::jsonb));
      end loop;
    end if;

    -- featured options (shown before anyone types) must exist
    if exists (
      select 1 from jsonb_array_elements_text(coalesce(v_q -> 'featured', '[]'::jsonb)) f
      where not exists (select 1 from public.question_options o where o.question_id = v_qid and o.key = f)
    ) then
      raise exception using errcode = 'WS422', message = format('publish: question %s features an unknown option', v_q ->> 'key');
    end if;
  end loop;

  -- every weight must name a declared trait and be a number in [-3, 3]
  if exists (
    select 1
    from (
      select s.traits from private.option_scoring s
      join public.question_options o on o.id = s.option_id
      join public.questions q on q.id = o.question_id
      where q.questionnaire_id = v_id
      union all
      select qs.traits from private.question_scoring qs
      join public.questions q on q.id = qs.question_id
      where q.questionnaire_id = v_id
    ) w
    cross join lateral jsonb_each(w.traits) e
    where e.key <> all (v_traits) or jsonb_typeof(e.value) <> 'number' or abs((e.value)::numeric) > 3
  ) then
    raise exception using errcode = 'WS422', message = 'publish: trait weights must use declared traits and lie in [-3, 3]';
  end if;

  -- tags are { dimension: "value" } or { dimension: ["value", …] } (strings only, arrays non-empty)
  if exists (
    select 1
    from private.option_scoring s
    join public.question_options o on o.id = s.option_id
    join public.questions q on q.id = o.question_id
    cross join lateral jsonb_each(s.tags) e
    where q.questionnaire_id = v_id
      and not (
        jsonb_typeof(e.value) = 'string'
        or (jsonb_typeof(e.value) = 'array' and jsonb_array_length(e.value) > 0
            and not exists (select 1 from jsonb_array_elements(e.value) x where jsonb_typeof(x) <> 'string'))
      )
  ) then
    raise exception using errcode = 'WS422', message = 'publish: tag values must be strings or arrays of strings';
  end if;

  for v_a in select value from jsonb_array_elements(p_doc -> 'archetypes') loop
    insert into private.archetypes (questionnaire_id, key, name, emoji, blurb, centroid)
    values (v_id, v_a ->> 'key', v_a ->> 'name', v_a ->> 'emoji', v_a ->> 'blurb', v_a -> 'centroid');
  end loop;

  update public.questionnaires set status = 'archived' where slug = v_slug and status = 'published';
  update public.questionnaires set status = 'published', published_at = now() where id = v_id;
  return v_id;
end;
$$;

-- -----------------------------------------------------------------------------
-- private.compute_result(response) — unchanged maths. Additions:
--   · tag values may be arrays (each element counts as a pick for that dimension)
--   · `favourites`: the titles picked on search questions (catalog picks, then own entries)
-- Tag order is still "most frequent, then first seen"; positions now leave room for long
-- catalogs, without changing the order for existing (v1) content.
-- -----------------------------------------------------------------------------
create or replace function private.compute_result(p_response_id uuid)
returns jsonb
language plpgsql
stable
set search_path = ''
as $$
declare
  v_qn      uuid;
  v_traits  text[];
  v_scores  jsonb;
  v_tags    jsonb;
  v_arch    jsonb;
  v_favs    jsonb;
begin
  select r.questionnaire_id, qn.traits into v_qn, v_traits
  from public.responses r
  join public.questionnaires qn on qn.id = r.questionnaire_id
  where r.id = p_response_id;
  if not found then
    return null;
  end if;

  with raw as (
    select t.key as trait, (t.value)::numeric as w
    from public.answer_options ao
    join private.option_scoring s on s.option_id = ao.option_id
    cross join lateral jsonb_each(s.traits) t
    where ao.response_id = p_response_id
    union all
    select t.key,
           (t.value)::numeric * ((a.scale_value - (q.scale_min + q.scale_max) / 2.0) / ((q.scale_max - q.scale_min) / 2.0))
    from public.answers a
    join public.questions q on q.id = a.question_id
    join private.question_scoring qs on qs.question_id = q.id
    cross join lateral jsonb_each(qs.traits) t
    where a.response_id = p_response_id and a.scale_value is not null
  ),
  -- per question + trait, the k (= max_select) strongest positive and negative weights on offer
  weights as (
    select q.id, q.max_select, t.key as trait, (t.value)::numeric as w
    from public.questions q
    join public.question_options o on o.question_id = q.id
    join private.option_scoring s on s.option_id = o.id
    cross join lateral jsonb_each(s.traits) t
    where q.questionnaire_id = v_qn
  ),
  ranked as (
    select trait, max_select, w,
           row_number() over (partition by id, trait order by w desc) as rn_pos,
           row_number() over (partition by id, trait order by w asc) as rn_neg
    from weights
  ),
  -- the furthest a trait can go in each direction (positive and negative are normalised
  -- separately, so a trait with more "up" than "down" options still spans the full [-1, 1])
  maxes as (
    select trait, sum(pos) as m_pos, sum(neg) as m_neg
    from (
      select trait,
             case when rn_pos <= max_select and w > 0 then w else 0 end as pos,
             case when rn_neg <= max_select and w < 0 then -w else 0 end as neg
      from ranked
      union all
      select t.key, abs((t.value)::numeric), abs((t.value)::numeric)
      from public.questions q
      join private.question_scoring qs on qs.question_id = q.id
      cross join lateral jsonb_each(qs.traits) t
      where q.questionnaire_id = v_qn
    ) x
    group by trait
  ),
  sums as (
    select trait, sum(w) as s from raw group by trait
  )
  select coalesce(jsonb_object_agg(
           tr.t,
           -- coalesce BEFORE clamping: least/greatest ignore NULLs, so an untouched trait
           -- (no rows in sums) would otherwise come out as least(1, NULL) = 1
           round(greatest(-1::numeric, least(1::numeric, coalesce(
             case when coalesce(su.s, 0) >= 0 then coalesce(su.s, 0) / nullif(mx.m_pos, 0)
                  else su.s / nullif(mx.m_neg, 0) end, 0))), 3)
         ), '{}'::jsonb)
  into v_scores
  from unnest(v_traits) as tr(t)
  left join sums su on su.trait = tr.t
  left join maxes mx on mx.trait = tr.t;

  select coalesce(jsonb_object_agg(d.dim, d.vals), '{}'::jsonb)
  into v_tags
  from (
    select g.dim, jsonb_agg(g.val order by g.n desc, g.first_pos) as vals
    from (
      select t.key as dim, v.val, count(*) as n,
             min(((q.position::bigint * 10000) + o.position) * 100 + v.idx) as first_pos
      from public.answer_options ao
      join public.question_options o on o.id = ao.option_id
      join public.questions q on q.id = o.question_id
      join private.option_scoring s on s.option_id = ao.option_id
      cross join lateral jsonb_each(s.tags) t
      cross join lateral private.tag_values(t.value) with ordinality as v(val, idx)
      where ao.response_id = p_response_id
      group by t.key, v.val
    ) g
    group by g.dim
  ) d;

  select jsonb_build_object('key', a.key, 'name', a.name, 'emoji', a.emoji, 'blurb', a.blurb)
  into v_arch
  from private.archetypes a
  where a.questionnaire_id = v_qn
  order by (
    select sum(power(coalesce((v_scores ->> tr)::numeric, 0) - coalesce((a.centroid ->> tr)::numeric, 0), 2))
    from unnest(v_traits) as tr
  ), a.key
  limit 1;

  select jsonb_agg(f.title order by f.qpos, f.part, f.pos)
  into v_favs
  from (
    select o.label as title, q.position as qpos, 1 as part, o.position::bigint as pos
    from public.answer_options ao
    join public.question_options o on o.id = ao.option_id
    join public.questions q on q.id = o.question_id
    where ao.response_id = p_response_id and q.kind = 'search'
    union all
    select c.val, q.position, 2, c.idx
    from public.answers a
    join public.questions q on q.id = a.question_id
    cross join lateral unnest(a.custom_values) with ordinality as c(val, idx)
    where a.response_id = p_response_id and q.kind = 'search'
  ) f;

  return jsonb_build_object('traits', v_scores, 'tags', v_tags, 'archetype', v_arch)
    || case when v_favs is not null then jsonb_build_object('favourites', v_favs) else '{}'::jsonb end;
end;
$$;

-- -----------------------------------------------------------------------------
-- JSON builders
-- -----------------------------------------------------------------------------
create or replace function private.answers_json(p_response_id uuid)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select coalesce(jsonb_object_agg(q.key, jsonb_build_object(
    'options', coalesce(o.keys, '[]'::jsonb),
    'scale', a.scale_value,
    'text', a.text_value,
    'custom', to_jsonb(a.custom_values),
    -- an optional question passed over on purpose (saved empty so the flow can move on)
    'skipped', o.keys is null and a.scale_value is null and a.text_value is null and cardinality(a.custom_values) = 0,
    'updatedAt', a.updated_at
  )), '{}'::jsonb)
  from public.answers a
  join public.questions q on q.id = a.question_id
  left join lateral (
    select jsonb_agg(qo.key order by qo.position) as keys
    from public.answer_options ao
    join public.question_options qo on qo.id = ao.option_id
    where ao.response_id = a.response_id and ao.question_id = a.question_id
  ) o on true
  where a.response_id = p_response_id
$$;

create or replace function private.question_json(p_question_id uuid)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select jsonb_build_object(
    'key', q.key,
    'chapter', q.chapter,
    'kind', q.kind,
    'prompt', q.prompt,
    'lead', q.presentation -> 'lead',
    'leadAction', q.presentation -> 'leadAction',
    'required', q.required,
    'minSelect', q.min_select,
    'maxSelect', q.max_select,
    'allowCustom', q.allow_custom,
    'maxLength', q.max_length,
    'placeholder', q.presentation -> 'placeholder',
    'help', q.presentation -> 'help',
    'skipLabel', q.presentation -> 'skipLabel',
    'featured', coalesce(q.presentation -> 'featured', '[]'::jsonb),
    'scale', case when q.kind = 'scale' then jsonb_build_object(
      'min', q.scale_min,
      'max', q.scale_max,
      'step', q.scale_step,
      'initial', coalesce(q.presentation -> 'scale' -> 'initial', to_jsonb((q.scale_min + q.scale_max) / 2)),
      'left', q.presentation -> 'scale' -> 'left',
      'right', q.presentation -> 'scale' -> 'right',
      'reactions', coalesce(q.presentation -> 'scale' -> 'reactions', '[]'::jsonb)
    ) end,
    'reaction', q.presentation -> 'reaction',
    'options', coalesce((
      select jsonb_agg(jsonb_build_object(
        'key', o.key, 'label', o.label, 'emoji', o.emoji, 'reaction', o.reaction, 'action', o.action,
        'meta', case when o.meta = '{}'::jsonb then null else o.meta end,
        'exclusive', o.exclusive, 'group', o.select_group
      ) order by o.position)
      from public.question_options o
      where o.question_id = q.id
    ), '[]'::jsonb)
  )
  from public.questions q
  where q.id = p_question_id
$$;

-- The latest submitted response to an older version of the questionnaire (the person took the
-- quiz before it changed). Null once they submit the current version, or if they never did.
create or replace function private.previous_json(p_user uuid, p_slug text)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select jsonb_build_object('id', r.id, 'version', qn.version, 'submittedAt', r.submitted_at, 'result', r.result)
  from public.responses r
  join public.questionnaires qn on qn.id = r.questionnaire_id
  where r.user_id = p_user and qn.slug = p_slug and qn.status <> 'published' and r.status = 'submitted'
    and not exists (
      select 1 from public.responses c
      join public.questionnaires cq on cq.id = c.questionnaire_id
      where c.user_id = p_user and cq.slug = p_slug and cq.status = 'published' and c.status = 'submitted'
    )
  order by qn.version desc, r.submitted_at desc
  limit 1
$$;

-- The quiz result that counts for this person: their submitted response to the current version,
-- else their latest submitted response to an older one (null = they haven't taken the quiz).
create or replace function private.quiz_result(p_user uuid, p_slug text default 'vibe')
returns jsonb
language sql
stable
set search_path = ''
as $$
  select r.result
  from public.responses r
  join public.questionnaires qn on qn.id = r.questionnaire_id
  where r.user_id = p_user and qn.slug = p_slug and r.status = 'submitted'
  order by (qn.status = 'published') desc, qn.version desc
  limit 1
$$;

-- 'submitted' once any version was submitted, 'in_progress' if they started one, else null.
create or replace function private.quiz_status(p_user uuid, p_slug text default 'vibe')
returns text
language sql
stable
set search_path = ''
as $$
  select case
    when bool_or(r.status = 'submitted') then 'submitted'
    when count(*) > 0 then 'in_progress'
  end
  from public.responses r
  join public.questionnaires qn on qn.id = r.questionnaire_id
  where r.user_id = p_user and qn.slug = p_slug
$$;

-- -----------------------------------------------------------------------------
-- reads
-- -----------------------------------------------------------------------------
create or replace function api.get_state(p_user uuid, p_slug text default 'vibe')
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'profile', private.profile_json(p_user),
    'response', (
      select private.response_json(r.id)
      from public.responses r
      join public.questionnaires qn on qn.id = r.questionnaire_id
      where r.user_id = p_user and qn.slug = p_slug and qn.status = 'published'
    ),
    'previous', private.previous_json(p_user, p_slug)
  )
$$;

-- -----------------------------------------------------------------------------
-- writes: save_answer gains text answers, custom entries, skips and the option rules.
-- The old six-argument signature is dropped so PostgREST never has two candidates.
-- -----------------------------------------------------------------------------
drop function if exists api.save_answer(uuid, uuid, text, text[], integer, text);

create or replace function api.save_answer(
  p_user         uuid,
  p_response_id  uuid,
  p_question_key text,
  p_option_keys  text[] default null,
  p_scale_value  integer default null,
  p_next_key     text default null,
  p_text         text default null,
  p_custom       text[] default null,
  p_skip         boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  r         public.responses;
  q         public.questions;
  v_keys    text[] := coalesce(p_option_keys, '{}');
  v_n       integer := coalesce(cardinality(p_option_keys), 0);
  v_ncustom integer := coalesce(cardinality(p_custom), 0);
  v_custom  text[] := '{}';
  v_text    text;
  v_ids     uuid[];
  v_c       text;
  v_norm    text;
  v_match   text;
  v_total   integer;
  v_limit   integer;
begin
  r := private.lock_own_response(p_user, p_response_id, true);

  select * into q from public.questions where questionnaire_id = r.questionnaire_id and key = p_question_key;
  if not found then
    raise exception using errcode = 'WS404', message = 'question_not_found';
  end if;

  if coalesce(p_skip, false) then
    -- an explicit skip: allowed only on optional questions, and only on its own
    if q.required then
      raise exception using errcode = 'WS422', message = 'answer_required';
    end if;
    if v_n > 0 or p_scale_value is not null or p_text is not null or v_ncustom > 0 then
      raise exception using errcode = 'WS422', message = 'skip_conflict';
    end if;
  elsif q.kind = 'scale' then
    if p_scale_value is null or v_n > 0 or p_text is not null or v_ncustom > 0 then
      raise exception using errcode = 'WS422', message = 'scale_value_required';
    end if;
    if p_scale_value < q.scale_min or p_scale_value > q.scale_max or (p_scale_value - q.scale_min) % q.scale_step <> 0 then
      raise exception using errcode = 'WS422', message = 'scale_value_out_of_range';
    end if;
  elsif q.kind = 'text' then
    if v_n > 0 or p_scale_value is not null or v_ncustom > 0 then
      raise exception using errcode = 'WS422', message = 'text_required';
    end if;
    v_text := private.clean_text(p_text);
    if v_text is null then
      raise exception using errcode = 'WS422', message = 'text_required';
    end if;
    if char_length(v_text) > coalesce(q.max_length, 80) then
      raise exception using errcode = 'WS422', message = 'text_too_long';
    end if;
  else
    if p_scale_value is not null or p_text is not null then
      raise exception using errcode = 'WS422', message = 'options_required';
    end if;
    if (select count(distinct k) from unnest(v_keys) as k) <> v_n then
      raise exception using errcode = 'WS422', message = 'duplicate_options';
    end if;
    select array_agg(o.id) into v_ids
    from public.question_options o
    where o.question_id = q.id and o.key = any (v_keys);
    if coalesce(cardinality(v_ids), 0) <> v_n then
      raise exception using errcode = 'WS422', message = 'unknown_option';
    end if;

    -- own entries (search + allow_custom): tidy them, drop repeats, and turn anything that is
    -- already in the catalog (by name or alias) into that catalog pick so genres come along
    if v_ncustom > 0 then
      if q.kind <> 'search' or not q.allow_custom then
        raise exception using errcode = 'WS422', message = 'custom_not_allowed';
      end if;
      v_limit := coalesce(q.max_length, 80);
      foreach v_c in array p_custom loop
        v_c := private.clean_text(v_c);
        continue when v_c is null;
        if char_length(v_c) > v_limit then
          raise exception using errcode = 'WS422', message = 'custom_too_long';
        end if;
        v_norm := private.title_key(v_c);
        v_match := null;
        if v_norm <> '' then
          select o.key into v_match
          from public.question_options o
          where o.question_id = q.id
            and (private.title_key(o.label) = v_norm
                 or exists (select 1 from jsonb_array_elements_text(coalesce(o.meta -> 'aka', '[]'::jsonb)) k
                            where private.title_key(k) = v_norm))
          order by o.position
          limit 1;
        end if;
        if v_match is not null then
          if not v_match = any (v_keys) then
            v_keys := v_keys || v_match;
          end if;
        elsif not exists (
          select 1 from unnest(v_custom) x
          where private.title_key(x) = v_norm and (v_norm <> '' or lower(x) = lower(v_c))
        ) then
          v_custom := v_custom || v_c;
        end if;
      end loop;
      select array_agg(o.id) into v_ids
      from public.question_options o
      where o.question_id = q.id and o.key = any (v_keys);
    end if;

    v_total := cardinality(v_keys) + cardinality(v_custom);
    if v_total < greatest(q.min_select, 1) or v_total > q.max_select then
      raise exception using errcode = 'WS422', message = 'selection_count_invalid',
        detail = format('pick between %s and %s', greatest(q.min_select, 1), q.max_select);
    end if;

    -- "prefer not to say"-style options stand alone; one option per select group
    if v_total > 1 and exists (
      select 1 from public.question_options o where o.question_id = q.id and o.key = any (v_keys) and o.exclusive
    ) then
      raise exception using errcode = 'WS422', message = 'exclusive_option';
    end if;
    if exists (
      select 1 from public.question_options o
      where o.question_id = q.id and o.key = any (v_keys) and o.select_group is not null
      group by o.select_group having count(*) > 1
    ) then
      raise exception using errcode = 'WS422', message = 'option_group_conflict';
    end if;
  end if;

  if p_next_key is not null and not exists (
    select 1 from public.questions where questionnaire_id = r.questionnaire_id and key = p_next_key
  ) then
    raise exception using errcode = 'WS422', message = 'unknown_next_question';
  end if;

  insert into public.answers (response_id, question_id, scale_value, text_value, custom_values)
  values (r.id, q.id, p_scale_value, v_text, v_custom)
  on conflict (response_id, question_id) do update
    set scale_value = excluded.scale_value,
        text_value = excluded.text_value,
        custom_values = excluded.custom_values,
        revision = public.answers.revision + 1;

  delete from public.answer_options where response_id = r.id and question_id = q.id;
  if v_ids is not null then
    insert into public.answer_options (response_id, question_id, option_id)
    select r.id, q.id, unnest(v_ids);
  end if;

  update public.responses
  set write_count = write_count + 1,
      last_activity_at = now(),
      current_question_key = coalesce(p_next_key, current_question_key),
      -- editing a submitted response keeps the vibe profile current
      result = case when status = 'submitted' then private.compute_result(id) else result end
  where id = r.id
  returning * into r;

  return jsonb_build_object(
    'status', r.status,
    'currentQuestionKey', r.current_question_key,
    'progress', private.progress_json(r.id),
    'result', r.result,
    -- the answer as stored (own entries may have become catalog picks)
    'answer', private.answers_json(r.id) -> q.key
  );
end;
$$;

-- -----------------------------------------------------------------------------
-- hq: quiz status and answers across versions (copied from …_admin_api_people.sql and
-- …_admin_api_catalog.sql; only the quiz parts changed)
-- -----------------------------------------------------------------------------
create or replace function private.admin_person_json(p_user uuid, p_pii boolean)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select jsonb_build_object(
    'user_id', u.id,
    'email', case when p_pii then u.email else private.mask_email(u.email) end,
    'is_anonymous', u.is_anonymous,
    'created_at', u.created_at,
    'last_sign_in_at', u.last_sign_in_at,
    'display_name', p.display_name,
    'city_slug', p.city_slug,
    'city_other', p.city_other,
    'age_bracket', p.age_bracket,
    'gender', p.gender,
    'table_pref', p.table_pref,
    'languages', to_jsonb(coalesce(p.languages, '{}')),
    'whatsapp', case when p_pii then p.whatsapp_e164 else private.mask_phone(p.whatsapp_e164) end,
    'suspended_at', p.suspended_at,
    'suspended_reason', p.suspended_reason,
    'quiz_status', private.quiz_status(u.id),
    'archetype', private.quiz_result(u.id) -> 'archetype',
    'bookings', (select count(*) from public.bookings b where b.user_id = u.id and b.status = 'confirmed'),
    'staff_role', (select s.role from private.staff s where s.user_id = u.id)
  )
  from auth.users u
  left join public.profiles p on p.user_id = u.id
  where u.id = p_user
$$;

create or replace function api.admin_list_users(
  p_actor         uuid,
  p_q             text default null,
  p_city          text default null,
  p_quiz          text default null,     -- none | in_progress | submitted
  p_account       text default 'permanent',  -- permanent | anonymous | all
  p_status        text default null,     -- active | suspended
  p_has_bookings  boolean default null,
  p_limit         integer default 50,
  p_cursor        text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  c       record;
  v_pii   boolean;
  v_items jsonb;
  v_next  text;
  v_n     integer;
  v_q     text := nullif(trim(p_q), '');
  v_digits text := nullif(regexp_replace(coalesce(p_q, ''), '[^0-9]', '', 'g'), '');
begin
  perform private.assert_perm(p_actor, 'users.read');
  v_pii := private.has_perm(p_actor, 'users.pii');
  perform private.check_limit(p_limit);
  select * into c from private.parse_cursor(p_cursor);

  with page as (
    select u.id, u.created_at
    from auth.users u
    left join public.profiles p on p.user_id = u.id
    left join lateral (select private.quiz_status(u.id) as status) q on true
    where (p_account = 'all' or (p_account = 'anonymous') = u.is_anonymous)
      and (p_city is null
           or (p_city = 'other' and p.city_other is not null)
           or p.city_slug = p_city)
      and (p_quiz is null or (p_quiz = 'none' and q.status is null) or q.status = p_quiz)
      and (p_status is null or (p_status = 'suspended') = (p.suspended_at is not null))
      and (p_has_bookings is null or p_has_bookings = exists (
             select 1 from public.bookings b where b.user_id = u.id and b.status in ('confirmed', 'released', 'voided')))
      and (v_q is null
           or u.email ilike '%' || v_q || '%'
           or p.display_name ilike '%' || v_q || '%'
           or (v_digits is not null and length(v_digits) >= 4 and p.whatsapp_e164 like '%' || v_digits || '%')
           or u.id::text = v_q)
      and (p_cursor is null or (u.created_at, u.id) < (c.ts, c.id))
    order by u.created_at desc, u.id desc
    limit p_limit + 1
  ),
  numbered as (
    select page.*, row_number() over (order by page.created_at desc, page.id desc) as rn from page
  )
  select coalesce(jsonb_agg(private.admin_person_json(n.id, v_pii) order by n.rn) filter (where n.rn <= p_limit), '[]'::jsonb),
         max(case when n.rn = p_limit then n.created_at::text || '|' || n.id::text end),
         count(*)
  into v_items, v_next, v_n
  from numbered n;

  return jsonb_build_object('items', v_items, 'next_cursor', case when v_n > p_limit then v_next end);
end;
$$;

create or replace function api.admin_get_user(p_actor uuid, p_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_pii  boolean;
  r      public.responses;
begin
  perform private.assert_perm(p_actor, 'users.read');
  v_pii := private.has_perm(p_actor, 'users.pii');
  if not exists (select 1 from auth.users where id = p_id) then
    raise exception using errcode = 'WS404', message = 'user_not_found';
  end if;
  -- the response that counts: a submitted one (current version first), else the one in progress
  select r2.* into r from public.responses r2 join public.questionnaires qn on qn.id = r2.questionnaire_id
  where r2.user_id = p_id and qn.slug = 'vibe'
  order by r2.status = 'submitted' desc, qn.status = 'published' desc, qn.version desc, r2.started_at desc
  limit 1;

  return private.admin_person_json(p_id, v_pii) || jsonb_build_object(
    'profile', (select to_jsonb(p) - 'whatsapp_e164' || jsonb_build_object(
                  'whatsapp', case when v_pii then p.whatsapp_e164 else private.mask_phone(p.whatsapp_e164) end)
                from public.profiles p where p.user_id = p_id),
    'quiz', case when r.id is null then null else jsonb_build_object(
      'response_id', r.id, 'version', (select qn.version from public.questionnaires qn where qn.id = r.questionnaire_id),
      'current', (select qn.status = 'published' from public.questionnaires qn where qn.id = r.questionnaire_id),
      'status', r.status, 'started_at', r.started_at, 'submitted_at', r.submitted_at,
      'last_activity_at', r.last_activity_at, 'locked_at', r.locked_at, 'result', r.result,
      'answers', coalesce((
        select jsonb_agg(jsonb_build_object(
          'key', q.key, 'chapter', q.chapter, 'prompt', q.prompt, 'kind', q.kind, 'scale', a.scale_value,
          'text', a.text_value, 'custom', to_jsonb(a.custom_values),
          'skipped', a.scale_value is null and a.text_value is null and cardinality(a.custom_values) = 0
                     and not exists (select 1 from public.answer_options ao
                                     where ao.response_id = a.response_id and ao.question_id = a.question_id),
          'options', coalesce((select jsonb_agg(coalesce(o.emoji || ' ', '') || o.label order by o.position)
                               from public.answer_options ao join public.question_options o on o.id = ao.option_id
                               where ao.response_id = a.response_id and ao.question_id = a.question_id), '[]'::jsonb)
        ) order by q.position)
        from public.answers a join public.questions q on q.id = a.question_id
        where a.response_id = r.id
      ), '[]'::jsonb)) end,
    'bookings', coalesce((
      select jsonb_agg(private.admin_booking_json(b.id, v_pii) order by b.created_at desc)
      from public.bookings b where b.user_id = p_id
    ), '[]'::jsonb),
    'payments', coalesce((
      select jsonb_agg(private.admin_payment_json(p, v_pii) order by p.created_at desc)
      from public.payments p where p.user_id = p_id
    ), '[]'::jsonb),
    'interest', coalesce((
      select jsonb_agg(jsonb_build_object('event_id', e.id, 'title', e.title, 'starts_at', e.starts_at,
                                          'created_at', i.created_at, 'notified_at', i.notified_at) order by i.created_at desc)
      from public.event_interest i join public.events e on e.id = i.event_id where i.user_id = p_id
    ), '[]'::jsonb),
    'notes', coalesce((
      select jsonb_agg(jsonb_build_object('id', n.id, 'body', n.body, 'author_email', n.author_email, 'created_at', n.created_at)
                       order by n.created_at desc)
      from private.staff_notes n where n.user_id = p_id
    ), '[]'::jsonb),
    'activity', coalesce((
      select jsonb_agg(jsonb_build_object('at', a.at, 'action', a.action, 'summary', a.summary, 'actor_email', a.actor_email)
                       order by a.at desc)
      from (select * from private.audit_log al where al.entity_type = 'user' and al.entity_id = p_id::text
            order by al.at desc limit 30) a
    ), '[]'::jsonb)
  );
end;
$$;

-- Who's coming (confirmed seats), for the roster, pods and WhatsApp groups. Now with the quiz tags
-- (drinks / smokes / interests…) so table drafts can use them.
create or replace function api.admin_event_roster(p_actor uuid, p_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_pii boolean;
begin
  perform private.assert_perm(p_actor, 'events.read');
  v_pii := private.has_perm(p_actor, 'users.pii');
  if not exists (select 1 from public.events where id = p_id) then
    raise exception using errcode = 'WS404', message = 'event_not_found';
  end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'booking_id', b.id,
      'user_id', b.user_id,
      'status', b.status,
      'confirmed_at', b.confirmed_at,
      'source', b.source,
      'attendance', b.attendance,
      'comp', b.comp_reason is not null,
      'display_name', p.display_name,
      'email', case when v_pii then u.email else private.mask_email(u.email) end,
      'whatsapp', case when v_pii then p.whatsapp_e164 else private.mask_phone(p.whatsapp_e164) end,
      'age_bracket', p.age_bracket,
      'gender', p.gender,
      'table_pref', p.table_pref,
      'languages', to_jsonb(coalesce(p.languages, '{}')),
      'archetype', q.result -> 'archetype',
      'traits', q.result -> 'traits',
      'tags', q.result -> 'tags',
      'pod_id', pm.pod_id,
      'pod_label', pd.label
    ) order by b.confirmed_at, b.id)
    from public.bookings b
    left join public.profiles p on p.user_id = b.user_id
    left join auth.users u on u.id = b.user_id
    left join lateral (select private.quiz_result(b.user_id) as result) q on true
    left join public.pod_members pm on pm.booking_id = b.id
    left join public.pods pd on pd.id = pm.pod_id
    where b.event_id = p_id and b.status = 'confirmed'
  ), '[]'::jsonb);
end;
$$;

-- A person's data export carries every quiz they answered (each version), not just the one that counts.
create or replace function api.admin_export_user(p_actor uuid, p_user uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v jsonb;
begin
  perform private.assert_perm(p_actor, 'data.export');
  perform private.assert_perm(p_actor, 'users.pii');
  v := api.admin_get_user(p_actor, p_user) - 'activity' - 'notes' || jsonb_build_object(
    'exported_at', now(),
    'quiz_responses', coalesce((
      select jsonb_agg(jsonb_build_object(
        'response_id', r.id, 'questionnaire', qn.slug, 'version', qn.version, 'status', r.status,
        'started_at', r.started_at, 'submitted_at', r.submitted_at,
        'answers', private.answers_json(r.id), 'result', r.result) order by qn.version, r.started_at)
      from public.responses r join public.questionnaires qn on qn.id = r.questionnaire_id
      where r.user_id = p_user), '[]'::jsonb));
  perform private.audit(p_actor, 'user.export', 'user', p_user::text);
  return v;
end;
$$;

-- -----------------------------------------------------------------------------
-- privileges: only the service role (Edge Function) may call the API
-- -----------------------------------------------------------------------------
revoke all on all functions in schema api from public, anon, authenticated;
grant execute on all functions in schema api to service_role;
revoke all on all functions in schema private from public, anon, authenticated;
