# whoShowz landing + quiz: research

Scope: the landing page and the Froggy quiz only. Collected 2026-12-06. Screenshots are in `cook/research/`.

## How it was collected

| Route | Used for | Result |
|---|---|---|
| Playwright, real Chromium, iPhone 14 + 1440px desktop | Our site, oddtables (page + full quiz), Timeleft, Partiful, Hinge, Duolingo, Klook "The Best You", Grail, Sweet Tape, Bato quiz | Worked. Contact sheets in `cook/research/` |
| Scrapling (Fetcher) | oddtables page text, links, quiz route; Timeleft text | Worked. Awwwards returned 502 (their side refuses this network) |
| web-fetch agent | Awwwards collections and site pages, Timeleft reviews and press, Cal AI / Noom / ConvertFlow teardowns, Partiful, Wrapped, Hinge, IKEA effect, goal gradient, waitlist loops | Worked (one 403: Timeleft help centre) |
| Web search (incl. limited to x.com / awwwards.com) | X posts, Awwwards SOTDs, SBTI, Duolingo, dark-pattern law | Worked |
| Context7 | GSAP ScrollTrigger, Motion, Lenis, Supabase Realtime, modern-screenshot | Worked |
| Reddit | User voice | **Blocked by Reddit for Anthropic's crawler.** Not bypassed (no mirrors, no fake user agents). Reddit-style voice came from Trustpilot, press, r/delhi via search |
| X post bodies | Full threads | **x.com answers 402 Payment Required** to automated readers. Search snippets used instead |

## 1. Where we stand (measured on a phone)

- **No CTA on the first screen of the phone.** Hero is headline + photo + marquee. "Save my seat" sits behind the menu. oddtables and Timeleft both have a CTA in the first screen; Grail has a floating "Join Waitlist" pill that never leaves.
- **Reward comes last.** Froggy: greeting → name → 14 questions → city, age, gender, languages → WhatsApp → email + 6-digit code → house rules → archetype. oddtables: 8 questions → archetype + 5 trait bars → contact.
- **Result can't be shared.** No share card, no invite link, no referral. Our 6 archetypes (the 2am philosopher, the chaos goblin, the group chat ceo…) are already far better names than oddtables' "The Table Spark".
- **Our hero copy is Timeleft's copy.** timeleft.com today: H1 "The weekly gatherings turning strangers into friends", H2 "No bios. No swiping. No planning. …All you need to do is show up." and CTA "Find your group". Ours: the same H1 (title tag, hero, footer), the same "no bios. no swiping. no planning." line, and "Find your group" in the design reference. The reference image's nav (Events, About, Essays, Careers, Locations, Log in, Sign up) is Timeleft's nav too. To anyone who knows Timeleft we read as a clone.
- **Bugs:** the "thanks" button next to the name field is cut off at 390px. The landing mini-quiz doesn't hand its answers to Froggy.
- **Length:** about 14,400 CSS px on a phone, with four tall 01/02/03/04 cards.
- **Price advantage unused:** we're ₹49–99 a table; oddtables is ₹1,999/month; Timeleft shows no price and its #1 complaint cluster is billing.

## 2. Competitors

### oddtables (direct, Delhi + 19 cities)
- Hero: "Six strangers. One table. Every Sunday." + "Take the quiz". Table type (Mixed / Women only / Couples / OddFounder / OddAfterWork) and city pickers in the nav.
- Quiz: 8 questions, A–D options, a "why we ask" link on each, "Question n of 8" segmented bar, tap = auto-advance.
- After Q8: "Your matching profile": archetype name, one-line description, 5 trait bars (openness, energy, depth, humour, adventure). Then "Where do we send the invitation?"
- Ritual made concrete: WhatsApp "Wednesday 4:22 PM", "Reply YES to keep your seat", venue the evening before, Sunday 7 PM.
- Weak spots: editorial beige + serif, no mascot, no share, ₹1,999/month, quiet on mobile.

### Timeleft (global leader, 4M+ claimed)
- Quiz is mandatory with no skip and no retake; a design critique calls it endless ("no option to skip").
- Anticipation: hints Tuesday, venue revealed the day before or the morning of (sources conflict); in 2024 tables saw star signs and industries as percentages.
- Trustpilot 3.1 (772 reviews; 47% 5-star, 27% 1-star). In a 40-review sample: support unresponsive or AI-only (~9), billing and cancellation (~8), matching (age, gender balance) (~6), no-shows (~4). Praise: the people (~9), the ease (~7), the restaurants (~5).
- Gaps a competitor can use: say how matching works, show the price and terms, one clear reveal timeline, a group preview after booking, a human support promise, a no-show policy.

## 3. Award references (Awwwards, opened on a phone)

| Site | Award | What to take |
|---|---|---|
| The Best You by Klook (experiencethebestyou.com) | SOTD Jun 2025, 7.44 | The quiz is a **story**: narrative beats between questions ("the plane soars… you arrive"), photo cards swiped sideways, big Next pill |
| Grail (grail-app.com) | SOTD + Developer Award, Nov 2026 | IRL-quest app waitlist. Floating "Join Waitlist" pill, game stats that go up (Charisma 88…), chaptered scroll, tilted cards |
| Sweet Tape (sweet-tape.com) | SOTD Nov 2026 | Loud playful brand, a "PULL ME" tab, giant condensed type |
| Acura Unlock Your Energy | SOTD Jan 2025 | Energy-matching quiz with result cards and share (live domain has lapsed) |
| Think & Play (quiz.bato.dev) | Nominee Oct 2026 | Lottie quiz, but **forces landscape on phones**: an anti-pattern for us |
| Burn the tickets (manychat) | Mobile of the Week | Minigame (link now 404) |
| Collection "Minigames & Playful Interactions" | 73 items | Mailchimp dumpling golf, Madbox quiz, Flecto 404 game |

## 4. What makes people share, finish and come back (with evidence)

- **Result before the ask.** ConvertFlow: the email gate is the steepest cliff; 30–50% of finishers leave there in funnels they audit; preview the result and frame the ask as delivery. Cal AI's founder: moving sign-in to the end was "the biggest by far" fix; extra questions and animated screens each raised conversion.
- **Quiz length isn't the enemy.** ConvertFlow (ecommerce): 9–12 questions converted best (11.0%) vs 1–5 (9.8%). Noom runs ~113 screens with a "calculating your plan" loader and "why we ask" lines.
- **Shareable identity.** Wrapped works on optimal distinctiveness (belonging + uniqueness). SBTI (China, Apr 2026) went viral with blunt self-roasting labels plus a radar chart; people shared plain screenshots, with no share button needed; WeChat Index searches hit 40.85M in a day.
- **Invite as the share object.** Partiful: every invite is distribution; RSVP needs no account; "Crush" reveals only if mutual; 60% of actives check weekly.
- **Waitlist that moves.** Robinhood's visible queue position that rises with referrals (about 800k invited at launch). Count a referral only after the friend confirms. Long waits hurt.
- **IKEA effect / endowed progress / goal gradient.** Effort and visible progress raise commitment; progress must be honest (LogRocket warns against false progress).
- **Mascot voice.** Duolingo's "wholesome unhinged" Duo: TikTok from 50k to 16M followers; unhinged online, warmer in-product.
- **Hinge prompts.** "I could stay up all night talking about…" style prompts; whimsy mentions up 75% in prompts.

## 5. Legal line (India)

The CCPA dark-pattern guidelines (notified 30 Nov 2023, 13 patterns) ban false urgency and scarcity, confirmshaming, drip pricing and more. Enforcement has covered BookMyShow and IndiGo; there was a self-audit advisory in June 2025. ASCI has had guidelines since 2023. So: real numbers only, no fake timers, no "2 seats left" unless true, the full price shown upfront.

## 6. Tech notes (Context7)

- **GSAP ScrollTrigger:** `normalizeScroll(true)` stops address-bar jumps but is a hybrid scroll-jack; `gsap.matchMedia()` with a reduced-motion condition. Use sparingly on phones.
- **Motion:** `motion/mini` animate is ~2.5kb with springs; `inView` for reveals. A good fit for our no-framework Vite + TS stack.
- **Lenis:** `syncTouch` is off by default because native touch already feels right; it respects reduced motion. Recommendation: no smooth-scroll library on phones.
- **Supabase Realtime:** `realtime.broadcast_changes` from a trigger to a topic can drive live per-city counts; use private channels and broadcast aggregates only.
- **modern-screenshot:** `domToBlob(node, { scale: 2, type: 'image/png' })` renders the 9:16 vibe card on the device, for `navigator.share({ files })`.

## Sources

oddtables.com · timeleft.com · ixd.prattsi.org/2025/02/design-critique-timeleft-app · trustpilot.com/review/timeleft.com · timeleft.com/post/timeleft-algorithm-the-maestro-of-your-dinners · vice.com/en/article/v7bnpb · timeout.com (Austin, Mar 2025) · awwwards.com/sites/the-best-you-by-klook · awwwards.com/sites/acura-unlock-your-energy · awwwards.com/sites/think-play-interactive-quiz · awwwards.com/websites/mobile-apps · awwwards.com/awwwards/collections/minigames-playful-interactions · grail-app.com · sweet-tape.com · partiful.com · screensdesign.com (Cal AI) · founderpath.com (Zach Yadegari) · revenuecat.com (Noom teardown; web-to-app) · convertflow.com (quiz drop-off 2026) · nogood.io (Partiful) · fortune.com (Wrapped, Dec 2025) · binghamton.edu (Wrapped) · hinge.co/newsroom/whimsy · amplitude.com (IKEA effect) · blog.logrocket.com (goal gradient) · getwaitlist.com · thegrowthlist.co · technode.com (SBTI, Apr 2026) · designtaxi.com (SBTI) · fastcompany.com, thedrum.com, campaignlive.com (Duolingo) · mondaq.com, chambers.com, consumeraffairs.nic.in (CCPA) · gsap.com, motion.dev, lenis, supabase.com, modern-screenshot docs via Context7
