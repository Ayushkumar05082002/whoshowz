-- =============================================================================
-- Admin operations: pods (matched groups), attendance, comp seats, transfers, goodwill refunds
--
--   public.pod_layouts  one per event: draft while the team arranges people, final once locked
--   public.pods         the groups of ~pod_size inside an event, each with an optional venue/table
--   public.pod_members  which confirmed seat sits in which pod. A seat that stops being confirmed
--                       leaves its pod automatically.
--
-- Bookings gain attendance, a void_reason (so hq can say *why* a voided seat is refunded), and
-- who created comp seats / transfers. Payments gain the goodwill refund reason and a refund
-- attempt counter (Razorpay's idempotency key changes per attempt, so a retry after a failure is
-- a new request).
-- =============================================================================

-- -----------------------------------------------------------------------------
-- bookings + payments
-- -----------------------------------------------------------------------------
alter table public.bookings
  add column attendance            text check (attendance in ('attended', 'no_show')),
  add column attendance_marked_at  timestamptz,
  add column attendance_marked_by  uuid,
  add column void_reason           text check (void_reason in ('event_cancelled', 'table_not_formed', 'goodwill')),
  add column transferred_from      uuid references public.bookings (id) on delete set null,
  add column created_by            uuid,
  add column comp_reason           text check (char_length(comp_reason) <= 200),
  add constraint bookings_id_event_key unique (id, event_id);

alter table public.payments drop constraint if exists payments_refund_reason_check;
alter table public.payments
  add constraint payments_refund_reason_check
    check (refund_reason in ('event_cancelled', 'table_not_formed', 'unseatable', 'duplicate', 'mismatch', 'goodwill')),
  add column refund_attempt       smallint not null default 0 check (refund_attempt between 0 and 50),
  add column refund_requested_by  uuid,
  add column refund_note          text check (char_length(refund_note) <= 300);

create index payments_created_idx on public.payments (created_at desc);
create index bookings_created_idx on public.bookings (created_at desc);

-- A voided seat's payment is refunded with the reason hq gave (void_reason), else the old rule.
create or replace function private.on_booking_voided()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.status = 'voided' and old.status = 'confirmed' then
    update public.payments
    set status = 'refund_due',
        refund_reason = coalesce(new.void_reason, case
          when exists (select 1 from public.events e where e.id = new.event_id and e.status = 'cancelled') then 'event_cancelled'
          else 'table_not_formed' end)
    where booking_id = new.id and status = 'captured';
  end if;
  return null;
end;
$$;

-- An event set to cancelled: every confirmed seat is voided (→ 100% back) and open holds end.
create or replace function private.on_event_cancelled()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.status = 'cancelled' and old.status is distinct from 'cancelled' then
    update public.bookings set status = 'voided', void_reason = 'event_cancelled', ended_at = now()
    where event_id = new.id and status = 'confirmed';
    update public.bookings set status = 'expired', ended_at = now() where event_id = new.id and status = 'held';
  end if;
  return null;
end;
$$;

-- Claims refunds to send (see …_events_api.sql). Also returns the attempt number: the Edge Function
-- uses "<id>" as Razorpay's idempotency key on the first attempt and "<id>-r<n>" after a retry.
create or replace function api.claim_refunds(p_limit integer default 10, p_lease_seconds integer default 600)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v jsonb;
begin
  with picked as (
    select p.id
    from public.payments p
    where p.status = 'refund_due'
       or (p.status = 'refund_pending' and p.refund_claimed_at < now() - make_interval(secs => p_lease_seconds))
    order by p.created_at
    limit least(greatest(p_limit, 1), 50)
    for update skip locked
  ),
  claimed as (
    update public.payments p
    set status = 'refund_pending', refund_claimed_at = now()
    from picked
    where p.id = picked.id
    returning p.id, p.rzp_payment_id, p.amount_paise, p.refund_reason, p.refund_attempt
  )
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', id, 'paymentId', rzp_payment_id, 'amountPaise', amount_paise, 'reason', refund_reason,
    'attempt', refund_attempt)), '[]'::jsonb)
  into v
  from claimed;
  return v;
end;
$$;

-- -----------------------------------------------------------------------------
-- pods
-- -----------------------------------------------------------------------------
create table public.pod_layouts (
  event_id      uuid primary key references public.events (id) on delete cascade,
  status        text not null default 'draft' check (status in ('draft', 'final')),
  version       integer not null default 1 check (version >= 1),
  finalized_at  timestamptz,
  finalized_by  uuid,
  updated_by    uuid,
  updated_at    timestamptz not null default now(),
  check ((status = 'final') = (finalized_at is not null))
);

create table public.pods (
  id             uuid primary key default gen_random_uuid(),
  event_id       uuid not null references public.pod_layouts (event_id) on delete cascade,
  label          text not null check (char_length(label) between 1 and 40),
  table_label    text check (char_length(table_label) <= 40),
  venue_id       uuid references public.venues (id) on delete set null,
  meet_note      text check (char_length(meet_note) <= 240),
  internal_note  text check (char_length(internal_note) <= 500),
  sort           smallint not null default 0,
  created_at     timestamptz not null default now(),
  unique (id, event_id)
);
create index pods_event_idx on public.pods (event_id, sort);

create table public.pod_members (
  booking_id  uuid primary key,
  pod_id      uuid not null,
  event_id    uuid not null,
  created_at  timestamptz not null default now(),
  foreign key (pod_id, event_id) references public.pods (id, event_id) on delete cascade,
  foreign key (booking_id, event_id) references public.bookings (id, event_id) on delete cascade
);
create index pod_members_pod_idx on public.pod_members (pod_id);

-- Only confirmed seats sit in pods.
create or replace function private.pod_member_check()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if not exists (select 1 from public.bookings b where b.id = new.booking_id and b.status = 'confirmed') then
    raise exception using errcode = 'WS422', message = 'not_confirmed', detail = new.booking_id::text;
  end if;
  return new;
end;
$$;

create trigger pod_members_check
  before insert or update on public.pod_members
  for each row execute function private.pod_member_check();

-- A seat that stops being confirmed (released, voided, transferred) leaves its pod. BEFORE the
-- update, so the (booking_id, event_id) foreign key never sees a stale member.
create or replace function private.booking_leaves_pod()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if (old.status = 'confirmed' and new.status <> 'confirmed') or new.event_id <> old.event_id then
    delete from public.pod_members where booking_id = old.id;
  end if;
  return new;
end;
$$;

create trigger bookings_leave_pod
  before update of status, event_id on public.bookings
  for each row execute function private.booking_leaves_pod();

-- -----------------------------------------------------------------------------
-- the caller's bookings: a final pod's table and venue show at the reveal
-- (same as …_events_api.sql otherwise)
-- -----------------------------------------------------------------------------
create or replace function api.my_bookings(p_user uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(jsonb_agg(x.j order by x.starts_at, x.created_at), '[]'::jsonb)
  from (
    select
      private.booking_json(b.id)
      || jsonb_build_object(
        'event', private.event_json(e, r.revealed)
          || case when r.revealed and pd.venue_id is not null
               then jsonb_build_object('venue', (
                 select jsonb_build_object('name', v.name, 'address', v.address, 'mapUrl', v.map_url)
                 from public.venues v where v.id = pd.venue_id))
               else '{}'::jsonb end,
        'pod', case when pd.id is not null then jsonb_build_object(
          'label', pd.label,
          'tableLabel', pd.table_label,
          'meetNote', case when r.revealed then pd.meet_note end) end
      ) as j,
      e.starts_at,
      b.created_at
    from public.bookings b
    join public.events e on e.id = b.event_id
    cross join lateral (
      select e.kind = 'partner'
             or (b.status = 'confirmed' and e.venue_reveal_at is not null and now() >= e.venue_reveal_at) as revealed
    ) r
    left join public.pod_members pm on pm.booking_id = b.id and b.status = 'confirmed'
    left join public.pod_layouts pl on pl.event_id = pm.event_id and pl.status = 'final'
    left join public.pods pd on pd.id = pm.pod_id and pl.event_id is not null
    where b.user_id = p_user
      and e.starts_at > now() - interval '30 days'
      and (b.status <> 'expired' or b.updated_at > now() - interval '1 day')
    order by e.starts_at, b.created_at
    limit 50
  ) x
$$;

-- -----------------------------------------------------------------------------
-- access
-- -----------------------------------------------------------------------------
alter table public.pod_layouts enable row level security;
alter table public.pods        enable row level security;
alter table public.pod_members enable row level security;

revoke all on public.pod_layouts, public.pods, public.pod_members from anon, authenticated;
revoke all on all functions in schema api from public, anon, authenticated;
grant execute on all functions in schema api to service_role;
revoke all on all functions in schema private from public, anon, authenticated;
