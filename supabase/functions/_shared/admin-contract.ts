/**
 * hq (the admin dashboard) API contract: request schemas (Zod, used by the Edge Function and by
 * hq's forms, so both validate the same way) and response DTO types.
 *
 * hq's API is snake_case end to end: rows come straight from to_jsonb(row) in the api.admin_*
 * functions. Timestamps are ISO strings; keep `updated_at` as the string you received and send it
 * back as `expected_updated_at` (it carries microseconds a JS Date would drop).
 */
import { z } from 'zod';
import {
  AGE_BRACKETS, CITY_SLUG_RE, E164_RE, EVENT_KINDS, EVENT_SLUG_RE, EVENT_STATUSES, EVENT_TAGS, FORMAT_KEY_RE, GENDERS,
  KEY_RE, LANGUAGES, MAX_LANGUAGES, BOOKING_STATUSES, PAYMENT_STATUSES, REFUND_REASONS, TABLE_PREFS, VOID_REASONS,
} from './rules.ts';
import { ROLES, type Permission, type Role } from './admin-perms.ts';

/* ------------------------------------------------------------------ building blocks */

export const Uuid = z.uuid();
export const IsoDateTime = z.iso.datetime({ offset: true });
const Expected = IsoDateTime.nullable().optional();
const Https = z.string().max(500).regex(/^https:\/\/[^\s<>"']+$/, 'must start with https://');
const SiteLink = z.string().max(500).regex(/^(https:\/\/[^\s<>"']+|\/[^\s<>"']*)$/, 'must be https://… or a /path');
const text = (min: number, max: number) => z.string().trim().min(min).max(max);
const optText = (max: number) => z.string().trim().max(max).transform((s) => s || null).nullable();
export const CitySlug = z.string().regex(CITY_SLUG_RE, 'invalid city');
export const FormatKey = z.string().regex(FORMAT_KEY_RE, 'lowercase letters, digits and _ only');
const Limit = z.coerce.number().int().min(1).max(200).default(50);
const Cursor = z.string().max(120).optional();
const Bool = z.enum(['true', 'false']).transform((v) => v === 'true');

/* ------------------------------------------------------------------ events */

export const EventFields = z.strictObject({
  slug: z.string().regex(EVENT_SLUG_RE, '3–60 lowercase letters, digits or -'),
  city_slug: CitySlug,
  kind: z.enum(EVENT_KINDS),
  format: FormatKey,
  title: text(3, 80),
  hook: optText(160),
  description: optText(1200),
  area: text(2, 60),
  venue_id: Uuid.nullable(),
  venue_name: optText(80),
  venue_address: optText(240),
  venue_map_url: Https.nullable(),
  host_name: optText(80),
  host_blurb: optText(240),
  starts_at: IsoDateTime,
  ends_at: IsoDateTime.nullable(),
  booking_closes_at: IsoDateTime.nullable(),
  venue_reveal_at: IsoDateTime.nullable(),
  price_paise: z.number().int().min(0).max(10_000_000),
  price_note: optText(120),
  spend_note: optText(120),
  capacity: z.number().int().min(1).max(500),
  min_seats: z.number().int().min(1).max(500),
  pod_size: z.number().int().min(2).max(12),
  women_only: z.boolean(),
  languages: z.array(z.enum(LANGUAGES)).min(1).max(MAX_LANGUAGES),
  age_brackets: z.array(z.enum(AGE_BRACKETS)).min(1).nullable(),
  energy: z.number().int().min(-2).max(2),
  depth: z.number().int().min(-2).max(2),
  tags: z.array(z.enum(EVENT_TAGS)).max(EVENT_TAGS.length),
  for_archetypes: z.array(z.string().regex(KEY_RE)).max(20),
  cover_url: Https.nullable(),
});
export type EventFieldsInput = z.input<typeof EventFields>;

const eventRules = (e: Partial<z.output<typeof EventFields>>, ctx: z.RefinementCtx) => {
  if (e.ends_at && e.starts_at && e.ends_at <= e.starts_at) {
    ctx.addIssue({ code: 'custom', path: ['ends_at'], message: 'must be after the start' });
  }
  if (e.booking_closes_at && e.starts_at && e.booking_closes_at > e.starts_at) {
    ctx.addIssue({ code: 'custom', path: ['booking_closes_at'], message: 'must be before the start' });
  }
  if (e.min_seats !== undefined && e.capacity !== undefined && e.min_seats > e.capacity) {
    ctx.addIssue({ code: 'custom', path: ['min_seats'], message: 'can\'t be more than the seats' });
  }
};

export const EventCreateBody = EventFields.partial()
  .required({ slug: true, city_slug: true, format: true, title: true, area: true, starts_at: true })
  .superRefine(eventRules);

export const EventPatchBody = z.strictObject({
  patch: EventFields.partial().superRefine(eventRules).refine((p) => Object.keys(p).length > 0, 'nothing to change'),
  expected_updated_at: Expected,
});

export const EventsQuery = z.strictObject({
  q: z.string().trim().max(80).optional(),
  status: z.enum(EVENT_STATUSES).optional(),
  city: CitySlug.optional(),
  format: FormatKey.optional(),
  from: IsoDateTime.optional(),
  to: IsoDateTime.optional(),
  order: z.enum(['asc', 'desc']).default('desc'),
  limit: Limit,
  cursor: Cursor,
});

export const CancelEventBody = z.strictObject({ reason: text(3, 300), notify: z.boolean().default(true) });
export const DuplicateEventBody = z.strictObject({ starts_at: IsoDateTime });
export const NoteBody = z.strictObject({ body: text(1, 2000) });

export const AttendanceBody = z.strictObject({
  items: z.array(z.strictObject({ booking_id: Uuid, attendance: z.enum(['attended', 'no_show']).nullable() })).min(1).max(500),
});

/* ------------------------------------------------------------------ pods */

export const PodInput = z.strictObject({
  id: Uuid.optional(),
  label: text(1, 40),
  table_label: optText(40).optional(),
  venue_id: Uuid.nullable().optional(),
  meet_note: optText(240).optional(),
  internal_note: optText(500).optional(),
  members: z.array(Uuid).max(500),
});
export const PodsBody = z.strictObject({
  version: z.number().int().min(0),
  pods: z.array(PodInput).max(100),
});
export const FinalizePodsBody = z.strictObject({
  version: z.number().int().min(1),
  force: z.boolean().default(false),
  notify: z.boolean().default(true),
});
export type PodInputT = z.input<typeof PodInput>;

/* ------------------------------------------------------------------ catalogue */

export const FormatBody = z.strictObject({
  label: text(1, 40),
  plural: text(1, 40).optional(),
  emoji: z.string().trim().min(1).max(16).nullable().optional(),
  sort: z.number().int().min(0).max(32000).optional(),
  cover_url: Https.nullable().optional(),
  active: z.boolean().optional(),
  expected_updated_at: Expected,
});
export const FormatPatchBody = FormatBody.partial();

export const VENUE_TYPES = ['cafe', 'restaurant', 'bar', 'activity', 'other'] as const;
export const VenueFields = z.strictObject({
  city_slug: CitySlug,
  name: text(2, 80),
  type: z.enum(VENUE_TYPES),
  area: optText(60),
  address: optText(240),
  map_url: Https.nullable(),
  contact_name: optText(80),
  contact_phone: z.string().regex(E164_RE, 'a phone number like +919876543210').nullable(),
  contact_email: z.email().max(254).nullable(),
  capacity_note: optText(120),
  notes: optText(1000),
  cover_url: Https.nullable(),
  status: z.enum(['active', 'archived']),
});
export const VenueCreateBody = VenueFields.partial().required({ city_slug: true, name: true });
export const VenuePatchBody = z.strictObject({ patch: VenueFields.partial(), expected_updated_at: Expected });

export const CityBody = z.strictObject({
  name: text(1, 60).optional(),
  status: z.enum(['live', 'next', 'waitlist']).optional(),
  sort: z.number().int().min(0).max(32000).optional(),
  expected_updated_at: Expected,
});

export const BannerFields = z.strictObject({
  message: text(2, 160),
  link_url: SiteLink.nullable(),
  link_label: optText(40),
  tone: z.enum(['info', 'promo', 'alert']),
  placement: z.enum(['all', 'landing', 'events']),
  city_slug: CitySlug.nullable(),
  starts_at: IsoDateTime.nullable(),
  ends_at: IsoDateTime.nullable(),
  status: z.enum(['draft', 'published']),
  sort: z.number().int().min(0).max(32000),
});
export const BannerCreateBody = BannerFields.partial().required({ message: true });
export const BannerPatchBody = z.strictObject({ patch: BannerFields.partial(), expected_updated_at: Expected });

export const FaqFields = z.strictObject({
  question: text(3, 200),
  answer: text(3, 2000),
  placement: z.enum(['both', 'landing', 'events']),
  sort: z.number().int().min(0).max(32000),
  status: z.enum(['draft', 'published']),
});
export const FaqCreateBody = FaqFields.partial().required({ question: true, answer: true });
export const FaqPatchBody = z.strictObject({ patch: FaqFields.partial(), expected_updated_at: Expected });
export const ReorderBody = z.strictObject({ ids: z.array(Uuid).min(1).max(200) });

export const SettingsBody = z.record(z.string().regex(/^[a-z_]+\.[a-z_]+$/), z.unknown())
  .refine((r) => Object.keys(r).length > 0 && Object.keys(r).length <= 20, 'send 1–20 settings');

export const UPLOAD_FOLDERS = ['events', 'venues', 'banners', 'formats'] as const;
export const UPLOAD_TYPES = ['image/webp', 'image/jpeg', 'image/png'] as const;
export const UPLOAD_MAX_BYTES = 1024 * 1024;
export const UploadBody = z.strictObject({
  folder: z.enum(UPLOAD_FOLDERS),
  content_type: z.enum(UPLOAD_TYPES),
  bytes: z.number().int().min(1).max(UPLOAD_MAX_BYTES),
});

/* ------------------------------------------------------------------ people */

export const UsersQuery = z.strictObject({
  q: z.string().trim().max(120).optional(),
  city: z.union([CitySlug, z.literal('other')]).optional(),
  quiz: z.enum(['none', 'in_progress', 'submitted']).optional(),
  account: z.enum(['permanent', 'anonymous', 'all']).default('permanent'),
  status: z.enum(['active', 'suspended']).optional(),
  has_bookings: Bool.optional(),
  limit: Limit,
  cursor: Cursor,
});

/** Same rules as the quiz's profile step (api.upsert_profile), minus accepting the rules. */
export const AdminProfilePatch = z.strictObject({
  displayName: z.string().trim().min(1).max(40).optional(),
  citySlug: CitySlug.nullable().optional(),
  cityOther: z.string().trim().min(1).max(60).nullable().optional(),
  ageBracket: z.enum(AGE_BRACKETS).optional(),
  gender: z.enum(GENDERS).optional(),
  tablePref: z.enum(TABLE_PREFS).nullable().optional(),
  languages: z.array(z.enum(LANGUAGES)).min(1).max(MAX_LANGUAGES).optional(),
  whatsapp: z.string().regex(E164_RE, 'a phone number like +919876543210').optional(),
}).refine((b) => Object.keys(b).length > 0, 'nothing to change');

export const SuspendBody = z.strictObject({ reason: text(3, 300) });

/* ------------------------------------------------------------------ bookings + payments */

export const BookingsQuery = z.strictObject({
  event: Uuid.optional(),
  status: z.enum(BOOKING_STATUSES).optional(),
  source: z.string().regex(/^[a-z0-9_-]{1,40}$/).optional(),
  attendance: z.enum(['attended', 'no_show', 'unmarked']).optional(),
  q: z.string().trim().max(120).optional(),
  from: IsoDateTime.optional(),
  to: IsoDateTime.optional(),
  limit: Limit,
  cursor: Cursor,
});

export const CompBookingBody = z.strictObject({
  event_id: Uuid,
  user_id: Uuid,
  reason: text(3, 200),
  override: z.boolean().default(false),
});

export const CancelBookingBody = z.strictObject({
  refund: z.boolean(),
  reason: z.enum(VOID_REASONS).default('goodwill'),
  note: optText(300).optional(),
  notify: z.boolean().default(true),
});

export const TransferBookingBody = z.strictObject({ to_event_id: Uuid, override: z.boolean().default(false) });

export const PaymentsQuery = z.strictObject({
  status: z.enum(PAYMENT_STATUSES).optional(),
  reason: z.enum(REFUND_REASONS).optional(),
  q: z.string().trim().max(120).optional(),
  from: IsoDateTime.optional(),
  to: IsoDateTime.optional(),
  attention: Bool.default(false),
  limit: Limit,
  cursor: Cursor,
  format: z.enum(['json', 'csv']).default('json'),
});

export const RefundBody = z.strictObject({ keep_seat: z.boolean(), note: text(3, 300) });
export const MarkRefundedBody = z.strictObject({
  refund_id: z.string().regex(/^rfnd_[A-Za-z0-9]{6,40}$/, 'a Razorpay refund id (rfnd_…)').nullable().optional(),
  note: text(3, 300),
});
export const AttachPaymentBody = z.strictObject({ booking_id: Uuid });

/* ------------------------------------------------------------------ messages */

export const CHANNELS = ['email', 'whatsapp'] as const;
export const NOTIFICATION_STATUSES = ['queued', 'sending', 'sent', 'delivered', 'read', 'failed', 'skipped'] as const;
export const SKIP_REASONS = [
  'no_address', 'suppressed', 'unsubscribed', 'no_consent', 'opted_out', 'channel_off', 'too_late', 'seat_gone',
  'expired', 'cancelled', 'suspended',
] as const;
/** Links the sender adds to every message (on top of each template's own variables). */
export const SENDER_VARS = ['site_url', 'events_url', 'event_url', 'prefs_url', 'hq_url'] as const;
export const TEMPLATE_KEY_RE = /^[a-z_]{2,40}$/;
const VarName = z.string().regex(/^[a-z_]{1,40}$/);
const OneLine = (max: number) => z.string().trim().max(max).regex(/^[^\n\r\t]*$/, 'one line, no line breaks');

export const NotificationsQuery = z.strictObject({
  /** "pending" = queued or sending */
  status: z.enum([...NOTIFICATION_STATUSES, 'pending']).optional(),
  channel: z.enum(CHANNELS).optional(),
  template: z.string().regex(TEMPLATE_KEY_RE).optional(),
  event: Uuid.optional(),
  user: Uuid.optional(),
  campaign: Uuid.optional(),
  q: z.string().trim().max(120).optional(),
  limit: Limit,
  cursor: Cursor,
});

export const TemplatePatchBody = z.strictObject({
  patch: z.strictObject({
    email_enabled: z.boolean(),
    email_subject: text(2, 160),
    email_body: text(2, 5000),
    whatsapp_enabled: z.boolean(),
    wa_template: z.string().trim().max(512).regex(/^[a-z0-9_]*$/, 'the approved template\'s name: lowercase letters, digits and _')
      .transform((s) => s || null).nullable(),
    wa_language: z.string().regex(/^[a-z]{2,3}(_[A-Z]{2})?$/, 'a language code like en or en_US'),
    wa_params: z.array(VarName).max(10),
  }).partial().refine((p) => Object.keys(p).length > 0, 'nothing to change'),
  expected_updated_at: Expected,
});

/** Test send to yourself: the saved template, or the words you're editing. */
export const TemplateTestBody = z.strictObject({
  email_subject: text(2, 160).optional(),
  email_body: text(2, 5000).optional(),
});

export const Audience = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('event'), event_id: Uuid }),
  z.strictObject({ type: z.literal('waitlist'), city: CitySlug }),
  z.strictObject({
    type: z.literal('segment'),
    city: CitySlug.optional(),
    quiz: z.enum(['any', 'done']).optional(),
    booked: z.enum(['any', 'never', 'attended']).optional(),
  }),
]);
export type AudienceInput = z.infer<typeof Audience>;

const CampaignFields = {
  title: text(2, 80),
  audience: Audience,
  channels: z.array(z.enum(CHANNELS)).min(1, 'pick a channel').max(2).refine((c) => new Set(c).size === c.length, 'pick each channel once'),
  subject: z.string().trim().max(160).default(''),
  body: z.string().trim().max(5000).default(''),
  wa_text: OneLine(500).default(''),
};
type CampaignShape = { channels: Array<'email' | 'whatsapp'>; subject: string; body: string; wa_text: string; audience: AudienceInput };
const campaignRules = (c: CampaignShape, ctx: z.RefinementCtx) => {
  if (c.channels.includes('email') && c.subject.length < 2) ctx.addIssue({ code: 'custom', path: ['subject'], message: 'email needs a subject' });
  if (c.channels.includes('email') && c.body.length < 2) ctx.addIssue({ code: 'custom', path: ['body'], message: 'email needs a message' });
  if (c.channels.includes('whatsapp') && c.wa_text.length < 2) ctx.addIssue({ code: 'custom', path: ['wa_text'], message: 'WhatsApp needs its line' });
  if (c.channels.includes('whatsapp') && c.audience.type === 'segment') {
    ctx.addIssue({ code: 'custom', path: ['channels'], message: 'news goes by email only' });
  }
};
export const CampaignCreateBody = z.strictObject(CampaignFields).superRefine(campaignRules);
export const CampaignUpdateBody = z.strictObject({ ...CampaignFields, expected_updated_at: Expected }).superRefine(campaignRules);
export const CampaignAudienceBody = z.strictObject({ audience: Audience });
/** at: null or missing = now; otherwise up to 60 days ahead. */
export const CampaignSendBody = z.strictObject({ at: IsoDateTime.nullable().optional() });

/* ------------------------------------------------------------------ staff, audit, insights */

export const StaffInviteBody = z.strictObject({ email: z.email().max(254), role: z.enum(ROLES) });
export const StaffPatchBody = z.strictObject({ role: z.enum(ROLES), status: z.enum(['active', 'suspended']) });

export const AuditQuery = z.strictObject({
  by: Uuid.optional(),
  entity_type: z.string().regex(/^[a-z_]{1,40}$/).optional(),
  entity_id: z.string().max(100).optional(),
  action: z.string().regex(/^[a-z_.]{1,60}$/).optional(),
  from: IsoDateTime.optional(),
  to: IsoDateTime.optional(),
  limit: Limit,
  cursor: z.string().regex(/^[0-9]{1,18}$/).optional(),
});

export const AnalyticsQuery = z.strictObject({ from: IsoDateTime, to: IsoDateTime, city: CitySlug.optional() });
export const CityQuery = z.strictObject({ city: CitySlug.optional() });
export const SearchQuery = z.strictObject({ q: z.string().trim().min(1).max(120) });
export const CsvQuery = z.strictObject({ format: z.enum(['json', 'csv']).default('json') });

/* ================================================================== responses */

export interface Page<T> {
  items: T[];
  next_cursor: string | null;
}

export interface AdminMeDTO {
  user: { id: string; email: string | null };
  /** 'aal1' until the TOTP step is done; every other hq route needs 'aal2'. */
  aal: 'aal1' | 'aal2';
  staff: { userId: string; email: string | null; role: Role; status: 'active' | 'suspended'; permissions: Permission[] };
  /** Razorpay keys are test keys (rzp_test_…): hq shows a TEST MODE badge. */
  test_mode: boolean;
}

export interface EventStats {
  confirmed: number; held: number; seats_left: number; released: number; voided: number;
  attended: number; no_show: number; interest: number; interest_waiting: number;
  gross_paise: number; refunded_paise: number;
}

export interface AdminEventDTO {
  id: string; slug: string; city_slug: string; kind: 'matched' | 'partner'; format: string; title: string;
  hook: string | null; description: string | null; area: string;
  venue_id: string | null; venue_name: string | null; venue_address: string | null; venue_map_url: string | null;
  host_name: string | null; host_blurb: string | null;
  starts_at: string; ends_at: string | null; booking_closes_at: string; venue_reveal_at: string | null;
  price_paise: number; price_note: string | null; spend_note: string | null;
  capacity: number; min_seats: number; pod_size: number; women_only: boolean;
  languages: string[]; age_brackets: string[] | null; energy: number; depth: number;
  tags: string[]; for_archetypes: string[]; cover_url: string | null;
  status: 'draft' | 'published' | 'cancelled'; cancel_reason: string | null;
  published_at: string | null; cancelled_at: string | null; created_at: string; updated_at: string;
  stats: EventStats;
  venue: { id: string; name: string; area: string | null; address: string | null; map_url: string | null; status: string } | null;
  format_info: { key: string; label: string; emoji: string | null } | null;
  pods: { status: 'draft' | 'final'; version: number; finalized_at: string | null; count: number } | null;
}

export interface NoteDTO { id: string; body: string; author_email: string | null; created_at: string }

export interface AdminEventDetailDTO extends AdminEventDTO {
  funnel: Array<{ source: string; holds: number; confirmed: number }>;
  flags: { below_min: boolean; closing_soon: boolean; pods_pending: boolean };
  can_delete: boolean;
  notes: NoteDTO[];
}

export interface RosterGuestDTO {
  booking_id: string; user_id: string | null; status: string; confirmed_at: string; source: string | null;
  attendance: 'attended' | 'no_show' | null; comp: boolean;
  display_name: string | null; email: string | null; whatsapp: string | null;
  age_bracket: string | null; gender: string | null; table_pref: string | null; languages: string[];
  archetype: { key: string; name: string; emoji: string } | null;
  traits: Record<string, number> | null;
  /** Quiz tags (interests, drinks, smokes, genres…); missing from older servers. */
  tags?: Record<string, string[]> | null;
  pod_id: string | null; pod_label: string | null;
}

export interface InterestDTO {
  user_id: string; display_name: string | null; email: string | null; created_at: string; notified_at: string | null; booked: boolean;
}

export interface FormatRowDTO {
  key: string; label: string; plural: string; emoji: string | null; sort: number; cover_url: string | null; active: boolean;
  created_at: string; updated_at: string; events: number; builtin: boolean;
}

export interface VenueDTO {
  id: string; city_slug: string; name: string; type: (typeof VENUE_TYPES)[number]; area: string | null; address: string | null;
  map_url: string | null; contact_name: string | null; contact_phone: string | null; contact_email: string | null;
  capacity_note: string | null; notes: string | null; cover_url: string | null; status: 'active' | 'archived';
  created_at: string; updated_at: string; upcoming: number; past: number;
  events?: Array<{ id: string; slug: string; title: string; starts_at: string; status: string; kind: string }>;
}

export interface CityRowDTO {
  slug: string; name: string; status: 'live' | 'next' | 'waitlist'; sort: number; created_at: string; updated_at: string;
  people: number; events: number; venues: number;
}

export interface BannerDTO {
  id: string; message: string; link_url: string | null; link_label: string | null; tone: 'info' | 'promo' | 'alert';
  placement: 'all' | 'landing' | 'events'; city_slug: string | null; starts_at: string | null; ends_at: string | null;
  status: 'draft' | 'published'; sort: number; created_at: string; updated_at: string;
}

export interface FaqDTO {
  id: string; question: string; answer: string; placement: 'both' | 'landing' | 'events'; sort: number;
  status: 'draft' | 'published'; created_at: string; updated_at: string;
}

export type SettingsDTO = Record<string, { value: unknown; updated_at: string; updated_by: string | null }>;

export interface PersonDTO {
  user_id: string; email: string | null; is_anonymous: boolean; created_at: string; last_sign_in_at: string | null;
  display_name: string | null; city_slug: string | null; city_other: string | null; age_bracket: string | null;
  gender: string | null; table_pref: string | null; languages: string[]; whatsapp: string | null;
  suspended_at: string | null; suspended_reason: string | null;
  quiz_status: 'in_progress' | 'submitted' | null;
  archetype: { key: string; name: string; emoji: string } | null;
  bookings: number; staff_role: Role | null;
}

export interface QuizAnswerDTO {
  key: string; chapter: string; prompt: string; kind: string; scale: number | null; options: string[];
  /** text questions (e.g. job title). */
  text?: string | null;
  /** search questions: own entries (not in the list). */
  custom?: string[];
  /** an optional question passed over. */
  skipped?: boolean;
}

export interface PersonDetailDTO extends Omit<PersonDTO, 'bookings'> {
  profile: Record<string, unknown> | null;
  quiz: {
    response_id: string; status: string; started_at: string; submitted_at: string | null; last_activity_at: string;
    locked_at: string | null;
    /** Questionnaire version answered; `current` = it's the published one. Missing from older servers. */
    version?: number; current?: boolean;
    result: {
      archetype?: { key: string; name: string; emoji: string; blurb?: string }; traits?: Record<string, number>;
      tags?: Record<string, unknown>; favourites?: string[];
    } | null;
    answers: QuizAnswerDTO[];
  } | null;
  bookings: AdminBookingDTO[];
  payments: AdminPaymentDTO[];
  interest: Array<{ event_id: string; title: string; starts_at: string; created_at: string; notified_at: string | null }>;
  notes: NoteDTO[];
  activity: Array<{ at: string; action: string; summary: string | null; actor_email: string | null }>;
}

export interface AdminBookingDTO {
  id: string; event_id: string; user_id: string | null;
  status: 'held' | 'confirmed' | 'expired' | 'released' | 'voided'; live_status: string;
  amount_paise: number; hold_expires_at: string | null; rzp_order_id: string | null; source: string | null;
  confirmed_at: string | null; ended_at: string | null; created_at: string; updated_at: string;
  attendance: 'attended' | 'no_show' | null; attendance_marked_at: string | null;
  void_reason: string | null; transferred_from: string | null; created_by: string | null; comp_reason: string | null;
  event: { id: string; slug: string; title: string; starts_at: string; status: string; kind: string; format: string; price_paise: number };
  person: { user_id: string; display_name: string | null; email: string | null; whatsapp: string | null } | null;
  payment: { id: string; rzp_payment_id: string; status: string; amount_paise: number; refund_reason: string | null } | null;
  pod_label: string | null;
}

export interface AdminBookingDetailDTO extends AdminBookingDTO {
  payments: AdminPaymentDTO[];
  notes: NoteDTO[];
  activity: Array<{ at: string; action: string; summary: string | null; actor_email: string | null }>;
}

export interface AdminPaymentDTO {
  id: string; booking_id: string | null; user_id: string | null; rzp_payment_id: string; rzp_order_id: string | null;
  amount_paise: number; currency: string;
  status: 'captured' | 'refund_due' | 'refund_pending' | 'refunded' | 'refund_failed';
  refund_reason: string | null; refund_id: string | null; refund_error: string | null; refunded_at: string | null;
  refund_attempt: number; refund_note: string | null; refund_requested_by: string | null;
  created_at: string; updated_at: string;
  booking: { id: string; status: string; event_id: string } | null;
  event: { id: string; slug: string; title: string; starts_at: string } | null;
  person: { user_id: string; display_name: string | null; email: string | null } | null;
  requested_by_email: string | null;
  needs_attention: boolean;
}

export interface PaymentSummaryDTO {
  gross_paise: number; refunded_paise: number; refunding_paise: number; failed_paise: number; net_paise: number;
  payments: number; refunds: number; attention: number;
}

export interface PodDTO {
  id: string; event_id: string; label: string; table_label: string | null; venue_id: string | null; venue_name: string | null;
  meet_note: string | null; internal_note: string | null; sort: number; created_at: string; members: string[];
}

export interface PodsBoardDTO {
  event: {
    id: string; slug: string; title: string; kind: string; city_slug: string; starts_at: string; venue_reveal_at: string | null;
    pod_size: number; women_only: boolean; capacity: number; status: string;
    venue: { name: string; address: string | null; mapUrl: string | null } | null;
  };
  layout: { event_id: string; status: 'draft' | 'final'; version: number; finalized_at: string | null; finalized_by_email: string | null; updated_at: string } | null;
  pods: PodDTO[];
  guests: RosterGuestDTO[];
}

export interface StaffDTO {
  user_id: string; role: Role; status: 'active' | 'suspended'; created_by: string | null; created_at: string; updated_at: string;
  last_seen_at: string | null; email: string; display_name: string | null; last_sign_in_at: string | null; created_by_email: string | null;
}

export interface AuditDTO {
  id: number; at: string; actor_id: string | null; actor_email: string | null; action: string; entity_type: string;
  entity_id: string | null; summary: string | null; before: unknown; after: unknown; request_id: string | null;
}

export interface SearchDTO {
  users: Array<{ user_id: string; display_name: string | null; email: string | null }>;
  events: Array<{ id: string; title: string; slug: string; starts_at: string; status: string }>;
  bookings: Array<{ id: string; status: string; event_title: string }>;
  payments: Array<{ id: string; rzp_payment_id: string; status: string; amount_paise: number }>;
}

export interface Kpi { current: number; previous: number; value?: number }

export interface DashboardDTO {
  generated_at: string;
  kpis: {
    members: Kpi; quiz_completions: Kpi; seats_booked: Kpi; net_revenue_paise: Kpi | null;
    upcoming: { events: number; seats: number; capacity: number; avg_fill: number };
  };
  series: Array<{ day: string; members: number; quiz: number; seats: number; net_paise: number | null }>;
  attention: {
    below_min: Array<{ id: string; title: string; starts_at: string; booking_closes_at: string; confirmed: number; min_seats: number }>;
    pods_pending: Array<{ id: string; title: string; venue_reveal_at: string; urgent: boolean; pods: 'none' | 'draft' }>;
    payments: number | null;
    attendance: Array<{ id: string; title: string; starts_at: string }>;
    /** messages that failed in the last 24 h (with notifications.read) */
    notifications?: number;
    /** messages due over 30 minutes ago and still not sent: the sender may be down */
    messages_stuck?: number;
  };
  upcoming: Array<{
    id: string; slug: string; title: string; format: string; kind: string; starts_at: string; capacity: number;
    min_seats: number; confirmed: number; held: number; pods: 'draft' | 'final' | null;
  }>;
  activity: Array<{
    at: string; kind: 'booking' | 'quiz' | 'staff'; id: string | number; user_id?: string; who: string | null; what: string | null;
    summary?: string | null; entity_type?: string; entity_id?: string | null;
  }>;
}

export interface Breakdown { key: string; count: number; name?: string; emoji?: string }

export interface AnalyticsDTO {
  range: { from: string; to: string; city: string | null };
  acquisition: {
    daily: Array<{ day: string; quiz_started: number; quiz_submitted: number; members: number }>;
    totals: { quiz_started: number; quiz_submitted: number; with_account: number };
    cities: Array<{ city: string; people: number }>;
  };
  funnel: {
    quiz_submitted: number; held: number; confirmed: number; attended: number;
    by_source: Array<{ source: string; holds: number; confirmed: number }>;
  };
  events: {
    count: number; capacity: number; seated: number; fill: number; sold_out: number; below_min: number;
    by_format: Array<{ format: string; events: number; seated: number; capacity: number; fill: number | null }>;
    by_weekday: Array<{ dow: number; events: number; seated: number; fill: number | null }>;
    by_slot: Array<{ slot: string; events: number; seated: number; fill: number | null }>;
    top: Array<{ id: string; title: string; starts_at: string; seated: number; capacity: number }>;
  };
  attendance: { attended: number; no_show: number; unmarked: number };
  revenue: {
    gross_paise: number; refunded_paise: number; net_paise: number;
    reasons: Array<{ reason: string; count: number; paise: number }>;
    daily: Array<{ day: string; gross_paise: number; refunded_paise: number }>;
  } | null;
  audience: { archetypes: Breakdown[]; age: Breakdown[]; gender: Breakdown[]; languages: Breakdown[]; table_pref: Breakdown[] };
}

export interface SystemDTO {
  cron: Array<{ jobname: string; schedule: string; active: boolean; last_run: { status: string; start_time: string; end_time: string | null; message: string | null } | null; failures_24h: number }>;
  last_payment_webhook: string | null;
  refunds: { due: number; pending: number; failed: number };
  holds_open: number;
  database_time: string;
  /** Added by the Edge Function: which integrations have their secrets set (never the values). */
  integrations: Record<
    'razorpay' | 'razorpay_webhook' | 'jobs' | 'storage' | 'email' | 'email_webhook' | 'unsubscribe' | 'whatsapp' | 'whatsapp_webhook',
    boolean
  >;
  razorpay_mode: 'test' | 'live' | null;
}

export interface UploadDTO { upload_url: string; public_url: string; path: string }

export type Channel = (typeof CHANNELS)[number];
export type NotificationStatus = (typeof NOTIFICATION_STATUSES)[number];
export type SkipReason = (typeof SKIP_REASONS)[number];
export type Consent = 'transactional' | 'waitlist' | 'marketing';

export interface NotificationDTO {
  id: string;
  created_at: string;
  channel: Channel;
  template: string;
  template_label: string | null;
  consent: Consent;
  status: NotificationStatus;
  skip_reason: SkipReason | null;
  error: string | null;
  attempts: number;
  scheduled_for: string;
  sent_at: string | null;
  delivered_at: string | null;
  provider_id: string | null;
  vars: Record<string, string | number | null>;
  /** `to` is masked without users.pii */
  user: { id: string; name: string | null; to: string | null };
  event: { id: string; title: string } | null;
  campaign: { id: string; title: string } | null;
}

export interface MessageStatsDTO {
  /** last 7 days, per channel and status */
  week: Partial<Record<Channel, Partial<Record<NotificationStatus, number>>>>;
  /** due and not yet sent */
  pending: number;
  oldest_pending_at: string | null;
  failed_24h: number;
  /** inside WhatsApp quiet hours right now (WhatsApp waits) */
  quiet_now: boolean;
  /** the last delivery receipt from each provider: proof its webhook works */
  receipts: Partial<Record<'resend' | 'whatsapp', { at: string; type: string | null }>>;
  suppressed: number;
  /** Added by the Edge Function: which channels have their secrets set. */
  channels: Record<Channel, boolean>;
}

export interface TemplateDTO {
  key: string;
  kind: 'transactional' | 'announcement';
  label: string;
  description: string;
  vars: string[];
  sample: Record<string, string | number | null>;
  email_enabled: boolean;
  email_subject: string;
  email_body: string;
  whatsapp_enabled: boolean;
  wa_template: string | null;
  wa_language: string;
  wa_params: string[];
  updated_at: string;
  sent_7d: number;
}

export interface CampaignDTO {
  id: string;
  title: string;
  audience: AudienceInput;
  audience_label: string;
  channels: Channel[];
  subject: string;
  body: string;
  wa_text: string;
  status: 'draft' | 'scheduled' | 'sent' | 'cancelled';
  scheduled_for: string | null;
  sent_at: string | null;
  recipients: number | null;
  created_at: string;
  updated_at: string;
  created_by: string | null;
  counts: Partial<Record<NotificationStatus, number>>;
}

export interface AudienceCountDTO {
  people: number;
  /** reachable by email (has an address, not bounced, not unsubscribed where that applies) */
  email: number;
  /** has a WhatsApp number and hasn't replied STOP */
  whatsapp: number;
  /** the audience's WhatsApp template is approved and switched on */
  whatsapp_template_on: boolean;
}

export interface InterestNotifyDTO { notified: number; free: number }
