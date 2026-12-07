-- =============================================================================
-- Messages: email (Resend) and WhatsApp (Cloud API), sent from an outbox
--
--   private.notification_templates  one per kind of message: email subject + body (with {{vars}}),
--                                   the approved WhatsApp template it maps to, and a switch per
--                                   channel. Edited in hq → messages → templates.
--   private.notifications           the outbox. One row per person × channel × message, de-duplicated
--                                   by dedupe_key. The address is looked up when it's sent (so a
--                                   changed email or a STOP reply is respected), never stored here.
--   private.campaigns               announcements written in hq: to one event's guests, a city's
--                                   waitlist, or people who opted in to news.
--   private.contact_prefs           news opt-in (Froggy's tick box), email unsubscribe, WhatsApp STOP.
--   private.email_suppressions      addresses that bounced or complained: never emailed again.
--
-- Who gets what (and why it's allowed):
--   transactional  about a seat you booked: confirmation, venue drop, reminder, time change,
--                  cancellation, refund, "your table is set". Email always (unless the address
--                  bounced); WhatsApp unless you replied STOP.
--   waitlist       city-launch news for people who picked that city in Froggy (promised there).
--                  Stops when you unsubscribe.
--   marketing      new tables and news: only if you ticked the box, and until you unsubscribe.
--
-- Messages are queued by triggers (booking confirmed, event cancelled or moved, refund done, pods
-- final), by the scheduler (venue drops, reminders, scheduled announcements) and from hq. Every
-- trigger catches its own errors: a bug here must never stop a payment from being recorded.
-- hq can switch a trigger's message off for one action (ws.suppress_notify, "don't tell guests").
-- The Edge Function's per-minute job claims due messages, sends them and records the outcome.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- tables
-- -----------------------------------------------------------------------------
create table private.notification_templates (
  key               text primary key check (key ~ '^[a-z_]{2,40}$'),
  kind              text not null check (kind in ('transactional', 'announcement')),
  label             text not null check (char_length(label) between 2 and 60),
  description       text not null default '' check (char_length(description) <= 300),
  -- the variables this message can use, and example values for previews and test sends
  vars              text[] not null default '{}',
  sample            jsonb not null default '{}'::jsonb,
  email_enabled     boolean not null default true,
  email_subject     text not null default '' check (char_length(email_subject) <= 160),
  email_body        text not null default '' check (char_length(email_body) <= 5000),
  -- WhatsApp needs a template approved by Meta; switch it on once it is
  whatsapp_enabled  boolean not null default false,
  wa_template       text check (char_length(wa_template) <= 512 and wa_template ~ '^[a-z0-9_]+$'),
  wa_language       text not null default 'en' check (wa_language ~ '^[a-z]{2,3}(_[A-Z]{2})?$'),
  -- variable names for the template's {{1}}, {{2}}, … in order
  wa_params         text[] not null default '{}',
  updated_by        uuid,
  updated_at        timestamptz not null default now(),
  check (not whatsapp_enabled or wa_template is not null),
  check (not email_enabled or (email_subject <> '' and email_body <> ''))
);
comment on table private.notification_templates is 'Message templates. Edit in hq → messages → templates.';

create table private.campaigns (
  id             uuid primary key default gen_random_uuid(),
  title          text not null check (char_length(title) between 2 and 80),
  -- {"type":"event","event_id":…} | {"type":"waitlist","city":…} | {"type":"segment","city":…,"quiz":…,"booked":…}
  audience       jsonb not null check (audience ->> 'type' in ('event', 'waitlist', 'segment')),
  channels       text[] not null check (cardinality(channels) between 1 and 2 and channels <@ array['email', 'whatsapp']::text[]),
  subject        text not null default '' check (char_length(subject) <= 160),
  body           text not null default '' check (char_length(body) <= 5000),
  -- WhatsApp: one short line that fills the approved template's {{message}}
  wa_text        text not null default '' check (char_length(wa_text) <= 500 and wa_text !~ '[\n\r\t]'),
  status         text not null default 'draft' check (status in ('draft', 'scheduled', 'sent', 'cancelled')),
  scheduled_for  timestamptz,
  sent_at        timestamptz,
  recipients     integer,
  created_by     uuid,
  updated_by     uuid,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  check ((status = 'scheduled') = (scheduled_for is not null)),
  check (not ('email' = any (channels)) or (subject <> '' and body <> '')),
  check (not ('whatsapp' = any (channels)) or wa_text <> '')
);
create index campaigns_created_idx on private.campaigns (created_at desc);
create index campaigns_due_idx on private.campaigns (scheduled_for) where status = 'scheduled';

create table private.notifications (
  id             uuid primary key default gen_random_uuid(),
  user_id        uuid not null references auth.users (id) on delete cascade,
  channel        text not null check (channel in ('email', 'whatsapp')),
  template       text not null references private.notification_templates (key) on update cascade,
  consent        text not null default 'transactional' check (consent in ('transactional', 'waitlist', 'marketing')),
  vars           jsonb not null default '{}'::jsonb,
  event_id       uuid references public.events (id) on delete set null,
  booking_id     uuid references public.bookings (id) on delete set null,
  campaign_id    uuid references private.campaigns (id) on delete set null,
  dedupe_key     text not null unique check (char_length(dedupe_key) <= 200),
  status         text not null default 'queued'
                 check (status in ('queued', 'sending', 'sent', 'delivered', 'read', 'failed', 'skipped')),
  skip_reason    text check (skip_reason in ('no_address', 'suppressed', 'unsubscribed', 'no_consent', 'opted_out',
                                             'channel_off', 'too_late', 'seat_gone', 'expired', 'cancelled', 'suspended')),
  provider_id    text check (char_length(provider_id) <= 200),
  error          text check (char_length(error) <= 300),
  attempts       smallint not null default 0 check (attempts between 0 and 20),
  scheduled_for  timestamptz not null default now(),
  claimed_at     timestamptz,
  sent_at        timestamptz,
  delivered_at   timestamptz,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  check ((status = 'skipped') = (skip_reason is not null))
);
create index notifications_due_idx on private.notifications (scheduled_for) where status in ('queued', 'sending');
create index notifications_created_idx on private.notifications (created_at desc);
create index notifications_user_idx on private.notifications (user_id, created_at desc);
create index notifications_event_idx on private.notifications (event_id);
create index notifications_booking_idx on private.notifications (booking_id, template);
create index notifications_campaign_idx on private.notifications (campaign_id, status);
create unique index notifications_provider_idx on private.notifications (channel, provider_id) where provider_id is not null;

create trigger notifications_touch_updated_at
  before update on private.notifications
  for each row execute function private.touch_updated_at();

create table private.contact_prefs (
  user_id                    uuid primary key references auth.users (id) on delete cascade,
  email_marketing_opt_in_at  timestamptz,
  email_unsubscribed_at      timestamptz,
  whatsapp_opt_out_at        timestamptz,
  updated_at                 timestamptz not null default now()
);

create table private.email_suppressions (
  email       text primary key check (email = lower(email) and char_length(email) <= 254),
  reason      text not null check (reason in ('bounce', 'complaint', 'manual')),
  detail      text check (char_length(detail) <= 300),
  created_at  timestamptz not null default now()
);

-- when each provider last told us about a delivery (hq → settings → system)
create table private.delivery_webhooks (
  provider  text primary key check (provider in ('resend', 'whatsapp')),
  last_at   timestamptz not null,
  last_type text check (char_length(last_type) <= 60)
);

-- -----------------------------------------------------------------------------
-- templates (subject/body: plain text, **bold**, [label](https://…) links, blank line = paragraph;
-- {{var}} values are always escaped; a paragraph that ends up empty is dropped)
-- Added by the sender: site_url, events_url, event_url (from event_slug), prefs_url, hq_url.
-- -----------------------------------------------------------------------------
insert into private.notification_templates
  (key, kind, label, description, vars, sample, email_subject, email_body, wa_template, wa_params) values
('booking_confirmed', 'transactional', 'seat confirmed', 'right after someone pays (or gets a comp seat).',
 array['name', 'event_title', 'event_when', 'event_area', 'venue_line', 'amount'],
 '{"name": "Aarav", "event_title": "the overthinkers'' dinner", "event_when": "Tue, 8 Dec · 8:00 pm", "event_area": "hauz khas", "venue_line": "the venue drops here 12 hrs before. until then, it''s a surprise 🤫", "amount": "₹299"}',
 'you''re in: {{event_title}} 🐸',
 E'hey {{name}},\n\nyour seat at **{{event_title}}** is locked in. {{event_when}} · {{event_area}}.\n\n{{venue_line}}\n\npaid: {{amount}}. can''t make it after all? you can let your seat go from [your seats]({{events_url}}), but we can''t refund it.\n\nsee you there 🐸\nfroggy',
 'booking_confirmed', array['name', 'event_title', 'event_when']),

('venue_drop', 'transactional', 'venue drop', '12 hrs before a matched table, once its pods are final.',
 array['name', 'event_title', 'event_when', 'venue_name', 'venue_address', 'map_url', 'table', 'meet_note'],
 '{"name": "Aarav", "event_title": "the overthinkers'' dinner", "event_when": "Tue, 8 Dec · 8:00 pm", "venue_name": "olive & oak", "venue_address": "hauz khas village, new delhi", "map_url": "https://maps.google.com/?q=olive+oak", "table": "table 2", "meet_note": "ask for the whoShowz table by the window."}',
 'your venue: {{venue_name}} 📍',
 E'hey {{name}},\n\n**{{event_title}}** is at **{{venue_name}}**, {{venue_address}}. {{event_when}}.\n\nyou''re at **{{table}}**.\n\n[open in maps]({{map_url}})\n\n{{meet_note}}\n\nsee you there 🐸\nfroggy',
 'venue_drop', array['name', 'event_title', 'venue_name', 'venue_address', 'event_when']),

('event_reminder', 'transactional', 'reminder', 'before the start (settings → platform → reminder).',
 array['name', 'event_title', 'event_when', 'venue_line'],
 '{"name": "Aarav", "event_title": "the overthinkers'' dinner", "event_when": "Tue, 8 Dec · 8:00 pm", "venue_line": "where: olive & oak, hauz khas village"}',
 'coming up: {{event_title}}',
 E'hey {{name}},\n\na little nudge: **{{event_title}}** is {{event_when}}.\n\n{{venue_line}}\n\nsee you there 🐸\nfroggy',
 'event_reminder', array['name', 'event_title', 'event_when']),

('event_changed', 'transactional', 'time changed', 'when a published event''s start time moves.',
 array['name', 'event_title', 'event_when', 'old_when'],
 '{"name": "Aarav", "event_title": "the overthinkers'' dinner", "event_when": "Wed, 9 Dec · 8:00 pm", "old_when": "Tue, 8 Dec · 8:00 pm"}',
 'new time for {{event_title}}',
 E'hey {{name}},\n\n**{{event_title}}** has moved to **{{event_when}}** (it was {{old_when}}).\n\nstill works for you? nothing to do. if it doesn''t, just reply to this email and we''ll sort it out.\n\nfroggy 🐸',
 'event_changed', array['name', 'event_title', 'event_when']),

('event_cancelled', 'transactional', 'event cancelled', 'when hq cancels an event (everyone is refunded in full).',
 array['name', 'event_title', 'event_when', 'reason', 'refund_line'],
 '{"name": "Aarav", "event_title": "the overthinkers'' dinner", "event_when": "Tue, 8 Dec · 8:00 pm", "reason": "the venue had to close that night.", "refund_line": "you''ll get ₹299 back in full, automatically, to the way you paid (usually 5–7 working days)."}',
 '{{event_title}} is cancelled',
 E'hey {{name}},\n\nwe''re really sorry: we had to cancel **{{event_title}}** ({{event_when}}).\n\n{{reason}}\n\n{{refund_line}}\n\n[find another table]({{events_url}})\n\nfroggy 🐸',
 'event_cancelled', array['name', 'event_title', 'event_when']),

('refund_processed', 'transactional', 'refund sent', 'when Razorpay confirms a refund (or hq marks one done).',
 array['name', 'amount', 'event_title', 'refund_id'],
 '{"name": "Aarav", "amount": "₹299", "event_title": "the overthinkers'' dinner", "refund_id": "rfnd_ABC123xyz"}',
 'your {{amount}} refund is on its way',
 E'hey {{name}},\n\nwe''ve refunded **{{amount}}** for **{{event_title}}**. it usually shows up in 5–7 working days, on the same card, UPI or account you paid with.\n\nrefund reference: {{refund_id}}\n\nfroggy 🐸',
 'refund_processed', array['name', 'amount', 'event_title']),

('seats_open', 'transactional', 'seats open', 'to people who tapped "notify me" on a sold-out event (sent from hq).',
 array['name', 'event_title', 'event_when'],
 '{"name": "Aarav", "event_title": "the overthinkers'' dinner", "event_when": "Tue, 8 Dec · 8:00 pm"}',
 'a seat opened up: {{event_title}}',
 E'hey {{name}},\n\nyou asked us to tell you: a seat just opened at **{{event_title}}** ({{event_when}}).\n\nseats go fast, so grab it while it''s there 👇\n\n[save my seat]({{event_url}})\n\nfroggy 🐸',
 null, '{}'),

('pod_assigned', 'transactional', 'table set', 'when hq finalises pods (before the venue drop).',
 array['name', 'event_title', 'event_when', 'table', 'reveal_when'],
 '{"name": "Aarav", "event_title": "the overthinkers'' dinner", "event_when": "Tue, 8 Dec · 8:00 pm", "table": "table 2", "reveal_when": "Tue, 8 Dec · 8:00 am"}',
 'your table for {{event_title}} is set',
 E'hey {{name}},\n\nwe''ve built your table for **{{event_title}}** ({{event_when}}): you''re at **{{table}}**.\n\nthe venue drops here on {{reveal_when}}. until then, it''s a surprise 🤫\n\nfroggy 🐸',
 'pod_assigned', array['name', 'event_title', 'table']),

('table_update', 'transactional', 'note to guests', 'an announcement to one event''s guests (hq → messages → announcements).',
 array['name', 'event_title', 'event_when', 'message'],
 '{"name": "Aarav", "event_title": "the overthinkers'' dinner", "event_when": "Tue, 8 Dec · 8:00 pm", "message": "heads up: the venue has a dress code tonight, smart casual 👔"}',
 'about {{event_title}}',
 E'hey {{name}},\n\n{{message}}\n\nfroggy 🐸',
 'table_update', array['name', 'event_title', 'message']),

('city_launch', 'announcement', 'city launch', 'an announcement to a city''s waitlist (hq → messages → announcements).',
 array['name', 'city', 'message'],
 '{"name": "Aarav", "city": "Jaipur", "message": "first tables are this weekend, and they''re small. go go go."}',
 '{{city}} is open 🎉',
 E'hey {{name}},\n\nyou asked to hear first: whoShowz tables are now open in **{{city}}**.\n\n{{message}}\n\n[see the tables]({{events_url}})\n\nfroggy 🐸',
 'city_launch', array['name', 'city', 'message']),

('announcement', 'announcement', 'news', 'an announcement to people who opted in to news (email only).',
 array['name'],
 '{"name": "Aarav"}',
 'news from whoShowz',
 E'hey {{name}},\n\nnew tables just dropped.\n\n[see what''s on]({{events_url}})\n\nfroggy 🐸',
 null, '{}'),

('staff_invited', 'transactional', 'hq invite', 'to a new team member when they''re added in hq (email only).',
 array['role', 'invited_by'],
 '{"role": "ops", "invited_by": "ayaan@whoshowz.in"}',
 'you''ve been added to whoShowz hq',
 E'hey,\n\n{{invited_by}} added you to **whoShowz hq** as **{{role}}**.\n\nsign in with this email address at [{{hq_url}}]({{hq_url}}): we''ll send you a code, then you''ll set up an authenticator app.\n\nif you weren''t expecting this, you can ignore it.',
 null, '{}');

-- -----------------------------------------------------------------------------
-- helpers
-- -----------------------------------------------------------------------------
-- "Tue, 8 Dec · 8:00 pm" (IST)
create or replace function private.ist_when(p timestamptz)
returns text
language sql
stable
set search_path = ''
as $$
  select case when p is null then null
              else to_char(p at time zone 'Asia/Kolkata', 'FMDy, FMDD FMMon · FMHH12:MI am') end
$$;

-- "₹299", "₹1,299.50"
create or replace function private.inr(p_paise integer)
returns text
language sql
immutable
set search_path = ''
as $$
  select case when p_paise is null then null
              when p_paise % 100 = 0 then '₹' || to_char(p_paise / 100, 'FM999,999,990')
              else '₹' || to_char(p_paise / 100.0, 'FM999,999,990.00') end
$$;

create or replace function private.person_name(p_user uuid)
returns text
language sql
stable
set search_path = ''
as $$
  select coalesce((select nullif(p.display_name, '') from public.profiles p where p.user_id = p_user), 'there')
$$;

create or replace function private.event_vars(e public.events)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select jsonb_build_object(
    'event_title', e.title,
    'event_when', private.ist_when(e.starts_at),
    'event_area', e.area,
    'event_slug', e.slug)
$$;

-- The venue a confirmed guest goes to: their final pod's venue, else the event's.
create or replace function private.guest_venue(p_booking uuid)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select coalesce(
    (select jsonb_build_object('name', v.name, 'address', v.address, 'mapUrl', v.map_url)
     from public.pod_members pm
     join public.pod_layouts pl on pl.event_id = pm.event_id and pl.status = 'final'
     join public.pods pd on pd.id = pm.pod_id
     join public.venues v on v.id = pd.venue_id
     where pm.booking_id = p_booking),
    (select private.venue_json(e) from public.bookings b join public.events e on e.id = b.event_id where b.id = p_booking))
$$;

-- Is it WhatsApp quiet time in India right now (settings → messages)?
create or replace function private.whatsapp_quiet(p_at timestamptz)
returns boolean
language sql
stable
set search_path = ''
as $$
  with t as (
    select (p_at at time zone 'Asia/Kolkata')::time as now_t,
           (private.setting('notify.whatsapp_quiet_start', '"22:00"'::jsonb) #>> '{}')::time as qs,
           (private.setting('notify.whatsapp_quiet_end', '"08:00"'::jsonb) #>> '{}')::time as qe
  )
  select case when qs = qe then false
              when qs < qe then now_t >= qs and now_t < qe
              else now_t >= qs or now_t < qe end
  from t
$$;

-- Queues one message per channel the template has switched on (or the ones asked for).
-- Returns how many were queued. Does nothing while hq has asked for silence (ws.suppress_notify).
create or replace function private.enqueue(
  p_user      uuid,
  p_template  text,
  p_vars      jsonb,
  p_dedupe    text,
  p_event     uuid default null,
  p_booking   uuid default null,
  p_campaign  uuid default null,
  p_consent   text default 'transactional',
  p_when      timestamptz default null,
  p_channels  text[] default null
)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  t private.notification_templates;
  v_n integer := 0;
  v_c integer;
  ch  text;
begin
  if p_user is null or coalesce(current_setting('ws.suppress_notify', true), '') = 'on' then
    return 0;
  end if;
  select * into t from private.notification_templates where key = p_template;
  if not found then
    return 0;
  end if;
  foreach ch in array array['email', 'whatsapp'] loop
    continue when p_channels is not null and not (ch = any (p_channels));
    continue when ch = 'email' and not t.email_enabled;
    continue when ch = 'whatsapp' and not t.whatsapp_enabled;
    insert into private.notifications (user_id, channel, template, consent, vars, event_id, booking_id, campaign_id, dedupe_key, scheduled_for)
    values (p_user, ch, p_template, p_consent, coalesce(p_vars, '{}'::jsonb) || jsonb_build_object('name', private.person_name(p_user)),
            p_event, p_booking, p_campaign, left(p_dedupe, 190) || ':' || ch, coalesce(p_when, now()))
    on conflict (dedupe_key) do nothing;
    get diagnostics v_c = row_count;
    v_n := v_n + v_c;
  end loop;
  return v_n;
end;
$$;

-- -----------------------------------------------------------------------------
-- triggers (each one swallows its own errors: messages must never block money or seats)
-- -----------------------------------------------------------------------------
create or replace function private.notify_booking_confirmed()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  e public.events;
  v jsonb;
begin
  if new.status = 'confirmed' and (tg_op = 'INSERT' or old.status is distinct from 'confirmed') then
    begin
      select * into e from public.events where id = new.event_id;
      v := private.event_vars(e) || jsonb_build_object(
        'amount', case when new.amount_paise > 0 then private.inr(new.amount_paise) else 'free' end,
        'venue_line', case
          when e.kind = 'partner' then coalesce('where: ' || (private.venue_json(e) ->> 'name')
                                                 || coalesce(', ' || (private.venue_json(e) ->> 'address'), ''), '')
          else 'the venue drops here 12 hrs before. until then, it''s a surprise 🤫' end);
      perform private.enqueue(new.user_id, 'booking_confirmed', v, 'booking_confirmed:' || new.id, new.event_id, new.id);
    exception when others then
      raise warning 'notify_booking_confirmed: % %', sqlstate, sqlerrm;
    end;
  end if;
  return null;
end;
$$;

-- "zz": fires after bookings_void_refunds and the other booking triggers
create trigger bookings_zz_notify
  after insert or update of status on public.bookings
  for each row execute function private.notify_booking_confirmed();

create or replace function private.notify_event_changed()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  r record;
  v jsonb;
begin
  begin
    -- cancelled: everyone whose seat was just voided for it (events_cancel_refunds ran first)
    if new.status = 'cancelled' and old.status = 'published' then
      for r in
        select b.id, b.user_id, p.amount_paise
        from public.bookings b
        left join public.payments p on p.booking_id = b.id and p.status <> 'captured'
        where b.event_id = new.id and b.status = 'voided' and b.void_reason = 'event_cancelled'
      loop
        v := private.event_vars(new) || jsonb_build_object(
          'reason', coalesce(new.cancel_reason, ''),
          'refund_line', case when coalesce(r.amount_paise, 0) > 0
            then 'you''ll get ' || private.inr(r.amount_paise) || ' back in full, automatically, to the way you paid (usually 5–7 working days).'
            else '' end);
        perform private.enqueue(r.user_id, 'event_cancelled', v, 'event_cancelled:' || r.id, new.id, r.id);
      end loop;
    -- moved: confirmed guests hear the new time
    elsif new.status = 'published' and old.status = 'published' and new.starts_at <> old.starts_at and new.starts_at > now() then
      for r in select b.id, b.user_id from public.bookings b where b.event_id = new.id and b.status = 'confirmed' loop
        v := private.event_vars(new) || jsonb_build_object('old_when', private.ist_when(old.starts_at));
        perform private.enqueue(r.user_id, 'event_changed', v,
          'event_changed:' || r.id || ':' || extract(epoch from new.starts_at)::bigint, new.id, r.id);
      end loop;
    end if;
  exception when others then
    raise warning 'notify_event_changed: % %', sqlstate, sqlerrm;
  end;
  return null;
end;
$$;

create trigger events_zz_notify
  after update of status, starts_at on public.events
  for each row execute function private.notify_event_changed();

create or replace function private.notify_refund()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_title text;
begin
  if new.status = 'refunded' and old.status is distinct from 'refunded' and new.user_id is not null then
    begin
      select e.title into v_title from public.bookings b join public.events e on e.id = b.event_id where b.id = new.booking_id;
      perform private.enqueue(new.user_id, 'refund_processed',
        jsonb_build_object('amount', private.inr(new.amount_paise), 'event_title', coalesce(v_title, 'your whoShowz seat'),
                           'refund_id', coalesce(new.refund_id, '')),
        'refund_processed:' || new.id, null, new.booking_id);
    exception when others then
      raise warning 'notify_refund: % %', sqlstate, sqlerrm;
    end;
  end if;
  return null;
end;
$$;

create trigger payments_zz_notify
  after update of status on public.payments
  for each row execute function private.notify_refund();

-- Pods final: guests hear their table (the venue still waits for the drop). Too late for that?
-- Then the venue drop (scheduler) is the message.
create or replace function private.notify_pods_final()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  e public.events;
  r record;
begin
  if new.status = 'final' and old.status = 'draft' then
    begin
      select * into e from public.events where id = new.event_id;
      if e.status = 'published' and e.venue_reveal_at is not null and e.venue_reveal_at > now() + interval '30 minutes' then
        for r in
          select b.id, b.user_id, coalesce(pd.table_label, pd.label) as tbl
          from public.pod_members pm
          join public.pods pd on pd.id = pm.pod_id
          join public.bookings b on b.id = pm.booking_id and b.status = 'confirmed'
          where pm.event_id = new.event_id
        loop
          perform private.enqueue(r.user_id, 'pod_assigned',
            private.event_vars(e) || jsonb_build_object('table', r.tbl, 'reveal_when', private.ist_when(e.venue_reveal_at)),
            'pod_assigned:' || r.id || ':' || new.version, e.id, r.id);
        end loop;
      end if;
    exception when others then
      raise warning 'notify_pods_final: % %', sqlstate, sqlerrm;
    end;
  end if;
  return null;
end;
$$;

create trigger pod_layouts_zz_notify
  after update of status on public.pod_layouts
  for each row execute function private.notify_pods_final();

create or replace function private.notify_staff_added()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  begin
    perform private.enqueue(new.user_id, 'staff_invited',
      jsonb_build_object('role', new.role,
                         'invited_by', coalesce((select u.email from auth.users u where u.id = new.created_by), 'the whoShowz team')),
      'staff_invited:' || new.user_id || ':' || extract(epoch from new.created_at)::bigint);
  exception when others then
    raise warning 'notify_staff_added: % %', sqlstate, sqlerrm;
  end;
  return null;
end;
$$;

create trigger staff_zz_notify
  after insert on private.staff
  for each row execute function private.notify_staff_added();

-- -----------------------------------------------------------------------------
-- announcements: who's in an audience
-- -----------------------------------------------------------------------------
create or replace function private.campaign_people(p_audience jsonb)
returns table (user_id uuid, consent text)
language sql
stable
set search_path = ''
as $$
  -- one event's confirmed guests
  select distinct b.user_id, 'transactional'
  from public.bookings b
  where p_audience ->> 'type' = 'event' and b.event_id = (p_audience ->> 'event_id')::uuid
    and b.status = 'confirmed' and b.user_id is not null
  union all
  -- a city's waitlist: everyone who picked that city in Froggy
  select p.user_id, 'waitlist'
  from public.profiles p
  join auth.users u on u.id = p.user_id and not u.is_anonymous
  where p_audience ->> 'type' = 'waitlist' and p.city_slug = p_audience ->> 'city' and p.suspended_at is null
  union all
  -- news: people who opted in (checked again when each one is sent)
  select u.id, 'marketing'
  from auth.users u
  join private.contact_prefs cp on cp.user_id = u.id
    and cp.email_marketing_opt_in_at is not null and cp.email_unsubscribed_at is null
  left join public.profiles p on p.user_id = u.id
  where p_audience ->> 'type' = 'segment' and not u.is_anonymous and p.suspended_at is null
    and (p_audience ->> 'city' is null or p.city_slug = p_audience ->> 'city')
    and (coalesce(p_audience ->> 'quiz', 'any') = 'any'
         or exists (select 1 from public.responses r where r.user_id = u.id and r.submitted_at is not null))
    and (coalesce(p_audience ->> 'booked', 'any') = 'any'
         or (p_audience ->> 'booked' = 'never'
             and not exists (select 1 from public.bookings b where b.user_id = u.id and b.status in ('confirmed', 'released', 'voided')))
         or (p_audience ->> 'booked' = 'attended'
             and exists (select 1 from public.bookings b where b.user_id = u.id and b.attendance = 'attended')))
$$;

create or replace function private.campaign_template(p_audience jsonb)
returns text
language sql
immutable
set search_path = ''
as $$
  select case p_audience ->> 'type' when 'event' then 'table_update' when 'waitlist' then 'city_launch' else 'announcement' end
$$;

-- Turns an announcement into outbox rows (at most once per person × channel).
create or replace function private.expand_campaign(p_id uuid)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  c   private.campaigns;
  e   public.events;
  v   jsonb;
  r   record;
  v_n integer := 0;
  v_people integer := 0;
begin
  select * into c from private.campaigns where id = p_id for update;
  if c.status not in ('draft', 'scheduled') then
    return 0;
  end if;
  v := jsonb_build_object('message', c.wa_text);
  if c.audience ->> 'type' = 'event' then
    select * into e from public.events where id = (c.audience ->> 'event_id')::uuid;
    v := v || private.event_vars(e);
  elsif c.audience ->> 'type' = 'waitlist' then
    v := v || jsonb_build_object('city', (select ci.name from public.cities ci where ci.slug = c.audience ->> 'city'));
  end if;
  for r in select * from private.campaign_people(c.audience) loop
    v_people := v_people + 1;
    v_n := v_n + private.enqueue(r.user_id, private.campaign_template(c.audience), v, 'campaign:' || c.id || ':' || r.user_id,
                                 e.id, null, c.id, r.consent, null, c.channels);
  end loop;
  update private.campaigns
  set status = 'sent', sent_at = now(), scheduled_for = null, recipients = v_people, updated_at = now()
  where id = p_id;
  return v_n;
end;
$$;

-- -----------------------------------------------------------------------------
-- scheduler (the per-minute job): venue drops, reminders, scheduled announcements
-- -----------------------------------------------------------------------------
create or replace function api.run_notification_scheduler()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  r        record;
  v_venue  jsonb;
  v_drops  integer := 0;
  v_remind integer := 0;
  v_camps  integer := 0;
  v_hours  integer := coalesce((private.setting('notify.reminder_hours', '24'::jsonb) #>> '{}')::integer, 24);
begin
  -- venue drops: matched events past their reveal time and not started. A guest is told once
  -- their pod is final, or straight away when the event doesn't use pods and has a venue.
  for r in
    select b.id, b.user_id, e.id as event_id, e as ev,
           coalesce(pd.table_label, pd.label) as tbl, pd.meet_note,
           pl.status as layout, exists (select 1 from public.pods x where x.event_id = e.id) as has_pods,
           pm.pod_id
    from public.events e
    join public.bookings b on b.event_id = e.id and b.status = 'confirmed' and b.user_id is not null
    left join public.pod_layouts pl on pl.event_id = e.id
    left join public.pod_members pm on pm.booking_id = b.id
    left join public.pods pd on pd.id = pm.pod_id
    where e.status = 'published' and e.kind = 'matched'
      and e.venue_reveal_at <= now() and e.starts_at > now()
      and not exists (select 1 from private.notifications n where n.booking_id = b.id and n.template = 'venue_drop')
  loop
    continue when r.has_pods and (r.layout is distinct from 'final' or r.pod_id is null);
    v_venue := private.guest_venue(r.id);
    continue when v_venue is null;
    v_drops := v_drops + private.enqueue(r.user_id, 'venue_drop',
      private.event_vars(r.ev) || jsonb_build_object(
        'venue_name', v_venue ->> 'name', 'venue_address', coalesce(v_venue ->> 'address', ''),
        'map_url', coalesce(v_venue ->> 'mapUrl', ''), 'table', coalesce(r.tbl, 'the whoShowz table'),
        'meet_note', coalesce(r.meet_note, '')),
      'venue_drop:' || r.id, r.event_id, r.id);
  end loop;

  -- reminders: for seats booked before the reminder point
  for r in
    select b.id, b.user_id, e as ev, e.id as event_id, e.kind, e.venue_reveal_at
    from public.events e
    join public.bookings b on b.event_id = e.id and b.status = 'confirmed' and b.user_id is not null
    where e.status = 'published' and e.starts_at > now() and e.starts_at <= now() + make_interval(hours => v_hours)
      and b.confirmed_at < e.starts_at - make_interval(hours => v_hours)
      and not exists (select 1 from private.notifications n where n.booking_id = b.id and n.template = 'event_reminder')
  loop
    v_venue := case when r.kind = 'partner' or r.venue_reveal_at <= now() then private.guest_venue(r.id) end;
    v_remind := v_remind + private.enqueue(r.user_id, 'event_reminder',
      private.event_vars(r.ev) || jsonb_build_object('venue_line', case
        when v_venue is not null then 'where: ' || (v_venue ->> 'name') || coalesce(', ' || (v_venue ->> 'address'), '')
        else 'the venue drops here 12 hrs before.' end),
      'event_reminder:' || r.id, r.event_id, r.id);
  end loop;

  -- announcements whose time has come
  for r in select c.id from private.campaigns c where c.status = 'scheduled' and c.scheduled_for <= now() loop
    perform private.expand_campaign(r.id);
    v_camps := v_camps + 1;
  end loop;

  return jsonb_build_object('venue_drops', v_drops, 'reminders', v_remind, 'campaigns', v_camps);
end;
$$;

-- -----------------------------------------------------------------------------
-- sending (the Edge Function): claim → send → mark
-- -----------------------------------------------------------------------------
-- Claims due messages for the channels the Edge Function can send, looks up each address, and
-- skips (for good, with a reason) any it mustn't send. WhatsApp waits out the quiet hours.
create or replace function api.claim_notifications(p_channels text[], p_limit integer default 25, p_lease_seconds integer default 300)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  n        private.notifications;
  t        private.notification_templates;
  c        private.campaigns;
  cp       private.contact_prefs;
  v_quiet  boolean := private.whatsapp_quiet(now());
  v_email  text;
  v_anon   boolean;
  v_phone  text;
  v_susp   timestamptz;
  v_to     text;
  v_skip   text;
  v_ev     public.events;
  v_out    jsonb := '[]'::jsonb;
begin
  for n in
    select x.* from private.notifications x
    where x.channel = any (p_channels)
      and (x.channel <> 'whatsapp' or not v_quiet)
      and ((x.status = 'queued' and x.scheduled_for <= now())
           or (x.status = 'sending' and x.claimed_at < now() - make_interval(secs => p_lease_seconds)))
    order by x.scheduled_for, x.created_at
    limit least(greatest(p_limit, 1), 100)
    for update skip locked
  loop
    -- a send that never reported back: give it a few more goes, then stop
    if n.status = 'sending' and n.attempts >= 5 then
      update private.notifications set status = 'failed', error = coalesce(error, 'no response from the provider'), claimed_at = null
      where id = n.id;
      continue;
    end if;

    select * into t from private.notification_templates where key = n.template;
    c := null;
    if n.campaign_id is not null then
      select * into c from private.campaigns where id = n.campaign_id;
    end if;
    select * into cp from private.contact_prefs where user_id = n.user_id;
    select u.email, u.is_anonymous into v_email, v_anon from auth.users u where u.id = n.user_id;
    select p.whatsapp_e164, p.suspended_at into v_phone, v_susp from public.profiles p where p.user_id = n.user_id;
    v_ev := null;
    if n.event_id is not null then
      select * into v_ev from public.events where id = n.event_id;
    end if;
    v_to := case n.channel when 'email' then case when v_anon then null else lower(v_email) end else v_phone end;

    v_skip := case
      when n.created_at < now() - interval '3 days' then 'expired'
      when c.id is not null and c.status = 'cancelled' then 'cancelled'
      when n.channel = 'email' and not t.email_enabled and c.id is null then 'channel_off'
      when n.channel = 'whatsapp' and (not t.whatsapp_enabled or t.wa_template is null) then 'channel_off'
      when v_to is null then 'no_address'
      when n.consent <> 'transactional' and v_susp is not null then 'suspended'
      when n.channel = 'email' and exists (select 1 from private.email_suppressions s where s.email = v_to) then 'suppressed'
      when n.channel = 'email' and n.consent <> 'transactional' and cp.email_unsubscribed_at is not null then 'unsubscribed'
      when n.channel = 'email' and n.consent = 'marketing' and cp.email_marketing_opt_in_at is null then 'no_consent'
      when n.channel = 'whatsapp' and cp.whatsapp_opt_out_at is not null then 'opted_out'
      when n.template in ('venue_drop', 'event_reminder', 'pod_assigned', 'seats_open', 'event_changed', 'table_update')
           and (v_ev.id is null or v_ev.starts_at <= now() or v_ev.status <> 'published') then 'too_late'
      when n.template in ('venue_drop', 'event_reminder', 'pod_assigned', 'event_changed') and n.booking_id is not null
           and not exists (select 1 from public.bookings b where b.id = n.booking_id and b.status = 'confirmed') then 'seat_gone'
    end;

    if v_skip is not null then
      update private.notifications set status = 'skipped', skip_reason = v_skip, claimed_at = null where id = n.id;
      continue;
    end if;

    update private.notifications set status = 'sending', claimed_at = now(), attempts = attempts + 1 where id = n.id;
    v_out := v_out || jsonb_build_array(jsonb_build_object(
      'id', n.id,
      'channel', n.channel,
      'template', n.template,
      'kind', t.kind,
      'consent', n.consent,
      'attempt', n.attempts + 1,
      'user_id', n.user_id,
      'to', v_to,
      'vars', n.vars,
      -- announcements carry their own words; everything else uses the template's
      'subject', case when c.id is not null and c.subject <> '' then c.subject else t.email_subject end,
      'body', case when c.id is not null and c.body <> '' then c.body else t.email_body end,
      'wa_template', t.wa_template,
      'wa_language', t.wa_language,
      'wa_params', to_jsonb(t.wa_params)));
  end loop;
  return v_out;
end;
$$;

-- p_result: sent (with the provider's message id) | failed (won't work: bad address, rejected
-- template) | retry (provider busy or down: back off 1, 5, 15, 60 min; failed after 5 tries)
create or replace function api.mark_notification(p_id uuid, p_result text, p_provider_id text default null, p_error text default null)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  n private.notifications;
begin
  select * into n from private.notifications where id = p_id for update;
  if not found or n.status <> 'sending' then
    return 'ignored';
  end if;
  if p_result = 'sent' then
    update private.notifications
    set status = 'sent', sent_at = now(), provider_id = left(p_provider_id, 200), error = null, claimed_at = null
    where id = p_id;
  elsif p_result = 'retry' and n.attempts < 5 then
    update private.notifications
    set status = 'queued', claimed_at = null, error = left(p_error, 300),
        scheduled_for = now() + (array[interval '1 minute', interval '5 minutes', interval '15 minutes', interval '60 minutes'])[least(n.attempts, 4)]
    where id = p_id;
    return 'retry';
  else
    update private.notifications set status = 'failed', error = left(coalesce(p_error, 'failed'), 300), claimed_at = null where id = p_id;
    return 'failed';
  end if;
  return p_result;
end;
$$;

-- Delivery receipts from Resend / WhatsApp. Never moves a message backwards (read > delivered > sent).
-- A bounce or complaint stops all email to that address; a complaint also unsubscribes them.
create or replace function api.apply_delivery_status(p_channel text, p_provider_id text, p_status text, p_detail text default null)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  n private.notifications;
  v_email text;
begin
  insert into private.delivery_webhooks (provider, last_at, last_type)
  values (case p_channel when 'email' then 'resend' else 'whatsapp' end, now(), left(p_status, 60))
  on conflict (provider) do update set last_at = excluded.last_at, last_type = excluded.last_type;

  select * into n from private.notifications where channel = p_channel and provider_id = p_provider_id for update;
  if not found then
    return 'unknown';
  end if;

  if p_status = 'delivered' and n.status = 'sent' then
    update private.notifications set status = 'delivered', delivered_at = now() where id = n.id;
  elsif p_status = 'read' and n.status in ('sent', 'delivered') then
    update private.notifications set status = 'read', delivered_at = coalesce(delivered_at, now()) where id = n.id;
  elsif p_status in ('failed', 'bounced') then
    update private.notifications set status = 'failed', error = left(coalesce(p_detail, p_status), 300) where id = n.id;
  end if;

  if p_channel = 'email' and p_status in ('bounced', 'complained') then
    select lower(u.email) into v_email from auth.users u where u.id = n.user_id;
    if v_email is not null then
      insert into private.email_suppressions (email, reason, detail)
      values (v_email, case p_status when 'bounced' then 'bounce' else 'complaint' end, left(p_detail, 300))
      on conflict (email) do nothing;
    end if;
    if p_status = 'complained' then
      insert into private.contact_prefs (user_id, email_unsubscribed_at, email_marketing_opt_in_at)
      values (n.user_id, now(), null)
      on conflict (user_id) do update set email_unsubscribed_at = now(), email_marketing_opt_in_at = null, updated_at = now();
    end if;
  end if;
  return p_status;
end;
$$;

-- A STOP reply on WhatsApp: no more WhatsApp messages to that number.
create or replace function api.whatsapp_opt_out(p_e164 text)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_n integer;
begin
  insert into private.contact_prefs (user_id, whatsapp_opt_out_at)
  select p.user_id, now() from public.profiles p where p.whatsapp_e164 = p_e164
  on conflict (user_id) do update set whatsapp_opt_out_at = now(), updated_at = now();
  get diagnostics v_n = row_count;
  return v_n;
end;
$$;

-- -----------------------------------------------------------------------------
-- contact preferences (the /unsubscribe/ page, Froggy's tick box, one-click unsubscribe)
-- -----------------------------------------------------------------------------
create or replace function api.get_contact_prefs(p_user uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'email', private.mask_email(u.email),
    'news', cp.email_marketing_opt_in_at is not null and cp.email_unsubscribed_at is null,
    'announcements', cp.email_unsubscribed_at is null,
    'hasWhatsapp', p.whatsapp_e164 is not null,
    'whatsapp', p.whatsapp_e164 is not null and cp.whatsapp_opt_out_at is null)
  from auth.users u
  left join private.contact_prefs cp on cp.user_id = u.id
  left join public.profiles p on p.user_id = u.id
  where u.id = p_user and not u.is_anonymous
$$;

-- null = leave as it is.
--   news:          the opt-in to news (new tables, events near you). On also undoes an unsubscribe.
--   announcements: off = no optional email at all (news and city launches); what's about their own
--                  seat still goes. On = back on (news stays as it was).
--   whatsapp:      off = the same as replying STOP.
create or replace function api.set_contact_prefs(p_user uuid, p_news boolean default null, p_whatsapp boolean default null,
                                                 p_announcements boolean default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not exists (select 1 from auth.users u where u.id = p_user and not u.is_anonymous) then
    raise exception using errcode = 'WS404', message = 'user_not_found';
  end if;
  insert into private.contact_prefs (user_id) values (p_user) on conflict (user_id) do nothing;
  update private.contact_prefs
  set email_marketing_opt_in_at = case when p_announcements = false then null
                                       when p_news is null then email_marketing_opt_in_at
                                       when p_news then coalesce(email_marketing_opt_in_at, now()) end,
      email_unsubscribed_at = case when p_news then null
                                   when p_announcements is null then email_unsubscribed_at
                                   when p_announcements then null else coalesce(email_unsubscribed_at, now()) end,
      whatsapp_opt_out_at = case when p_whatsapp is null then whatsapp_opt_out_at
                                 when p_whatsapp then null else coalesce(whatsapp_opt_out_at, now()) end,
      updated_at = now()
  where user_id = p_user;
  return api.get_contact_prefs(p_user);
end;
$$;

-- List-Unsubscribe (one click from the inbox): no announcements or news by email.
create or replace function api.unsubscribe_email(p_user uuid)
returns void
language sql
security definer
set search_path = ''
as $$
  insert into private.contact_prefs (user_id, email_unsubscribed_at)
  select u.id, now() from auth.users u where u.id = p_user
  on conflict (user_id) do update set email_unsubscribed_at = coalesce(private.contact_prefs.email_unsubscribed_at, now()),
                                      email_marketing_opt_in_at = null, updated_at = now()
$$;

-- -----------------------------------------------------------------------------
-- hq: outbox, templates, announcements, "seats open"
-- -----------------------------------------------------------------------------
create or replace function private.admin_notification_json(n private.notifications, p_pii boolean)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select jsonb_build_object(
    'id', n.id, 'created_at', n.created_at, 'channel', n.channel, 'template', n.template,
    'template_label', (select t.label from private.notification_templates t where t.key = n.template),
    'consent', n.consent, 'status', n.status, 'skip_reason', n.skip_reason, 'error', n.error,
    'attempts', n.attempts, 'scheduled_for', n.scheduled_for, 'sent_at', n.sent_at, 'delivered_at', n.delivered_at,
    'provider_id', n.provider_id, 'vars', n.vars,
    'user', jsonb_build_object(
      'id', n.user_id,
      'name', (select p.display_name from public.profiles p where p.user_id = n.user_id),
      'to', case n.channel
              when 'email' then (select case when p_pii then u.email else private.mask_email(u.email) end from auth.users u where u.id = n.user_id)
              else (select case when p_pii then p.whatsapp_e164 else private.mask_phone(p.whatsapp_e164) end
                    from public.profiles p where p.user_id = n.user_id) end),
    'event', case when n.event_id is not null then (select jsonb_build_object('id', e.id, 'title', e.title) from public.events e where e.id = n.event_id) end,
    'campaign', case when n.campaign_id is not null then (select jsonb_build_object('id', c.id, 'title', c.title) from private.campaigns c where c.id = n.campaign_id) end)
$$;

create or replace function api.admin_list_notifications(
  p_actor     uuid,
  p_status    text default null,
  p_channel   text default null,
  p_template  text default null,
  p_event     uuid default null,
  p_user      uuid default null,
  p_campaign  uuid default null,
  p_q         text default null,
  p_limit     integer default 50,
  p_cursor    text default null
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
begin
  perform private.assert_perm(p_actor, 'notifications.read');
  v_pii := private.has_perm(p_actor, 'users.pii');
  perform private.check_limit(p_limit);
  select * into c from private.parse_cursor(p_cursor);

  with page as (
    select n as rec, n.created_at, n.id
    from private.notifications n
    left join auth.users u on u.id = n.user_id
    left join public.profiles p on p.user_id = n.user_id
    where (p_status is null or n.status = p_status or (p_status = 'pending' and n.status in ('queued', 'sending')))
      and (p_channel is null or n.channel = p_channel)
      and (p_template is null or n.template = p_template)
      and (p_event is null or n.event_id = p_event)
      and (p_user is null or n.user_id = p_user)
      and (p_campaign is null or n.campaign_id = p_campaign)
      and (v_q is null or u.email ilike '%' || v_q || '%' or p.display_name ilike '%' || v_q || '%'
           or n.provider_id = v_q or n.id::text = v_q)
      and (p_cursor is null or (n.created_at, n.id) < (c.ts, c.id))
    order by n.created_at desc, n.id desc
    limit p_limit + 1
  ),
  numbered as (select page.*, row_number() over (order by page.created_at desc, page.id desc) as rn from page)
  select coalesce(jsonb_agg(private.admin_notification_json(x.rec, v_pii) order by x.rn) filter (where x.rn <= p_limit), '[]'::jsonb),
         max(case when x.rn = p_limit then x.created_at::text || '|' || x.id::text end),
         count(*)
  into v_items, v_next, v_n
  from numbered x;

  return jsonb_build_object('items', v_items, 'next_cursor', case when v_n > p_limit then v_next end);
end;
$$;

-- Channel health for hq: the last 7 days by channel and status, the backlog, the last receipts.
create or replace function api.admin_message_stats(p_actor uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.assert_perm(p_actor, 'notifications.read');
  return jsonb_build_object(
    'week', coalesce((
      select jsonb_object_agg(ch, counts) from (
        select x.channel as ch, jsonb_object_agg(x.status, x.n) as counts
        from (select n.channel, n.status, count(*) as n from private.notifications n
              where n.created_at > now() - interval '7 days' group by 1, 2) x
        group by x.channel) y), '{}'::jsonb),
    'pending', (select count(*) from private.notifications n where n.status in ('queued', 'sending') and n.scheduled_for <= now()),
    'oldest_pending_at', (select min(n.scheduled_for) from private.notifications n where n.status in ('queued', 'sending') and n.scheduled_for <= now()),
    'failed_24h', (select count(*) from private.notifications n where n.status = 'failed' and n.updated_at > now() - interval '24 hours'),
    'quiet_now', private.whatsapp_quiet(now()),
    'receipts', coalesce((select jsonb_object_agg(w.provider, jsonb_build_object('at', w.last_at, 'type', w.last_type))
                          from private.delivery_webhooks w), '{}'::jsonb),
    'suppressed', (select count(*) from private.email_suppressions));
end;
$$;

-- For the dashboard's "needs attention" (null without notifications.read).
create or replace function api.admin_message_attention(p_actor uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not private.has_perm(p_actor, 'notifications.read') then
    return null;
  end if;
  return jsonb_build_object(
    'failed', (select count(*) from private.notifications n where n.status = 'failed' and n.updated_at > now() - interval '24 hours'),
    'stuck', (select count(*) from private.notifications n where n.status in ('queued', 'sending') and n.scheduled_for < now() - interval '30 minutes'));
end;
$$;

create or replace function api.admin_retry_notification(p_actor uuid, p_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  n private.notifications;
begin
  perform private.assert_perm(p_actor, 'notifications.send');
  select * into n from private.notifications where id = p_id for update;
  if not found then
    raise exception using errcode = 'WS404', message = 'notification_not_found';
  end if;
  if n.status not in ('failed', 'skipped') then
    raise exception using errcode = 'WS422', message = 'not_retryable';
  end if;
  update private.notifications
  set status = 'queued', skip_reason = null, error = null, attempts = 0, claimed_at = null, scheduled_for = now(),
      created_at = case when n.skip_reason = 'expired' then now() else created_at end
  where id = p_id returning * into n;
  perform private.audit(p_actor, 'message.retry', 'notification', p_id::text, n.template || ' · ' || n.channel);
  return private.admin_notification_json(n, private.has_perm(p_actor, 'users.pii'));
end;
$$;

create or replace function private.admin_template_json(t private.notification_templates)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select jsonb_build_object(
    'key', t.key, 'kind', t.kind, 'label', t.label, 'description', t.description, 'vars', to_jsonb(t.vars), 'sample', t.sample,
    'email_enabled', t.email_enabled, 'email_subject', t.email_subject, 'email_body', t.email_body,
    'whatsapp_enabled', t.whatsapp_enabled, 'wa_template', t.wa_template, 'wa_language', t.wa_language,
    'wa_params', to_jsonb(t.wa_params), 'updated_at', t.updated_at,
    'sent_7d', (select count(*) from private.notifications n where n.template = t.key and n.status in ('sent', 'delivered', 'read')
                and n.created_at > now() - interval '7 days'))
$$;

create or replace function api.admin_list_templates(p_actor uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.assert_perm(p_actor, 'notifications.read');
  return coalesce((select jsonb_agg(private.admin_template_json(t) order by t.kind desc, t.label) from private.notification_templates t), '[]'::jsonb);
end;
$$;

-- p_patch keys (all optional): email_enabled, email_subject, email_body, whatsapp_enabled,
-- wa_template, wa_language, wa_params. Variables must be ones the template offers.
create or replace function api.admin_update_template(p_actor uuid, p_key text, p_patch jsonb, p_expected_updated_at timestamptz default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  t  private.notification_templates;
  b  jsonb;
  v_param text;
  v_used  text;
begin
  perform private.assert_perm(p_actor, 'templates.write');
  select * into t from private.notification_templates where key = p_key for update;
  if not found then
    raise exception using errcode = 'WS404', message = 'template_not_found';
  end if;
  perform private.check_fresh(t.updated_at, p_expected_updated_at);
  b := private.admin_template_json(t);

  if p_patch ? 'wa_params' then
    for v_param in select jsonb_array_elements_text(p_patch -> 'wa_params') loop
      if not (v_param = any (t.vars)) then
        raise exception using errcode = 'WS422', message = 'unknown_variable', detail = v_param;
      end if;
    end loop;
  end if;
  for v_used in
    select m[1] from regexp_matches(coalesce(p_patch ->> 'email_subject', '') || ' ' || coalesce(p_patch ->> 'email_body', ''),
                                    '\{\{\s*([a-z_]+)\s*\}\}', 'g') as m
  loop
    if not (v_used = any (t.vars || array['site_url', 'events_url', 'event_url', 'prefs_url', 'hq_url'])) then
      raise exception using errcode = 'WS422', message = 'unknown_variable', detail = v_used;
    end if;
  end loop;

  update private.notification_templates set
    email_enabled    = coalesce((p_patch ->> 'email_enabled')::boolean, email_enabled),
    email_subject    = coalesce(p_patch ->> 'email_subject', email_subject),
    email_body       = coalesce(p_patch ->> 'email_body', email_body),
    whatsapp_enabled = coalesce((p_patch ->> 'whatsapp_enabled')::boolean, whatsapp_enabled),
    wa_template      = case when p_patch ? 'wa_template' then nullif(p_patch ->> 'wa_template', '') else wa_template end,
    wa_language      = coalesce(p_patch ->> 'wa_language', wa_language),
    wa_params        = case when p_patch ? 'wa_params' then array(select jsonb_array_elements_text(p_patch -> 'wa_params')) else wa_params end,
    updated_by = p_actor, updated_at = now()
  where key = p_key
  returning * into t;
  perform private.audit(p_actor, 'template.update', 'template', p_key, t.label, b, private.admin_template_json(t));
  return private.admin_template_json(t);
end;
$$;

create or replace function private.admin_campaign_json(c private.campaigns)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select jsonb_build_object(
    'id', c.id, 'title', c.title, 'audience', c.audience, 'channels', to_jsonb(c.channels),
    'subject', c.subject, 'body', c.body, 'wa_text', c.wa_text, 'status', c.status,
    'scheduled_for', c.scheduled_for, 'sent_at', c.sent_at, 'recipients', c.recipients,
    'created_at', c.created_at, 'updated_at', c.updated_at,
    'created_by', (select u.email from auth.users u where u.id = c.created_by),
    'audience_label', case c.audience ->> 'type'
      when 'event' then coalesce((select 'guests of ' || e.title from public.events e where e.id = (c.audience ->> 'event_id')::uuid), 'an event''s guests')
      when 'waitlist' then coalesce((select ci.name || ' waitlist' from public.cities ci where ci.slug = c.audience ->> 'city'), 'a waitlist')
      else 'opted in to news' || coalesce(' · ' || (select ci.name from public.cities ci where ci.slug = c.audience ->> 'city'), '') end,
    'counts', coalesce((select jsonb_object_agg(x.status, x.n) from (
      select n.status, count(*) as n from private.notifications n where n.campaign_id = c.id group by n.status) x), '{}'::jsonb))
$$;

create or replace function api.admin_list_campaigns(p_actor uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.assert_perm(p_actor, 'notifications.read');
  return coalesce((select jsonb_agg(private.admin_campaign_json(c) order by c.created_at desc)
                   from (select * from private.campaigns order by created_at desc limit 200) c), '[]'::jsonb);
end;
$$;

create or replace function api.admin_get_campaign(p_actor uuid, p_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  c private.campaigns;
begin
  perform private.assert_perm(p_actor, 'notifications.read');
  select * into c from private.campaigns where id = p_id;
  if not found then
    raise exception using errcode = 'WS404', message = 'campaign_not_found';
  end if;
  return private.admin_campaign_json(c);
end;
$$;

-- Which channels an audience may use: news is email only; WhatsApp needs its approved template on.
create or replace function private.check_campaign(p_audience jsonb, p_channels text[])
returns void
language plpgsql
stable
set search_path = ''
as $$
begin
  if p_audience ->> 'type' = 'event' then
    if not exists (select 1 from public.events e where e.id = (p_audience ->> 'event_id')::uuid) then
      raise exception using errcode = 'WS404', message = 'event_not_found';
    end if;
  elsif p_audience ->> 'type' = 'waitlist' then
    if not exists (select 1 from public.cities ci where ci.slug = p_audience ->> 'city') then
      raise exception using errcode = 'WS404', message = 'city_not_found';
    end if;
  elsif p_audience ->> 'type' = 'segment' then
    if 'whatsapp' = any (p_channels) then
      raise exception using errcode = 'WS422', message = 'news_is_email_only';
    end if;
  else
    raise exception using errcode = 'WS422', message = 'invalid_audience';
  end if;
  if 'whatsapp' = any (p_channels) and not exists (
    select 1 from private.notification_templates t
    where t.key = private.campaign_template(p_audience) and t.whatsapp_enabled and t.wa_template is not null
  ) then
    raise exception using errcode = 'WS422', message = 'whatsapp_template_off';
  end if;
end;
$$;

-- How many people an announcement would reach, per channel (before anyone presses send).
create or replace function api.admin_campaign_audience(p_actor uuid, p_audience jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.assert_perm(p_actor, 'notifications.read');
  perform private.check_campaign(p_audience, array['email']);
  return (
    select jsonb_build_object(
      'people', count(*),
      'email', count(*) filter (where u.email is not null and not u.is_anonymous
                                and not exists (select 1 from private.email_suppressions s where s.email = lower(u.email))
                                and (x.consent = 'transactional' or cp.email_unsubscribed_at is null)),
      'whatsapp', count(*) filter (where p.whatsapp_e164 is not null and cp.whatsapp_opt_out_at is null),
      'whatsapp_template_on', exists (
        select 1 from private.notification_templates t
        where t.key = private.campaign_template(p_audience) and t.whatsapp_enabled and t.wa_template is not null))
    from private.campaign_people(p_audience) x
    join auth.users u on u.id = x.user_id
    left join public.profiles p on p.user_id = x.user_id
    left join private.contact_prefs cp on cp.user_id = x.user_id
  );
end;
$$;

-- Create (p_id null) or edit a draft. p_body: title, audience, channels, subject, body, wa_text.
create or replace function api.admin_save_campaign(p_actor uuid, p_id uuid, p_body jsonb, p_expected_updated_at timestamptz default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  c private.campaigns;
  v_channels text[] := array(select jsonb_array_elements_text(p_body -> 'channels'));
begin
  perform private.assert_perm(p_actor, 'notifications.send');
  perform private.check_campaign(p_body -> 'audience', v_channels);
  if p_id is null then
    insert into private.campaigns (title, audience, channels, subject, body, wa_text, created_by, updated_by)
    values (p_body ->> 'title', p_body -> 'audience', v_channels, coalesce(p_body ->> 'subject', ''), coalesce(p_body ->> 'body', ''),
            coalesce(p_body ->> 'wa_text', ''), p_actor, p_actor)
    returning * into c;
    perform private.audit(p_actor, 'campaign.create', 'campaign', c.id::text, c.title);
  else
    select * into c from private.campaigns where id = p_id for update;
    if not found then
      raise exception using errcode = 'WS404', message = 'campaign_not_found';
    end if;
    perform private.check_fresh(c.updated_at, p_expected_updated_at);
    if c.status <> 'draft' then
      raise exception using errcode = 'WS422', message = 'not_a_draft';
    end if;
    update private.campaigns set
      title = p_body ->> 'title', audience = p_body -> 'audience', channels = v_channels,
      subject = coalesce(p_body ->> 'subject', ''), body = coalesce(p_body ->> 'body', ''), wa_text = coalesce(p_body ->> 'wa_text', ''),
      updated_by = p_actor, updated_at = now()
    where id = p_id
    returning * into c;
    perform private.audit(p_actor, 'campaign.update', 'campaign', c.id::text, c.title);
  end if;
  return private.admin_campaign_json(c);
end;
$$;

-- Send now (p_at null or past) or schedule for later.
create or replace function api.admin_send_campaign(p_actor uuid, p_id uuid, p_at timestamptz default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  c private.campaigns;
  v_n integer;
begin
  perform private.assert_perm(p_actor, 'notifications.send');
  select * into c from private.campaigns where id = p_id for update;
  if not found then
    raise exception using errcode = 'WS404', message = 'campaign_not_found';
  end if;
  if c.status not in ('draft', 'scheduled') then
    raise exception using errcode = 'WS422', message = 'already_sent';
  end if;
  perform private.check_campaign(c.audience, c.channels);
  if p_at is not null and p_at > now() + interval '1 minute' then
    if p_at > now() + interval '60 days' then
      raise exception using errcode = 'WS422', message = 'too_far_ahead';
    end if;
    update private.campaigns set status = 'scheduled', scheduled_for = p_at, updated_by = p_actor, updated_at = now()
    where id = p_id returning * into c;
    perform private.audit(p_actor, 'campaign.schedule', 'campaign', c.id::text, c.title || ' · ' || private.ist_when(p_at));
  else
    v_n := private.expand_campaign(p_id);
    select * into c from private.campaigns where id = p_id;
    perform private.audit(p_actor, 'campaign.send', 'campaign', c.id::text, c.title || ' · ' || v_n || ' messages');
  end if;
  return private.admin_campaign_json(c);
end;
$$;

-- Scheduled → back to a draft. Already sent → whatever hasn't gone out yet is dropped.
create or replace function api.admin_cancel_campaign(p_actor uuid, p_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  c private.campaigns;
  v_n integer;
begin
  perform private.assert_perm(p_actor, 'notifications.send');
  select * into c from private.campaigns where id = p_id for update;
  if not found then
    raise exception using errcode = 'WS404', message = 'campaign_not_found';
  end if;
  if c.status = 'scheduled' then
    update private.campaigns set status = 'draft', scheduled_for = null, updated_by = p_actor, updated_at = now()
    where id = p_id returning * into c;
    perform private.audit(p_actor, 'campaign.unschedule', 'campaign', c.id::text, c.title);
  elsif c.status = 'sent' then
    update private.notifications set status = 'skipped', skip_reason = 'cancelled', claimed_at = null
    where campaign_id = p_id and status = 'queued';
    get diagnostics v_n = row_count;
    update private.campaigns set status = 'cancelled', updated_by = p_actor, updated_at = now() where id = p_id returning * into c;
    perform private.audit(p_actor, 'campaign.cancel', 'campaign', c.id::text, c.title || ' · ' || v_n || ' not sent');
  elsif c.status = 'draft' then
    delete from private.campaigns where id = p_id;
    perform private.audit(p_actor, 'campaign.delete', 'campaign', c.id::text, c.title);
    return null;
  end if;
  return private.admin_campaign_json(c);
end;
$$;

-- Sold-out event has seats again: tell everyone who tapped "notify me" (once each).
create or replace function api.admin_notify_interest(p_actor uuid, p_event uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  e public.events;
  r record;
  v_people integer := 0;
  v_free integer;
begin
  perform private.assert_perm(p_actor, 'notifications.send');
  select * into e from public.events where id = p_event for update;
  if not found then
    raise exception using errcode = 'WS404', message = 'event_not_found';
  end if;
  if e.status <> 'published' or e.booking_closes_at <= now() then
    raise exception using errcode = 'WS422', message = 'not_bookable';
  end if;
  select e.capacity - count(*) into v_free from public.bookings b
  where b.event_id = e.id and (b.status = 'confirmed' or (b.status = 'held' and b.hold_expires_at > now()));
  if v_free <= 0 then
    raise exception using errcode = 'WS422', message = 'event_full';
  end if;
  for r in
    select i.user_id from public.event_interest i
    join auth.users u on u.id = i.user_id and not u.is_anonymous
    where i.event_id = p_event and i.notified_at is null
      and not exists (select 1 from public.bookings b where b.event_id = p_event and b.user_id = i.user_id and b.status in ('held', 'confirmed'))
    for update of i
  loop
    perform private.enqueue(r.user_id, 'seats_open', private.event_vars(e), 'seats_open:' || p_event || ':' || r.user_id || ':' || extract(epoch from now())::bigint, p_event);
    update public.event_interest set notified_at = now() where event_id = p_event and user_id = r.user_id;
    v_people := v_people + 1;
  end loop;
  perform private.audit(p_actor, 'event.notify_interest', 'event', p_event::text, e.title || ': ' || v_people || ' people');
  return jsonb_build_object('notified', v_people, 'free', v_free);
end;
$$;

-- -----------------------------------------------------------------------------
-- access
-- -----------------------------------------------------------------------------
alter table private.notification_templates enable row level security;
alter table private.notifications          enable row level security;
alter table private.campaigns              enable row level security;
alter table private.contact_prefs          enable row level security;
alter table private.email_suppressions     enable row level security;
alter table private.delivery_webhooks      enable row level security;

revoke all on private.notification_templates, private.notifications, private.campaigns, private.contact_prefs,
              private.email_suppressions, private.delivery_webhooks from public, anon, authenticated;

revoke all on all functions in schema api from public, anon, authenticated;
grant execute on all functions in schema api to service_role;
revoke all on all functions in schema private from public, anon, authenticated;
