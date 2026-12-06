-- Tiny assertion helpers, created per test file inside a transaction that is always rolled back.
-- They live in pg_temp so they never touch a real schema (safe to run against the dev project).
-- Functions are SECURITY INVOKER so assertions run as whatever role the test switched to.

create temp table _t (
  n            integer not null,
  ok           boolean not null,
  description  text not null,
  detail       text
);
grant all on _t to public;

create function pg_temp._record(p_ok boolean, p_desc text, p_detail text default null) returns void
language sql as $$
  insert into _t (n, ok, description, detail)
  values ((select coalesce(max(n), 0) + 1 from _t), coalesce(p_ok, false), p_desc, p_detail)
$$;

create function pg_temp.ok(p_ok boolean, p_desc text) returns void
language sql as $$ select pg_temp._record(p_ok, p_desc, case when p_ok is not true then 'expected true' end) $$;

create function pg_temp.is(p_got anyelement, p_want anyelement, p_desc text) returns void
language sql as $$
  select pg_temp._record(p_got is not distinct from p_want, p_desc,
    case when p_got is distinct from p_want then format('got %s, want %s', p_got, p_want) end)
$$;

-- Runs p_sql and expects it to fail with SQLSTATE p_code (e.g. '42501', 'WS422').
create function pg_temp.throws(p_sql text, p_code text, p_desc text) returns void
language plpgsql as $$
begin
  execute p_sql;
  perform pg_temp._record(false, p_desc, format('expected %s, but no error was raised', p_code));
exception when others then
  perform pg_temp._record(sqlstate = p_code, p_desc,
    case when sqlstate <> p_code then format('expected %s, got %s: %s', p_code, sqlstate, sqlerrm) end);
end;
$$;

-- Runs p_sql and returns "SQLSTATE message / detail" (null when it succeeds).
create function pg_temp.error_of(p_sql text) returns text
language plpgsql as $$
declare
  v_detail text;
begin
  execute p_sql;
  return null;
exception when others then
  get stacked diagnostics v_detail = pg_exception_detail;
  return sqlstate || ' ' || sqlerrm || coalesce(' / ' || nullif(v_detail, ''), '');
end;
$$;

-- Runs p_sql and expects it to succeed.
create function pg_temp.lives(p_sql text, p_desc text) returns void
language plpgsql as $$
begin
  execute p_sql;
  perform pg_temp._record(true, p_desc);
exception when others then
  perform pg_temp._record(false, p_desc, format('%s: %s', sqlstate, sqlerrm));
end;
$$;

-- Creates an auth user for the test (rolled back with everything else).
create function pg_temp.new_user(p_email text default null, p_anonymous boolean default true, p_app_meta jsonb default '{}') returns uuid
language sql as $$
  insert into auth.users (id, email, is_anonymous, raw_app_meta_data)
  values (gen_random_uuid(), p_email, p_anonymous, p_app_meta)
  returning id
$$;

-- Makes a user ready to submit: verified email + complete profile (what Froggy collects).
create function pg_temp.make_ready(p_user uuid) returns void
language plpgsql as $$
begin
  update auth.users
  set is_anonymous = false,
      email = coalesce(email, 'u-' || left(p_user::text, 8) || '@example.com')
  where id = p_user;
  perform api.upsert_profile(p_user, jsonb_build_object(
    'displayName', 'Test',
    'citySlug', 'new-delhi-ncr',
    'ageBracket', '21_24',
    'gender', 'prefer_not',
    'languages', jsonb_build_array('english'),
    'whatsapp', '+919876543210',
    'acceptRules', true));
end;
$$;

-- Answers every question of the published questionnaire with the given option keys
-- (question_key → option key, or array for multi, or number for scale). Missing keys get the first option.
create function pg_temp.answer_all(p_user uuid, p_response uuid, p_picks jsonb default '{}') returns void
language plpgsql as $$
declare
  q record;
  v_pick jsonb;
begin
  for q in
    select qs.key, qs.kind, qs.scale_min, qs.scale_max,
           (select o.key from public.question_options o where o.question_id = qs.id order by o.position limit 1) as first_option
    from public.questions qs
    join public.responses r on r.questionnaire_id = qs.questionnaire_id
    where r.id = p_response
    order by qs.position
  loop
    v_pick := p_picks -> q.key;
    if q.kind = 'scale' then
      perform api.save_answer(p_user, p_response, q.key, null, coalesce((v_pick)::integer, q.scale_max), null);
    elsif jsonb_typeof(v_pick) = 'array' then
      perform api.save_answer(p_user, p_response, q.key, array(select jsonb_array_elements_text(v_pick)), null, null);
    else
      perform api.save_answer(p_user, p_response, q.key, array[coalesce(v_pick ->> 0, p_picks ->> q.key, q.first_option)], null, null);
    end if;
  end loop;
end;
$$;
