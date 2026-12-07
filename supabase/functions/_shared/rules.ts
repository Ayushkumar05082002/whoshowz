/**
 * Validation rules shared by the browser (Vite) and the Edge Function (Deno).
 * Dependency-free on purpose: the browser imports this at runtime, so it must stay tiny.
 * The Postgres CHECK constraints mirror these lists (tests/unit/rules.test.ts keeps them in step).
 */

export const QUESTIONNAIRE_SLUG = 'vibe';
export const RULES_VERSION = 'v1';

export const NAME_MAX = 40;
export const CITY_OTHER_MAX = 60;
export const EMAIL_MAX = 254;
export const OTP_LENGTH = 6;
export const MAX_LANGUAGES = 5;

export const AGE_BRACKETS = ['18_20', '21_24', '25_29', '30_34', '35_plus'] as const;
export const GENDERS = ['woman', 'man', 'non_binary', 'prefer_not'] as const;
export const TABLE_PREFS = ['women_only', 'mixed', 'either'] as const;
export const LANGUAGES = [
  'english', 'hindi', 'punjabi', 'marathi', 'gujarati', 'bengali',
  'tamil', 'telugu', 'kannada', 'malayalam', 'urdu', 'other',
] as const;
export const TRAITS = ['energy', 'depth', 'spontaneity', 'novelty', 'directness', 'pace'] as const;

export type AgeBracket = (typeof AGE_BRACKETS)[number];
export type Gender = (typeof GENDERS)[number];
export type TablePref = (typeof TABLE_PREFS)[number];
export type Language = (typeof LANGUAGES)[number];
export type Trait = (typeof TRAITS)[number];

/* ------------------------------------------------------------------ events */

/** matched: format + time + area, venue revealed 12 h before. partner: venue and host shown up front. */
export const EVENT_KINDS = ['matched', 'partner'] as const;
/**
 * The five formats the site ships with (labels, emoji and covers bundled). hq can add more
 * (public.event_formats): those arrive with the events list, so a format is any key.
 */
export const BUILTIN_FORMATS = ['dinner', 'drinks', 'cafe', 'activity', 'after_party'] as const;
export const EVENT_STATUSES = ['draft', 'published', 'cancelled'] as const;
/**
 * Events are tagged with the quiz's own tag vocabulary (interests, scenes, intent, group), so picks
 * can match on what people actually answered.
 */
export const EVENT_TAGS = [
  'art', 'books', 'dance', 'fashion', 'food', 'games', 'movies', 'music', 'sports', 'tech', 'travel', 'wellness',
  'cozy', 'creative', 'nightlife', 'outdoors',
  'crew', 'friends', 'fun', 'network', 'new_city', 'romance',
  'chill', 'diverse', 'hype', 'similar',
] as const;
export const BOOKING_STATUSES = ['held', 'confirmed', 'expired', 'released', 'voided'] as const;
export const PAYMENT_STATUSES = ['captured', 'refund_due', 'refund_pending', 'refunded', 'refund_failed'] as const;
export const REFUND_REASONS = ['event_cancelled', 'table_not_formed', 'unseatable', 'duplicate', 'mismatch', 'goodwill'] as const;
/** Why hq voided a seat (each is a full refund). */
export const VOID_REASONS = ['event_cancelled', 'table_not_formed', 'goodwill'] as const;
export const ATTENDANCE = ['attended', 'no_show'] as const;

/** An unpaid seat is held this long while Checkout is open. */
export const HOLD_MINUTES = 15;
/** Who's-in details (the archetype mix) appear only once at least this many seats are confirmed. */
export const K_ANON = 3;
/** Fewer confirmed seats than this and the table doesn't run: everyone gets 100% back. */
export const MIN_SEATS = 4;
/** People per table (pod). */
export const POD_SIZE = 6;

export const EVENT_SLUG_RE = /^[a-z0-9-]{3,60}$/;

export type EventKind = (typeof EVENT_KINDS)[number];
export type BuiltinFormat = (typeof BUILTIN_FORMATS)[number];
/** A key from public.event_formats (^[a-z0-9_]{2,40}$). */
export type EventFormat = string;
export const FORMAT_KEY_RE = /^[a-z0-9_]{2,40}$/;
export type EventTag = (typeof EVENT_TAGS)[number];
export type BookingStatus = (typeof BOOKING_STATUSES)[number];
export type PaymentStatus = (typeof PAYMENT_STATUSES)[number];
export type RefundReason = (typeof REFUND_REASONS)[number];
export type VoidReason = (typeof VOID_REASONS)[number];
export type Attendance = (typeof ATTENDANCE)[number];

/** Women-only tables are offered to everyone except men. */
export const showsTablePref = (gender: Gender | null | undefined): boolean =>
  gender != null && gender !== 'man';

export const KEY_RE = /^[a-z0-9_]{2,40}$/;
export const CITY_SLUG_RE = /^[a-z0-9-]{2,40}$/;
export const E164_RE = /^\+[1-9][0-9]{7,14}$/;
// Pragmatic email check (the auth server is the real judge).
export const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
export const OTP_RE = /^[0-9]{6}$/;

export const cleanName = (raw: string): string => raw.replace(/\s+/g, ' ').trim();

export function isValidName(raw: string): boolean {
  const name = cleanName(raw);
  // letters (any script), marks, spaces, apostrophes, dots, hyphens; no digits/emoji-only names
  return name.length >= 1 && name.length <= NAME_MAX && /^[\p{L}\p{M}][\p{L}\p{M} .'-]*$/u.test(name);
}

export function isValidEmail(raw: string): boolean {
  const email = raw.trim();
  return email.length <= EMAIL_MAX && EMAIL_RE.test(email);
}

/**
 * Normalises an Indian-first phone input to E.164.
 * "98765 43210" → "+919876543210"; "09876543210" → "+919876543210"; "+44 7700 900123" → "+447700900123".
 * Returns null when it can't be a valid number.
 */
export function toE164(raw: string): string | null {
  const trimmed = raw.trim();
  const digits = trimmed.replace(/[^\d]/g, '');
  let e164: string;
  if (trimmed.startsWith('+')) e164 = `+${digits}`;
  else if (trimmed.startsWith('00')) e164 = `+${digits.slice(2)}`;
  else if (digits.length === 10) e164 = `+91${digits}`;
  else if (digits.length === 11 && digits.startsWith('0')) e164 = `+91${digits.slice(1)}`;
  else if (digits.length === 12 && digits.startsWith('91')) e164 = `+${digits}`;
  else return null;
  if (!E164_RE.test(e164)) return null;
  // Indian mobiles: 10 digits starting 6–9
  if (e164.startsWith('+91') && !/^\+91[6-9][0-9]{9}$/.test(e164)) return null;
  return e164;
}
