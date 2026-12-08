# whoShowz site: landing page, Froggy, events and hq

The landing page; **Froggy**, the mascot who runs the "save my seat" chat; the **events page**, where
people pick a table and pay for their seat; and **hq**, the team's control panel. Vite + TypeScript, one
build with several pages. The public pages use no UI framework. Only hq (`/admin/`) uses Preact, and CI
checks that it stays that way.
Fonts load from Google Fonts. Run it from the repo root (`npm run dev`); see the [root README](../README.md)
for scripts and backend setup.

## Files

| Path | What it is |
|------|------------|
| `index.html` | The landing page: all sections and copy (content comes from `../knowledge-base/`). Every "save my seat" CTA has `data-froggy`; its `href="#join"` is the no-JS fallback. |
| `events/index.html` | The events page (`/events/`). Its inline script paints the personal hero from the quiz handoff before the bundle loads. |
| `admin/index.html` | hq (`/admin/`), see below. `noindex`, with its own security headers (`vercel.json`). |
| `unsubscribe/index.html` | Email preferences (`/unsubscribe/?t=…`, linked from every email): announcements, news, WhatsApp. `src/unsubscribe/`. |
| `legal/{terms,privacy,refunds,contact}/index.html` | Policy pages, styled by `src/legal/legal.css`. **Drafts:** the `[placeholders]` need the legal entity's details. |
| `src/landing/main.ts` | Landing interactions: googly eyes, scroll reveals, stacking cards, chat sequence, mini quiz, city picker, easter eggs |
| `src/landing/styles.css` | Landing sections, one block each |
| `src/shared/base.css` | Design tokens (`--sky`, `--neon`, `--ink`), reset, clouds, toast: everything the pages and Froggy share |
| `src/shared/froggy-launcher.ts` | Lazy-loads Froggy (prefetched on hover, focus or touch, or when idle) and opens it from any `[data-froggy]` trigger or the `#save-my-seat` deep link, on any page |
| `src/shared/auth.ts` · `handoff.ts` | The one Supabase Auth client per page; what Froggy hands the events page (name, vibe, result) in `sessionStorage` for 30 minutes |
| `src/shared/http.ts` · `content.ts` | The API client shared by every page; site banners and FAQs from `/v1/content`, loaded when the page is idle |
| `src/shared/` (others) | `dom.ts` (tiny element builder, safe `*accent*` markup), `toast.ts`, `confetti.ts` |
| `src/froggy/` | The chat, loaded only on demand (see below) |
| `src/events/` | The events page (see below) |
| `assets/img/` | Landing photos; `froggy/` holds Froggy and the sky (`npm run assets`); `events/` the default event covers (`npm run assets:events`) |
| `public/og.jpg` · `sitemap.xml` | Social preview image; sitemap with the landing, events and policy pages |

## Froggy

| Path | Responsibility |
|------|----------------|
| `index.ts` | Public entry: `openFroggy({ city })`, `prefetchFroggy()`. Picks the real or mock backend. |
| `app.ts` | Controller: boot and resume, renders one step at a time, reactions, back and edit, submit, errors |
| `machine.ts` | The flow as pure functions: step order, skips, back, progress, resume point |
| `script.ts` | Froggy's lines (everything except questionnaire content, which comes from the database) |
| `sync.ts` | Optimistic save queue: coalesced, persisted, retried |
| `http.ts` · `supabase.ts` · `turnstile.ts` | API client (timeouts, retries, token refresh), Supabase Auth (anonymous → email code), bot check |
| `mock.ts` · `scoring.ts` | In-browser backend for dev and E2E (mirrors the server rules), and the TS port of the SQL scoring |
| `mascot/` | Froggy himself: one illustration plus layers (eyelids, eye effects, props, floats, comic bursts, the tongue-and-fly gag). `actions.ts` maps the content's action ids to animations. |
| `ui/` | The dialog shell, chat thread, controls (options, this-or-that, chips, battery slider, text fields, 6-box code input, house rules), progress |

Flow: greeting → name → 14 questions in 4 chapters → city, age, gender (women-only table preference for
everyone but men), languages → WhatsApp → email + 6-digit code → house rules → result card. Everything
saves as you go. Closing and coming back resumes at the same question, and answers can be changed after
submitting until the team locks the table.

Accessibility: a native modal `<dialog>` (focus trapped, Esc closes, the browser back button closes it),
Froggy's lines announced through a polite live log, focus moved to each question, number keys pick options,
and `prefers-reduced-motion` respected. Playwright runs axe on every kind of step.

When the quiz ends, "show me my tables →" saves the handoff and goes to `/events/`. Opened from the events
page instead (someone tapped "save my seat" before taking the quiz), Froggy closes back onto the same table.

## Events page

The tables for the week, Froggy's three picks for the person, and booking. The page is public; picks and
booking need the quiz. Tables are edited in hq, as described in
[`docs/admin-guide.md`](../docs/admin-guide.md).

| Path | Responsibility |
|------|----------------|
| `main.ts` | Boot and state: the handoff, loading tables and the signed-in person, URL state (`?e=<slug>` opens a table; `?booking=` returns from a redirect payment), the booking flow and its errors |
| `backend.ts` · `supabase.ts` · `mock.ts` | The backend contract; the real one (the `api` Edge Function, Razorpay Checkout); the in-browser one for dev and E2E (a fake pay / fail / close dialog) |
| `rank.ts` | The picks: who may book a table (women-only, age, language), how well it fits the quiz result, and the reasons shown on the card |
| `badges.ts` | At most one urgency badge per card, only from real numbers (sold out, closing soon, last seats, filling fast, new) |
| `filters.ts` | The date and format chips, the filters sheet, removable applied chips |
| `checkout.ts` | Loads Razorpay Checkout on demand, UPI first; redirect mode inside Instagram and Facebook's in-app browsers |
| `format.ts` · `ics.ts` · `share.ts` · `covers.ts` · `sample.ts` | India-time dates and rupees; "add to calendar"; "send to the group chat"; default photo per format; the sample tables |
| `copy.ts` | Every line on the page: Froggy's voice for browsing, plain words for money and policy |
| `ui/` | The hero and picks, the day-grouped list, the card, the detail sheet, "your next table", the "seat locked ✓" confirmation |
| `events.css` | Page styles, mobile first. From 680 px the list is a grid of days; from 900 px the sheet becomes a right-hand drawer. |

Honesty rules the code enforces: one all-in price, no fake urgency (badges come from server numbers), the
archetype mix only once three or more people are in, and the refund rule stated before anyone pays (no
refund if you cancel; 100% back, automatically, if we cancel or the table can't form).

## hq (`/admin/`)

The team's control panel: dashboard, analytics, events, pods, bookings, venues, people, payments,
messages, content and settings. It's built with Preact and signals, uses hash routes (`#/events/…`) and
stores filters in the URL. Sign-in is an email code, then an authenticator code. The session lives in
`sessionStorage`, so it never shares a key with the public pages' scripts. How to use it:
[`docs/admin-guide.md`](../docs/admin-guide.md).

| Path | Responsibility |
|------|----------------|
| `src/admin/main.tsx` · `App.tsx` | Boot, the sign-in gate and routes, each guarded by a permission |
| `backend.ts` · `http-backend.ts` · `mock/` | The backend contract; the real one (`/v1/admin/*` on the `api` function); the in-browser demo (seeded data, every role, `123456` codes), used by `npm run dev` without Supabase and by the E2E tests |
| `api.ts` · `query.ts` · `session.ts` · `router.ts` | Typed calls (validated with the same zod schemas as the server, `@shared/admin-contract.ts`), the query cache (stale-while-revalidate, invalidation by key), the signed-in staff member and their permissions, hash routing |
| `shell/` | Sign-in, sidebar, top bar, ⌘K search |
| `ui/` | The kit: data table (sorting, selection, CSV, load more), forms, drawers and dialogs, charts, toasts |
| `pages/` | One file (or folder) per screen. `messages/` previews emails with the server's own renderer (`@shared/email-render.ts`) in a sandboxed iframe. |
| `admin.css` | hq's styles: the ink sidebar and white cards, with neon kept for primary actions |

## Brand

- Colours: sky `#1B9FF5`, neon `#FFE903`, ink `#0B0B0C`, white, sampled from the reference images.
  Froggy's sky gradient is `#1397FC → #1BA1FD → #7ACCFC`, sampled from the cloud art.
- Type: **Inter Tight** black italic for display and bold for body; **Fraunces** italic for accent words.
- Froggy's style: comic. White bubbles with a 3px ink outline and a hard offset shadow; the user's replies in neon.

## Easter eggs

- Type "table" anywhere on the page.
- Click the logo five times.
- Click the giant footer wordmark.
- Open the browser console.
- Poke Froggy. Then poke him six more times.
