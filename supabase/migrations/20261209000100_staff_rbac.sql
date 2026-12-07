-- =============================================================================
-- Admin (whoshowz hq): staff, roles, permissions, audit log, settings
--
--   private.staff             who may use /admin/, with one fixed role each
--   private.role_permissions  what each role may do (mirrors _shared/admin-perms.ts; parity-tested)
--   private.audit_log         append-only record of every admin change, export and PII view
--   private.staff_notes       internal notes on a person, booking or event
--   private.settings          the small typed registry in _shared/settings.ts
--
-- Every api.admin_* function takes the caller as p_actor and starts with private.assert_perm, so
-- the permission check and the audit row live next to the data, in one transaction. The Edge
-- Function adds the session checks (verified JWT, not anonymous, MFA aal2).
--
-- New SQLSTATEs (mapped in _shared/errors.ts):
--   WS403 forbidden · WSA09 stale (someone else saved first) · WSA10 in_use
--   WSB07 booking_paused (→ 503 payments_unavailable) · WSB08 account_suspended
-- =============================================================================

-- -----------------------------------------------------------------------------
-- staff + roles
-- -----------------------------------------------------------------------------
create table private.staff (
  user_id       uuid primary key references auth.users (id) on delete cascade,
  role          text not null check (role in ('owner', 'admin', 'ops', 'finance', 'support', 'viewer')),
  status        text not null default 'active' check (status in ('active', 'suspended')),
  created_by    uuid,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  last_seen_at  timestamptz
);
comment on table private.staff is 'People who can use whoshowz hq (/admin/). Bootstrap the first owner with private.grant_staff(email, ''owner'').';

create table private.role_permissions (
  role  text not null check (role in ('owner', 'admin', 'ops', 'finance', 'support', 'viewer')),
  perm  text not null check (perm ~ '^[a-z_]+\.[a-z_]+$'),
  primary key (role, perm)
);

-- Keep in step with supabase/functions/_shared/admin-perms.ts (tests/unit/admin-parity.test.ts).
insert into private.role_permissions (role, perm)
select r.role, p.perm
from (values
  ('dashboard.read'), ('analytics.read'),
  ('events.read'), ('events.write'), ('events.publish'), ('events.delete'),
  ('venues.write'), ('content.write'),
  ('users.read'), ('users.pii'), ('users.write'), ('users.suspend'), ('users.delete'),
  ('bookings.read'), ('bookings.write'), ('payments.read'), ('refunds.write'), ('pods.write'),
  ('notifications.read'), ('notifications.send'), ('templates.write'),
  ('settings.write'), ('staff.manage'), ('audit.read'), ('data.export')
) as p (perm)
cross join (values ('owner'), ('admin')) as r (role);

insert into private.role_permissions (role, perm) values
  -- ops: runs events end to end, no money movements
  ('ops', 'dashboard.read'), ('ops', 'analytics.read'),
  ('ops', 'events.read'), ('ops', 'events.write'), ('ops', 'events.publish'), ('ops', 'events.delete'),
  ('ops', 'venues.write'), ('ops', 'content.write'),
  ('ops', 'users.read'), ('ops', 'users.pii'), ('ops', 'users.write'),
  ('ops', 'bookings.read'), ('ops', 'bookings.write'), ('ops', 'payments.read'), ('ops', 'pods.write'),
  ('ops', 'notifications.read'), ('ops', 'notifications.send'), ('ops', 'templates.write'),
  ('ops', 'data.export'),
  -- finance: money in and out
  ('finance', 'dashboard.read'), ('finance', 'analytics.read'), ('finance', 'events.read'),
  ('finance', 'users.read'), ('finance', 'users.pii'),
  ('finance', 'bookings.read'), ('finance', 'payments.read'), ('finance', 'refunds.write'),
  ('finance', 'notifications.read'), ('finance', 'audit.read'), ('finance', 'data.export'),
  -- support: helps people, can't move money or touch the catalogue
  ('support', 'dashboard.read'), ('support', 'events.read'),
  ('support', 'users.read'), ('support', 'users.pii'), ('support', 'users.write'),
  ('support', 'bookings.read'), ('support', 'bookings.write'), ('support', 'payments.read'),
  ('support', 'notifications.read'),
  -- viewer: read only, contact details masked
  ('viewer', 'dashboard.read'), ('viewer', 'analytics.read'), ('viewer', 'events.read'),
  ('viewer', 'users.read'), ('viewer', 'bookings.read'), ('viewer', 'payments.read'),
  ('viewer', 'notifications.read');

-- The last active owner can't be removed, demoted or suspended (that also blocks deleting their
-- account, which cascades here).
create or replace function private.staff_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if old.role = 'owner' and old.status = 'active'
     and (tg_op = 'DELETE' or new.role <> 'owner' or new.status <> 'active')
     and not exists (
       select 1 from private.staff s
       where s.role = 'owner' and s.status = 'active' and s.user_id <> old.user_id
     ) then
    raise exception using errcode = 'WS422', message = 'last_owner',
      hint = 'make someone else an owner first';
  end if;
  if tg_op = 'UPDATE' then
    new.updated_at := now();
    return new;
  end if;
  return old;
end;
$$;

create trigger staff_guard
  before update or delete on private.staff
  for each row execute function private.staff_guard();

-- Existing admins (app_metadata.role = 'admin', the old mechanism) become owners.
insert into private.staff (user_id, role)
select u.id, 'owner'
from auth.users u
where u.raw_app_meta_data ->> 'role' = 'admin' and not u.is_anonymous
on conflict (user_id) do nothing;

-- -----------------------------------------------------------------------------
-- audit log (append-only)
-- -----------------------------------------------------------------------------
create table private.audit_log (
  id           bigint generated always as identity primary key,
  at           timestamptz not null default now(),
  actor_id     uuid,           -- no FK: the record outlives the account
  actor_email  text,
  action       text not null check (action ~ '^[a-z_]+\.[a-z_]+$'),
  entity_type  text not null check (char_length(entity_type) between 1 and 40),
  entity_id    text check (char_length(entity_id) <= 100),
  summary      text check (char_length(summary) <= 300),
  before       jsonb,
  after        jsonb,
  request_id   text check (char_length(request_id) <= 64)  -- from the client: not unique
);
create index audit_log_at_idx on private.audit_log (at desc, id desc);
create index audit_log_entity_idx on private.audit_log (entity_type, entity_id, at desc);
create index audit_log_actor_idx on private.audit_log (actor_id, at desc);

create or replace function private.audit_log_append_only()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception using errcode = 'WS422', message = 'audit_log_is_append_only';
end;
$$;

create trigger audit_log_append_only
  before update or delete on private.audit_log
  for each row execute function private.audit_log_append_only();

-- -----------------------------------------------------------------------------
-- notes + settings
-- -----------------------------------------------------------------------------
create table private.staff_notes (
  id            uuid primary key default gen_random_uuid(),
  user_id       uuid references auth.users (id) on delete cascade,
  booking_id    uuid references public.bookings (id) on delete cascade,
  event_id      uuid references public.events (id) on delete cascade,
  body          text not null check (char_length(body) between 1 and 2000),
  author_id     uuid,
  author_email  text,
  created_at    timestamptz not null default now(),
  check (num_nonnulls(user_id, booking_id, event_id) = 1)
);
create index staff_notes_user_idx on private.staff_notes (user_id, created_at desc) where user_id is not null;
create index staff_notes_booking_idx on private.staff_notes (booking_id, created_at desc) where booking_id is not null;
create index staff_notes_event_idx on private.staff_notes (event_id, created_at desc) where event_id is not null;

create table private.settings (
  key         text primary key check (key ~ '^[a-z_]+\.[a-z_]+$'),
  value       jsonb not null,
  updated_by  uuid,
  updated_at  timestamptz not null default now()
);
comment on table private.settings is 'Platform settings. Keys and defaults: supabase/functions/_shared/settings.ts.';

-- A setting, or its default when nobody has changed it.
create or replace function private.setting(p_key text, p_default jsonb)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select coalesce((select s.value from private.settings s where s.key = p_key), p_default)
$$;

-- -----------------------------------------------------------------------------
-- people: suspension
-- -----------------------------------------------------------------------------
alter table public.profiles
  add column suspended_at      timestamptz,
  add column suspended_reason  text check (char_length(suspended_reason) <= 300);

-- -----------------------------------------------------------------------------
-- helpers
-- -----------------------------------------------------------------------------

-- The request id PostgREST passes through (x-request-id), for the audit log. Null outside a request.
create or replace function private.request_id()
returns text
language plpgsql
stable
set search_path = ''
as $$
begin
  return left(nullif(current_setting('request.headers', true), '')::jsonb ->> 'x-request-id', 64);
exception when others then
  return null;
end;
$$;

-- Raises WS403 unless p_actor is active staff whose role grants p_perm (null = any active staff).
-- Returns the role.
create or replace function private.assert_perm(p_actor uuid, p_perm text)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_role    text;
  v_status  text;
begin
  select s.role, s.status into v_role, v_status from private.staff s where s.user_id = p_actor;
  if v_role is null then
    raise exception using errcode = 'WS403', message = 'not_staff';
  end if;
  if v_status <> 'active' then
    raise exception using errcode = 'WS403', message = 'staff_suspended';
  end if;
  if p_perm is not null and not exists (
    select 1 from private.role_permissions rp where rp.role = v_role and rp.perm = p_perm
  ) then
    raise exception using errcode = 'WS403', message = 'forbidden', detail = p_perm;
  end if;
  update private.staff set last_seen_at = now()
  where user_id = p_actor and (last_seen_at is null or last_seen_at < now() - interval '5 minutes');
  return v_role;
end;
$$;

create or replace function private.has_perm(p_actor uuid, p_perm text)
returns boolean
language sql
stable
set search_path = ''
as $$
  select exists (
    select 1
    from private.staff s
    join private.role_permissions rp on rp.role = s.role
    where s.user_id = p_actor and s.status = 'active' and rp.perm = p_perm
  )
$$;

create or replace function private.audit(
  p_actor        uuid,
  p_action       text,
  p_entity_type  text,
  p_entity_id    text,
  p_summary      text default null,
  p_before       jsonb default null,
  p_after        jsonb default null
)
returns void
language sql
security definer
set search_path = ''
as $$
  insert into private.audit_log (actor_id, actor_email, action, entity_type, entity_id, summary, before, after, request_id)
  values (p_actor, (select u.email from auth.users u where u.id = p_actor), p_action, p_entity_type,
          left(p_entity_id, 100), left(p_summary, 300), p_before, p_after, private.request_id())
$$;

-- Contact details for roles without users.pii: "r•••@gmail.com", "+91•••••10".
create or replace function private.mask_email(p text)
returns text
language sql
immutable
set search_path = ''
as $$
  select case when p is null then null
              else left(split_part(p, '@', 1), 1) || '•••@' || split_part(p, '@', 2) end
$$;

create or replace function private.mask_phone(p text)
returns text
language sql
immutable
set search_path = ''
as $$
  select case when p is null then null else left(p, 3) || '•••••' || right(p, 2) end
$$;

-- Raises WSA09 when someone else saved the row since the caller loaded it.
create or replace function private.check_fresh(p_current timestamptz, p_expected timestamptz)
returns void
language plpgsql
immutable
set search_path = ''
as $$
begin
  if p_expected is not null and p_current is distinct from p_expected then
    raise exception using errcode = 'WSA09', message = 'stale';
  end if;
end;
$$;

-- Bootstrap from the SQL editor: select private.grant_staff('you@whoshowz.in', 'owner');
create or replace function private.grant_staff(p_email text, p_role text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid;
begin
  select u.id into v_user from auth.users u where lower(u.email) = lower(trim(p_email)) and not u.is_anonymous;
  if v_user is null then
    raise exception using errcode = 'WS404', message = 'user_not_found',
      hint = 'they need to sign in once (or be invited from hq) before they can be made staff';
  end if;
  insert into private.staff (user_id, role) values (v_user, p_role)
  on conflict (user_id) do update set role = excluded.role, status = 'active';
  perform private.audit(null, 'staff.grant', 'staff', v_user::text, p_email || ' → ' || p_role);
  return v_user;
end;
$$;

-- -----------------------------------------------------------------------------
-- api: who am I, plus check + record for actions the Edge Function does itself
-- (auth bans, MFA resets, invites, signed uploads, test sends)
-- -----------------------------------------------------------------------------
create or replace function api.admin_whoami(p_actor uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  s private.staff;
begin
  select * into s from private.staff where user_id = p_actor;
  if not found then
    raise exception using errcode = 'WS403', message = 'not_staff';
  end if;
  return jsonb_build_object(
    'userId', s.user_id,
    'email', (select u.email from auth.users u where u.id = s.user_id),
    'role', s.role,
    'status', s.status,
    'permissions', coalesce((
      select jsonb_agg(rp.perm order by rp.perm) from private.role_permissions rp where rp.role = s.role
    ), '[]'::jsonb)
  );
end;
$$;

create or replace function api.admin_assert(p_actor uuid, p_perm text)
returns text
language plpgsql
security definer
set search_path = ''
as $$
begin
  return private.assert_perm(p_actor, p_perm);
end;
$$;

create or replace function api.admin_audit(
  p_actor        uuid,
  p_action       text,
  p_entity_type  text,
  p_entity_id    text,
  p_summary      text default null,
  p_after        jsonb default null
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.assert_perm(p_actor, null);
  perform private.audit(p_actor, p_action, p_entity_type, p_entity_id, p_summary, null, p_after);
end;
$$;

-- -----------------------------------------------------------------------------
-- the old admin path: a JWT claim gave read access to every profile through PostgREST, with no
-- audit trail. Admins now go through hq, so client reads are own-rows only.
-- -----------------------------------------------------------------------------
alter policy profiles_read_own on public.profiles
  using (user_id = (select auth.uid()));

alter policy responses_read_own on public.responses
  using (user_id = (select auth.uid()));

alter policy answers_read_own on public.answers
  using (exists (select 1 from public.responses r where r.id = answers.response_id and r.user_id = (select auth.uid())));

alter policy answer_options_read_own on public.answer_options
  using (exists (select 1 from public.responses r where r.id = answer_options.response_id and r.user_id = (select auth.uid())));

-- The quiz export now takes the caller and checks users.read (contact details need users.pii).
drop function api.admin_list_responses(text, integer, text, text, text);

create or replace function api.admin_list_responses(
  p_actor   uuid,
  p_slug    text default 'vibe',
  p_limit   integer default 50,
  p_cursor  text default null,
  p_city    text default null,
  p_status  text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_ts     timestamptz;
  v_id     uuid;
  v_items  jsonb;
  v_next   text;
  v_rows   integer;
  v_pii    boolean;
begin
  perform private.assert_perm(p_actor, 'users.read');
  v_pii := private.has_perm(p_actor, 'users.pii');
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
      'email', (select case when v_pii then u.email else private.mask_email(u.email) end from auth.users u where u.id = n.user_id),
      'status', n.status,
      'version', n.version,
      'startedAt', n.started_at,
      'submittedAt', n.submitted_at,
      'lastActivityAt', n.last_activity_at,
      'profile', private.profile_json(n.user_id) || case when v_pii then '{}'::jsonb
        else jsonb_build_object('whatsapp', private.mask_phone(private.profile_json(n.user_id) ->> 'whatsapp')) end,
      'answers', private.answers_json(n.id),
      'result', n.result
    ) order by n.rn) filter (where n.rn <= p_limit), '[]'::jsonb),
    max(case when n.rn = p_limit then n.started_at::text || '|' || n.id::text end),
    count(*)
  into v_items, v_next, v_rows
  from numbered n;

  return jsonb_build_object('items', v_items, 'nextCursor', case when v_rows > p_limit then v_next end);
end;
$$;

-- -----------------------------------------------------------------------------
-- booking: the kill switch (settings: booking.enabled) and suspended accounts
-- (same as …_events_api.sql, plus the two checks at the top)
-- -----------------------------------------------------------------------------
create or replace function api.hold_seat(p_user uuid, p_event uuid, p_source text default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  e  public.events;
  p  public.profiles;
  b  public.bookings;
begin
  -- 0. hq can pause all booking; a suspended account can't book
  if private.setting('booking.enabled', 'true'::jsonb) = 'false'::jsonb then
    raise exception using errcode = 'WSB07', message = 'booking_paused';
  end if;
  if exists (select 1 from public.profiles pr where pr.user_id = p_user and pr.suspended_at is not null) then
    raise exception using errcode = 'WSB08', message = 'account_suspended';
  end if;

  -- 1. seats are for people who took the quiz (we match tables on it)
  if private.quiz_result(p_user) is null then
    raise exception using errcode = 'WSB06', message = 'quiz_required';
  end if;

  -- 2. lock the event: every seat change for it queues here
  select * into e from public.events where id = p_event for update;
  if not found or e.status = 'draft' then
    raise exception using errcode = 'WS404', message = 'event_not_found';
  end if;
  if e.status <> 'published' or now() >= e.booking_closes_at then
    raise exception using errcode = 'WSB02', message = 'booking_closed';
  end if;

  -- 3. who the table is for (site/src/events/rank.ts mirrors this)
  select * into p from public.profiles where user_id = p_user;
  if e.women_only and coalesce(p.gender, 'man') = 'man' then
    raise exception using errcode = 'WSB03', message = 'not_eligible', detail = 'women_only';
  end if;
  if e.age_brackets is not null and (p.age_bracket is null or not (p.age_bracket = any (e.age_brackets))) then
    raise exception using errcode = 'WSB03', message = 'not_eligible', detail = 'age';
  end if;
  if not (coalesce(p.languages, '{}') && e.languages) then
    raise exception using errcode = 'WSB03', message = 'not_eligible', detail = 'language';
  end if;

  -- 4. tidy the caller's own holds: stale ones expire; a live hold on another event is let go
  update public.bookings
  set status = 'expired', ended_at = now()
  where user_id = p_user
    and status = 'held'
    and (hold_expires_at <= now() or event_id <> p_event);

  -- 5. already in? (a retry gets the same hold back, with its order)
  select * into b from public.bookings
  where event_id = p_event and user_id = p_user and status in ('held', 'confirmed');
  if found then
    if b.status = 'confirmed' then
      raise exception using errcode = 'WSB04', message = 'already_booked';
    end if;
    return private.booking_json(b.id);
  end if;

  -- 6. a seat must be free
  if private.seats_taken(p_event) >= e.capacity then
    raise exception using errcode = 'WSB01', message = 'sold_out';
  end if;

  -- 7. hold it for 15 minutes (HOLD_MINUTES); a free event confirms straight away
  begin
    insert into public.bookings (event_id, user_id, status, amount_paise, hold_expires_at, source, confirmed_at)
    values (
      p_event, p_user,
      case when e.price_paise = 0 then 'confirmed' else 'held' end,
      e.price_paise,
      case when e.price_paise > 0 then now() + interval '15 minutes' end,
      p_source,
      case when e.price_paise = 0 then now() end
    )
    returning * into b;
  exception when unique_violation then
    raise exception using errcode = 'WSB05', message = 'hold_conflict';
  end;
  return private.booking_json(b.id);
end;
$$;

-- -----------------------------------------------------------------------------
-- access
-- -----------------------------------------------------------------------------
alter table private.staff            enable row level security;
alter table private.role_permissions enable row level security;
alter table private.audit_log        enable row level security;
alter table private.staff_notes      enable row level security;
alter table private.settings         enable row level security;

revoke all on all tables in schema private from public, anon, authenticated;
revoke all on all functions in schema api from public, anon, authenticated;
grant execute on all functions in schema api to service_role;
revoke all on all functions in schema private from public, anon, authenticated;
