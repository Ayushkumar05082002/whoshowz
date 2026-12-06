# whoShowz

The weekly gatherings turning strangers into friends. Made for India.

## What's in this repo

| Path | What it is |
|------|------------|
| [`site/`](site/) | The landing page and **Froggy**, the "save my seat" chat (Vite + TypeScript). See [`site/README.md`](site/README.md). |
| [`supabase/`](supabase/) | The backend: Postgres migrations (schema, RLS, API functions, scoring, content), the `api` Edge Function, auth config and email templates. |
| [`tests/`](tests/) | Unit tests (Vitest) and end-to-end tests (Playwright + axe). Database tests live in `supabase/tests/`. |
| [`scripts/`](scripts/) | Image pipeline, content → migration generator, DB test runner, Supabase CLI wrapper. |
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
`taken@example.com` behaves like an existing account). To use the real backend, follow [Backend setup](#backend-setup).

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
| `npm run content:migration -- <json> <YYYYMMDDHHMMSS>` | Turns a questionnaire JSON into a migration |
| `npm run db:push` · `fn:deploy` · `sb -- <args>` | Supabase CLI with `.env.local` loaded (see below) |

CI (`.github/workflows/ci.yml`) runs all of the above except the deploys.

## How it fits together

```
landing page ──(click "save my seat", lazy-loads)──▶ Froggy (site/src/froggy)
                                                      │  anonymous session → email 6-digit code
                                                      ▼
                         Supabase Auth ◀──────────────┤
                                                      │  HTTPS + JWT
                                                      ▼
                         Edge Function `api` (Hono + Zod) ──service role──▶ api.* SQL functions
                                                                              │ (validation, ownership,
                                                                              ▼  locking, scoring)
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
8. **Team access to responses.** Sign in through Froggy once, then in the SQL editor:
   ```sql
   update auth.users set raw_app_meta_data = raw_app_meta_data || '{"role":"admin"}'
   where email = 'teammate@whoshowz.in';
   ```
   After signing in again, `GET /functions/v1/api/v1/admin/responses` (paged, filter by `city` / `status`)
   returns responses with profiles and results.

## Changing the questions

Edit a **new version** of the content (`questionnaire.vibe.v2.json`, `"version": 2`), then
`npm run content:migration -- supabase/content/questionnaire.vibe.v2.json <timestamp>` and `npm run db:push`.
Publishing v2 archives v1; people who already answered v1 keep their answers and results. Copy that isn't
questionnaire content (Froggy's greetings, errors, basics) lives in `site/src/froggy/script.ts`.
`npm test` checks that the content and its migration match and that every Froggy action id exists.

## Privacy

- Under-18s are stopped at the age question, and anything they entered is deleted.
- `DELETE /v1/me` removes a person's account and everything attached to it (for DPDP requests).
- Anonymous sessions that never finish are deleted after 30 days of inactivity.
- Logs carry request ids, never answers, emails or phone numbers.
