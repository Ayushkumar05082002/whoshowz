-- =============================================================================
-- Events, bookings and payments
--
--   public.events          what's on: matched tables (venue revealed 12 h before) and partner events
--   public.bookings        one seat per person per event:
--                            held (15 min while paying) → confirmed | expired (never paid / let go)
--                            confirmed → released (guest can't make it: no refund)
--                                      → voided   (we cancelled, or the table couldn't form: 100% back)
--   public.payments        one row per Razorpay payment — the ledger refunds run from
--   public.event_interest  "notify me" on sold-out events
--   private.payment_events webhook de-duplication (x-razorpay-event-id)
--
-- Clients never read these tables directly: matched venues stay secret until the reveal and
-- payments are private, so everything goes through api.* (…_events_api.sql). RLS is on with no
-- policies, and the default grants are revoked. The team edits events in Supabase Studio
-- (docs/events-ops.md); the trigger below fills in the derived times.
--
-- Keep the lists in step with supabase/functions/_shared/rules.ts (tests/unit/rules.test.ts checks).
-- =============================================================================

-- -----------------------------------------------------------------------------
-- events
-- -----------------------------------------------------------------------------
create table public.events (
  id                 uuid primary key default gen_random_uuid(),
  slug               text not null unique check (slug ~ '^[a-z0-9-]{3,60}$'),
  city_slug          text not null references public.cities (slug) on update cascade,
  kind               text not null default 'matched' check (kind in ('matched', 'partner')),
  format             text not null check (format in ('dinner', 'drinks', 'cafe', 'activity', 'after_party')),
  title              text not null check (char_length(title) between 3 and 80),
  hook               text check (char_length(hook) <= 160),
  description        text check (char_length(description) <= 1200),
  area               text not null check (char_length(area) between 2 and 60),
  venue_name         text check (char_length(venue_name) <= 80),
  venue_address      text check (char_length(venue_address) <= 240),
  venue_map_url      text check (venue_map_url ~ '^https://'),
  host_name          text check (char_length(host_name) <= 80),
  host_blurb         text check (char_length(host_blurb) <= 240),
  starts_at          timestamptz not null,
  ends_at            timestamptz,
  booking_closes_at  timestamptz not null,
  venue_reveal_at    timestamptz,
  price_paise        integer not null default 29900 check (price_paise between 0 and 10000000),
  price_note         text check (char_length(price_note) <= 120),
  spend_note         text check (char_length(spend_note) <= 120),
  capacity           smallint not null default 12 check (capacity between 1 and 500),
  min_seats          smallint not null default 4 check (min_seats >= 1),
  pod_size           smallint not null default 6 check (pod_size between 2 and 12),
  women_only         boolean not null default false,
  languages          text[] not null default '{english,hindi}'
                     check (cardinality(languages) between 1 and 5
                            and languages <@ array['english', 'hindi', 'punjabi', 'marathi', 'gujarati', 'bengali',
                                                   'tamil', 'telugu', 'kannada', 'malayalam', 'urdu', 'other']::text[]),
  age_brackets       text[] check (age_brackets is null
                                   or (cardinality(age_brackets) >= 1
                                       and age_brackets <@ array['18_20', '21_24', '25_29', '30_34', '35_plus']::text[])),
  energy             smallint not null default 0 check (energy between -2 and 2),
  depth              smallint not null default 0 check (depth between -2 and 2),
  tags               text[] not null default '{}'
                     check (tags <@ array['art', 'books', 'dance', 'fashion', 'food', 'games', 'movies', 'music', 'sports', 'tech', 'travel', 'wellness',
                                          'cozy', 'creative', 'nightlife', 'outdoors',
                                          'crew', 'friends', 'fun', 'network', 'new_city', 'romance',
                                          'chill', 'diverse', 'hype', 'similar']::text[]),
  for_archetypes     text[] not null default '{}'
                     check (array_to_string(for_archetypes, ',') ~ '^([a-z0-9_]{2,40}(,|$))*$'),
  cover_url          text check (cover_url ~ '^https://'),
  status             text not null default 'draft' check (status in ('draft', 'published', 'cancelled')),
  published_at       timestamptz,
  cancelled_at       timestamptz,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now(),
  check (ends_at is null or ends_at > starts_at),
  check (booking_closes_at <= starts_at),
  check (min_seats <= capacity),
  -- partner events show where they are from the start
  check (status <> 'published' or kind = 'matched' or venue_name is not null)
);
comment on table public.events is
  'What''s on. Edit in Studio: new rows start as drafts; set status = published to list, cancelled to refund everyone.';
comment on column public.events.price_paise is 'The final amount charged, in paise (₹299 = 29900). Shown as "all-in".';
comment on column public.events.venue_reveal_at is 'Matched tables: when the venue shows to confirmed guests (default 12 h before). Partner events: null (shown from the start).';
comment on column public.events.energy is '−2 (calm) … 2 (loud). Matched against the quiz''s energy trait.';
comment on column public.events.depth is '−2 (light) … 2 (deep talk). Matched against the quiz''s depth trait.';
comment on column public.events.tags is 'Quiz tag vocabulary (interests, scenes, intent, group), e.g. {food,games,cozy}.';
comment on column public.events.for_archetypes is 'Archetype keys this table is built for, e.g. {the_2am_philosopher}. Empty = everyone.';
comment on column public.events.age_brackets is 'Who may book, e.g. {25_29,30_34,35_plus} for a 25+ drinks night. Null = any adult.';

create index events_listing_idx on public.events (city_slug, starts_at) where status = 'published';

-- Default close/reveal times, as functions so the trigger can tell a default from a hand-set value.
create or replace function private.event_close_default(p_kind text, p_starts timestamptz)
returns timestamptz
language sql
stable
set search_path = ''
as $$
  select p_starts - case when p_kind = 'partner' then interval '2 hours' else interval '24 hours' end
$$;

create or replace function private.event_reveal_default(p_kind text, p_starts timestamptz)
returns timestamptz
language sql
stable
set search_path = ''
as $$
  select case when p_kind = 'partner' then null else p_starts - interval '12 hours' end
$$;

-- Fills in derived times, keeps them following the start time (unless set by hand), stamps
-- publish/cancel times, and refuses to reopen a cancelled event (its guests were refunded).
create or replace function private.event_defaults()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'UPDATE' then
    if old.status = 'cancelled' and new.status <> 'cancelled' then
      raise exception using errcode = 'WS422', message = 'event_cancelled',
        hint = 'a cancelled event can''t be reopened (its guests were refunded) — duplicate it instead';
    end if;
    if (new.starts_at, new.kind) is distinct from (old.starts_at, old.kind) then
      if new.booking_closes_at is not distinct from old.booking_closes_at
         and old.booking_closes_at is not distinct from private.event_close_default(old.kind, old.starts_at) then
        new.booking_closes_at := null;
      end if;
      if new.venue_reveal_at is not distinct from old.venue_reveal_at
         and old.venue_reveal_at is not distinct from private.event_reveal_default(old.kind, old.starts_at) then
        new.venue_reveal_at := null;
      end if;
    end if;
  end if;

  new.booking_closes_at := coalesce(new.booking_closes_at, private.event_close_default(new.kind, new.starts_at));
  if new.venue_reveal_at is null then
    new.venue_reveal_at := private.event_reveal_default(new.kind, new.starts_at);
  end if;
  if new.status = 'published' and new.published_at is null then
    new.published_at := now();
  end if;
  if new.status = 'cancelled' and new.cancelled_at is null then
    new.cancelled_at := now();
  end if;
  new.updated_at := now();
  return new;
end;
$$;

create trigger events_defaults
  before insert or update on public.events
  for each row execute function private.event_defaults();

-- -----------------------------------------------------------------------------
-- bookings
-- -----------------------------------------------------------------------------
create table public.bookings (
  id                uuid primary key default gen_random_uuid(),
  event_id          uuid not null references public.events (id) on delete restrict,
  -- kept (set null) when an account is deleted, so seat history and refunds still add up
  user_id           uuid references auth.users (id) on delete set null,
  status            text not null default 'held' check (status in ('held', 'confirmed', 'expired', 'released', 'voided')),
  amount_paise      integer not null check (amount_paise >= 0),
  hold_expires_at   timestamptz,
  rzp_order_id      text unique check (rzp_order_id ~ '^order_[A-Za-z0-9]{6,40}$'),
  source            text check (source ~ '^[a-z0-9_-]{1,40}$'),
  confirmed_at      timestamptz,
  ended_at          timestamptz,
  reconcile_checks  smallint not null default 0,
  reconciled_at     timestamptz,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  check (status <> 'held' or hold_expires_at is not null),
  check (status <> 'confirmed' or confirmed_at is not null)
);
comment on table public.bookings is
  'Seats. To give one person their money back (e.g. their table couldn''t form), set a confirmed booking to voided.';

-- one live seat per person per event, and one unpaid hold per person at a time (no hoarding)
create unique index bookings_one_live_per_event_idx on public.bookings (event_id, user_id) where status in ('held', 'confirmed');
create unique index bookings_one_hold_per_user_idx on public.bookings (user_id) where status = 'held';
create index bookings_event_status_idx on public.bookings (event_id, status);
create index bookings_user_idx on public.bookings (user_id, created_at desc);
create index bookings_hold_expiry_idx on public.bookings (hold_expires_at) where status = 'held';

create trigger bookings_touch_updated_at
  before update on public.bookings
  for each row execute function private.touch_updated_at();

-- -----------------------------------------------------------------------------
-- payments (one row per Razorpay payment)
-- -----------------------------------------------------------------------------
create table public.payments (
  id                 uuid primary key default gen_random_uuid(),
  booking_id         uuid references public.bookings (id) on delete set null,
  user_id            uuid references auth.users (id) on delete set null,
  rzp_payment_id     text not null unique check (rzp_payment_id ~ '^pay_[A-Za-z0-9]{6,40}$'),
  rzp_order_id       text check (rzp_order_id ~ '^order_[A-Za-z0-9]{6,40}$'),
  amount_paise       integer not null check (amount_paise >= 0),
  currency           text not null default 'INR' check (currency ~ '^[A-Z]{3}$'),
  status             text not null default 'captured'
                     check (status in ('captured', 'refund_due', 'refund_pending', 'refunded', 'refund_failed')),
  refund_reason      text check (refund_reason in ('event_cancelled', 'table_not_formed', 'unseatable', 'duplicate', 'mismatch')),
  refund_id          text check (refund_id ~ '^rfnd_[A-Za-z0-9]{6,40}$'),
  refund_claimed_at  timestamptz,
  refund_error       text check (char_length(refund_error) <= 300),
  refunded_at        timestamptz,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now(),
  check ((status = 'captured') = (refund_reason is null))
);
comment on table public.payments is
  'Razorpay payments. refund_due rows are refunded automatically (every 5 min); see private.payments_needing_attention.';

-- a booking is paid for by at most one payment; any other payment for it is refunded
create unique index payments_one_seat_per_booking_idx on public.payments (booking_id) where status = 'captured' and booking_id is not null;
create index payments_refund_queue_idx on public.payments (created_at) where status in ('refund_due', 'refund_pending');
create index payments_order_idx on public.payments (rzp_order_id);

create trigger payments_touch_updated_at
  before update on public.payments
  for each row execute function private.touch_updated_at();

-- -----------------------------------------------------------------------------
-- notify me + webhook de-duplication
-- -----------------------------------------------------------------------------
create table public.event_interest (
  event_id     uuid not null references public.events (id) on delete cascade,
  user_id      uuid not null references auth.users (id) on delete cascade,
  created_at   timestamptz not null default now(),
  notified_at  timestamptz,
  primary key (event_id, user_id)
);

create table private.payment_events (
  id           text primary key check (char_length(id) between 1 and 100),
  type         text not null check (char_length(type) <= 60),
  outcome      text,
  received_at  timestamptz not null default now()
);

-- -----------------------------------------------------------------------------
-- access: API only (no client reads or writes)
-- -----------------------------------------------------------------------------
alter table public.events          enable row level security;
alter table public.bookings        enable row level security;
alter table public.payments        enable row level security;
alter table public.event_interest  enable row level security;
alter table private.payment_events enable row level security;

revoke all on public.events, public.bookings, public.payments, public.event_interest from anon, authenticated;
revoke all on private.payment_events from public, anon, authenticated;
revoke all on all functions in schema private from public, anon, authenticated;
