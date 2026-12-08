# whoShowz

The weekly gatherings turning strangers into friends. Made for India.

## What's in this repo

| Path | What it is |
|------|------------|
| [`site/`](site/) | The landing page, **Froggy** (the "save my seat" chat), the **events page** (`/events/`: pick a table, pay for a seat), **hq** (`/admin/`: the team's control panel, Preact), the email-preferences page and the policy pages (Vite + TypeScript). See [`site/README.md`](site/README.md). |
| [`supabase/`](supabase/) | The backend: Postgres migrations (schema, RLS, API functions, scoring, content, events, bookings, payments, staff and roles, pods, messages), the `api` Edge Function (Razorpay, Resend, WhatsApp, hq's API), auth config and email templates. |
| [`docs/admin-guide.md`](docs/admin-guide.md) | For the team: running everything from hq, the weekly routine, messages, setting up Razorpay, Resend and WhatsApp, going live, fixing payments. |
| [`tests/`](tests/) | Unit tests (Vitest) and end-to-end tests (Playwright + axe). Database tests live in `supabase/tests/`. |
| [`scripts/`](scripts/) | Image pipeline, content → migration generator, sample-events SQL, DB test runner, Supabase CLI wrapper. |
| [`knowledge-base/`](knowledge-base/) | The product content, taken from whoshowz.in. The site's copy comes from here. |
| `*.png` in the root | Design references and the source art for Froggy and the sky (not shipped; `npm run assets` exports web versions). |

## Quick start

Needs Node 22.

```
npm install
npm run dev
```

Open http://localhost:5173/ and press **save my seat**. Without Supabase settings, the dev server runs Froggy on an
in-browser **mock backend** (answers are kept in `localStorage`; any 6-digit code works except `000000`;
`taken@example.com` behaves like an existing account). The events page, http://localhost:5173/events/, runs on a
mock too: the sample tables (`supabase/content/events.sample.json`, dated from today) and a fake checkout where
you choose pay, fail or close. So does hq, http://localhost:5173/admin/: sign in as `owner@whoshowz.in` (or `ops@`,
`finance@`, `support@`, `viewer@`), code `123456`, then `123456` again for the authenticator. Its demo data lives in
the tab and starts fresh in a new one. To use the real backend, follow [Backend setup](#backend-setup).

Once `.env.local` has Supabase settings, `npm run dev` talks to that project instead. The events page then needs the
events migrations and the current `api` function deployed there (`npm run db:push`, `npm run fn:deploy`), or it can't
load any tables. To keep using the mocks, start the dev server with `VITE_FROGGY_MOCK=1` (PowerShell:
`$env:VITE_FROGGY_MOCK='1'; npm run dev`).

## Scripts

| Command | What it does |
|---------|--------------|
| `npm run dev` / `build` / `preview` | Vite dev server, production build to `dist/`, serve the build |
| `npm run typecheck` · `lint` | TypeScript and ESLint |
| `npm test` | Unit tests, including a SQL ↔ TypeScript scoring parity check on an in-process Postgres (PGlite) |
| `npm run test:db` | Applies every migration to PGlite and runs `supabase/tests/*.test.sql` (RLS, API functions, scoring). Add `-- --remote` to run them against `SUPABASE_DB_URL` inside rolled-back transactions. |
| `npm run test:fn` · `check:fn` | Deno tests and type check for the Edge Function |
| `npm run test:e2e` | Playwright (desktop + Pixel 7) against a mock-backed production build, with axe accessibility scans. First run: `npx playwright install chromium`. |
| `npm run assets` | Re-exports Froggy and the sky from the source PNGs (WebP + fallbacks) |
| `npm run assets:events` | Re-exports the default event covers (one per format) from the landing photos |
| `npm run content:migration -- <json> <YYYYMMDDHHMMSS>` | Turns a questionnaire JSON into a migration |
| `npm run events:sample-sql` | Prints SQL that adds the sample tables to a dev project as drafts (see `docs/admin-guide.md`) |
| `npm run db:push` · `fn:deploy` · `sb -- <args>` | Supabase CLI with `.env.local` loaded (see below) |

CI (`.github/workflows/ci.yml`) runs all of the above except the deploys.

## How it fits together

```
landing page ──(click "save my seat", lazy-loads)──▶ Froggy (site/src/froggy)
                                                      │  anonymous session → email 6-digit code
                                                      │  done → "show me my tables" ──▶ /events/ (picks, list, booking)
                                                      ▼                                     │ Razorpay Checkout (UPI first)
                         Supabase Auth ◀──────────────┤◀────────────────────────────────────┘
                                                      │  HTTPS + JWT
                                                      ▼
   Razorpay ──webhook──▶ Edge Function `api` (Hono + Zod) ──service role──▶ api.* SQL functions
            ◀─orders, refunds─┘   ▲ every 5 min (pg_cron)                     │ (validation, ownership,
                                  └─ jobs: refunds, missed payments           ▼  locking, scoring, seats)
                                                                         Postgres + RLS
```

- **Nobody writes tables directly.** Clients can only read their own rows (RLS); every write goes through the
  Edge Function, which verifies the JWT and calls a `security definer` function in the `api` schema with the
  caller's user id. Those functions validate everything again (ownership, option keys, select limits, the
  submit gate).
- **Scoring weights never reach the browser.** They live in `private.*`; the client gets questions and options only.
- **Questions are versioned content.** `supabase/content/questionnaire.vibe.v1.json` → a generated migration →
  `private.publish_questionnaire`. Responses stay pinned to the version they answered.
- **Saving is optimistic.** Answers save in the background through a queue that coalesces, persists to
  `localStorage`, and retries with backoff when offline, so closing the tab mid-quiz loses nothing.
- **Seats are paid, and the webhook decides.** Booking holds a seat for 15 minutes and opens Razorpay. The seat is
  confirmed by whichever arrives first: Checkout's signed response, the redirect callback, or Razorpay's webhook.
  A payment that can't buy a seat (a late payment for a full table, a double payment) is refunded automatically, and
  so is every seat when the team cancels a table. The list API is public and cacheable; picks are computed in the
  browser from the quiz result. Venues of matched tables reach only confirmed guests, 12 hours before.

## Backend setup

One-time, about 20 minutes. Use a **hosted dev project** first; repeat for production.

1. **Create a Supabase project** in **Mumbai (ap-south-1)**.
2. **Local settings.** `cp .env.example .env.local` and fill in:
   - `VITE_SUPABASE_URL`, `VITE_SUPABASE_PUBLISHABLE_KEY` (Project Settings → API).
   - `SUPABASE_ACCESS_TOKEN` (Account → Access Tokens), `SUPABASE_PROJECT_REF`, `SUPABASE_DB_PASSWORD`.
   - `SUPABASE_AUTH_SMTP_PASS`, the Resend API key (step 4).
   - `.env.local` is git-ignored. Never commit it, and never put the secret/service key in a `VITE_` variable.
3. **Link and migrate.**
   ```
   npm run sb -- link --project-ref <your-ref>
   npm run db:push
   ```
   This creates the schema, RLS policies, API functions, the v1 questionnaire and the nightly clean-up of
   abandoned anonymous accounts (pg_cron).
4. **Email sender (Resend).** Do this before step 5. Free-tier projects can't use the branded code templates
   on Supabase's built-in mailer, which also only delivers to your project's team members.
   - In Resend, add the domain `whoshowz.in` (region Tokyo), then add the records it shows in **Vercel DNS**
     (Vercel → Domains → whoshowz.in): MX + TXT on `send`, TXT on `resend._domainkey`, and optionally
     `_dmarc`. Leave the root MX and SPF records alone: they belong to Zoho Mail.
   - Once Resend shows the domain as verified, create an API key with sending access and set it as
     `SUPABASE_AUTH_SMTP_PASS` in `.env.local`. Codes are sent from `contact@whoshowz.in` (`auth.email.smtp`).
   - Resend's free plan allows 100 emails a day. Upgrade before launch.
5. **Auth settings.** `npm run sb -- config push` applies `supabase/config.jsonc`: the Resend sender, anonymous
   sign-ins on, 6-digit email codes valid for 10 minutes, the branded code emails, campus-friendly rate limits
   and the exposed `api` schema. Review the diff it shows before confirming.
6. **Deploy the API.**
   ```
   npm run sb -- secrets set ALLOWED_ORIGINS=https://www.whoshowz.in,http://localhost:5173
   npm run fn:deploy
   ```
7. **Bot protection (recommended before launch).** Create a Cloudflare Turnstile widget, set
   `VITE_TURNSTILE_SITE_KEY`, set `"enabled": true` under `auth.captcha`, and push with
   `SUPABASE_AUTH_CAPTCHA_SECRET` set.
8. **hq, payments and messages.** Follow [Setup in `docs/admin-guide.md`](docs/admin-guide.md#setup):
   - authenticator codes for hq (`config push`);
   - the first owner (`select private.grant_staff('you@whoshowz.in', 'owner')`);
   - the Razorpay keys and webhook, and the two Vault secrets for the per-minute job;
   - Resend sending and its webhook, and the unsubscribe secret;
   - the WhatsApp Cloud API with its templates.

   Each part is optional until you need it. Without Razorpay, paid tables offer "notify me". Without
   Resend or WhatsApp, messages wait in the outbox. The quiz is unaffected.

## Changing the questions

The live questionnaire is **v2** (`supabase/content/questionnaire.vibe.v2.json`: 13 India-focused questions).
To change it, copy it to a **new version** (`questionnaire.vibe.v3.json`, `"version": 3`), edit, then
`npm run content:migration -- supabase/content/questionnaire.vibe.v3.json <timestamp> --skip-cities` and
`npm run db:push`. `--skip-cities` keeps the migration from re-seeding cities, which hq edits in production.

Publishing a version archives the one before. Nobody's answers are rewritten: a response stays pinned to the
version it answered. Until someone submits the new version, their older result still counts for booking,
event picks, table drafts and hq. `/v1/me` returns it as `previous`, and Froggy offers the new questions
("maybe later" is fine).

Question kinds are `single`, `multi`, `this_or_that`, `scale`, `search` and `text`.

- `search` is a long list you type to filter. Set `allowCustom` to let people add titles that aren't listed
  (an entry that matches a listed name or `meta.aka` alias becomes that option). Use `featured` for the
  options shown before anything is typed, `maxSelect` for the cap, and `maxLength` for typed entries.
- `text` is a short free answer.
- `"required": false` makes a question skippable (label it with `skipLabel`). A skipped question never blocks
  submitting.

On `multi` and `search`, an option with `"exclusive": true` stands alone ("prefer not to say"), and options
that share a `group` replace each other. An option's tags may be a list, like a title's `genres`.

Copy that isn't questionnaire content (Froggy's greetings, errors, basics) lives in
`site/src/froggy/script.ts`. `npm test` checks that each content JSON and its migration match, and that every
Froggy action id exists. It also checks that the tags events match on stay in the events vocabulary.

## Privacy

- Under-18s are stopped at the age question, and anything they entered is deleted.
- `DELETE /v1/me` removes a person's account and everything attached to it (for DPDP requests). Their upcoming
  seats are released first. Booking and payment rows stay without the person attached, so seat counts and refunds
  still add up.
- Anonymous sessions that never finish are deleted after 30 days of inactivity.
- Logs carry request ids, never answers, emails or phone numbers.
