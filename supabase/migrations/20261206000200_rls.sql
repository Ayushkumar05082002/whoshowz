-- =============================================================================
-- Row-level security + grants
--
-- Model: clients never write tables directly. All writes go through api.* functions
-- (security definer, executable only by service_role, called from the Edge Function after
-- it has verified the caller's JWT). RLS here is defense in depth: a signed-in user who
-- talks to PostgREST directly can read published content and *their own* rows, nothing else.
-- =============================================================================

alter table public.cities            enable row level security;
alter table public.questionnaires    enable row level security;
alter table public.questions         enable row level security;
alter table public.question_options  enable row level security;
alter table public.profiles          enable row level security;
alter table public.responses         enable row level security;
alter table public.answers           enable row level security;
alter table public.answer_options    enable row level security;
alter table private.option_scoring   enable row level security;
alter table private.question_scoring enable row level security;
alter table private.archetypes       enable row level security;

-- Supabase grants anon/authenticated ALL on new public tables by default; take it back.
revoke all on public.cities, public.questionnaires, public.questions, public.question_options,
              public.profiles, public.responses, public.answers, public.answer_options
  from anon, authenticated;
revoke all on all tables in schema private from public, anon, authenticated;
revoke all on all functions in schema private from public, anon, authenticated;

grant select on public.cities, public.questionnaires, public.questions, public.question_options
  to anon, authenticated;
grant select on public.profiles, public.responses, public.answers, public.answer_options
  to authenticated;

-- ---------------------------------------------------------------- content: published only
create policy cities_read
  on public.cities for select to anon, authenticated
  using (true);

create policy questionnaires_read_published
  on public.questionnaires for select to anon, authenticated
  using (status = 'published');

create policy questions_read_published
  on public.questions for select to anon, authenticated
  using (exists (
    select 1 from public.questionnaires qn
    where qn.id = questions.questionnaire_id and qn.status = 'published'
  ));

create policy question_options_read_published
  on public.question_options for select to anon, authenticated
  using (exists (
    select 1
    from public.questions q
    join public.questionnaires qn on qn.id = q.questionnaire_id
    where q.id = question_options.question_id and qn.status = 'published'
  ));

-- ---------------------------------------------------------------- user data: own rows (+ admins)
-- `(select auth.uid())` is evaluated once per statement (initPlan), not once per row.
-- Admins are users whose app_metadata.role = 'admin' (only settable with the secret key).
create policy profiles_read_own
  on public.profiles for select to authenticated
  using (
    user_id = (select auth.uid())
    or (select auth.jwt() -> 'app_metadata' ->> 'role') = 'admin'
  );

create policy responses_read_own
  on public.responses for select to authenticated
  using (
    user_id = (select auth.uid())
    or (select auth.jwt() -> 'app_metadata' ->> 'role') = 'admin'
  );

create policy answers_read_own
  on public.answers for select to authenticated
  using (
    exists (select 1 from public.responses r where r.id = answers.response_id and r.user_id = (select auth.uid()))
    or (select auth.jwt() -> 'app_metadata' ->> 'role') = 'admin'
  );

create policy answer_options_read_own
  on public.answer_options for select to authenticated
  using (
    exists (select 1 from public.responses r where r.id = answer_options.response_id and r.user_id = (select auth.uid()))
    or (select auth.jwt() -> 'app_metadata' ->> 'role') = 'admin'
  );

-- No INSERT / UPDATE / DELETE policies exist on purpose: with RLS enabled that denies every
-- client write, even if a grant is added by mistake later.
