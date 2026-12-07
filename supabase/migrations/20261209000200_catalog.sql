-- =============================================================================
-- Admin catalogue: event categories (formats), venues, site banners and FAQs
--
--   public.event_formats  categories the team can add without a deploy. The five built-ins keep
--                         their bundled cover photos (site/src/events/covers.ts); new ones use
--                         cover_url. Replaces the CHECK on events.format with a foreign key.
--   public.venues         partner cafés, restaurants and activity spots. events.venue_id points at
--                         one; the venue an event shows is the venue row, else the old inline
--                         columns (still editable in Studio).
--   public.site_banners   announcement strips on the landing page and /events/
--   public.faqs           the FAQ on both pages (the static HTML stays as the no-JS fallback)
--
-- All reached through api.* only: RLS on, no policies, default grants revoked.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- formats
-- -----------------------------------------------------------------------------
create table public.event_formats (
  key         text primary key check (key ~ '^[a-z0-9_]{2,40}$'),
  label       text not null check (char_length(label) between 1 and 40),
  plural      text not null check (char_length(plural) between 1 and 40),
  emoji       text not null check (char_length(emoji) between 1 and 16),
  sort        smallint not null default 100,
  cover_url   text check (cover_url ~ '^https://'),
  active      boolean not null default true,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
comment on table public.event_formats is 'Event categories. The 5 built-ins (rules.ts BUILTIN_FORMATS) ship with bundled cover photos.';

-- Keep the keys in step with rules.ts BUILTIN_FORMATS (labels mirror site/src/events/copy.ts).
insert into public.event_formats (key, label, plural, emoji, sort) values
  ('dinner', 'dinner', 'dinners', '🍝', 10),
  ('drinks', 'drinks', 'drinks', '🍹', 20),
  ('cafe', 'café', 'cafés', '☕', 30),
  ('activity', 'side quest', 'side quests', '🎨', 40),
  ('after_party', 'after-party', 'after-parties', '🪩', 50);

create trigger event_formats_touch_updated_at
  before update on public.event_formats
  for each row execute function private.touch_updated_at();

-- swap the format CHECK for a foreign key (found by definition: constraint names are generated)
do $$
declare
  c text;
begin
  for c in
    select conname from pg_constraint
    where conrelid = 'public.events'::regclass and contype = 'c' and pg_get_constraintdef(oid) ilike '%format%dinner%'
  loop
    execute format('alter table public.events drop constraint %I', c);
  end loop;
end;
$$;

alter table public.events
  add constraint events_format_fkey foreign key (format) references public.event_formats (key) on update cascade;

-- -----------------------------------------------------------------------------
-- venues
-- -----------------------------------------------------------------------------
create table public.venues (
  id             uuid primary key default gen_random_uuid(),
  city_slug      text not null references public.cities (slug) on update cascade,
  name           text not null check (char_length(name) between 2 and 80),
  type           text not null default 'cafe' check (type in ('cafe', 'restaurant', 'bar', 'activity', 'other')),
  area           text not null check (char_length(area) between 2 and 60),
  address        text check (char_length(address) <= 240),
  map_url        text check (map_url ~ '^https://'),
  contact_name   text check (char_length(contact_name) <= 80),
  contact_phone  text check (contact_phone ~ '^\+[1-9][0-9]{7,14}$'),
  contact_email  text check (char_length(contact_email) <= 254 and contact_email ~ '^[^\s@]+@[^\s@]+$'),
  capacity_note  text check (char_length(capacity_note) <= 120),
  notes          text check (char_length(notes) <= 1000),
  cover_url      text check (cover_url ~ '^https://'),
  status         text not null default 'active' check (status in ('active', 'archived')),
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now()
);
create index venues_city_idx on public.venues (city_slug, status, name);

create trigger venues_touch_updated_at
  before update on public.venues
  for each row execute function private.touch_updated_at();

alter table public.events
  add column venue_id       uuid references public.venues (id) on delete restrict,
  add column cancel_reason  text check (char_length(cancel_reason) <= 300);
create index events_venue_idx on public.events (venue_id) where venue_id is not null;

-- A published partner event must say where it is: a venue row or the inline name.
do $$
declare
  c text;
begin
  for c in
    select conname from pg_constraint
    where conrelid = 'public.events'::regclass and contype = 'c' and pg_get_constraintdef(oid) ilike '%venue_name IS NOT NULL%'
  loop
    execute format('alter table public.events drop constraint %I', c);
  end loop;
end;
$$;

alter table public.events
  add constraint events_partner_has_venue
  check (status <> 'published' or kind = 'matched' or venue_name is not null or venue_id is not null);

-- The venue an event shows: its venue row, else the inline columns.
create or replace function private.venue_json(e public.events)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select case
    when v.id is not null then jsonb_build_object('name', v.name, 'address', v.address, 'mapUrl', v.map_url)
    when e.venue_name is not null then jsonb_build_object('name', e.venue_name, 'address', e.venue_address, 'mapUrl', e.venue_map_url)
  end
  from (select 1) as one
  left join public.venues v on v.id = e.venue_id
$$;

create or replace function private.event_json(e public.events, p_with_venue boolean)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select jsonb_build_object(
    'id', e.id,
    'slug', e.slug,
    'citySlug', e.city_slug,
    'kind', e.kind,
    'format', e.format,
    'title', e.title,
    'hook', e.hook,
    'description', e.description,
    'area', e.area,
    'venue', case when p_with_venue then private.venue_json(e) end,
    'host', case when e.host_name is not null then jsonb_build_object('name', e.host_name, 'blurb', e.host_blurb) end,
    'startsAt', e.starts_at,
    'endsAt', e.ends_at,
    'bookingClosesAt', e.booking_closes_at,
    'venueRevealAt', e.venue_reveal_at,
    'pricePaise', e.price_paise,
    'priceNote', e.price_note,
    'spendNote', e.spend_note,
    'capacity', e.capacity,
    'minSeats', e.min_seats,
    'podSize', e.pod_size,
    'womenOnly', e.women_only,
    'languages', to_jsonb(e.languages),
    'ageBrackets', to_jsonb(e.age_brackets),
    'energy', e.energy,
    'depth', e.depth,
    'tags', to_jsonb(e.tags),
    'forArchetypes', to_jsonb(e.for_archetypes),
    'coverUrl', e.cover_url,
    'status', e.status,
    'publishedAt', e.published_at
  )
$$;

-- -----------------------------------------------------------------------------
-- cities get an updated_at (hq edits them)
-- -----------------------------------------------------------------------------
alter table public.cities add column updated_at timestamptz not null default now();

create trigger cities_touch_updated_at
  before update on public.cities
  for each row execute function private.touch_updated_at();

-- -----------------------------------------------------------------------------
-- banners + FAQs
-- -----------------------------------------------------------------------------
create table public.site_banners (
  id          uuid primary key default gen_random_uuid(),
  message     text not null check (char_length(message) between 2 and 160),
  link_url    text check (link_url ~ '^(https://|/)'),
  link_label  text check (char_length(link_label) between 1 and 40),
  tone        text not null default 'info' check (tone in ('info', 'promo', 'alert')),
  placement   text not null default 'all' check (placement in ('all', 'landing', 'events')),
  city_slug   text references public.cities (slug) on update cascade on delete cascade,
  starts_at   timestamptz,
  ends_at     timestamptz,
  status      text not null default 'draft' check (status in ('draft', 'published')),
  sort        smallint not null default 100,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  check (starts_at is null or ends_at is null or ends_at > starts_at),
  check ((link_url is null) = (link_label is null))
);

create trigger site_banners_touch_updated_at
  before update on public.site_banners
  for each row execute function private.touch_updated_at();

-- Answers use a tiny markup: **bold** and [text](/path or https://…). Rendered with text nodes only.
create table public.faqs (
  id          uuid primary key default gen_random_uuid(),
  question    text not null check (char_length(question) between 3 and 200),
  answer      text not null check (char_length(answer) between 1 and 2000),
  placement   text not null default 'both' check (placement in ('both', 'landing', 'events')),
  sort        smallint not null default 100,
  status      text not null default 'published' check (status in ('draft', 'published')),
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

create trigger faqs_touch_updated_at
  before update on public.faqs
  for each row execute function private.touch_updated_at();

-- Seeded word for word from the static FAQs (site/index.html and site/events/index.html).
insert into public.faqs (question, answer, placement, sort) values
  ('is it safe to meet strangers?', 'that''s the whole design — verified members, public pre-checked venues, women-only table options.', 'landing', 10),
  ('is this a dating app?', 'only if you want it to be. roughly half come for friendship, half for romance. no swiping, no labels, no pressure.', 'landing', 20),
  ('how are tables matched?', 'a quick vibe quiz seats you with five people balanced on humour, values, energy, age and language — and we tell you exactly why you were matched.', 'landing', 30),
  ('what does it cost?', '₹299 to confirm your seat, paid over UPI in one tap. food and drinks are on you.', 'landing', 40),
  ('can i cancel?', 'seats are non-refundable if you cancel — tap “can''t make it?” and your seat goes back to the pool for someone else. if we cancel, or your table can''t form, you get 100% back automatically. the details are in our [**refund policy**](/legal/refunds/).', 'landing', 50),
  ('when does my city get tables?', 'live in New Delhi NCR, with every other city coming soon. join the waitlist and rep your city — the loudest cities get seated first.', 'landing', 60),
  ('what''s actually included?', 'we handle the group, the venue and the timing. all you do is show up.', 'landing', 70),
  ('when do i find out where it is?', 'the venue drops 12 hours before. you walk into a table that''s expecting you.', 'landing', 80),
  ('what happens after the night?', 'drop a quick survey on the folks you sat with. when the spark runs both ways, we line you up again — another table or a blind date for two.', 'landing', 90),
  ('what does the price cover?', 'your seat at a table of ~6 that froggy matched on vibe, the venue booking and froggy''s icebreakers. food and drinks are on you at the venue — every table shows a rough spend. partner events (pottery, run clubs…) say exactly what''s included.', 'events', 10),
  ('do i come alone?', 'yes — that''s the point. everyone at your table comes solo, and froggy balances who sits with whom so nobody''s the odd one out.', 'events', 20),
  ('can i cancel?', 'seats are **non-refundable if you cancel** — tap “can''t make it?” and your seat goes back to the pool for someone else. if **we** cancel, or your table can''t form (fewer than 4 people), you get **100% back automatically**, no forms. [refund policy](/legal/refunds/)', 'events', 30),
  ('how does froggy match tables?', 'from your vibe check: energy, how deep you like to go, what you''re into, age and language. we balance every table so it''s not six of the same person — and never on looks.', 'events', 40),
  ('when do i find out where it is?', 'matched tables: the exact spot drops 12 hours before, here and on whatsapp. partner events show the venue up front.', 'events', 50),
  ('is it safe?', 'always a public venue — cafés, bars, studios, never someone''s home. women-only tables are a tap away, and if anything feels off, message us on instagram [@whoshowz](https://www.instagram.com/whoshowz/).', 'events', 60);

-- -----------------------------------------------------------------------------
-- public reads
-- -----------------------------------------------------------------------------
create or replace function private.formats_json()
returns jsonb
language sql
stable
set search_path = ''
as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'key', f.key, 'label', f.label, 'plural', f.plural, 'emoji', f.emoji, 'coverUrl', f.cover_url, 'sort', f.sort
  ) order by f.sort, f.key), '[]'::jsonb)
  from public.event_formats f
  where f.active
$$;

-- Same as …_events_api.sql, plus the active formats (labels and emoji for categories added in hq).
create or replace function api.list_events(p_city text default null)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'generatedAt', now(),
    'formats', private.formats_json(),
    'events', coalesce((
      select jsonb_agg(x.j order by x.starts_at, x.id)
      from (
        select private.event_json(e, e.kind = 'partner') || private.event_stats(e.id, e.capacity) as j,
               e.starts_at,
               e.id
        from public.events e
        where e.status = 'published'
          and e.starts_at > now()
          and (p_city is null or e.city_slug = p_city)
        order by e.starts_at, e.id
        limit 200
      ) x
    ), '[]'::jsonb)
  )
$$;

-- Banners (live now, for this page and city), FAQs and formats, for GET /v1/content.
create or replace function api.get_content(p_page text, p_city text default null)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'generatedAt', now(),
    'banners', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', b.id, 'message', b.message, 'linkUrl', b.link_url, 'linkLabel', b.link_label, 'tone', b.tone,
        'endsAt', b.ends_at
      ) order by b.sort, b.created_at)
      from public.site_banners b
      where b.status = 'published'
        and b.placement in ('all', p_page)
        and (b.starts_at is null or b.starts_at <= now())
        and (b.ends_at is null or b.ends_at > now())
        and (b.city_slug is null or p_city is null or b.city_slug = p_city)
    ), '[]'::jsonb),
    'faqs', coalesce((
      select jsonb_agg(jsonb_build_object('id', f.id, 'question', f.question, 'answer', f.answer) order by f.sort, f.created_at)
      from public.faqs f
      where f.status = 'published' and f.placement in ('both', p_page)
    ), '[]'::jsonb),
    'formats', private.formats_json()
  )
$$;

-- -----------------------------------------------------------------------------
-- access
-- -----------------------------------------------------------------------------
alter table public.event_formats enable row level security;
alter table public.venues        enable row level security;
alter table public.site_banners  enable row level security;
alter table public.faqs          enable row level security;

revoke all on public.event_formats, public.venues, public.site_banners, public.faqs from anon, authenticated;
revoke all on all functions in schema api from public, anon, authenticated;
grant execute on all functions in schema api to service_role;
revoke all on all functions in schema private from public, anon, authenticated;
