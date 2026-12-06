# whoShowz landing page + Froggy

The landing page and **Froggy**, the mascot who runs the "save my seat" chat. Vite + TypeScript, no UI
framework. Fonts load from Google Fonts. Run it from the repo root (`npm run dev`); see the
[root README](../README.md) for scripts and backend setup.

## Files

| Path | What it is |
|------|------------|
| `index.html` | All sections and copy (content comes from `../knowledge-base/`). Every "save my seat" CTA has `data-froggy`; its `href="#join"` is the no-JS fallback. |
| `src/landing/main.ts` | Landing interactions: googly eyes, scroll reveals, stacking cards, chat sequence, mini quiz, city picker, easter eggs |
| `src/landing/froggy-launcher.ts` | Lazy-loads Froggy (prefetched on hover, focus or touch, or when idle) and opens it from any `[data-froggy]` trigger or the `#save-my-seat` deep link |
| `src/landing/styles.css` | Design tokens at the top (`--sky`, `--neon`, `--ink`), then one block per section |
| `src/shared/` | `dom.ts` (tiny element builder, safe `*accent*` markup), `toast.ts`, `confetti.ts` |
| `src/froggy/` | The chat, loaded only on demand (see below) |
| `assets/img/` | Landing photos; `froggy/` holds Froggy and the sky, exported by `npm run assets` |
| `public/og.jpg` | Social preview image |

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

## Brand

- Colours: sky `#1B9FF5`, neon `#F4F83A`, ink `#0B0B0C`, white, sampled from the reference images.
  Froggy's sky gradient is `#1397FC → #1BA1FD → #7ACCFC`, sampled from the cloud art.
- Type: **Inter Tight** black italic for display and bold for body; **Fraunces** italic for accent words.
- Froggy's style: comic. White bubbles with a 3px ink outline and a hard offset shadow; the user's replies in neon.

## Easter eggs

- Type "table" anywhere on the page.
- Click the logo five times.
- Click the giant footer wordmark.
- Open the browser console.
- Poke Froggy. Then poke him six more times.
