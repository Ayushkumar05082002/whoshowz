-- =============================================================================
-- whoShowz · Froggy "save my seat" quiz — core schema
--
--   public.*   data the API serves (RLS on every table; clients may only SELECT their own rows)
--   private.*  scoring weights, archetypes, internal helpers (never exposed, no client grants)
--   api.*      the write/read functions the Edge Function calls with the service role
-- =============================================================================

create schema if not exists private;
revoke all on schema private from public;
comment on schema private is 'Internal: scoring weights + helpers. Not exposed through the Data API.';

create schema if not exists api;
revoke all on schema api from public;
grant usage on schema api to service_role;
comment on schema api is 'Froggy API functions. Executable only by service_role (called from the `api` Edge Function).';

-- New functions in api/private must never be callable by PUBLIC by default.
alter default privileges in schema api revoke execute on functions from public;
alter default privileges in schema private revoke execute on functions from public;

-- -----------------------------------------------------------------------------
-- helpers
-- -----------------------------------------------------------------------------
create or replace function private.touch_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

-- -----------------------------------------------------------------------------
-- reference data
-- -----------------------------------------------------------------------------
create table public.cities (
  slug        text primary key check (slug ~ '^[a-z0-9-]{2,40}$'),
  name        text not null check (char_length(name) between 1 and 60),
  status      text not null default 'waitlist' check (status in ('live', 'next', 'waitlist')),
  sort        smallint not null default 100,
  created_at  timestamptz not null default now()
);
comment on table public.cities is 'Cities whoShowz seats tables in (or has a waitlist for).';

-- -----------------------------------------------------------------------------
-- questionnaire content (versioned; responses pin a version)
-- -----------------------------------------------------------------------------
create table public.questionnaires (
  id                 uuid primary key default gen_random_uuid(),
  slug               text not null check (slug ~ '^[a-z0-9-]{2,40}$'),
  version            integer not null check (version > 0),
  status             text not null default 'draft' check (status in ('draft', 'published', 'archived')),
  title              text not null check (char_length(title) between 1 and 120),
  estimated_minutes  smallint not null default 4 check (estimated_minutes between 1 and 30),
  traits             text[] not null default '{}',
  chapters           jsonb not null default '[]'::jsonb check (jsonb_typeof(chapters) = 'array'),
  published_at       timestamptz,
  created_at         timestamptz not null default now(),
  unique (slug, version),
  check ((status = 'published') <= (published_at is not null))
);
-- At most one published version per questionnaire slug.
create unique index questionnaires_one_published_idx on public.questionnaires (slug) where status = 'published';

create table public.questions (
  id                uuid primary key default gen_random_uuid(),
  questionnaire_id  uuid not null references public.questionnaires (id) on delete cascade,
  key               text not null check (key ~ '^[a-z0-9_]{2,40}$'),
  position          smallint not null check (position > 0),
  chapter           text not null check (char_length(chapter) between 1 and 40),
  kind              text not null check (kind in ('single', 'multi', 'this_or_that', 'scale')),
  prompt            text not null check (char_length(prompt) between 1 and 240),
  min_select        smallint not null default 1,
  max_select        smallint not null default 1,
  scale_min         smallint,
  scale_max         smallint,
  scale_step        smallint,
  required          boolean not null default true,
  -- UI-only copy: lead line, lead action, scale labels/reactions, multi-select reaction
  presentation      jsonb not null default '{}'::jsonb check (jsonb_typeof(presentation) = 'object'),
  unique (questionnaire_id, key),
  unique (questionnaire_id, position),
  check (min_select >= 0 and max_select >= greatest(min_select, 1) and max_select <= 12),
  check ((kind = 'scale') = (scale_min is not null and scale_max is not null and scale_step is not null)),
  check (kind <> 'scale' or (scale_max > scale_min and scale_step > 0)),
  check (kind in ('multi', 'scale') or (min_select = 1 and max_select = 1))
);
create index questions_questionnaire_idx on public.questions (questionnaire_id, position);

create table public.question_options (
  id           uuid primary key default gen_random_uuid(),
  question_id  uuid not null references public.questions (id) on delete cascade,
  key          text not null check (key ~ '^[a-z0-9_]{2,40}$'),
  position     smallint not null check (position > 0),
  label        text not null check (char_length(label) between 1 and 120),
  emoji        text check (char_length(emoji) <= 16),
  reaction     text check (char_length(reaction) <= 200),
  action       text check (action ~ '^[a-z0-9_]{2,30}$'),
  unique (question_id, key),
  unique (question_id, position)
);
create index question_options_question_idx on public.question_options (question_id, position);

-- Scoring lives outside `public` so weights never reach a client.
create table private.option_scoring (
  option_id  uuid primary key references public.question_options (id) on delete cascade,
  traits     jsonb not null default '{}'::jsonb check (jsonb_typeof(traits) = 'object'),  -- {"energy": 2}
  tags       jsonb not null default '{}'::jsonb check (jsonb_typeof(tags) = 'object')     -- {"interests": "food"}
);

create table private.question_scoring (
  question_id  uuid primary key references public.questions (id) on delete cascade,
  traits       jsonb not null default '{}'::jsonb check (jsonb_typeof(traits) = 'object') -- scale: weight at scale_max
);

create table private.archetypes (
  questionnaire_id  uuid not null references public.questionnaires (id) on delete cascade,
  key               text not null check (key ~ '^[a-z0-9_]{2,40}$'),
  name              text not null,
  emoji             text not null,
  blurb             text not null,
  centroid          jsonb not null check (jsonb_typeof(centroid) = 'object'),
  primary key (questionnaire_id, key)
);

-- -----------------------------------------------------------------------------
-- user data
-- -----------------------------------------------------------------------------
create table public.profiles (
  user_id            uuid primary key references auth.users (id) on delete cascade,
  display_name       text check (char_length(display_name) between 1 and 40 and display_name = btrim(display_name)),
  city_slug          text references public.cities (slug) on update cascade on delete set null,
  city_other         text check (char_length(city_other) between 1 and 60 and city_other = btrim(city_other)),
  age_bracket        text check (age_bracket in ('18_20', '21_24', '25_29', '30_34', '35_plus')),
  gender             text check (gender in ('woman', 'man', 'non_binary', 'prefer_not')),
  table_pref         text check (table_pref in ('women_only', 'mixed', 'either')),
  languages          text[] not null default '{}'
                     check (cardinality(languages) <= 5
                            and languages <@ array['english', 'hindi', 'punjabi', 'marathi', 'gujarati', 'bengali',
                                                   'tamil', 'telugu', 'kannada', 'malayalam', 'urdu', 'other']::text[]),
  whatsapp_e164      text check (whatsapp_e164 ~ '^\+[1-9][0-9]{7,14}$'),
  rules_version      text,
  rules_accepted_at  timestamptz,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now(),
  check (city_slug is null or city_other is null),
  check ((rules_version is null) = (rules_accepted_at is null))
);
comment on table public.profiles is 'Matching basics + contact details. One row per auth user.';
create index profiles_city_idx on public.profiles (city_slug);

create trigger profiles_touch_updated_at
  before update on public.profiles
  for each row execute function private.touch_updated_at();

create table public.responses (
  id                    uuid primary key default gen_random_uuid(),
  user_id               uuid not null references auth.users (id) on delete cascade,
  questionnaire_id      uuid not null references public.questionnaires (id) on delete restrict,
  status                text not null default 'in_progress' check (status in ('in_progress', 'submitted')),
  current_question_key  text check (current_question_key ~ '^[a-z0-9_]{2,40}$'),
  write_count           integer not null default 0 check (write_count >= 0),
  result                jsonb,
  started_at            timestamptz not null default now(),
  last_activity_at      timestamptz not null default now(),
  submitted_at          timestamptz,
  locked_at             timestamptz,
  unique (user_id, questionnaire_id),
  check ((status = 'submitted') = (submitted_at is not null))
);
comment on column public.responses.locked_at is 'Set by the team once a table is being matched; answers become read-only.';
create index responses_questionnaire_status_idx on public.responses (questionnaire_id, status, started_at desc, id desc);
create index responses_activity_idx on public.responses (last_activity_at);

create table public.answers (
  response_id  uuid not null references public.responses (id) on delete cascade,
  question_id  uuid not null references public.questions (id) on delete restrict,
  scale_value  smallint,
  revision     integer not null default 1 check (revision > 0),
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  primary key (response_id, question_id)
);
create index answers_question_idx on public.answers (question_id);

create trigger answers_touch_updated_at
  before update on public.answers
  for each row execute function private.touch_updated_at();

create table public.answer_options (
  response_id  uuid not null,
  question_id  uuid not null,
  option_id    uuid not null references public.question_options (id) on delete restrict,
  primary key (response_id, question_id, option_id),
  foreign key (response_id, question_id) references public.answers (response_id, question_id) on delete cascade
);
create index answer_options_option_idx on public.answer_options (option_id);
