-- =============================================================================
-- Content publishing + scoring (private; only reachable through api.* functions)
-- =============================================================================

-- -----------------------------------------------------------------------------
-- private.publish_questionnaire(doc) — inserts a new questionnaire version from a JSON document
-- (supabase/content/*.json) and makes it the published one for its slug. Validates the parts
-- CHECK constraints can't see (cross-row rules, trait names, weight ranges).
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

    if not exists (select 1 from jsonb_array_elements(p_doc -> 'chapters') c where c ->> 'key' = v_q ->> 'chapter') then
      raise exception using errcode = 'WS422', message = format('publish: question %s has unknown chapter %s', v_q ->> 'key', v_q ->> 'chapter');
    end if;

    v_max := case when v_kind = 'multi' then coalesce((v_q ->> 'maxSelect')::integer, 1) else 1 end;

    insert into public.questions (questionnaire_id, key, position, chapter, kind, prompt, min_select, max_select,
                                  scale_min, scale_max, scale_step, presentation)
    values (
      v_id, v_q ->> 'key', v_pos, v_q ->> 'chapter', v_kind, v_q ->> 'prompt',
      case when v_kind = 'multi' then coalesce((v_q ->> 'minSelect')::smallint, 1) else 1 end,
      v_max,
      (v_q -> 'scale' ->> 'min')::smallint, (v_q -> 'scale' ->> 'max')::smallint, (v_q -> 'scale' ->> 'step')::smallint,
      jsonb_strip_nulls(jsonb_build_object(
        'lead', v_q -> 'lead',
        'leadAction', v_q -> 'leadAction',
        'reaction', v_q -> 'reaction',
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
    else
      if (v_kind = 'this_or_that' and v_nopts <> 2)
         or (v_kind = 'single' and v_nopts < 2)
         or (v_kind = 'multi' and v_nopts < greatest(v_max, 2)) then
        raise exception using errcode = 'WS422', message = format('publish: question %s has the wrong number of options', v_q ->> 'key');
      end if;
      v_opos := 0;
      for v_o in select value from jsonb_array_elements(v_q -> 'options') loop
        v_opos := v_opos + 1;
        insert into public.question_options (question_id, key, position, label, emoji, reaction, action)
        values (v_qid, v_o ->> 'key', v_opos, v_o ->> 'label', v_o ->> 'emoji', v_o ->> 'reaction', v_o ->> 'action')
        returning id into v_oid;
        insert into private.option_scoring (option_id, traits, tags)
        values (v_oid, coalesce(v_o -> 'traits', '{}'::jsonb), coalesce(v_o -> 'tags', '{}'::jsonb));
      end loop;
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

  -- tags are { dimension: "value" } with string values
  if exists (
    select 1
    from private.option_scoring s
    join public.question_options o on o.id = s.option_id
    join public.questions q on q.id = o.question_id
    cross join lateral jsonb_each(s.tags) e
    where q.questionnaire_id = v_id and jsonb_typeof(e.value) <> 'string'
  ) then
    raise exception using errcode = 'WS422', message = 'publish: tag values must be strings';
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
-- private.compute_result(response) — the "vibe profile" used for matching
--
--   traits     each trait summed over the chosen options (scale answers scale linearly around
--              the midpoint), normalised by the furthest that trait could reach in the same
--              direction → [-1, 1]
--   tags       categorical picks (humour, interests, intent, …), most frequent first
--   archetype  nearest archetype centroid (Euclidean) — the fun label shown at the end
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
      select t.key as dim, t.value as val, count(*) as n, min(q.position * 100 + o.position) as first_pos
      from public.answer_options ao
      join public.question_options o on o.id = ao.option_id
      join public.questions q on q.id = o.question_id
      join private.option_scoring s on s.option_id = ao.option_id
      cross join lateral jsonb_each_text(s.tags) t
      where ao.response_id = p_response_id
      group by t.key, t.value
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

  return jsonb_build_object('traits', v_scores, 'tags', v_tags, 'archetype', v_arch);
end;
$$;

revoke all on function private.publish_questionnaire(jsonb) from public, anon, authenticated;
revoke all on function private.compute_result(uuid) from public, anon, authenticated;
