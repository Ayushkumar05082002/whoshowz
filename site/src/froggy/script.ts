/**
 * Froggy's voice for everything that isn't questionnaire content (that lives in the database).
 * Style: lowercase gen-z, Indian context, warm, one frog pun per screen max.
 * `{name}` and other `{vars}` are filled in; `*accent*` / `**bold**` render via rich().
 */
import type { CityDTO } from '@shared/contract.ts';
import type { AgeBracket, Gender, Language, TablePref } from '@shared/rules.ts';

export type Vars = Record<string, string | number | null | undefined>;

export function fill(template: string, vars: Vars = {}): string {
  return template.replace(/\{(\w+)\}/g, (_, k: string) => {
    const v = vars[k];
    return v == null || v === '' ? (k === 'name' ? 'friend' : '') : String(v);
  });
}

const lastPick = new Map<readonly string[], number>();

/** A random line from a pool, never the same one twice in a row. */
export function pick(pool: readonly string[], vars?: Vars, random: () => number = Math.random): string {
  if (pool.length === 0) return '';
  let i = Math.floor(random() * pool.length);
  if (pool.length > 1 && i === lastPick.get(pool)) i = (i + 1) % pool.length;
  lastPick.set(pool, i);
  return fill(pool[i]!, vars);
}

export const LINES = {
  greeting: ["heyyy! i'm froggy 🐸 how you doin'?", "let's get to know you!"],
  welcomeMeta: '~{minutes} min · {count} tiny questions · i save as we go',
  welcomeGo: "let's gooo",
  welcomeSignIn: 'been here before? sign in',
  repping: ['repping {city}? love that 💛', '{city} in the house!! 🏠', 'ooh, {city} 👀 good choice'],
  reppingOther: ["your city's not on the list yet? we'll fix that 🛫"],

  askName: 'first things first — what do i call you?',
  namePlaceholder: 'your first name',
  nameInvalid: 'just letters please — no numbers or emoji (i know, i know) 🙏',
  nameReactions: [
    "{name}! love that. saving you in my lily-pad contacts 📇",
    'ooh {name}, main character name fr ✨',
    "hi {name}!! okay we're officially friends now 🤝",
  ],

  resume: ['welcome back, {name}! 🐸', 'look who hopped back in — hi {name}! 👋'],
  resumeWhere: 'we stopped at *question {n}* of {total} — wanna pick up where we left off?',
  resumeBasics: 'your answers are all here — just a few quick details left!',
  resumeGo: 'continue',
  resumeTop: 'from the top',

  chapterGo: ["let's go", 'bring it on', 'hop to it', 'say less'],
  chapterOf: 'chapter {n} of {total}',

  multiHint: 'pick up to {max}',
  multiGo: 'these ones',
  scaleGo: "that's me",
  textGo: "that's it",
  textRequired: 'type something first 👆',
  textRequiredOptional: 'type something — or tap *skip this one* 👇',

  skipLabel: 'skip this one',
  skipped: 'skipped',
  skipReactions: ['no worries, skipped 👍', 'totally fine — next one! ⏭️', 'skipped, zero questions asked 🤐'],

  search: {
    placeholder: 'start typing…',
    hint: 'up to {max}',
    featured: 'popular picks',
    results: 'matches',
    picks: 'your picks',
    add: '+ add “{title}”',
    none: "can't find that one 🤔 try another spelling",
    full: '{max} picked — tap × on one to swap it',
    own: 'your pick',
    remove: 'remove {title}',
    added: '{title} added',
    removed: '{title} removed',
  },

  refresh: ['welcome back, {name}! 🐸', 'look who hopped back in — hi {name}! 👋'],
  refreshWhat: "i've got *new questions* since you last dropped by — {count} quick ones about the stuff you actually love 🎬🎧",
  refreshKeep: "your vibe from last time still counts till you're done — nothing's lost 💛",
  refreshGo: "let's do it",
  refreshLater: 'maybe later',

  askCity: 'where should we set your table, {name}?',
  cityOtherPrompt: 'which city? 🗺️',
  cityOtherPlaceholder: 'e.g. Indore',
  cityOtherButton: 'somewhere else',
  cityReaction: {
    live: '{city} tables are already buzzing — you could be at one *this week* 🐝',
    next: "{city} is up next — you'll be in the very first batch 🔥",
    waitlist: '{city} waitlist it is! the loudest cities get seated first — so tell your friends 📣',
    other: "{city}? noted! the more people ask, the faster we come 🛫",
  },

  askAge: "how old are you? just the bracket — i'm not doing birthday math 🎂",
  ageUnder18: 'under 18',
  ageReaction: ['noted! we balance tables on age so nobody feels like the odd one out ⚖️', 'got it 👍 perfect age for new friends, honestly'],
  underage: ['aww, whoShowz tables are *18+* for now 🥺', "i've wiped everything you told me — come find me on your 18th birthday 🎂"],
  underageBye: 'back to the site',

  askGender: 'how do you identify?',
  genderReaction: ['thanks for telling me 💛', 'got it — noted with care 💛'],
  askTablePref: 'we also run *women-only* tables — want one?',
  tablePrefReaction: {
    women_only: 'women-only it is 💅 safest, comfiest tables in town',
    mixed: 'mixed tables, max variety 🌈',
    either: "flexible! i'll seat you wherever the vibes are best ✨",
  } as Record<TablePref, string>,

  askLanguages: 'which languages do you vibe in? (up to {max})',
  languagesReactionMany: 'multilingual icon behaviour 👑',
  languagesReactionOne: '{language} gang 🤝',

  askWhatsapp: "what's your whatsapp? that's where your table invite lands 📲",
  whatsappHelp: 'we only message you about your table. no spam — pinky promise 🤙',
  whatsappInvalid: 'that number looks a bit off — 10 digits for indian numbers 📵',
  whatsappReaction: ['saved! no spam, i promise 🤙', 'got it 📲 expect good news there'],

  askEmail: "and your email? i'll send a *6-digit code* to make it official 🔐",
  emailHelp: 'this also lets you pick up where you left off on any device.',
  newsOptIn: 'also email me about new tables & city launches (optional)',
  emailInvalid: "hmm, that email doesn't look right 🤔",
  emailSend: 'send my code',
  emailExists: "ooh, {email} already has a whoShowz account! i sent a code to sign you in instead — your answers come with you 🧳",

  askOtp: 'check your inbox (and spam — emails get shy) 📬 code sent to **{email}**',
  otpWrong: "hmm, that code didn't work. double-check it? 🔍",
  otpExpired: "that code expired ⏰ tap *resend* and i'll send a fresh one",
  otpResend: 'resend code',
  otpResendIn: 'resend in {s}s',
  otpChange: 'change email',
  otpResent: 'new code sent! 📨',
  otpReaction: ["verified! you're officially *you* ✅", 'locked in 🔐 welcome to the club'],

  askRules: 'last thing! our house rules 🏠 tap each one to pinky promise',
  rules: [
    "i'll be respectful to everyone at the table 🤝",
    'i get that harassment or abusive behaviour = removal 🚫',
    "i won't spam or promote random stuff 🙅",
    "i'm here for genuine connections 💛",
  ],
  rulesGo: 'i promise 🤙',

  submitting: ['crunching your vibe… 🧮', 'consulting the lily pad council… 🐸'],
  done: "you're awesome, {name}! i've got everything i need. now let me find your kind of people! 💛",
  doneVibe: 'your vibe',
  doneNextLive: 'pick a night & lock your seat — i build your table, and the venue drops on whatsapp at **{whatsapp}** 12 hrs before 📲',
  doneNextWait: "you're on the list! the moment we open in **{city}**, you'll hear on whatsapp at **{whatsapp}** 📲 meanwhile, delhi ncr tables are open to you 👀",
  doneTables: 'show me my tables →',
  doneEdit: 'tweak my answers',
  doneLegacy: 'no stress, {name} — your vibe from last time still counts. the new questions will be right here 💛',
  doneNew: 'answer the new questions',

  review: 'here’s everything you told me ✏️ tap anything to change it',
  reviewLocked: "your table's already being set, so answers are locked 🔒 DM us on instagram if something's changed",
  reviewDone: 'all good',
  reviewSaved: ['updated! your vibe got a refresh ✨', 'changed & saved ✅'],

  signinAsk: "welcome back! what's your email? i'll send a sign-in code 📨",
  signinUnknown: "hmm, i don't know {email} yet — no worries, let's start fresh! 🐣",
  signinWelcome: ['found you! welcome back, {name} 🐸', 'there you are, {name}! 🥹'],

  idle: [
    'still there? no rush, i’m just vibing 🐸',
    'take your time — i’m practising my backflips 🤸',
    '*taps glass* hellooo? 👀',
  ],
  poke: [
    'hey! that tickles 😆',
    'boop! 👉🐸',
    'personal space, {name} 🙈',
    'ribbit ribbit (that means stop) 🐸',
    'i bruise like a peach, be gentle 🍑',
    'that’s my good side, thank you 📸',
  ],
  pokeWin: 'ok ok you win 👑 here’s a backflip',

  closeSaved: 'your answers are saved — come back anytime 🐸',
  back: 'back',

  errNetwork: "my lily pad lost signal 📡 — your answers are safe, i'll sync when you're back",
  errGeneric: 'oops, something glitched on my end 🫠 try that again?',
  errRateLimited: 'whoa, slow down speedy 🐇 give me a sec and try again',
  errLocked: "your table's already being set, so that answer is locked 🔒",
  errLoad: "i couldn't load my questions 😵 check your connection and try again",
  errLoadRetry: 'try again',
  errConfig: "froggy's taking a nap right now 😴 please try again in a bit!",
  errEmailRate: "i've sent a lot of codes — wait a minute and try again ⏳",
  errCaptcha: "my bot-detector got confused 🤖 refresh and try again?",

  sync: { idle: 'saved ✓', saving: 'saving…', offline: 'offline · will sync', error: 'retrying…' },
} as const;

export const AGE_LABELS: Record<AgeBracket, string> = {
  '18_20': '18–20',
  '21_24': '21–24',
  '25_29': '25–29',
  '30_34': '30–34',
  '35_plus': '35+',
};

export const GENDER_LABELS: Record<Gender, { label: string; emoji: string }> = {
  woman: { label: 'woman', emoji: '👩' },
  man: { label: 'man', emoji: '👨' },
  non_binary: { label: 'non-binary', emoji: '🧑' },
  prefer_not: { label: 'prefer not to say', emoji: '🤫' },
};

export const TABLE_PREF_LABELS: Record<TablePref, { label: string; emoji: string }> = {
  women_only: { label: 'yes, women-only please', emoji: '💅' },
  mixed: { label: 'mixed tables', emoji: '🌈' },
  either: { label: 'either works', emoji: '🤷' },
};

export const LANGUAGE_LABELS: Record<Language, string> = {
  english: 'english',
  hindi: 'हिंदी hindi',
  punjabi: 'ਪੰਜਾਬੀ punjabi',
  marathi: 'मराठी marathi',
  gujarati: 'ગુજરાતી gujarati',
  bengali: 'বাংলা bengali',
  tamil: 'தமிழ் tamil',
  telugu: 'తెలుగు telugu',
  kannada: 'ಕನ್ನಡ kannada',
  malayalam: 'മലയാളം malayalam',
  urdu: 'اردو urdu',
  other: 'something else',
};

export function cityName(slug: string | null, other: string | null, cities: CityDTO[]): string {
  if (other) return other;
  const c = cities.find((x) => x.slug === slug);
  return c ? c.name : (slug ?? '');
}
