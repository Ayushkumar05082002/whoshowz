/**
 * The Froggy API contract — request schemas (Zod, used by the Edge Function) and response DTO
 * types (used by both sides). The browser imports only *types* from here, so Zod never lands in
 * the client bundle; runtime checks in the browser use ./rules.ts.
 */
import { z } from 'zod';
import {
  AGE_BRACKETS, CITY_OTHER_MAX, CITY_SLUG_RE, E164_RE, GENDERS, KEY_RE, LANGUAGES,
  MAX_LANGUAGES, NAME_MAX, TABLE_PREFS, cleanName, isValidName,
  type BookingStatus, type EventFormat, type EventKind, type PaymentStatus, type RefundReason, type Trait,
} from './rules.ts';

/* ------------------------------------------------------------------ requests */

export const KeySchema = z.string().regex(KEY_RE, 'invalid_key');
export const UuidSchema = z.uuid();
export const SlugSchema = z.string().regex(/^[a-z0-9-]{2,40}$/, 'invalid_slug');

export const SaveAnswerBody = z.strictObject({
  options: z.array(KeySchema).max(12).optional(),
  scale: z.number().int().min(-1000).max(1000).optional(),
  next: KeySchema.nullable().optional(),
}).refine((b) => (b.options === undefined) !== (b.scale === undefined), {
  message: 'send exactly one of options or scale',
});

export const ProgressBody = z.strictObject({ question: KeySchema });

export const ProfilePatchBody = z.strictObject({
  displayName: z.string().max(NAME_MAX * 2).transform(cleanName).refine(isValidName, 'invalid_name').optional(),
  citySlug: z.string().regex(CITY_SLUG_RE).nullable().optional(),
  cityOther: z.string().trim().min(1).max(CITY_OTHER_MAX).nullable().optional(),
  ageBracket: z.enum(AGE_BRACKETS).optional(),
  gender: z.enum(GENDERS).optional(),
  tablePref: z.enum(TABLE_PREFS).nullable().optional(),
  languages: z.array(z.enum(LANGUAGES)).min(1).max(MAX_LANGUAGES).optional(),
  whatsapp: z.string().regex(E164_RE, 'invalid_phone').optional(),
  acceptRules: z.literal(true).optional(),
  /** Froggy's unticked "send me new tables & city launches" box (sent only when ticked, once signed in). */
  marketingOptIn: z.literal(true).optional(),
}).refine((b) => Object.keys(b).length > 0, { message: 'empty_patch' })
  .refine((b) => !(b.citySlug && b.cityOther), { message: 'city_conflict' });

/** Email preferences (/unsubscribe/?t=…): the signed token from an email's footer. */
export const PREFS_TOKEN_RE = /^[0-9a-f]{32}\.[0-9a-f]{32}$/;
export const PrefsQuery = z.object({ t: z.string().regex(PREFS_TOKEN_RE) });
export const PrefsBody = z.strictObject({
  t: z.string().regex(PREFS_TOKEN_RE),
  /** news: new tables, events near you (opt-in) */
  news: z.boolean().optional(),
  /** off: no optional email at all (news and city launches) */
  announcements: z.boolean().optional(),
  whatsapp: z.boolean().optional(),
});

export interface PrefsDTO {
  /** masked: "a•••@gmail.com" */
  email: string | null;
  /** opted in to news (new tables, city launches) */
  news: boolean;
  /** city launches and other announcements by email (false after unsubscribing) */
  announcements: boolean;
  hasWhatsapp: boolean;
  whatsapp: boolean;
}

export const AdminListQuery = z.object({
  limit: z.coerce.number().int().min(1).max(200).default(50),
  cursor: z.string().max(200).optional(),
  city: z.string().regex(CITY_SLUG_RE).optional(),
  status: z.enum(['in_progress', 'submitted']).optional(),
});

/** Razorpay ids, and the hex HMAC-SHA256 Checkout returns. */
export const RZP_ORDER_RE = /^order_[A-Za-z0-9]{6,40}$/;
export const RZP_PAYMENT_RE = /^pay_[A-Za-z0-9]{6,40}$/;
export const RZP_SIGNATURE_RE = /^[a-f0-9]{64}$/;
/** Where a booking started (analytics only): "card", "sheet", "pick", "deeplink"… */
export const SOURCE_RE = /^[a-z0-9_-]{1,40}$/;

export const EventsQuery = z.object({ city: z.string().regex(CITY_SLUG_RE).optional() });
export const ContentQuery = z.object({
  page: z.enum(['landing', 'events']),
  city: z.string().regex(CITY_SLUG_RE).optional(),
});

export const HoldBody = z.strictObject({
  eventId: z.uuid(),
  source: z.string().regex(SOURCE_RE).optional(),
});

export const VerifyBody = z.strictObject({
  orderId: z.string().regex(RZP_ORDER_RE),
  paymentId: z.string().regex(RZP_PAYMENT_RE),
  signature: z.string().regex(RZP_SIGNATURE_RE),
});

export type SaveAnswerInput = z.infer<typeof SaveAnswerBody>;
export type ProfilePatch = z.input<typeof ProfilePatchBody>;
export type HoldInput = z.input<typeof HoldBody>;
export type VerifyInput = z.input<typeof VerifyBody>;

/* ----------------------------------------------------------------- responses */

export type QuestionKind = 'single' | 'multi' | 'this_or_that' | 'scale';

export interface ReactionDTO {
  text: string;
  action: string;
}

export interface OptionDTO {
  key: string;
  label: string;
  emoji: string | null;
  reaction: string | null;
  action: string | null;
}

export interface ScaleDTO {
  min: number;
  max: number;
  step: number;
  initial: number;
  left: string;
  right: string;
  /** Ordered by `upTo` ascending; the first bucket with value <= upTo wins. */
  reactions: Array<ReactionDTO & { upTo: number }>;
}

export interface QuestionDTO {
  key: string;
  chapter: string;
  kind: QuestionKind;
  prompt: string;
  lead: string | null;
  leadAction: string | null;
  minSelect: number;
  maxSelect: number;
  scale: ScaleDTO | null;
  /** Reaction after a multi-select "continue". */
  reaction: ReactionDTO | null;
  options: OptionDTO[];
}

export interface ChapterDTO {
  key: string;
  title: string;
  emoji: string;
  intro: string;
  action: string;
}

export interface CityDTO {
  slug: string;
  name: string;
  status: 'live' | 'next' | 'waitlist';
}

export interface QuestionnaireDTO {
  slug: string;
  version: number;
  title: string;
  estimatedMinutes: number;
  chapters: ChapterDTO[];
  questions: QuestionDTO[];
  cities: CityDTO[];
}

export interface AnswerDTO {
  options: string[];
  scale: number | null;
  updatedAt: string;
}

export interface ProgressDTO {
  answered: number;
  total: number;
}

export interface ArchetypeDTO {
  key: string;
  name: string;
  emoji: string;
  blurb: string;
}

export interface ResultDTO {
  traits: Record<Trait, number>;
  tags: Record<string, string[]>;
  archetype: ArchetypeDTO | null;
}

export type ResponseStatus = 'in_progress' | 'submitted';

export interface ResponseDTO {
  id: string;
  version: number;
  status: ResponseStatus;
  currentQuestionKey: string | null;
  startedAt: string;
  submittedAt: string | null;
  lockedAt: string | null;
  answers: Record<string, AnswerDTO>;
  progress: ProgressDTO;
  result: ResultDTO | null;
}

export interface ProfileDTO {
  displayName: string | null;
  citySlug: string | null;
  cityOther: string | null;
  ageBracket: string | null;
  gender: string | null;
  tablePref: string | null;
  languages: string[];
  whatsapp: string | null;
  rulesVersion: string | null;
  rulesAcceptedAt: string | null;
}

export interface UserDTO {
  id: string;
  isAnonymous: boolean;
  email: string | null;
}

export interface MeDTO {
  user: UserDTO;
  profile: ProfileDTO | null;
  response: ResponseDTO | null;
}

export interface SaveAnswerResultDTO {
  status: ResponseStatus;
  currentQuestionKey: string | null;
  progress: ProgressDTO;
  result: ResultDTO | null;
}

export interface AdminResponseItemDTO {
  responseId: string;
  userId: string;
  email: string | null;
  status: ResponseStatus;
  version: number;
  startedAt: string;
  submittedAt: string | null;
  lastActivityAt: string;
  profile: ProfileDTO | null;
  answers: Record<string, AnswerDTO>;
  result: ResultDTO | null;
}

export interface AdminListDTO {
  items: AdminResponseItemDTO[];
  nextCursor: string | null;
}

/* --------------------------------------------------------------- events */

export interface VenueDTO {
  name: string | null;
  address: string | null;
  mapUrl: string | null;
}

export interface HostDTO {
  name: string;
  blurb: string | null;
}

export interface ArchetypeCountDTO {
  key: string;
  emoji: string;
  count: number;
}

/** An event as it was published. `venue` is null for matched tables until the reveal. */
export interface EventInfoDTO {
  id: string;
  slug: string;
  citySlug: string;
  kind: EventKind;
  format: EventFormat;
  title: string;
  hook: string | null;
  description: string | null;
  area: string;
  venue: VenueDTO | null;
  host: HostDTO | null;
  startsAt: string;
  endsAt: string | null;
  bookingClosesAt: string;
  /** null = shown from the start (partner events). */
  venueRevealAt: string | null;
  /** The final amount charged, in paise (₹299 = 29900). */
  pricePaise: number;
  priceNote: string | null;
  spendNote: string | null;
  capacity: number;
  minSeats: number;
  podSize: number;
  womenOnly: boolean;
  languages: string[];
  /** null = any adult. */
  ageBrackets: string[] | null;
  /** −2…2 knobs the team sets, matched against the quiz's energy/depth traits. */
  energy: number;
  depth: number;
  tags: string[];
  forArchetypes: string[];
  coverUrl: string | null;
  status: 'published' | 'cancelled' | 'draft';
  publishedAt: string | null;
}

/** Live seat numbers, straight from the database (never estimated). */
export interface EventStatsDTO {
  seatsLeft: number;
  /** Confirmed seats. */
  booked: number;
  /** Seats confirmed in the last 24 hours. */
  booked24h: number;
  /** Archetypes of the people who booked; null until K_ANON seats are confirmed. */
  archetypeMix: ArchetypeCountDTO[] | null;
}

export type EventDTO = EventInfoDTO & EventStatsDTO;

/** A category of event (the five built-ins plus any hq adds). Only active ones are sent. */
export interface FormatDTO {
  key: string;
  label: string;
  plural: string;
  emoji: string | null;
  coverUrl: string | null;
  sort: number;
}

export interface EventListDTO {
  generatedAt: string;
  events: EventDTO[];
  /** Labels and emoji for every active format (older API versions didn't send this). */
  formats?: FormatDTO[];
}

/** GET /v1/content: what hq publishes onto the site. */
export interface BannerPublicDTO {
  id: string;
  message: string;
  linkUrl: string | null;
  linkLabel: string | null;
  tone: 'info' | 'promo' | 'alert';
  endsAt: string | null;
}

export interface FaqPublicDTO {
  id: string;
  question: string;
  /** Plain text with **bold** and [text](https://…) only. */
  answer: string;
}

export interface ContentDTO {
  generatedAt: string;
  banners: BannerPublicDTO[];
  faqs: FaqPublicDTO[];
  formats: FormatDTO[];
}

export interface RefundDTO {
  status: PaymentStatus;
  reason: RefundReason;
  refundedAt: string | null;
}

export interface BookingDTO {
  id: string;
  eventId: string;
  /** `held` past its expiry is reported as `expired`. */
  status: BookingStatus;
  amountPaise: number;
  holdExpiresAt: string | null;
  orderId: string | null;
  confirmedAt: string | null;
  createdAt: string;
  /** Set when money is on its way back (or back). */
  refund: RefundDTO | null;
}

export interface MyBookingDTO extends BookingDTO {
  /** For a seat in a final pod, `event.venue` is the pod's venue (after the reveal). */
  event: EventInfoDTO;
  /** Your table, once hq has finalised the pods; the meet note shows from the venue reveal. */
  pod?: { label: string; tableLabel: string | null; meetNote: string | null } | null;
}

/** GET /v1/me/bookings: upcoming + the last 30 days, soonest first. */
export interface MyBookingsDTO {
  bookings: MyBookingDTO[];
}

export interface CheckoutDTO {
  booking: BookingDTO;
  /** null when nothing is left to pay (a free event confirms straight away). */
  checkout: {
    keyId: string;
    orderId: string;
    amountPaise: number;
    currency: 'INR';
  } | null;
}

/**
 * confirmed: the payment seated you · pending: paid but not captured yet (poll /v1/me/bookings)
 * failed: no payment taken · refund: paid, but the seat couldn't be held — the money goes back.
 */
export interface VerifyResultDTO {
  status: 'confirmed' | 'pending' | 'failed' | 'refund';
  booking: BookingDTO;
}

/* -------------------------------------------------------------------- errors */

export type ErrorCode =
  | 'bad_request'
  | 'validation_failed'
  | 'unauthorized'
  | 'forbidden'
  | 'not_found'
  | 'conflict'
  | 'locked'
  | 'incomplete'
  | 'payload_too_large'
  | 'rate_limited'
  | 'internal'
  // events + bookings
  | 'sold_out'
  | 'booking_closed'
  | 'not_eligible'
  | 'already_booked'
  | 'quiz_required'
  | 'account_required'
  | 'hold_expired'
  | 'bad_signature'
  | 'payments_unavailable'
  | 'gateway_error'
  | 'account_suspended'
  // admin (hq)
  | 'stale'
  | 'in_use'
  | 'mfa_required'
  // messages
  | 'unavailable';

export interface ErrorEnvelope {
  error: {
    code: ErrorCode;
    message: string;
    details?: unknown;
    requestId: string;
  };
}
