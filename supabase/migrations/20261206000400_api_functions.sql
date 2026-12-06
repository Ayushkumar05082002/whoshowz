-- =============================================================================
-- api.* — the Froggy API surface (called by the `api` Edge Function with the service role)
--
-- Every function:
--   · is SECURITY DEFINER with an empty search_path (fully-qualified names only)
--   · takes the caller's user id from the Edge Function, which got it from a verified JWT
--   · checks ownership itself and locks the response row (FOR UPDATE) before writing
--   · raises stable custom SQLSTATEs the API maps to HTTP statuses:
--       WS404 not found · WS422 invalid · WS409 locked · WS412 incomplete · WS429 write cap
-- =============================================================================

-- -----------------------------------------------------------------------------
-- JSON builders (private)
-- -----------------------------------------------------------------------------
create or replace function private.profile_json(p_user uuid)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select jsonb_build_object(
    'displayName', p.display_name,
    'citySlug', p.city_slug,
    'cityOther', p.city_other,
    'ageBracket', p.age_bracket,
    'gender', p.gender,
    'tablePref', p.table_pref,
    'languages', to_jsonb(p.languages),
    'whatsapp', p.whatsapp_e164,
    'rulesVersion', p.rules_version,
    'rulesAcceptedAt', p.rules_accepted_at
  )
  from public.profiles p
  where p.user_id = p_user
$$;

create or replace function private.answers_json(p_response_id uuid)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select coalesce(jsonb_object_agg(q.key, jsonb_build_object(
    'options', coalesce((
      select jsonb_agg(o.key order by o.position)
      from public.answer_options ao
      join public.question_options o on o.id = ao.option_id
      where ao.response_id = a.response_id and ao.question_id = a.question_id
    ), '[]'::jsonb),
    'scale', a.scale_value,
    'updatedAt', a.updated_at
  )), '{}'::jsonb)
  from public.answers a
  join public.questions q on q.id = a.question_id
  where a.response_id = p_response_id
$$;

create or replace function private.progress_json(p_response_id uuid)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select jsonb_build_object(
    'answered', (
      select count(*) from public.answers a
      join public.questions q on q.id = a.question_id
      where a.response_id = r.id and q.required
    ),
    'total', (
      select count(*) from public.questions q
      where q.questionnaire_id = r.questionnaire_id and q.required
    )
  )
  from public.responses r
  where r.id = p_response_id
$$;

create or replace function private.response_json(p_response_id uuid)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select jsonb_build_object(
    'id', r.id,
    'version', qn.version,
    'status', r.status,
    'currentQuestionKey', r.current_question_key,
    'startedAt', r.started_at,
    'submittedAt', r.submitted_at,
    'lockedAt', r.locked_at,
    'answers', private.answers_json(r.id),
    'progress', private.progress_json(r.id),
    'result', r.result
  )
  from public.responses r
  join public.questionnaires qn on qn.id = r.questionnaire_id
  where r.id = p_response_id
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
    'minSelect', q.min_select,
    'maxSelect', q.max_select,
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
        'key', o.key, 'label', o.label, 'emoji', o.emoji, 'reaction', o.reaction, 'action', o.action
      ) order by o.position)
      from public.question_options o
      where o.question_id = q.id
    ), '[]'::jsonb)
  )
  from public.questions q
  where q.id = p_question_id
$$;

-- Locks and returns the caller's response, or raises.
create or replace function private.lock_own_response(p_user uuid, p_response_id uuid, p_for_write boolean)
returns public.responses
language plpgsql
set search_path = ''
as $$
declare
  r public.responses;
begin
  select * into r
  from public.responses
  where id = p_response_id and user_id = p_user
  for update;
  if not found then
    raise exception using errcode = 'WS404', message = 'response_not_found';
  end if;
  if p_for_write and r.locked_at is not null then
    raise exception using errcode = 'WS409', message = 'response_locked';
  end if;
  if p_for_write and r.write_count >= 2000 then
    raise exception using errcode = 'WS429', message = 'write_limit_reached';
  end if;
  return r;
end;
$$;

-- -----------------------------------------------------------------------------
-- reads
-- -----------------------------------------------------------------------------
create or replace function api.get_active_questionnaire(p_slug text default 'vibe')
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_qn public.questionnaires;
begin
  select * into v_qn from public.questionnaires where slug = p_slug and status = 'published';
  if not found then
    raise exception using errcode = 'WS404', message = 'questionnaire_not_found';
  end if;

  return jsonb_build_object(
    'slug', v_qn.slug,
    'version', v_qn.version,
    'title', v_qn.title,
    'estimatedMinutes', v_qn.estimated_minutes,
    'chapters', v_qn.chapters,
    'questions', coalesce((
      select jsonb_agg(private.question_json(q.id) order by q.position)
      from public.questions q
      where q.questionnaire_id = v_qn.id
    ), '[]'::jsonb),
    'cities', coalesce((
      select jsonb_agg(jsonb_build_object('slug', c.slug, 'name', c.name, 'status', c.status) order by c.sort, c.name)
      from public.cities c
    ), '[]'::jsonb)
  );
end;
$$;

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
    )
  )
$$;

-- -----------------------------------------------------------------------------
-- writes
-- -----------------------------------------------------------------------------
create or replace function api.start_response(p_user uuid, p_slug text default 'vibe')
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_qn uuid;
begin
  select id into v_qn from public.questionnaires where slug = p_slug and status = 'published';
  if not found then
    raise exception using errcode = 'WS404', message = 'questionnaire_not_found';
  end if;

  insert into public.responses (user_id, questionnaire_id)
  values (p_user, v_qn)
  on conflict (user_id, questionnaire_id) do update set last_activity_at = now();

  return api.get_state(p_user, p_slug);
end;
$$;

create or replace function api.save_answer(
  p_user         uuid,
  p_response_id  uuid,
  p_question_key text,
  p_option_keys  text[] default null,
  p_scale_value  integer default null,
  p_next_key     text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  r       public.responses;
  q       public.questions;
  v_ids   uuid[];
  v_n     integer := coalesce(cardinality(p_option_keys), 0);
begin
  r := private.lock_own_response(p_user, p_response_id, true);

  select * into q from public.questions where questionnaire_id = r.questionnaire_id and key = p_question_key;
  if not found then
    raise exception using errcode = 'WS404', message = 'question_not_found';
  end if;

  if q.kind = 'scale' then
    if p_scale_value is null or v_n > 0 then
      raise exception using errcode = 'WS422', message = 'scale_value_required';
    end if;
    if p_scale_value < q.scale_min or p_scale_value > q.scale_max or (p_scale_value - q.scale_min) % q.scale_step <> 0 then
      raise exception using errcode = 'WS422', message = 'scale_value_out_of_range';
    end if;
  else
    if p_scale_value is not null then
      raise exception using errcode = 'WS422', message = 'options_required';
    end if;
    if v_n < greatest(q.min_select, 1) or v_n > q.max_select then
      raise exception using errcode = 'WS422', message = 'selection_count_invalid',
        detail = format('pick between %s and %s', greatest(q.min_select, 1), q.max_select);
    end if;
    if (select count(distinct k) from unnest(p_option_keys) as k) <> v_n then
      raise exception using errcode = 'WS422', message = 'duplicate_options';
    end if;
    select array_agg(o.id) into v_ids
    from public.question_options o
    where o.question_id = q.id and o.key = any (p_option_keys);
    if coalesce(cardinality(v_ids), 0) <> v_n then
      raise exception using errcode = 'WS422', message = 'unknown_option';
    end if;
  end if;

  if p_next_key is not null and not exists (
    select 1 from public.questions where questionnaire_id = r.questionnaire_id and key = p_next_key
  ) then
    raise exception using errcode = 'WS422', message = 'unknown_next_question';
  end if;

  insert into public.answers (response_id, question_id, scale_value)
  values (r.id, q.id, p_scale_value)
  on conflict (response_id, question_id) do update
    set scale_value = excluded.scale_value,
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
    'result', r.result
  );
end;
$$;

create or replace function api.set_progress(p_user uuid, p_response_id uuid, p_question_key text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  r public.responses;
begin
  r := private.lock_own_response(p_user, p_response_id, false);
  if not exists (select 1 from public.questions where questionnaire_id = r.questionnaire_id and key = p_question_key) then
    raise exception using errcode = 'WS404', message = 'question_not_found';
  end if;
  update public.responses
  set current_question_key = p_question_key, last_activity_at = now()
  where id = r.id;
  return jsonb_build_object('currentQuestionKey', p_question_key, 'progress', private.progress_json(r.id));
end;
$$;

create or replace function api.submit_response(p_user uuid, p_response_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  r          public.responses;
  v_missing  text[];
begin
  r := private.lock_own_response(p_user, p_response_id, true);

  select array_agg(q.key order by q.position) into v_missing
  from public.questions q
  where q.questionnaire_id = r.questionnaire_id
    and q.required
    and not exists (select 1 from public.answers a where a.response_id = r.id and a.question_id = q.id);

  if v_missing is not null then
    raise exception using errcode = 'WS412', message = 'response_incomplete',
      detail = array_to_string(v_missing, ',');
  end if;

  -- A seat needs a verified email and the matching basics + contact details.
  select array_remove(array[
           case when u.is_anonymous or u.email is null then 'account.email' end,
           case when p.display_name is null then 'profile.displayName' end,
           case when p.city_slug is null and p.city_other is null then 'profile.city' end,
           case when p.age_bracket is null then 'profile.ageBracket' end,
           case when p.gender is null then 'profile.gender' end,
           case when coalesce(cardinality(p.languages), 0) = 0 then 'profile.languages' end,
           case when p.whatsapp_e164 is null then 'profile.whatsapp' end,
           case when p.rules_version is distinct from 'v1' then 'profile.rules' end
         ], null)
  into v_missing
  from auth.users u
  left join public.profiles p on p.user_id = u.id
  where u.id = p_user;

  if cardinality(v_missing) > 0 then
    raise exception using errcode = 'WS412', message = 'profile_incomplete',
      detail = array_to_string(v_missing, ',');
  end if;

  update public.responses
  set status = 'submitted',
      submitted_at = coalesce(submitted_at, now()),
      current_question_key = null,
      last_activity_at = now(),
      result = private.compute_result(id)
  where id = r.id;

  return private.response_json(r.id);
end;
$$;

create or replace function api.upsert_profile(p_user uuid, p_patch jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_bad text;
begin
  if jsonb_typeof(p_patch) is distinct from 'object' then
    raise exception using errcode = 'WS422', message = 'patch_must_be_object';
  end if;
  select k into v_bad
  from jsonb_object_keys(p_patch) as k
  where k not in ('displayName', 'citySlug', 'cityOther', 'ageBracket', 'gender', 'tablePref',
                  'languages', 'whatsapp', 'acceptRules')
  limit 1;
  if v_bad is not null then
    raise exception using errcode = 'WS422', message = 'unknown_field', detail = v_bad;
  end if;
  if p_patch ? 'languages' and jsonb_typeof(p_patch -> 'languages') <> 'array' then
    raise exception using errcode = 'WS422', message = 'languages_must_be_array';
  end if;
  if p_patch ? 'citySlug' and (p_patch ->> 'citySlug') is not null
     and not exists (select 1 from public.cities where slug = p_patch ->> 'citySlug') then
    raise exception using errcode = 'WS422', message = 'unknown_city';
  end if;

  insert into public.profiles (user_id) values (p_user) on conflict (user_id) do nothing;

  update public.profiles p
  set display_name = case when p_patch ? 'displayName' then nullif(btrim(p_patch ->> 'displayName'), '') else p.display_name end,
      city_slug    = case
                       when p_patch ? 'citySlug' then p_patch ->> 'citySlug'
                       when nullif(btrim(p_patch ->> 'cityOther'), '') is not null then null
                       else p.city_slug end,
      city_other   = case
                       when p_patch ? 'cityOther' then nullif(btrim(p_patch ->> 'cityOther'), '')
                       when (p_patch ->> 'citySlug') is not null then null
                       else p.city_other end,
      age_bracket  = case when p_patch ? 'ageBracket' then p_patch ->> 'ageBracket' else p.age_bracket end,
      gender       = case when p_patch ? 'gender' then p_patch ->> 'gender' else p.gender end,
      table_pref   = case
                       when coalesce(p_patch ->> 'gender', p.gender) = 'man' then null
                       when p_patch ? 'tablePref' then p_patch ->> 'tablePref'
                       else p.table_pref end,
      languages    = case when p_patch ? 'languages'
                       then (select coalesce(array_agg(distinct x), '{}') from jsonb_array_elements_text(p_patch -> 'languages') as x)
                       else p.languages end,
      whatsapp_e164 = case when p_patch ? 'whatsapp' then p_patch ->> 'whatsapp' else p.whatsapp_e164 end,
      rules_version     = case when (p_patch ->> 'acceptRules')::boolean is true then 'v1' else p.rules_version end,
      rules_accepted_at = case when (p_patch ->> 'acceptRules')::boolean is true then now() else p.rules_accepted_at end
  where p.user_id = p_user;

  return private.profile_json(p_user);
end;
$$;

-- -----------------------------------------------------------------------------
-- admin export (keyset pagination; the Edge Function checks the admin role)
-- cursor = "<started_at>|<id>" of the last row of the previous page
-- -----------------------------------------------------------------------------
create or replace function api.admin_list_responses(
  p_slug    text default 'vibe',
  p_limit   integer default 50,
  p_cursor  text default null,
  p_city    text default null,
  p_status  text default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_ts     timestamptz;
  v_id     uuid;
  v_items  jsonb;
  v_next   text;
  v_rows   integer;
begin
  if p_limit < 1 or p_limit > 200 then
    raise exception using errcode = 'WS422', message = 'limit_out_of_range';
  end if;
  if p_cursor is not null then
    begin
      v_ts := split_part(p_cursor, '|', 1)::timestamptz;
      v_id := split_part(p_cursor, '|', 2)::uuid;
    exception when others then
      raise exception using errcode = 'WS422', message = 'invalid_cursor';
    end;
  end if;

  with page as (
    select r.*, qn.version
    from public.responses r
    join public.questionnaires qn on qn.id = r.questionnaire_id
    left join public.profiles p on p.user_id = r.user_id
    where qn.slug = p_slug
      and (p_status is null or r.status = p_status)
      and (p_city is null or p.city_slug = p_city)
      and (p_cursor is null or (r.started_at, r.id) < (v_ts, v_id))
    order by r.started_at desc, r.id desc
    limit p_limit + 1
  ),
  numbered as (
    select page.*, row_number() over (order by page.started_at desc, page.id desc) as rn from page
  )
  select
    coalesce(jsonb_agg(jsonb_build_object(
      'responseId', n.id,
      'userId', n.user_id,
      'email', (select u.email from auth.users u where u.id = n.user_id),
      'status', n.status,
      'version', n.version,
      'startedAt', n.started_at,
      'submittedAt', n.submitted_at,
      'lastActivityAt', n.last_activity_at,
      'profile', private.profile_json(n.user_id),
      'answers', private.answers_json(n.id),
      'result', n.result
    ) order by n.rn) filter (where n.rn <= p_limit), '[]'::jsonb),
    max(case when n.rn = p_limit then n.started_at::text || '|' || n.id::text end),
    count(*)
  into v_items, v_next, v_rows
  from numbered n;

  -- a (limit + 1)-th row means there is another page
  return jsonb_build_object('items', v_items, 'nextCursor', case when v_rows > p_limit then v_next end);
end;
$$;

-- -----------------------------------------------------------------------------
-- privileges: only the service role (Edge Function) may call the API
-- -----------------------------------------------------------------------------
revoke all on all functions in schema api from public, anon, authenticated;
grant execute on all functions in schema api to service_role;
revoke all on all functions in schema private from public, anon, authenticated;
