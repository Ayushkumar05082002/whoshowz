# Pending work: whoShowz handover

Snapshot: **2026-12-08**, branch `feat/admin-event-payment` at `c66f1ea` (pushed to `origin`).
Everything below was checked against the code, the test suites and the hosted Supabase project
(`dmutkecsmlxlxbtnydwq`) on that date. Read [`README.md`](README.md) for setup and
[`docs/admin-guide.md`](docs/admin-guide.md) for operations; this file only lists what is left.

---

## 1. What is already done (don't redo)

The code is feature-complete for the first launch. Remaining work is mostly **merge, deploy, configure,
legal and content**, plus a few small code gaps.

| Area | Built | Where |
|---|---|---|
| Landing page | All sections, city picker, FAQ/banners from the API, policy pages (drafts) | `site/index.html`, `site/src/landing/`, `site/legal/` |
| Froggy quiz | Questionnaire **v2** (13 questions, 5 chapters, `search` + `text` kinds, optional questions), anonymous session → email code, optimistic save queue, resume, v1 → v2 "refresh" flow, under-18 wipe | `site/src/froggy/`, `supabase/content/questionnaire.vibe.v2.json` |
| Events page | List, picks (`rank.ts`), filters, booking with 15-min holds, Razorpay Checkout (UPI first, redirect mode for in-app browsers), notify-me, "your seats", release seat, ICS, share | `site/src/events/` |
| hq (`/admin/`) | Dashboard, analytics, events editor, pods board (auto-draft), bookings, venues, people (export, delete, suspend), payments (refund, retry, attach, mark refunded), messages (outbox, announcements, templates), content, settings, audit log; RBAC (6 roles) + mandatory TOTP | `site/src/admin/` |
| API | `api` Edge Function (Hono + Zod): public, booking, payments, webhooks (Razorpay, Resend, WhatsApp), internal jobs, ~90 `/v1/admin/*` routes | `supabase/functions/api/` |
| Database | 20 migrations: schema, RLS, scoring, events, jobs (pg_cron), staff RBAC, catalog, ops, insights, notifications, questionnaire v2 | `supabase/migrations/` |

### Verified state on 2026-12-08

| Check | Result |
|---|---|
| `npm run typecheck`, `npm run lint` | ✅ clean |
| `npm test` (Vitest) | ✅ 292 / 292 |
| `npm run test:db` (PGlite, all migrations + SQL tests) | ✅ 708 / 708 |
| `npm run test:fn`, `npm run check:fn` (Deno) | ✅ 75 / 75, types OK |
| `npm run test:e2e` (Playwright + axe) | ✅ 104 / 104 (desktop + Pixel 7, mock backends) |
| Hosted migrations (`npm run sb -- migration list --remote`) | ✅ all 20 applied, **including v2** (`20261210000100`, `20261210000200`) |
| Hosted `api` function (`npm run sb -- functions list`) | version 4, deployed **2026-12-08 08:27 UTC**, before commit `c66f1ea` (see REL-3) |
| Hosted auth config (`npm run sb -- config diff`) | ✅ in sync: Resend SMTP and TOTP MFA pushed. Captcha **off**. |
| Edge Function secrets (`npm run sb -- secrets list`) | ⚠️ only `ALLOWED_ORIGINS` is set. No Razorpay, `INTERNAL_SECRET`, `SITE_URL`, Resend, unsubscribe or WhatsApp secrets. |
| `main` branch | `d2fd42a` (2026-12-06): landing page + Froggy **v1** only. The branch is 4 commits / ~36k lines ahead. |

**Not verified** (direct DB queries weren't run): whether an hq owner exists, whether the Vault secrets
exist, and whether any events are published. Check them in the Supabase SQL editor:

```sql
select role, status, count(*) from private.staff group by 1, 2;   -- OPS-4: need ≥1 active owner
select name from vault.secrets;                                    -- OPS-1: project_url, internal_secret
select status, kind, count(*) from public.events group by 1, 2;    -- LAUNCH-1
select jobname, schedule, active from cron.job;                    -- expect events-expire-holds, events-run-jobs
```

---

## 2. Blockers and critical path

```
REL-1 merge ─▶ REL-3 redeploy api ─▶ REL-2 deploy site            (fixes the live v1/v2 mismatch)
        │
        └─▶ OPS-1 jobs secret + Vault ─┬─▶ OPS-2 Razorpay (test) ─┐
            OPS-3 Resend ──────────────┤                           ├─▶ OPS-5 QA checklist ─▶ PAY-1 live keys ─▶ LAUNCH
            OPS-4 first owner ─────────┘                           │
            LEGAL-1 entity details ─▶ LEGAL-2 lawyer, LEGAL-3 CA ──┘ (Razorpay activation needs the policy pages)
```

| Blocker | Blocks | Waiting on |
|---|---|---|
| Hosted DB serves questionnaire v2, `main`'s Froggy only understands v1 kinds | Anyone taking the quiz on a site built from `main` | REL-1 → REL-3 → REL-2 |
| No `INTERNAL_SECRET` / Vault secrets | Refunds, payment reconciliation, reminders, venue drops, **every outbound message** | OPS-1 |
| No Razorpay keys | Paid booking (tables show "notify me" instead) | OPS-2, then PAY-1 |
| Legal entity details missing | Policy pages, Razorpay KYC, grievance officer | Founders (LEGAL-1) |
| No lawyer / CA sign-off | Going live with paid seats | External (LEGAL-2, LEGAL-3) |
| Meta Business verification | Any WhatsApp message | Founders (WA-1) |

---

## 3. Tasks

Priorities: **High** = needed before launch or currently broken · **Medium** = before or soon after
launch · **Low** = polish or debt.

### 3.1 Release and deployment

#### REL-1 · Merge `feat/admin-event-payment` into `main`
- **Description:** `main` has only the landing page and Froggy v1. The branch adds Resend SMTP (`880a99d`),
  NCR cities (`2871649`), events, booking, Razorpay, hq and messaging (`5822d3b`), and questionnaire v2
  (`c66f1ea`). `c66f1ea` is on `origin` (personal fork `Ayushkumar05082002/whoshowz`). The org remote
  `whoshowz` (`Whoshowz/whoshowz`) had the branch only up to `5822d3b` at the last fetch. Push the
  branch to `whoshowz`, open a PR against `Whoshowz/whoshowz:main`, and merge once CI passes.
  `gh` isn't installed on the current dev machine. Install it, or open the PR in the browser.
- **Priority:** High · **Status:** Pending · **Dependencies:** none
- **Acceptance:** all three CI jobs in `.github/workflows/ci.yml` (`web`, `edge-function`, `e2e`) are green
  on the PR; `main` contains `c66f1ea`.

#### REL-2 · Deploy the site from the merged `main` (frontend ↔ DB version skew)
- **Description:** The hosted DB already publishes questionnaire v2, so `GET /v1/questionnaire` returns the
  `favourite_titles` (`search`) and `job_title` (`text`) questions. Froggy on `main` only handles
  `single | multi | this_or_that | scale` (`site/src/froggy/app.ts` on `main`). Suppose Vercel's production
  deployment of whoshowz.in is built from `main` with `VITE_SUPABASE_URL` set to this project. Then the
  live quiz can't render those questions.
  1. In Vercel, confirm the production branch and its `VITE_SUPABASE_URL` / `VITE_SUPABASE_PUBLISHABLE_KEY`.
  2. After REL-1 and REL-3, deploy `main`.
  3. Set `VITE_SITE_URL` only if you're using a preview domain (the committed `.env` holds the default).
- **Priority:** High (possibly broken in production now) · **Status:** Pending · **Dependencies:** REL-1, REL-3
- **Acceptance:** on www.whoshowz.in, Froggy completes end to end. Search for a title, add a custom one, skip
  "job title", submit, and reach the result card. `/events/` loads tables, and `/admin/` shows the sign-in.

#### REL-3 · Redeploy the `api` Edge Function from `main`
- **Description:** Deployed version 4 (08:27 UTC, 2026-12-08) may predate `c66f1ea` (committed 16:11 UTC).
  That commit changed:
  - `supabase/functions/_shared/contract.ts`: `SaveAnswerBody`, a `strictObject`, now also accepts
    `custom`, `text` and `skip`.
  - `supabase/functions/api/app.ts`: it passes `p_custom`, `p_text` and `p_skip` to `api.save_answer`.
  - `_shared/admin-contract.ts` and `_shared/pods.ts`.

  On an older bundle, `PUT /v1/responses/:id/answers/:questionKey` with `{"skip":true}`, `{"text":…}` or
  `custom` returns 400. Run `npm run check:fn && npm run test:fn && npm run fn:deploy`.
- **Priority:** High · **Status:** Pending · **Dependencies:** REL-1 (deploy from `main`, not a dirty tree)
- **Acceptance:** `npm run sb -- functions list` shows version ≥ 5. In Froggy against the hosted project,
  skipping `job_title` saves (200) and the response submits.

### 3.2 Backend configuration (hosted project)

All steps are in [`docs/admin-guide.md` → Setup](docs/admin-guide.md#setup). Set secrets with
`npm run sb -- secrets set NAME=value`, then run `npm run fn:deploy`. Never put a secret in a `VITE_`
variable or in git.

#### OPS-1 · Turn on the per-minute job (`INTERNAL_SECRET`, `SITE_URL`, Vault)
- **Description:** pg_cron calls `private.call_jobs_endpoint()` every minute (`events-run-jobs`,
  `supabase/migrations/20261209000700_admin_infra.sql`). That function quietly returns `null` until both
  Vault secrets exist (`20261208000300_events_jobs.sql`). It POSTs to `/v1/internal/jobs/run` with
  `x-internal-secret`. That one job runs refunds, Razorpay reconciliation, the message scheduler (reminders,
  venue drops) and the outbox sender.
  1. Generate a value: `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`.
  2. `secrets set INTERNAL_SECRET=… SITE_URL=https://www.whoshowz.in`, then `npm run fn:deploy`.
  3. In the SQL editor: `select vault.create_secret('https://<ref>.supabase.co','project_url');` and
     `select vault.create_secret('<INTERNAL_SECRET>','internal_secret');`
- **Priority:** High · **Status:** Pending · **Dependencies:** REL-3
- **Acceptance:** hq → settings → system shows `events-expire-holds` and `events-run-jobs` with recent
  successful runs.

#### OPS-2 · Razorpay in test mode
- **Description:**
  1. Generate test keys and set `RAZORPAY_KEY_ID` and `RAZORPAY_KEY_SECRET`.
  2. Add a webhook to `https://<ref>.supabase.co/functions/v1/api/v1/payments/razorpay/webhook` with the
     events `payment.captured`, `order.paid`, `refund.processed` and `refund.failed`. Set its secret as
     `RAZORPAY_WEBHOOK_SECRET`.
  3. Set capture to **automatic**. Leave customer fee bearer and convenience fees off: prices are all-in.

  Until this is done, `POST /v1/bookings` returns `payments_unavailable` and the page offers "notify me".
- **Priority:** High · **Status:** Pending · **Dependencies:** OPS-1 (refunds and reconciliation run in the job)
- **Acceptance:** pay with UPI `success@razorpay` → "seat locked ✓". Close the tab on Razorpay's screen →
  the webhook still confirms the seat. Cancel the event in hq → the payment becomes `refunded` within minutes.

#### OPS-3 · Resend for the function (transactional email)
- **Description:** The domain is already verified (it's used for auth codes).
  1. Create a separate **sending-only** key and set it as `RESEND_API_KEY`.
  2. Add a webhook to `…/functions/v1/api/v1/webhooks/resend` with the events `email.delivered`,
     `email.bounced`, `email.complained` and `email.failed`. Set its secret as `RESEND_WEBHOOK_SECRET`
     (`whsec_…`).
  3. Set `UNSUBSCRIBE_SECRET` to a random 64-hex value. Changing it later breaks the links in sent emails.
  4. `EMAIL_FROM` and `EMAIL_REPLY_TO` are optional.

  Without `UNSUBSCRIBE_SECRET`, city-launch and news emails never send.
- **Priority:** High · **Status:** Pending · **Dependencies:** OPS-1
- **Acceptance:** a booking's "seat confirmed" goes `sent → delivered` in hq → messages → outbox. An
  announcement test's unsubscribe link opens `/unsubscribe/` and the change shows on the person's page.

#### OPS-4 · First hq owner
- **Description:** TOTP is already enabled on the project. Sign up once through Froggy with the owner's
  email (hq never creates accounts). Then run `select private.grant_staff('<email>', 'owner');` in the SQL
  editor. Invite the rest of the team from hq → settings → staff.
- **Priority:** High · **Status:** Pending (unverified, see §1 query) · **Dependencies:** REL-2 (so `/admin/` is deployed)
- **Acceptance:** the owner signs in at `/admin/` with the email code plus an authenticator. A `viewer`
  account sees masked contact details and no edit buttons.

#### OPS-5 · Run the dev-project QA checklist
- **Description:** Work through every item in
  [`docs/admin-guide.md` → Test it](docs/admin-guide.md#test-it-dev-project): booking, webhook-only
  confirm, hold expiry, pods → "table set", venue drop (set `venue_reveal_at` in the past), cancel →
  refunds, announcements, STOP reply, the audit log, and the Instagram in-app browser on a real Android
  phone and a real iPhone (the redirect flow).
- **Priority:** High · **Status:** Blocked · **Dependencies:** OPS-1–OPS-4. The WhatsApp items need WA-1 and WA-2.
- **Acceptance:** every box ticked. File each failure as a GitHub issue (`needs-triage`).

#### OPS-6 · Cloudflare Turnstile (bot protection)
- **Description:** The client side is already built: `site/src/froggy/turnstile.ts`, the `captchaToken`
  in `site/src/admin/http-backend.ts`, and a CSP that allows `challenges.cloudflare.com` on `/admin/`.
  `auth.captcha.enabled` is `false` in `supabase/config.jsonc`. The rate limits there are deliberately high
  for campus Wi-Fi, so Turnstile is the real defence.
  **Order matters**: first deploy the frontend with `VITE_TURNSTILE_SITE_KEY` set in Vercel. Only then set
  `"enabled": true` and run `SUPABASE_AUTH_CAPTCHA_SECRET=… npm run sb -- config push` (review
  `config diff` first). Done the other way round, every sign-in fails.
- **Priority:** Medium (before public launch) · **Status:** Pending · **Dependencies:** REL-2
- **Acceptance:** anonymous sign-in and OTP requests without a token are rejected. Froggy and hq sign-in
  work in a normal browser.

#### OPS-7 · Decide: separate production Supabase project, or promote the current one
- **Description:** There is one project (`dmutkecsmlxlxbtnydwq`, free tier). It was set up as dev, but
  the CLI labels it `production`. The README says to repeat setup for production. If a new project is
  made, run README "Backend setup" steps 1–8 and OPS-1–OPS-4 on it. Point Vercel Production at it and
  Preview at dev. If the current project is kept, upgrade it off the free tier (pausing, limits) and do
  "Going live" step 1, clearing the test data (PAY-2).
- **Priority:** Medium · **Status:** Blocked (needs a decision) · **Dependencies:** none. PAY-1 and PAY-2
  depend on it.
- **Acceptance:** the decision is written in the README. Vercel's Production and Preview env vars point at
  the intended projects.

#### OPS-8 · Raise email limits before launch
- **Description:** Resend's free plan allows 100 emails a day, and that **includes sign-in codes**.
  `auth.rate_limit.email_sent` is `100`/hour in `supabase/config.jsonc`. Upgrade Resend, then revisit that
  limit and push the config.
- **Priority:** Medium · **Status:** Pending · **Dependencies:** OPS-3

### 3.3 Payments go-live

#### PAY-1 · Razorpay live mode
- **Description:** Complete Razorpay KYC (3–4 working days; activation also checks the site's policy pages).
  1. Generate **live** keys.
  2. Create the **live** webhook (live mode has its own) with a new secret.
  3. Set the three `RAZORPAY_*` secrets and run `npm run fn:deploy`. hq's "TEST MODE" badge disappears.
- **Priority:** High · **Status:** Blocked · **Dependencies:** OPS-5, LEGAL-1, LEGAL-2, LEGAL-3, OPS-7
- **Acceptance:** make one real ₹ booking, then cancel that seat with a refund in hq. The refund reaches
  the payer.

#### PAY-2 · Clear test bookings on the production project
- **Description:** Run the SQL in [`docs/admin-guide.md` → Going live](docs/admin-guide.md#going-live)
  step 1, once, **before** the live keys go in. It deletes payments, bookings, interest, payment events and
  notifications.
- **Priority:** High · **Status:** Blocked · **Dependencies:** OPS-7, run right before PAY-1

### 3.4 WhatsApp

#### WA-1 · WhatsApp Cloud API setup
- **Description:**
  1. Meta Business verification → WhatsApp Business Account → a dedicated number with the display name
     approved.
  2. Create a system user with a permanent token. Set `WHATSAPP_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID`,
     `WHATSAPP_APP_SECRET` and `WHATSAPP_VERIFY_TOKEN`, then deploy.
  3. Point the webhook at `…/functions/v1/api/v1/webhooks/whatsapp` and subscribe to `messages`.

  Don't send WhatsApp without the app secret and verify token: STOP replies wouldn't be recorded. Until
  this is done, every message goes by email only. The landing page already promises "the venue drops on
  WhatsApp 12 hrs before" (`site/index.html`, the `join-note` under the receipts section). If WhatsApp
  isn't ready at launch, soften that line.
- **Priority:** Medium · **Status:** Blocked (Meta verification by the founders) · **Dependencies:** REL-3

#### WA-2 · Create and enable the 9 message templates
- **Description:** Create each template in
  [`docs/admin-guide.md` → Appendix A](docs/admin-guide.md#appendix-a-whatsapp-templates) exactly as
  written: name, language `en`, parameter order, category (`city_launch` is Marketing, the rest Utility).
  Once Meta approves one, switch it on in hq → messages → templates → "send on WhatsApp".
- **Priority:** Medium · **Status:** Blocked · **Dependencies:** WA-1
- **Acceptance:** a booking sends `booking_confirmed` on WhatsApp. A STOP reply makes the next message
  `skipped` ("replied STOP").

### 3.5 Froggy and user-facing features

#### FROG-1 · Self-serve "delete my account"
- **Description:** The privacy page (`site/legal/privacy/index.html`, "deleting your data") says *"you can
  delete your account and answers from froggy at any time"*. Nothing in the UI does this. The backend is
  ready:
  - `DELETE /v1/me` (`supabase/functions/api/app.ts`) calls `release_user_seats`, then deletes the auth
    user.
  - The client already has `deleteMe()` (`site/src/froggy/supabase.ts`, `site/src/froggy/mock.ts`).
  - Today its only caller is the under-18 wipe (`renderUnderage` in `site/src/froggy/app.ts`).

  To build:
  - Add an entry point for signed-in users. The answers summary screen in `app.ts` (the
    `row(LINES.askWhatsapp, …)` block) is a natural place; optionally also "your seats" on `/events/`.
  - Add a confirmation step. It must say that upcoming seats are released **without a refund**, matching
    the refund policy.
  - Put the copy in `site/src/froggy/script.ts`.
  - After deleting: sign out, clear the save queue (`sync.ts`) and the events handoff
    (`site/src/shared/handoff.ts`).
- **Priority:** Medium (DPDP promise on a public page) · **Status:** Pending · **Dependencies:** none
- **Acceptance:**
  - A new test in `tests/e2e/froggy.spec.ts` runs on the mock backend: delete, the dialog resets, and a
    reload starts fresh.
  - Against the hosted project, the user's `auth.users` row is gone and their booking rows remain without
    a `user_id`.
  - Axe passes on the confirmation step.

#### FROG-2 · Decide on WhatsApp number verification
- **Description:** The title of commit `5822d3b` says "whatsapp otp", but no WhatsApp OTP exists.
  - Froggy only checks the number's format (`toE164`, `renderWhatsapp` in `site/src/froggy/app.ts`).
  - The DB has a regex check on `whatsapp_e164` (`20261206000100_core_schema.sql`).
  - Email is the only verified identity.

  Decide whether verification is in scope. If it is, it needs a Meta *Authentication* template plus
  send/verify endpoints. If not, nothing changes.
- **Priority:** Low · **Status:** Blocked (needs a product decision) · **Dependencies:** WA-1 if built

### 3.6 Legal and compliance

#### LEGAL-1 · Fill in the policy pages and remove the DRAFT banners
- **Description:** Already filled in (2026-12-09): the contact email `contact@whoshowz.in`, the legal entity
  *Whoshowz Technologies Private Limited*, and the registered office *Sector 10, Sadar Bazar, Gurugram
  (Gurgaon), Haryana 122001, India*. These placeholders remain:
  - `site/legal/contact/index.html`: `[PHONE]`, grievance officer `[NAME]`, `[DESIGNATION]`, `[EMAIL]`,
    `[PHONE]`, and the resolution time `[N]` days.
  - `site/legal/privacy/index.html`: `[DATE]`.
  - `site/legal/refunds/index.html`: `[DATE]`.
  - `site/legal/terms/index.html`: `[DATE]`, `[LIABILITY TERMS — TO BE DRAFTED BY COUNSEL]`.

  Remove each page's `<p class="lg-draft">`. Also set the WhatsApp number in hq → settings → platform.
  The support email there already defaults to `contact@whoshowz.in` (`supabase/functions/_shared/settings.ts`).
- **Priority:** High · **Status:** Blocked (needs the grievance officer, phone and lawyer review) · **Dependencies:** none
- **Acceptance:** `git grep -nE "\[[A-Z][A-Z .—-]+\]|lg-draft" site/legal` returns nothing.

#### LEGAL-2 · Lawyer review: refund rule and privacy policy
- **Description:** The **no refund when the guest cancels** rule may conflict with Rule 4(10) of the
  Consumer Protection (E-Commerce) Rules 2020. The founders kept it pending this check. The privacy page
  also needs a DPDP Act 2023 review: consent, and the processors Razorpay, Supabase, Resend and Meta. If the
  refund rule changes, update:
  - the copy in `site/src/events/copy.ts`;
  - `site/legal/refunds/index.html`;
  - the refund rules in `docs/admin-guide.md`;
  - the `event_cancelled` template text in the admin guide's Appendix A.

  The code issues full refunds only (`/v1/admin/payments/:id/refund`).
- **Priority:** High · **Status:** Blocked (external) · **Dependencies:** LEGAL-1

#### LEGAL-3 · CA: does ₹299 include GST?
- **Description:** Prices are stored all-in (`events.price_paise`) and shown as one figure. If GST must be
  itemised or added, the event editor (`site/src/admin/pages/events/Editor.tsx`), the card copy and the
  receipts/emails change.
- **Priority:** High · **Status:** Blocked (external) · **Dependencies:** none

### 3.7 Launch content (needs the team, not code)

#### LAUNCH-1 · Publish real tables
- **Description:** Create the real events in hq (not the sample SQL). Each needs a real cover photo (16:10,
  not stock or AI) and the right age rules for drinks (Delhi 25+, Gurugram/Noida 21+). Partner events
  need a venue before they can be published. Before each table, run the weekly routine in the admin guide:
  pods → finalise before the reveal → attendance.
- **Priority:** High · **Status:** Blocked · **Dependencies:** OPS-4, PAY-1 for paid tables

#### CONTENT-1 · Landing-page numbers don't add up
- **Description:** The receipts section of `site/index.html` claims 6 dinners, 84% came back, "38
  strangers now actual friends" and 9 group chats. Six tables of six seat at most 36 people, and 9 chats
  from 6 tables is unexplained (`knowledge-base/10-gaps-and-inconsistencies.md` A5, A6). Replace them with
  real figures or reword.
- **Priority:** Medium · **Status:** Blocked (needs real numbers) · **Dependencies:** none

#### CONTENT-2 · Footer contact column is out of date
- **Description:** The landing footer's "say hi" column (`site/index.html`, `.foot-col`) shows only
  Instagram. The old "MUJ · Jaipur" line was removed on 2026-12-09, and there's still no email
  (knowledge-base B7). Add the contact email from LEGAL-1.
- **Priority:** Low · **Status:** Blocked · **Dependencies:** LEGAL-1

#### CONTENT-3 · Quiz length copy
- **Description:** `site/index.html` ("a ~4 min chat") and `site/events/index.html` ("get your picks in ~4
  min") don't match v2's `"estimatedMinutes": 3`, which Froggy's welcome screen shows. Align them.
- **Priority:** Low · **Status:** Pending · **Dependencies:** none

#### CONTENT-4 · Real café cover photo
- **Description:** `scripts/build-event-covers.mjs` uses `crowd-sky.jpg` (586 px wide, so the 800 px
  version is upscaled) as a placeholder for the `cafe` format. Add a real café photo at least 800 px wide,
  map it, and run `npm run assets:events`. Alternatively, set a cover on the category in hq → content →
  categories.
- **Priority:** Low · **Status:** Blocked (needs a photo) · **Dependencies:** none

### 3.8 Docs and technical debt

#### DOCS-1 · Stale quiz description in `site/README.md`
- **Description:** Line 45 says "14 questions in 4 chapters". v2 has **13 questions in 5 chapters**
  (personality, interests, lifestyle, conversation, social). Two of them are optional (`job_title`,
  `drinks_smoking`), and `favourite_titles` is a searchable list.
- **Priority:** Low · **Status:** Pending · **Dependencies:** none

#### DEBT-1 · Security headers for the public pages
- **Description:** `vercel.json` sets a CSP and other headers only for `/admin/` and `/unsubscribe/`. `/`,
  `/events/` and `/legal/*` send none. Add at least `X-Content-Type-Options`, `Referrer-Policy` and a
  CSP. The CSP must allow:
  - Razorpay Checkout: `checkout.razorpay.com` for scripts, and Razorpay frames;
  - Turnstile (`challenges.cloudflare.com`);
  - Google Fonts;
  - `https://*.supabase.co`;
  - the inline script in `site/events/index.html` (by hash).
- **Priority:** Low · **Status:** Pending · **Dependencies:** OPS-2 (to test Checkout under the CSP)
- **Acceptance:** on a Vercel preview, a full Razorpay test booking and the Froggy flow log no CSP
  violations.

#### DEBT-2 · Unreferenced images in the repo root
- **Description:** `image.png` (1.1 MB) and `Screenshot 2026-12-05 212031.png` (2.3 MB) aren't used by any
  script or doc. `WhoShowz Frog Mascot in Yellow Hoodie.png` and `Serene Blue Sky with Fluffy Clouds.png`
  **are** used by `scripts/build-assets.mjs`, so keep them. Move the design references to a `design/`
  folder (update the README's last table row), or delete the unused files.
- **Priority:** Low · **Status:** Pending · **Dependencies:** none

---

## 4. Dev notes for whoever picks this up

- **Mocks:** `npm run dev` without `.env.local` runs Froggy, `/events/` and hq on in-browser mocks.
  - Any 6-digit code works except `000000`.
  - hq: `owner@whoshowz.in`, code `123456` twice.
  - Use `VITE_FROGGY_MOCK=1` to force the mocks while `.env.local` is present.
- **Changing questions:** never edit a published version. Copy it to `questionnaire.vibe.v3.json`, then run
  `npm run content:migration -- <json> <timestamp> --skip-cities` and `npm run db:push` (see the README).
- **Schema changes:** forward-only migrations. Everything up to `20261210000200` is applied on the hosted
  project.
- **Local E2E on the current dev machine:** Playwright wants Chromium 1255, and only 1243 is installed.
  Run `PW_CHROMIUM_PATH="$LOCALAPPDATA/ms-playwright/chromium-1243/chrome-win64/chrome.exe" npm run test:e2e`.
  Stop any other `vite preview` of this repo first.
- **Issues:** track the tasks above as GitHub issues in `Whoshowz/whoshowz` with the triage labels in
  `docs/agents/triage-labels.md`.
