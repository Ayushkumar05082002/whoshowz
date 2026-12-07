# Running whoShowz from hq

**hq** is the team's control panel, at `/admin/` (https://www.whoshowz.in/admin/). It runs events, venues,
people, seats, money, pods, messages, site content and the team. Each person sees what their role
allows. Every change is written to the audit log, together with who made it.

Day-to-day work needs no Supabase Studio and no SQL. [Appendix B](#appendix-b-sql-when-hq-is-down) keeps
the SQL for the rare day hq itself is down. [Setup](#setup) covers what has to happen once per project:
payments, email, WhatsApp and the first owner.

## Getting in

**Signing in.**
1. Open `/admin/` and enter your work email.
2. Type the 6-digit code from the email.
3. Type the code from your authenticator app (Google Authenticator, 1Password, Authy…). The first time,
   hq shows a QR code to scan instead.

The session lives in that browser tab only. Closing the tab signs you out.

**Adding the team.** Go to settings → staff → invite, enter their email and pick a role. They get the
"hq invite" email and sign in as above.
- Changing a role, suspending someone or removing them happens in the same place.
- hq won't remove or demote the last owner.
- Nobody can raise their own role.

**Lost phone.** An owner (or an admin, for anyone who isn't an owner) resets the authenticator from
settings → staff. The person sets up a new one at their next sign-in.

| Role | What they can do |
|---|---|
| owner | Everything, including managing other owners. |
| admin | Everything except managing owners. |
| ops | Events, venues, pods, seats, attendance, messages, announcements, templates, site content, people (with contact details), exports. **No refunds.** |
| finance | Payments and refunds, exports and the audit log. Read-only for events, people and seats. |
| support | Helps people: edits profiles, adds notes, unlocks the quiz, gives, cancels (without refund) and moves seats. Reads payments and messages. |
| viewer | Read only. Email addresses and phone numbers are hidden. |

Settings → roles shows each role's exact permissions.

## The week

**Every morning, open the dashboard.** Its "needs attention" list shows only things a person has to act on:
- **An event below its minimum, close to booking closing.** Push it, or cancel it. Cancelled seats are
  refunded automatically.
- **Payments that need a look.** For example, a failed refund, or a payment with no seat
  (see [fixing payments](#fixing-payments)).
- **Failed messages** in the last 24 hours, and **stuck messages** (due over 30 minutes ago and still
  not sent).
- **Pods still in draft** with the venue reveal under 24 hours away. These turn red under 2 hours.
- **Events that have happened** where attendance hasn't been taken.

**Before each table:**
- Build the pods once booking closes ([pods](#pods)).
- Finalise them before the venue reveal. The venue drop goes out by itself at the reveal time, by email
  and WhatsApp.

**After each table:** take attendance on the event's guests tab (showed up / no-show). Analytics uses it.

## Events

Go to events → **new event**. The editor shows a live preview of the card as people will see it. It
also shows the times that follow from the start time: booking closes and the venue reveal. Save it as a
draft and **publish** when it's ready. Publishing puts it on `/events/` straight away.

| Field | What to know |
|---|---|
| Kind | **matched**: we pick the spot. People see the area, and the venue only reaches confirmed guests 12 hours before. **partner**: the venue and host are shown up front. A partner event can't be published without a venue. |
| When | Times are India time. Matched events close for booking 24 hours before and reveal the venue 12 hours before. Partner events close 2 hours before. If you move the start, these times move with it. |
| Where | Pick a saved venue (venues page), or type the area, then add the venue later. |
| Price | The all-in amount charged, e.g. ₹299. Never add fees at checkout. *Price note* says what's included (partner events). *Spend note* says what people pay at the venue. |
| Seats | Capacity, minimum and pod size. Below the minimum the table can't form (see below). |
| Who | **Women-only** stops men, and anyone who gave no gender in the quiz. **Languages**: guests need at least one in common with the table. **Ages**: drinks are **Delhi 25+** and **Gurugram/Noida 21+**, and the card says "ID at the door", so check it. |
| Matching | Energy and depth (−2 calm/light … 2 wild/deep), tags and the archetypes it's built for. These drive froggy's picks. |
| Cover | Upload a landscape photo of a real table: 16:10, ideally 1,600 × 1,000. hq resizes it and stores it as WebP. Without one, the category's photo is used. Don't use stock or AI images. |

**Changing an event**
- **Move it:** edit the start. Confirmed guests get "time changed".
- **Make a copy:** use **duplicate…** with a new start time. Copies start as drafts.
- **Unpublish:** only while nobody holds a seat.
- **Delete:** only for events nobody ever booked.
- **Cancel:** use **cancel event…** and give a reason.
  - Every confirmed seat is voided and **refunded in full automatically**, and open holds end.
  - Guests get "event cancelled", then "refund sent" once Razorpay confirms.
  - Untick "email and WhatsApp guests" only if you've already told them yourself.
  - A cancelled event can't be reopened. Duplicate it instead.
- **A table that can't form:** cancel the whole event as above, saying why. To let go of just some
  seats, use cancel seat → refund, with the reason *table not formed* ([seats](#seats)).

**Waitlist.** When an event is full, people can tap "notify me if a seat opens". When seats free up, use
the event's waitlist tab → **tell N seats are open**. Everyone waiting gets the "seats open" email, and
hq records who was told.

**Venues and categories.**
- Venues hold the address, map link, contacts and notes once, so events can pick them. A venue that's
  in use can only be archived.
- Categories (content → categories) are the format chips on `/events/`: label, emoji, default photo and
  order. A category that's in use can't be deleted.

**Sample tables for a dev project.** Run `npm run events:sample-sql > sample-events.sql` and paste the
output into the SQL editor.
- It inserts drafts dated from today.
- Running it twice changes nothing.
- Publish the ones you want from hq.

## Pods

Go to pods and pick the event. Its board shows a column per pod, plus "unassigned".
1. **auto-draft** splits the guests into pods of about the pod size. Every pod shares a language, ages
   are kept close, nobody is the only woman or man in a mixed pod, energy stays balanced, and no pod gets
   more than two people of the same archetype. Health chips on each pod flag anything that breaks these
   rules.
2. Move people by dragging, or with the keyboard: focus a card → "move to…".
3. Give each pod a **table** label, a **venue** (when pods sit at different places) and a meet note,
   e.g. "ask for the whoShowz table".
4. **save draft**, and come back any time. Two people editing at once is safe: the second save is told
   to reload.
5. **finalise.** Guests get "table set" (their table, not yet the venue). At the reveal time the
   scheduler sends each guest the venue drop with *their* pod's venue.

A guest whose pod isn't final doesn't get the venue drop. This is why the dashboard flags draft pods near
the reveal. To change pods after finalising, **unlock**, edit and finalise again.

## Seats

Go to bookings, or open a person or an event. Each seat has a timeline: hold → payment → confirmed →
pod → messages → refund.

- **give seat:** a free seat, e.g. for a host or a goodwill gesture. It needs a reason. The guest gets
  "seat confirmed".
- **cancel seat:**
  - **with a refund** (finance, owner or admin): pick the reason (*goodwill*, *table not formed* or
    *event cancelled*). The payment is refunded in full.
  - **without a refund:** releases the seat for someone else. This matches the policy when the guest
    cancels.
- **move:** transfers a confirmed seat to another event, and the payment goes with it.
- **showed up / no-show:** attendance.
- **resend confirmation:** sends the "seat confirmed" message again.

**Refund rules (what the site promises).**
- If a guest cancels, they get nothing back. They can let their seat go so someone else takes it.
- If **we** cancel, or the table can't form, they get **100% back automatically**.
- hq refunds are always full. For a partial refund, use the Razorpay dashboard. Refunds made there
  don't show up in hq.

## People

Find someone with the ⌘K search: name, email, phone, or a booking, order (`order_…`) or payment
(`pay_…`) id. Their page has these tabs:
- **profile:** editable.
- **quiz:** archetype, trait bars and every answer.
- **bookings, payments and messages:** every message sent to them, plus the skipped ones and why.
- **notes:** only hq sees them, but they're included in the person's data export.
- **history.**

Actions:
- **suspend:** they can't sign in or book. Unsuspend to undo.
- **unlock quiz:** lets them change answers after a table was locked.
- **export:** their data, for a DPDP request.
- **delete:** releases their upcoming seats first, then removes the account. Booking and payment rows
  stay, without the person attached, so the totals still add up.

## Fixing payments

Go to payments → **needs a look**.

| What you see | What to do |
|---|---|
| Refund failed | Read the error. Usually the Razorpay balance is too low, because refunds come out of it. Fix the cause, then **retry refund**. Each retry is a new attempt with its own idempotency key. |
| Refund due or pending for over a day | Check the payment in the Razorpay dashboard. If it's refunded there, the webhook was missed: **mark refunded…**, with Razorpay's refund id. |
| A payment with no seat | If it belongs to a seat, **attach to booking…**. If not, **refund…**. |

**"I paid but I don't see my seat."** Search the `order_…` or `pay_…` id.
- A late payment for a table that filled up is refunded automatically (*unseatable*).
- So is a second payment for the same seat (*duplicate*).
- If Razorpay's webhook was missed, the per-minute job asks Razorpay and confirms the seat once the
  hold runs out.

## Messages

Everything whoShowz sends goes through one outbox, by **email** (Resend) and **WhatsApp** (Cloud API).
Go to messages:
- **outbox:** what went out, what didn't, and why. Each message has a preview and **send again**.
- **announcements:** one message to many people.
- **templates:** the words each automatic message uses.
- The tiles on top show whether each channel is working.

**What goes out by itself:**

| Message | When | Channels |
|---|---|---|
| seat confirmed | right after payment, or a given seat | email, WhatsApp |
| reminder | 24 h before (settings → platform), for seats booked before then | email, WhatsApp |
| table set | when pods are finalised | email, WhatsApp |
| venue drop | at the venue reveal (matched tables), once the guest's pod is final | email, WhatsApp |
| time changed | when a published event's start moves | email, WhatsApp |
| event cancelled | when an event is cancelled (unless "email and WhatsApp guests" was unticked) | email, WhatsApp |
| refund sent | when Razorpay confirms a refund | email, WhatsApp |
| seats open | from hq: event → waitlist | email |
| hq invite | when someone is added to hq | email |

WhatsApp messages only go out once each template is approved by Meta and switched on in templates
([Appendix A](#appendix-a-whatsapp-templates)). Until then, each of these goes by email only.

**Who may get what.** This is enforced when each message is sent, not only when it's queued.

| Kind | Who | Email | WhatsApp |
|---|---|---|---|
| About their own seat (all of the above) | guests | always, unless the address bounced | unless they replied STOP |
| City launch | people who picked that city in Froggy (it promises this) | until they unsubscribe | unless they replied STOP |
| News | only people who ticked "also email me…" in Froggy | until they untick it or unsubscribe | never: news is email only |

Every email has a footer saying why the person got it, and a link to `/unsubscribe/`. There they can
turn off announcements, news or WhatsApp. News and city-launch emails also carry one-click unsubscribe
for mail apps.

**Outbox statuses.**
- **queued → sending → sent → delivered.** WhatsApp also shows **read**.
- **failed:** the provider refused it, or it failed 5 times. Retries wait 1, 5, 15 and 60 minutes.
  Use **send again** once the cause is fixed.
- **skipped:** not sent, on purpose. The reason is shown: no address, bounced before, unsubscribed, no
  opt-in, replied STOP, the event has started, the seat is gone, waited more than 3 days, announcement
  stopped, or account suspended.

WhatsApp never sends during quiet hours (22:00–08:00 India time, set in settings → platform). Those
messages wait until morning.

**Announcements.** Go to messages → announcements → **new announcement**.
1. **Audience.** One event's guests, a city's waitlist (city launches), or people who opted in to news.
   For news you can narrow it by city, quiz done, never booked, or came to a table. The live count shows
   how many it reaches on each channel.
2. **Channels.** News is email only. WhatsApp needs that template switched on. On WhatsApp the message
   is one line, filling the approved template.
3. Write it. The preview is the real email. **send me a test** sends it to you, marked `[test]`.
4. **send now…**, or **schedule…** (India time, up to 60 days ahead). Sending to 100 or more people asks
   you to type `send`.
5. While it's going out, **stop** drops the messages not yet sent. A scheduled one can be unscheduled
   back to a draft.

**Templates.** Each automatic message has an email subject and body, and optionally a WhatsApp template.
- The editor lists the variables it can use, like `{{name}}` and `{{event_title}}`.
- A variable that's empty for someone disappears, and so does a paragraph or link left empty.
- `**bold**` and `[text](https://…)` work in the body.
- Saving checks every `{{variable}}`. **send me a test** sends the current words to you.
- The WhatsApp half holds the approved template's name, language, and which variables fill `{{1}}`,
  `{{2}}`…, in order.

## Site content

Go to content.
- **Banners:** a dismissible card in the corner of the landing page and/or `/events/`.
  - Tone: info, promo or alert.
  - Optional city and time window, plus a link.
  - People who close it don't see it again.
- **FAQs:** the questions on the landing page and/or `/events/`, in the order you drag them. The page's
  built-in FAQ is the fallback when the list can't load.
- **Categories:** see [events](#events).

## Settings, analytics and the audit log

**Analytics.** Sign-ups, quiz completion, the booking funnel by where people started, fill rates,
attendance, revenue and refunds, and the audience mix. Filter by date range and city.

**Settings:**
- **platform:**
  - **booking open:** the kill switch. Off means no new seats: tapping "save my seat" offers "notify me when booking opens" instead.
  - New-event defaults: price, seats, minimum and pod size.
  - The reminder lead time and WhatsApp quiet hours.
  - Support email and WhatsApp.
- **cities:** each city's status (live, next or waitlist) and order.
- **system:**
  - which secrets are set (never their values);
  - Razorpay test or live mode;
  - the scheduled jobs and their last runs;
  - the outbox backlog and the last webhook from each provider.
- **audit log:** every change, with who made it and a before/after diff.

## Setup

Do everything on the **dev** project first, with Razorpay test keys.

### Secrets

Set Edge Function secrets with `npm run sb -- secrets set NAME=value`. Then run `npm run fn:deploy`, so
the function picks them up at once. Values never go in git or in a `VITE_` variable.
- hq's settings → system shows which secrets are set.
- To make a random value: `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`.

| Secret | What it's for | If it's missing |
|---|---|---|
| `ALLOWED_ORIGINS` | Sites allowed to call the API (`https://www.whoshowz.in,http://localhost:5173`) | The site can't call the API. |
| `SITE_URL` | Links in messages, and the return page after paying inside Instagram's browser | The first `https://` origin in `ALLOWED_ORIGINS` is used. |
| `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET` | Payments | Paid tables offer "notify me" instead. |
| `RAZORPAY_WEBHOOK_SECRET` | Confirms payments when the browser closes mid-payment | Payments can be missed. |
| `INTERNAL_SECRET` | The per-minute job: refunds, payment checks, the message scheduler and the sender | No refunds, no reminders, no messages. |
| `RESEND_API_KEY` | Sending email (a key with **sending access** only) | Email waits in the outbox. |
| `RESEND_WEBHOOK_SECRET` | Delivery receipts, bounces and complaints (`whsec_…`) | Bounces aren't caught, so bounced addresses keep being emailed. |
| `UNSUBSCRIBE_SECRET` | Signs the unsubscribe and preferences links (random, 64 hex). Changing it breaks the links in emails already sent. | **City launches and news don't go out**: they can't carry an unsubscribe link. Seat messages are unaffected. |
| `EMAIL_FROM`, `EMAIL_REPLY_TO` | Optional | From: `Froggy from whoShowz <contact@whoshowz.in>`, no reply-to. |
| `WHATSAPP_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID` | Sending WhatsApp | WhatsApp is off. Everything goes by email. |
| `WHATSAPP_APP_SECRET`, `WHATSAPP_VERIFY_TOKEN` | The WhatsApp webhook: receipts and STOP replies | STOP replies aren't recorded. Don't send WhatsApp without them. |
| `WHATSAPP_API_VERSION` | Optional Graph API version | `v21.0` |

### This release, in order

1. `npm run db:push`: staff and roles, catalog, pods, messages, the `media` bucket for uploads, and the
   job every minute.
2. Set the secrets above. Then run `npm run fn:deploy`.
3. **Authenticator codes for hq (auth config).**
   1. Check that `SUPABASE_AUTH_SMTP_PASS` (the Resend key) is in `.env.local`. Without it, the push
      blanks the email sender and sign-in codes stop.
   2. Run `npm run sb -- config diff` and confirm the only change is `mfa.totp`.
   3. Run `npm run sb -- config push`.
4. **The first owner:**
   1. Sign up once through Froggy with your email. hq never creates accounts.
   2. In the SQL editor, run `select private.grant_staff('you@whoshowz.in', 'owner');`
   3. Sign in at `/admin/`. Anyone who had the old `app_metadata.role = 'admin'` flag is already an owner.
5. Deploy the site (Vercel). `vercel.json` gives `/admin/` and `/unsubscribe/` their own security
   headers, and keeps them out of search engines.

### Payments (Razorpay)

1. **API keys.** In the Razorpay dashboard, switch to Test mode → Account & Settings → API keys →
   generate a key. Set `RAZORPAY_KEY_ID` and `RAZORPAY_KEY_SECRET`, plus `SITE_URL` and `INTERNAL_SECRET`.
2. **Webhook.** Account & Settings → Webhooks → add a new webhook:
   - URL: `https://<project-ref>.supabase.co/functions/v1/api/v1/payments/razorpay/webhook`
   - Secret: a long random value. Set it as `RAZORPAY_WEBHOOK_SECRET`.
   - Events: `payment.captured`, `order.paid`, `refund.processed`, `refund.failed`.
3. **Capture:** set payment capture to **automatic**.
4. **Fees: whoShowz pays them.** Don't turn on customer fee bearer or convenience fees. The price is
   all-in by law: one figure, no drip pricing.
5. **The per-minute job.** Once per project, in the SQL editor:
   ```sql
   select vault.create_secret('https://<project-ref>.supabase.co', 'project_url');
   select vault.create_secret('<the same value as INTERNAL_SECRET>', 'internal_secret');
   ```

Until the keys are set, the page still lists tables. Tapping "save my seat" on a paid table offers
"notify me when booking opens", and those requests land on the event's waitlist. Free tables and the quiz
work as normal.

### Email (Resend)

The domain is already verified for the sign-in codes (see the README).
1. **API key.** Resend → API keys → create a key with **sending access**, just for the function. A
   separate key can be revoked on its own. Set it as `RESEND_API_KEY`.
2. **Webhook.** Resend → Webhooks → add an endpoint:
   - URL: `https://<project-ref>.supabase.co/functions/v1/api/v1/webhooks/resend`
   - Events: `email.delivered`, `email.bounced`, `email.complained`, `email.failed`
   - Copy the signing secret (`whsec_…`) into `RESEND_WEBHOOK_SECRET`.
3. Set `UNSUBSCRIBE_SECRET` (random). Then run `npm run fn:deploy`.
4. **Upgrade the Resend plan before launch.** The free plan allows 100 emails a day, and that limit
   includes the sign-in codes.

### WhatsApp (Cloud API)

1. **Meta Business.** In Meta Business Manager:
   1. Verify the business.
   2. Create a WhatsApp Business Account.
   3. Add a phone number that isn't used in the WhatsApp app, and get its display name ("whoShowz")
      approved.
2. **App and token.**
   1. Create a Meta app (type Business) with the WhatsApp product.
   2. In Business settings → System users, create a system user. Give it the app and the WhatsApp
      account, with `whatsapp_business_messaging` and `whatsapp_business_management`.
   3. Generate a **permanent** token and set it as `WHATSAPP_TOKEN`.
   4. Copy the number's **Phone number ID** into `WHATSAPP_PHONE_NUMBER_ID`.
   5. Copy the app's App secret (App settings → Basic) into `WHATSAPP_APP_SECRET`.
3. **Webhook.**
   1. Pick a random verify token and set it as `WHATSAPP_VERIFY_TOKEN`.
   2. Run `npm run fn:deploy`.
   3. Then go to the app → WhatsApp → Configuration → Webhook:
      - Callback URL: `https://<project-ref>.supabase.co/functions/v1/api/v1/webhooks/whatsapp`
      - Verify token: the same value. Meta calls the URL to check it.
      - Subscribe to the **messages** field. It carries both delivery statuses and replies.
4. **Templates.** Create each template in [Appendix A](#appendix-a-whatsapp-templates) in WhatsApp
   Manager → Message templates.
   - Approval takes from minutes to a day.
   - Once one is approved, switch it on in hq → messages → templates → that message → "send on WhatsApp".
5. **Limits.** A new number starts with a low daily limit on business-started conversations. It rises
   with good quality ratings. Check it in WhatsApp Manager → phone numbers before a big send.

### Test it (dev project)

Pay with UPI ID `success@razorpay`, or Razorpay's test cards.

- [ ] Sign in to hq with an authenticator. A `viewer` sees no contact details and no edit buttons.
- [ ] Create an event with an uploaded cover, publish it, and book it. You see "seat locked ✓", and the
      "seat confirmed" email arrives. In the outbox it goes sent → delivered.
- [ ] Book, then close the tab on Razorpay's screen. The webhook still confirms the seat.
- [ ] Book, close Checkout and wait 20 minutes. The seat frees up after 15.
- [ ] Draft pods, then finalise them. "table set" arrives.
- [ ] In the SQL editor, set the event's `venue_reveal_at` to a time in the past. Within a minute, the
      venue drop arrives with the pod's venue.
- [ ] Cancel the event. Every payment becomes refunded within a few minutes, and the "event cancelled"
      and "refund sent" messages arrive.
- [ ] Send an announcement test to yourself. Use its unsubscribe link, then check the person's page shows
      the change.
- [ ] Reply STOP to a WhatsApp message. That person's next WhatsApp is skipped as "replied STOP".
- [ ] The audit log shows every step above.
- [ ] On a real Android phone and a real iPhone, open the events link inside Instagram and book. This
      uses the redirect flow.

## Going live

1. **Clear out test bookings.** Do this once, on the production project, before the live keys go in. At
   that point every payment there is test money:
   ```sql
   begin;
   delete from public.payments;
   delete from public.bookings;
   delete from public.event_interest;
   delete from private.payment_events;
   delete from private.notifications;
   commit;
   ```
2. **Live keys.** Activate the Razorpay account (KYC usually takes 3–4 working days).
   1. In Live mode, generate keys and set `RAZORPAY_KEY_ID` and `RAZORPAY_KEY_SECRET`.
   2. Create the **live** webhook (live mode has its own webhooks) with a new secret, and set
      `RAZORPAY_WEBHOOK_SECRET`.
   3. Run `npm run fn:deploy`. hq's TEST MODE badge disappears.
3. **Checklist:**
   - [ ] The legal pages are filled in: entity name, address, grievance officer, contact.
   - [ ] A lawyer has checked the no-refund rule (Rule 4(10) of the E-Commerce Rules) and the privacy
         page: what we send, consent, and Resend and Meta as processors.
   - [ ] A CA has said whether ₹299 includes GST.
   - [ ] Real tables are published, with real photos and the right age rules for drinks.
   - [ ] Vault secrets are set on production. Settings → system lists `events-expire-holds` and
         `events-run-jobs` running.
   - [ ] Settings → system shows email, email receipts and unsubscribe links set up (and WhatsApp, if
         it's ready).
   - [ ] The Resend plan is upgraded.
   - [ ] Make one real booking yourself, then cancel just your seat with a refund. The refund should
         reach you.

## Appendix A: WhatsApp templates

Create these in WhatsApp Manager → Message templates.
- Use the **name** exactly as given, with language **English (`en`)**.
- Each body's `{{1}}`, `{{2}}`… are filled in the order hq lists them (templates → the message → "parameters").
- Meta asks for a sample value for each parameter. The ones given here work.
- City launch is a **Marketing** template; the others are **Utility**.
- If you change a body here, keep its parameters in the same order.

**booking_confirmed** (Utility). Parameters: name, event title, when.
> hey {{1}}, your seat at {{2}} is locked in: {{3}}. everything you need is under "your seats" on whoshowz.in/events. see you there 🐸 froggy, whoShowz

Samples: `Aarav`, `the overthinkers' dinner`, `Tue, 8 Dec · 8:00 pm`

**event_reminder** (Utility). Parameters: name, event title, when.
> hey {{1}}, a little nudge: {{2}} is {{3}}. see you there 🐸 froggy, whoShowz

**pod_assigned** (Utility). Parameters: name, event title, table.
> hey {{1}}, we've built your table for {{2}}: you're at {{3}}. the venue drops here before the day. froggy, whoShowz

Samples: `Aarav`, `the overthinkers' dinner`, `table 2`

**venue_drop** (Utility). Parameters: name, event title, venue, address, when.
> hey {{1}}, here's your venue for {{2}}: {{3}}, {{4}}. see you on {{5}} 🐸 froggy, whoShowz

Samples: `Aarav`, `the overthinkers' dinner`, `olive & oak`, `hauz khas village, new delhi`, `Tue, 8 Dec · 8:00 pm`

**event_changed** (Utility). Parameters: name, event title, new time.
> hey {{1}}, {{2}} has moved to {{3}}. still works for you? nothing to do. if it doesn't, write to contact@whoshowz.in and we'll sort it out. froggy, whoShowz

**event_cancelled** (Utility). Parameters: name, event title, when.
> hey {{1}}, we're really sorry: we had to cancel {{2}} ({{3}}). if you paid, you get it all back, automatically, in 5–7 working days. froggy, whoShowz

**refund_processed** (Utility). Parameters: name, amount, event title.
> hey {{1}}, we've refunded {{2}} for {{3}}. it usually shows up in 5–7 working days, on the same card, UPI or account you paid with. froggy, whoShowz

Samples: `Aarav`, `₹299`, `the overthinkers' dinner`

**table_update** (Utility). Parameters: name, event title, message. Used for announcements to one event's guests.
> hey {{1}}, a note about {{2}}: {{3}} froggy, whoShowz

Samples: `Aarav`, `the overthinkers' dinner`, `we've moved to the upstairs room, same time.`

**city_launch** (Marketing). Parameters: name, city, message. Add the footer *reply STOP to opt out*.
> hey {{1}}, you asked to hear first: whoShowz tables are now open in {{2}}. {{3}} froggy

Samples: `Aarav`, `Jaipur`, `the first tables are this weekend.`

The "seats open", "news" and "hq invite" messages are email only.

## Appendix B: SQL when hq is down

Run these in the Supabase SQL editor. Changes made here skip hq's checks and the audit log, so prefer hq
whenever it's up.

```sql
-- tables closing within a day that are below min_seats
select * from private.events_needing_attention;

-- who's coming to a table
select * from private.event_roster where slug = '<slug>' order by confirmed_at;

-- money that needs a human
select * from private.payments_needing_attention;

-- holds → seats, by table and by where the booking started
select * from private.events_funnel order by starts_at desc, holds desc;

-- the outbox at a glance
select channel, status, count(*) from private.notifications
where created_at > now() - interval '7 days' group by 1, 2 order by 1, 2;
```

```sql
-- cancel a table: every confirmed seat is refunded in full and guests are told
update public.events set status = 'cancelled' where slug = '<slug>';

-- let go of one seat with a full refund (reason: goodwill | table_not_formed | event_cancelled)
update public.bookings set status = 'voided', void_reason = 'table_not_formed', ended_at = now()
where id = '<booking id>' and status = 'confirmed';

-- queue a failed refund again
update public.payments set status = 'refund_due', refund_error = null where id = '<payment id>';

-- a refund done in the Razorpay dashboard (the webhook was missed)
update public.payments set status = 'refunded', refunded_at = now() where id = '<payment id>';

-- hq access: make someone staff, or bring back an owner
select private.grant_staff('someone@whoshowz.in', 'owner');
```
