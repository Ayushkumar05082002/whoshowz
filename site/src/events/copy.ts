/**
 * Every line on the events page. Froggy's voice for discovery; plain words for money, policy and
 * safety. `*accent*` → Fraunces italic, `**bold**` → bold (see shared/dom.ts rich()).
 */
import type { FormatDTO } from '@shared/contract.ts';
import { BUILTIN_FORMATS, type BuiltinFormat } from '@shared/rules.ts';
import type { Badge } from './badges.ts';
import { daysFrom, dayLabel, timeLabel } from './format.ts';
import type { Ineligible, Reason } from './rank.ts';

export interface FormatInfo {
  key: string;
  emoji: string;
  label: string;
  plural: string;
  /** A cover hq uploaded for the category (an event's own cover still wins). */
  coverUrl: string | null;
}

/** The built-ins, bundled so the page renders before (or without) the API's list. */
export const FORMATS: Record<BuiltinFormat, { emoji: string; label: string; plural: string }> = {
  dinner: { emoji: '🍝', label: 'dinner', plural: 'dinners' },
  drinks: { emoji: '🍹', label: 'drinks', plural: 'drinks' },
  cafe: { emoji: '☕', label: 'café', plural: 'cafés' },
  activity: { emoji: '🎨', label: 'side quest', plural: 'side quests' },
  after_party: { emoji: '🪩', label: 'after-party', plural: 'after-parties' },
};

let apiFormats: FormatDTO[] = [];

/** The formats the API sent with the events list (labels and emoji for categories added in hq). */
export function setFormats(list: FormatDTO[] | undefined): void {
  if (list?.length) apiFormats = [...list].sort((a, b) => a.sort - b.sort || a.key.localeCompare(b.key));
}

const isBuiltin = (key: string): key is BuiltinFormat => (BUILTIN_FORMATS as readonly string[]).includes(key);

/** Label, emoji and plural for any format key: the API's, else the bundled one, else a tidy fallback. */
export function formatInfo(key: string): FormatInfo {
  const api = apiFormats.find((f) => f.key === key);
  const builtin = isBuiltin(key) ? FORMATS[key] : null;
  const pretty = key.replace(/_/g, ' ');
  return {
    key,
    emoji: api?.emoji ?? builtin?.emoji ?? '✨',
    label: api?.label ?? builtin?.label ?? pretty,
    plural: api?.plural ?? builtin?.plural ?? pretty,
    coverUrl: api?.coverUrl ?? null,
  };
}

/** Every known format key in display order (the API's list once it has arrived). */
export const formatKeys = (): string[] => (apiFormats.length ? apiFormats.map((f) => f.key) : [...BUILTIN_FORMATS]);

const ARCHETYPES: Record<string, { emoji: string; plural: string }> = {
  the_spark: { emoji: '🪩', plural: 'sparks' },
  the_2am_philosopher: { emoji: '🌙', plural: '2am philosophers' },
  the_group_chat_ceo: { emoji: '📊', plural: 'group chat ceos' },
  the_chaos_goblin: { emoji: '🌶️', plural: 'chaos goblins' },
  the_comfort_blanket: { emoji: '🫂', plural: 'comfort blankets' },
  the_side_quest_scout: { emoji: '🧭', plural: 'side quest scouts' },
};

export const archetypePlural = (key: string): string =>
  ARCHETYPES[key]?.plural ?? `${key.replace(/^the_/, '').replace(/_/g, ' ')}s`;
export const archetypeEmoji = (key: string): string => ARCHETYPES[key]?.emoji ?? '✨';

const TAGS: Record<string, [string, string]> = {
  art: ['🎨', "you're into art"],
  books: ['📚', "you're a reader"],
  dance: ['💃', 'you came to dance'],
  fashion: ['👗', "you've got the fits"],
  food: ['🍜', "you're a foodie"],
  games: ['🎲', "you're into games"],
  movies: ['🎬', "you're a movie person"],
  music: ['🎶', 'music is your thing'],
  sports: ['🏸', 'you like to move'],
  tech: ['💻', 'your nerdy side'],
  travel: ['🧳', 'for the explorer in you'],
  wellness: ['🧘', 'good for the soul'],
  cozy: ['🕯️', 'cosy is your scene'],
  creative: ['🖌️', 'your creative side'],
  nightlife: ['🌃', 'night owl approved'],
  outdoors: ['🌿', 'gets you outside'],
  crew: ['👯', 'made for a crew'],
  friends: ['💛', "you're here for friends"],
  fun: ['🎉', "you're here for fun"],
  network: ['🤝', 'good people to know'],
  new_city: ['🗺️', 'new-in-town friendly'],
  romance: ['💘', 'sparks may fly'],
  chill: ['🧊', 'a chill table'],
  diverse: ['🌈', 'a mixed bunch, like you like'],
  hype: ['📣', 'a high-energy table'],
  similar: ['🪞', 'people on your wavelength'],
};

const LANGUAGE_NAMES: Record<string, string> = { english: 'english', hindi: 'hindi', punjabi: 'punjabi', urdu: 'urdu' };

export function reasonText(r: Reason): string {
  switch (r.kind) {
    case 'archetype':
      return `${archetypeEmoji(r.key)} built for ${archetypePlural(r.key)}`;
    case 'women_only':
      return '💛 women-only, like you asked';
    case 'tag': {
      const [emoji, line] = TAGS[r.tag] ?? ['✨', `into ${r.tag.replace(/_/g, ' ')}`];
      return `${emoji} ${line}`;
    }
    case 'depth':
      return '🗣 a deep-talk table';
    case 'energy':
      return r.high ? '⚡ matches your energy' : '🌿 matches your pace';
    case 'language':
      return `🗺 ${r.languages.map((l) => LANGUAGE_NAMES[l] ?? l).join(' + ')} table`;
  }
}

export const INELIGIBLE: Record<Ineligible, string> = {
  women_only: "this one's a women-only table 💛",
  age: "this one's for a different age group",
  language: "this table speaks a language you didn't pick",
};

export function badgeText(b: Badge, now: number): string {
  switch (b.kind) {
    case 'sold_out':
      return 'sold out';
    case 'closing':
      return daysFrom(b.at, now) === 0 ? `booking closes ${timeLabel(b.at)}` : `booking closes ${dayLabel(b.at, now)} ${timeLabel(b.at)}`;
    case 'seats_left':
      return b.n === 1 ? 'last seat' : `${b.n} seats left`;
    case 'filling':
      return 'filling fast';
    case 'new':
      return 'new';
  }
}

const CITY_NAMES: Record<string, string> = {
  'new-delhi-ncr': 'new delhi ncr',
  gurgaon: 'gurgaon',
  jaipur: 'jaipur',
  bangalore: 'bangalore',
};
export const cityLabel = (slug: string): string => CITY_NAMES[slug] ?? slug.replace(/-/g, ' ');

export const COPY = {
  heroPublicKicker: 'this week in {city}',
  heroPublicTitle: 'tables worth *showing up* for',
  heroPublicSub: 'dinners, drinks & side quests with five strangers froggy matched to you. one price, all-in.',
  heroPersonalKicker: "froggy's picks · {city}",
  /** After "{name}, " — site/events/index.html paints the same line from the quiz handoff. */
  heroPersonalTitle: 'your people are *out there* 👀',
  heroQuizTitle: 'get your picks in ~4 min',
  heroQuizBody: "answer froggy's vibe check and we'll show you the tables you'd actually click at.",
  heroQuizCta: 'take the vibe check →',
  heroResumeTitle: "you're {n}/{total} in",
  heroResumeBody: 'finish the vibe check to unlock your picks (and your seat).',
  heroResumeCta: 'finish my vibe check →',
  heroPersonalSub: 'froggy picked these for you. tap one, lock your seat — your table builds itself.',
  heroNoPicks: "nothing that's quite *you* this fortnight — browse everything below, or check back soon 🐸",
  heroVibeKick: 'your vibe',
  heroWaitCity: "froggy hasn't hopped to *{city}* yet — you're on the list. visiting delhi? these are open to you.",
  picksKick: "froggy's pick for you",
  picksMore: 'also for you',
  picksTitle: "froggy's picks for you",
  picksLoading: 'froggy is picking your tables…',
  notMyVibe: 'not my vibe',
  notMyVibeDone: "got it — froggy won't push that one 🐸",
  showAll: 'show hidden tables ({n})',
  froggyDoneHere: 'show me my picks →',
  afterQuiz: "you're all set 🐸 now lock your seat",
  howFroggyMatches: 'how froggy matches',
  howFroggyMatchesBody:
    'we balance every table on energy, depth, age and language from your vibe check — never on looks. you meet five people froggy thinks you’ll click with.',

  trust: ['public venues', 'balanced tables', 'women-only tables', 'one price, all-in'],

  filterAll: 'all',
  filterToday: 'today',
  filterTomorrow: 'tomorrow',
  filterWeekend: 'this weekend',
  filtersMore: 'filters',
  filtersTitle: 'filters',
  filtersWomenOnly: 'women-only tables',
  filtersHideSoldOut: 'hide sold-out tables',
  filtersLanguage: 'table language',
  filtersAnyLanguage: 'any',
  filtersApply: 'show {n} tables',
  filtersApplyOne: 'show 1 table',
  filtersApplyNone: 'no tables match',
  filtersClear: 'clear all',
  results: '{n} tables',
  resultsOne: '1 table',
  showNextWeek: 'show next week →',
  emptyDay: 'nothing on {day} yet — try {next}?',
  emptyFilters: 'no tables match those filters 🫥',
  emptyAll: "no tables up yet — froggy's setting some up. check back soon 🐸",
  clearFilters: 'clear filters',
  loadFailed: "froggy couldn't load the tables just now — give it a moment and try again 🐸",
  loadNetwork: "froggy couldn't reach the tables — check your connection, then try again.",
  retry: 'try again',

  cardCta: 'save my seat',
  cardSoldOut: 'notify me',
  cardClosed: 'booking closed',
  cardYoureIn: "you're in ✓",
  cardHeld: 'finish paying',
  cardDetails: 'see details',
  cardMatchedWhere: 'exact spot drops 12 h before',
  cardHostedBy: 'hosted by {host}',
  cardFirstSix: 'be one of the first 6 👀',
  cardAlreadyIn: 'already in:',
  cardPods: 'pods of {n} inside',
  cardAge: '{age} · ID at the door',
  allIn: 'all-in',

  sheetWhy: 'why froggy picked this',
  sheetAllIn: '{price} all-in',
  sheetAllInSeat: 'your seat at a table of ~{n}, matched on vibe',
  sheetAllInDeck: "froggy's icebreakers, so nobody has to go first",
  sheetAllInPartner: 'your spot in a pod of ~{n}, matched on vibe',
  sheetWhere: 'where',
  sheetWhereMatched: '{area} — the exact spot drops {when}, here and on whatsapp',
  sheetMap: 'open in maps',
  sheetWho: "who's in",
  sheetSeats: '{booked}/{capacity} seats taken',
  sheetLanguages: 'table talk: {languages}',
  sheetAges: 'ages: {ages}',
  sheetWomenOnly: 'women-only table (non-binary friends welcome)',
  sheetUnfolds: 'how it unfolds',
  sheetGood: 'good to know',
  sheetPolicy:
    '**seats are non-refundable if you cancel.** if we cancel or your table can’t form (min {min}), you get **100% back — automatically**.',
  sheetPublic: 'always a public venue — cafés, bars, studios. never someone’s home.',
  sheetReport: 'something feel off? message us on instagram @whoshowz and we’ll sort it.',
  sheetShare: 'send to the group chat',
  sheetCalendar: 'add to calendar',
  sheetClose: 'close',
  sheetBarPolicy: 'non-refundable if you cancel · 100% back if we do',

  stepLock: 'lock your seat',
  stepCloses: 'booking closes and froggy builds your table',
  stepClosesPartner: 'booking closes and froggy sorts the pods',
  stepReveal: 'the exact spot drops — here and on whatsapp',
  stepArrive: 'walk in and say hi to your table',
  stepArrivePartner: 'head to {venue} — your pod will find you',

  ctaSave: 'save my seat · {price}',
  ctaFree: 'save my seat · free',
  ctaNotify: 'notify me if a seat opens',
  ctaNotifyOpen: 'notify me when booking opens',
  ctaNotified: "we'll ping you ✓",
  ctaClosed: 'booking closed · see other tables',
  ctaIn: "you're in ✓",
  ctaInVenue: "you're in ✓ · venue drops in {countdown}",
  ctaHeld: 'finish paying · {countdown} left',
  ctaQuiz: 'save my seat · {price}',
  ctaBusy: 'holding your seat…',
  ctaDoneLabel: 'back to {title} →',

  holdHeld: 'your seat is held for **{countdown}** — finish paying whenever you’re ready',
  holdLetGo: 'let it go',
  holdFinish: 'finish paying',
  holdReleased: 'seat released — no money taken 👍',
  payFailed: "payment didn't go through — **no money taken**. if your bank shows a debit, it reverses on its own in 5–7 days.",
  payConfirming: 'payment received — confirming your seat… ⏳',
  payPending: 'confirming your payment… UPI can take a minute ⏳',
  payPendingLong: "still confirming — we'll update your seat here as soon as the bank does. no need to pay again.",
  payRefund: 'your payment landed after that seat was gone — **the full amount is on its way back** (5–7 working days).',
  payRedirect: 'opening payment…',

  errSoldOut: 'that one just filled up 🥲 want a ping if a seat opens?',
  errClosed: 'booking just closed for that one — here are the next ones',
  errAlreadyBooked: "you've already got a seat there 🎉",
  errPaymentsOff: 'booking opens very soon — tap *notify me* and froggy will ping you 💛',
  errGateway: "couldn't reach payments — your seat isn't taken yet. try again in a moment?",
  errCheckoutLoad: "couldn't open payments — check your connection, then tap **finish paying**",
  errLinkGone: "that table's not on anymore — here's what's coming up 👀",
  errNetwork: "you're offline (or the wifi is shy) — try again in a moment",
  errGeneric: 'something went sideways — try again?',
  errQuiz: 'froggy needs your vibe check first — it takes ~4 min 🐸',
  notifyDone: "done — froggy will ping you if a seat opens 💛",
  notifyDoneOpen: 'done — froggy will ping you when booking opens 💛',

  confirmKick: 'seat locked ✓',
  confirmTitle: "you're in, {name}.",
  confirmWhenMatched: 'the exact spot drops in {countdown} — here and on whatsapp',
  confirmWhenPartner: 'see you at **{venue}**',
  confirmGuarantee: "if your table can't form, you get 100% back — automatically.",
  confirmBack: 'back to the tables',

  seatsTitle: 'your next table',
  seatsVenueIn: 'venue drops in {countdown}',
  seatsVenue: '📍 {venue}',
  seatsCantMake: "can't make it?",
  seatsHeld: 'held — finish paying in {countdown}',
  seatsRefund: 'refund on its way',
  releaseTitle: "can't make it?",
  releaseBody:
    "your seat goes back to the pool so someone else can take it. seats aren't refundable when you cancel — that's the policy you saw before paying.",
  releaseYes: 'release my seat',
  releaseNo: 'keep it',
  releaseDone: 'seat released. see you at the next one 💛',
  releaseTooLate: "that table's already started — seats can't be released now",

  shareText: '{title} · {when} — grab a seat on whoShowz 👀',
} as const;
