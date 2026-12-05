# whoShowz landing page

A static page built with plain HTML, CSS and JavaScript, with no build step or dependencies. Fonts load from Google Fonts.

## Run it

Open `index.html` in a browser, or serve the folder:

```
python -m http.server 8765
```

Then visit http://127.0.0.1:8765/

## Files

| Path | What it is |
|------|------------|
| `index.html` | All sections and copy (content comes from `../knowledge-base/`) |
| `css/styles.css` | Design tokens at the top (`--sky`, `--neon`, `--ink`), then one block per section |
| `js/main.js` | Interactions: googly eyes, scroll reveals, stacking cards, chat sequence, mini quiz, city picker, form pre-fill, easter eggs |
| `assets/img/` | `friends-skyward-*` (the hero photo, as JPG + WebP at 960 and 1491 px wide) is exported from "Four Friends Reaching Skyward"; `sticker-upside` and `sticker-laugh` are crops of the "Neon Sky Friends Gathering" reference (`crowd-sky` too, no longer used); the rest are the photos from whoshowz.in |

## Brand

- Colours: sky `#1B9FF5`, neon `#F4F83A`, ink `#0B0B0C`, white. These were sampled from the reference images.
- Type: **Inter Tight** black italic for display and bold for body; **Fraunces** italic for accent words.

## Waitlist form

The email and city fields submit to the existing Google Form as a pre-filled link (`usp=pp_url`). This works without JavaScript.

- `entry.443565211` is the email field.
- `entry.1001281958` is the city dropdown. Option values must match the form's labels exactly, for example `MUJ , JAIPUR` or `BANGLORE`.

If the Google Form's questions are edited, these IDs may change.

## Easter eggs

- Type "table" anywhere on the page.
- Click the logo five times.
- Click the giant footer wordmark.
- Open the browser console.
