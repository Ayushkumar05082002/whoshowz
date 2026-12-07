/**
 * whoshowz-admin-mock: seeded, in-memory data for hq's mock backend (`vite dev` without Supabase,
 * and E2E). Never in production builds (CI greps for the marker above). Dates are relative to now.
 */
import { archetypes } from '@content/questionnaire.vibe.v1.json';
import type {
  AudienceInput, AuditDTO, BannerDTO, CampaignDTO, Channel, CityRowDTO, Consent, FaqDTO, FormatRowDTO, NoteDTO, NotificationStatus, PodDTO,
  SkipReason, TemplateDTO, VenueDTO,
} from '@shared/admin-contract.ts';
import type { Role } from '@shared/admin-perms.ts';
import { SETTINGS } from '@shared/settings.ts';
import { SAMPLE, sampleId, sampleStart } from '../../events/sample.ts';
import { SEED_TEMPLATES } from './templates.ts';

export const MOCK_MARKER = 'whoshowz-admin-mock';
const H = 3_600_000;
const D = 24 * H;

export interface MPerson {
  user_id: string; email: string | null; is_anonymous: boolean; created_at: string; last_sign_in_at: string | null;
  display_name: string | null; city_slug: string | null; city_other: string | null; age_bracket: string | null; gender: string | null;
  table_pref: string | null; languages: string[]; whatsapp: string | null; suspended_at: string | null; suspended_reason: string | null;
  quiz_status: 'in_progress' | 'submitted' | null; archetype: string | null; traits: Record<string, number> | null;
  quiz_started_at: string | null; quiz_submitted_at: string | null; quiz_locked_at: string | null; profile_updated_at: string;
}

export interface MEvent {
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
}

export interface MBooking {
  id: string; event_id: string; user_id: string | null; status: 'held' | 'confirmed' | 'expired' | 'released' | 'voided';
  amount_paise: number; hold_expires_at: string | null; rzp_order_id: string | null; source: string | null;
  confirmed_at: string | null; ended_at: string | null; created_at: string; updated_at: string;
  attendance: 'attended' | 'no_show' | null; attendance_marked_at: string | null;
  void_reason: string | null; transferred_from: string | null; created_by: string | null; comp_reason: string | null;
}

export interface MPayment {
  id: string; booking_id: string | null; user_id: string | null; rzp_payment_id: string; rzp_order_id: string | null;
  amount_paise: number; currency: string; status: 'captured' | 'refund_due' | 'refund_pending' | 'refunded' | 'refund_failed';
  refund_reason: string | null; refund_id: string | null; refund_error: string | null; refunded_at: string | null;
  refund_attempt: number; refund_note: string | null; refund_requested_by: string | null; created_at: string; updated_at: string;
}

export interface MStaff { user_id: string; role: Role; status: 'active' | 'suspended'; created_by: string | null; created_at: string; updated_at: string; last_seen_at: string | null }
export interface MLayout { event_id: string; status: 'draft' | 'final'; version: number; finalized_at: string | null; finalized_by: string | null; updated_at: string }
export interface MInterest { event_id: string; user_id: string; created_at: string; notified_at: string | null }
export interface MNote extends NoteDTO { entity: 'event' | 'user' | 'booking'; entity_id: string }
export type MTemplate = Omit<TemplateDTO, 'sent_7d'>;
export interface MNotification {
  id: string; user_id: string; channel: Channel; template: string; consent: Consent; vars: Record<string, string | number | null>;
  event_id: string | null; campaign_id: string | null; status: NotificationStatus; skip_reason: SkipReason | null; error: string | null;
  attempts: number; scheduled_for: string; sent_at: string | null; delivered_at: string | null; provider_id: string | null;
  created_at: string; updated_at: string;
}
export interface MCampaign {
  id: string; title: string; audience: AudienceInput; channels: Channel[]; subject: string; body: string; wa_text: string;
  status: CampaignDTO['status']; scheduled_for: string | null; sent_at: string | null; recipients: number | null;
  created_by: string | null; created_at: string; updated_at: string;
}
/** Contact preferences (private.contact_prefs). */
export interface MContact { user_id: string; news: boolean; unsubscribed: boolean; wa_opt_out: boolean }

export interface MockDb {
  people: MPerson[];
  staff: MStaff[];
  formats: FormatRowDTO[];
  cities: CityRowDTO[];
  venues: VenueDTO[];
  events: MEvent[];
  bookings: MBooking[];
  payments: MPayment[];
  layouts: MLayout[];
  pods: PodDTO[];
  interest: MInterest[];
  notes: MNote[];
  audit: AuditDTO[];
  settings: Record<string, { value: unknown; updated_at: string; updated_by: string | null }>;
  banners: BannerDTO[];
  faqs: FaqDTO[];
  templates: MTemplate[];
  notifications: MNotification[];
  campaigns: MCampaign[];
  contacts: MContact[];
  seq: number;
}

/** "Tue, 8 Dec · 8:00 pm" in IST, like private.ist_when. */
export function istWhen(t: number | string): string {
  const d = new Date((typeof t === 'string' ? Date.parse(t) : t) + 330 * 60_000);
  const day = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][d.getUTCDay()];
  const mon = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][d.getUTCMonth()];
  const h = d.getUTCHours();
  return `${day}, ${d.getUTCDate()} ${mon} · ${h % 12 || 12}:${String(d.getUTCMinutes()).padStart(2, '0')} ${h < 12 ? 'am' : 'pm'}`;
}

/** Deterministic randomness, so every reload shows the same demo. */
function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function uid(seed: string): string {
  return sampleId(`${MOCK_MARKER}:${seed}`);
}

const NAMES = [
  'Aanya', 'Aarav', 'Ishita', 'Kabir', 'Meera', 'Rohan', 'Saanvi', 'Vihaan', 'Diya', 'Arjun', 'Tara', 'Neel', 'Zoya', 'Kunal', 'Anika',
  'Dev', 'Riya', 'Aditya', 'Myra', 'Yash', 'Kiara', 'Reyansh', 'Nisha', 'Vivaan', 'Pari', 'Advait', 'Sara', 'Krish', 'Avni', 'Ayaan',
  'Ira', 'Shaurya', 'Navya', 'Atharv', 'Jiya', 'Rudra', 'Aadhya', 'Parth', 'Mahi', 'Om', 'Sia', 'Laksh', 'Prisha', 'Dhruv', 'Anvi',
  'Ritvik', 'Kavya', 'Ved', 'Tanvi', 'Ansh', 'Mishka', 'Arnav', 'Aarohi', 'Samar', 'Eva', 'Hridhaan', 'Inaya', 'Veer', 'Amaira', 'Kian',
];
const WOMEN = new Set(['Aanya', 'Ishita', 'Meera', 'Saanvi', 'Diya', 'Tara', 'Zoya', 'Anika', 'Riya', 'Myra', 'Kiara', 'Nisha', 'Pari', 'Sara', 'Avni', 'Ira', 'Navya', 'Jiya', 'Aadhya', 'Mahi', 'Sia', 'Prisha', 'Anvi', 'Kavya', 'Tanvi', 'Mishka', 'Aarohi', 'Eva', 'Inaya', 'Amaira']);
const SURNAMES = ['Sharma', 'Kapoor', 'Mehta', 'Singh', 'Iyer', 'Bose', 'Khanna', 'Gill', 'Reddy', 'Nair', 'Malhotra', 'Chopra', 'Das', 'Joshi', 'Verma'];
const AGES = ['18_20', '21_24', '21_24', '25_29', '25_29', '25_29', '30_34', '35_plus'];
const LANG_SETS = [['english', 'hindi'], ['english', 'hindi'], ['english', 'hindi', 'punjabi'], ['english'], ['english', 'tamil'], ['hindi', 'english', 'bengali']];
const TRAITS = ['energy', 'depth', 'spontaneity', 'novelty', 'directness', 'pace'];

export function seed(now = Date.now()): MockDb {
  const r = rng(20261207);
  const iso = (t: number) => new Date(t).toISOString();
  const pick = <T>(xs: readonly T[]): T => xs[Math.floor(r() * xs.length)]!;
  const created = iso(now - 60 * D);

  const formats: FormatRowDTO[] = [
    ['dinner', 'dinner', 'dinners', '🍝', 10], ['drinks', 'drinks', 'drinks', '🍹', 20], ['cafe', 'café', 'cafés', '☕', 30],
    ['activity', 'side quest', 'side quests', '🎨', 40], ['after_party', 'after-party', 'after-parties', '🪩', 50],
  ].map(([key, label, plural, emoji, sort]) => ({
    key: key as string, label: label as string, plural: plural as string, emoji: emoji as string, sort: sort as number, cover_url: null,
    active: true, created_at: created, updated_at: created, events: 0, builtin: true,
  }));

  const cities: CityRowDTO[] = [
    ['new-delhi-ncr', 'New Delhi NCR', 'live', 10], ['gurgaon', 'Gurgaon', 'waitlist', 20], ['jaipur', 'Jaipur', 'waitlist', 30], ['bangalore', 'Bangalore', 'waitlist', 40],
  ].map(([slug, name, status, sort]) => ({ slug: slug as string, name: name as string, status: status as 'live', sort: sort as number, created_at: created, updated_at: created, people: 0, events: 0, venues: 0 }));

  const venue = (key: string, name: string, type: VenueDTO['type'], area: string, contact: string): VenueDTO => ({
    id: uid(`venue-${key}`), city_slug: 'new-delhi-ncr', name, type, area, address: `${area}, New Delhi`, map_url: `https://maps.google.com/?q=${encodeURIComponent(name)}`,
    contact_name: contact, contact_phone: '+919810000000', contact_email: `hello@${key}.example`, capacity_note: '2 tables of 6', notes: null,
    cover_url: null, status: 'active', created_at: created, updated_at: created, upcoming: 0, past: 0,
  });
  const venues = [
    venue('olive', 'olive & oak', 'restaurant', 'hauz khas', 'Priya'),
    venue('perch', 'the perch', 'bar', 'khan market', 'Sameer'),
    venue('blue-tokai', 'blue tokai', 'cafe', 'saket', 'Ankit'),
    venue('clay', 'the clay house', 'activity', 'shahpur jat', 'Leela'),
  ];

  // people
  const people: MPerson[] = [];
  for (let i = 0; i < 64; i++) {
    const first = NAMES[i % NAMES.length]!;
    const name = `${first} ${SURNAMES[(i * 7) % SURNAMES.length]}`;
    const joined = now - (2 + r() * 50) * D;
    const anon = i % 13 === 12;
    const submitted = i % 9 !== 8;
    const traits = submitted ? Object.fromEntries(TRAITS.map((t) => [t, Math.round((r() * 2 - 1) * 1000) / 1000])) : null;
    const woman = WOMEN.has(first);
    people.push({
      user_id: uid(`person-${i}`), email: anon ? null : `${first.toLowerCase()}.${i}@example.com`, is_anonymous: anon,
      created_at: iso(joined), last_sign_in_at: iso(joined + r() * (now - joined)),
      display_name: name, city_slug: i % 11 === 10 ? 'jaipur' : i % 17 === 16 ? null : 'new-delhi-ncr', city_other: i % 17 === 16 ? 'Pune' : null,
      age_bracket: pick(AGES), gender: woman ? 'woman' : i % 23 === 5 ? 'non_binary' : 'man', table_pref: woman ? (i % 4 === 0 ? 'women_only' : 'either') : null,
      languages: pick(LANG_SETS), whatsapp: anon ? null : `+9198${String(10_000_000 + i * 7919).slice(0, 8)}`,
      suspended_at: i === 33 ? iso(now - 3 * D) : null, suspended_reason: i === 33 ? 'abusive messages to hosts' : null,
      quiz_status: submitted ? 'submitted' : 'in_progress', archetype: submitted ? archetypes[i % archetypes.length]!.key : null, traits,
      quiz_started_at: iso(joined), quiz_submitted_at: submitted ? iso(joined + 0.2 * H) : null, quiz_locked_at: submitted ? iso(joined + 0.2 * H) : null,
      profile_updated_at: iso(joined),
    });
  }
  const staffPeople: MPerson[] = [
    ['owner@whoshowz.in', 'Ayaan (owner)'], ['ops@whoshowz.in', 'Neha (ops)'], ['finance@whoshowz.in', 'Raghav (finance)'],
    ['support@whoshowz.in', 'Fatima (support)'], ['viewer@whoshowz.in', 'Guest viewer'],
  ].map(([email, name], i) => ({
    user_id: uid(`staff-${email}`), email: email!, is_anonymous: false, created_at: iso(now - 90 * D), last_sign_in_at: iso(now - i * H),
    display_name: name!, city_slug: 'new-delhi-ncr', city_other: null, age_bracket: '25_29', gender: null, table_pref: null, languages: ['english'],
    whatsapp: null, suspended_at: null, suspended_reason: null, quiz_status: null, archetype: null, traits: null, quiz_started_at: null,
    quiz_submitted_at: null, quiz_locked_at: null, profile_updated_at: iso(now - 90 * D),
  }));
  people.push(...staffPeople);
  const roles: Role[] = ['owner', 'ops', 'finance', 'support', 'viewer'];
  const staff: MStaff[] = staffPeople.map((p, i) => ({
    user_id: p.user_id, role: roles[i]!, status: 'active', created_by: i ? staffPeople[0]!.user_id : null, created_at: p.created_at, updated_at: p.created_at,
    last_seen_at: iso(now - i * 3 * H),
  }));

  // events: the site's sample events (upcoming) plus three that already happened
  const events: MEvent[] = [];
  const mk = (s: (typeof SAMPLE)[number], start: number, status: MEvent['status'], suffix = ''): MEvent => {
    const partner = s.kind === 'partner';
    const v = partner ? venues.find((x) => x.name === s.venueName) : undefined;
    return {
      id: sampleId(s.slug + suffix), slug: s.slug + suffix, city_slug: 'new-delhi-ncr', kind: s.kind, format: s.format, title: s.title,
      hook: s.hook ?? null, description: s.description ?? null, area: s.area,
      venue_id: v?.id ?? null, venue_name: v ? null : s.venueName ?? null, venue_address: v ? null : s.venueAddress ?? null, venue_map_url: null,
      host_name: s.hostName ?? null, host_blurb: s.hostBlurb ?? null,
      starts_at: iso(start), ends_at: s.durationMin ? iso(start + s.durationMin * 60_000) : null,
      booking_closes_at: iso(start - (partner ? 2 : 24) * H), venue_reveal_at: partner ? null : iso(start - 12 * H),
      price_paise: s.pricePaise ?? 29900, price_note: s.priceNote ?? null, spend_note: s.spendNote ?? null,
      capacity: s.capacity ?? 12, min_seats: 4, pod_size: 6, women_only: s.womenOnly ?? false,
      languages: s.languages ?? ['english', 'hindi'], age_brackets: s.ageBrackets ?? null, energy: s.energy ?? 0, depth: s.depth ?? 0,
      tags: s.tags ?? [], for_archetypes: s.forArchetypes ?? [], cover_url: null,
      status, cancel_reason: null, published_at: status === 'draft' ? null : iso(start - 10 * D), cancelled_at: null,
      created_at: iso(start - 12 * D), updated_at: iso(start - 10 * D),
    };
  };
  for (const s of SAMPLE) events.push(mk(s, sampleStart(s, now), 'published'));
  const past = SAMPLE.slice(0, 3).map((s, i) => mk(s, sampleStart(s, now) - (8 + i * 3) * D, 'published', `-past-${i}`));
  events.push(...past);
  const draft = mk(SAMPLE[1]!, sampleStart(SAMPLE[1]!, now) + 14 * D, 'draft', '-next');
  draft.title = `${draft.title} (round two)`;
  events.push(draft);

  // bookings + payments
  const bookings: MBooking[] = [];
  const payments: MPayment[] = [];
  const guests = people.filter((p) => !p.is_anonymous && p.quiz_status === 'submitted' && !p.suspended_at);
  let n = 0;
  for (const e of events) {
    if (e.status === 'draft') continue;
    const sample = SAMPLE.find((s) => e.slug.startsWith(s.slug));
    const want = Math.min(e.capacity, sample?.mock?.booked ?? 4);
    const pool = e.women_only ? guests.filter((g) => g.gender === 'woman') : guests;
    const start = Date.parse(e.starts_at);
    for (let k = 0; k < want && k < pool.length; k++) {
      const g = pool[(k * 5 + n) % pool.length]!;
      if (bookings.some((b) => b.event_id === e.id && b.user_id === g.user_id)) continue;
      let at = start - (1 + r() * 6) * D;
      if (at > now - H) at = now - (1 + r() * 9 * 24) * H;
      const id = uid(`booking-${n}`);
      const pastEvent = start < now;
      const comp = n % 19 === 7;
      bookings.push({
        id, event_id: e.id, user_id: g.user_id, status: 'confirmed', amount_paise: comp ? 0 : e.price_paise, hold_expires_at: null,
        rzp_order_id: comp ? null : `order_M${String(n).padStart(6, '0')}`, source: comp ? 'hq' : pick(['picks', 'list', 'share', 'picks']),
        confirmed_at: iso(at), ended_at: null, created_at: iso(at - 4 * 60_000), updated_at: iso(at),
        attendance: pastEvent ? (r() < 0.86 ? 'attended' : 'no_show') : null, attendance_marked_at: pastEvent ? iso(start + 3 * H) : null,
        void_reason: null, transferred_from: null, created_by: comp ? staff[1]!.user_id : null, comp_reason: comp ? 'host\'s friend' : null,
      });
      if (!comp) {
        payments.push({
          id: uid(`payment-${n}`), booking_id: id, user_id: g.user_id, rzp_payment_id: `pay_M${String(n).padStart(8, '0')}`, rzp_order_id: `order_M${String(n).padStart(6, '0')}`,
          amount_paise: e.price_paise, currency: 'INR', status: 'captured', refund_reason: null, refund_id: null, refund_error: null, refunded_at: null,
          refund_attempt: 0, refund_note: null, refund_requested_by: null, created_at: iso(at), updated_at: iso(at),
        });
      }
      n++;
    }
  }
  // a couple of people paying right now
  const soon = events.find((e) => e.slug === 'chaos-happy-hour')!;
  bookings.push({
    id: uid('booking-held'), event_id: soon.id, user_id: guests[40]!.user_id, status: 'held', amount_paise: soon.price_paise,
    hold_expires_at: iso(now + 9 * 60_000), rzp_order_id: 'order_HELD01', source: 'picks', confirmed_at: null, ended_at: null,
    created_at: iso(now - 6 * 60_000), updated_at: iso(now - 6 * 60_000), attendance: null, attendance_marked_at: null,
    void_reason: null, transferred_from: null, created_by: null, comp_reason: null,
  });
  // money that needs a look: a failed refund, a refund in flight, a payment we couldn't match
  const voided = bookings.find((b) => b.amount_paise > 0 && b.status === 'confirmed' && Date.parse(events.find((e) => e.id === b.event_id)!.starts_at) > now)!;
  voided.status = 'voided';
  voided.void_reason = 'goodwill';
  voided.ended_at = iso(now - 2 * D);
  const vp = payments.find((p) => p.booking_id === voided.id)!;
  Object.assign(vp, { status: 'refund_failed', refund_reason: 'goodwill', refund_error: 'BAD_REQUEST_ERROR: payment is not captured', refund_attempt: 1, refund_note: 'double-booked by mistake', updated_at: iso(now - 2 * D) });
  const pending = payments.find((p) => p.status === 'captured' && p !== vp)!;
  Object.assign(pending, { status: 'refunded', refund_reason: 'goodwill', refund_id: 'rfnd_M0000001', refunded_at: iso(now - 5 * D), refund_attempt: 1, refund_note: 'sick on the day' });
  payments.push({
    id: uid('payment-orphan'), booking_id: null, user_id: guests[12]!.user_id, rzp_payment_id: 'pay_ORPHAN0001', rzp_order_id: 'order_ORPHAN01',
    amount_paise: 29900, currency: 'INR', status: 'captured', refund_reason: null, refund_id: null, refund_error: null, refunded_at: null,
    refund_attempt: 0, refund_note: null, refund_requested_by: null, created_at: iso(now - 26 * H), updated_at: iso(now - 26 * H),
  });

  // pods: final for the past events and the first one; a draft for another
  const layouts: MLayout[] = [];
  const pods: PodDTO[] = [];
  const podify = (e: MEvent, status: 'draft' | 'final') => {
    const conf = bookings.filter((b) => b.event_id === e.id && b.status === 'confirmed');
    const k = Math.max(1, Math.round(conf.length / e.pod_size));
    layouts.push({ event_id: e.id, status, version: status === 'final' ? 2 : 1, finalized_at: status === 'final' ? iso(Date.parse(e.starts_at) - 14 * H) : null, finalized_by: status === 'final' ? staff[1]!.user_id : null, updated_at: iso(Date.parse(e.starts_at) - 14 * H) });
    for (let i = 0; i < k; i++) {
      pods.push({
        id: uid(`pod-${e.id}-${i}`), event_id: e.id, label: `table ${i + 1}`, table_label: i ? 'the window table' : 'the long table', venue_id: venues[i % 2]!.id,
        venue_name: venues[i % 2]!.name, meet_note: 'ask for the whoShowz table', internal_note: null, sort: i, created_at: iso(now - D),
        members: conf.filter((_, j) => j % k === i).map((b) => b.id),
      });
    }
  };
  for (const e of past.filter((x) => x.kind === 'matched')) podify(e, 'final');
  const firstMatched = events.find((e) => e.slug === 'overthinkers-dinner')!;
  podify(firstMatched, 'draft');

  const interest: MInterest[] = guests.slice(0, 7).map((g, i) => ({
    event_id: events.find((e) => e.slug === 'board-games-and-beer')!.id, user_id: g.user_id, created_at: iso(now - (i + 1) * 5 * H), notified_at: i < 2 ? iso(now - H) : null,
  }));

  const settings = Object.fromEntries(Object.entries(SETTINGS).map(([k, d]) => [k, { value: d.default, updated_at: created, updated_by: null }]));

  const banners: BannerDTO[] = [{
    id: uid('banner-1'), message: 'new: sunday coffee tables in saket ☕', link_url: '/events/', link_label: 'see tables', tone: 'promo', placement: 'all',
    city_slug: 'new-delhi-ncr', starts_at: null, ends_at: iso(now + 10 * D), status: 'published', sort: 10, created_at: iso(now - 4 * D), updated_at: iso(now - 4 * D),
  }];
  const faqs: FaqDTO[] = [
    ['how does matching work?', 'you take a 3-minute quiz. we seat you with people whose answers fit yours: energy, conversation style, what you\'re into.'],
    ['what does the price cover?', 'your seat and the matching. food and drinks at the venue are on you (we say roughly how much on each event).'],
    ['can I get a refund?', 'if we cancel, or the table doesn\'t form, you get **100% back** automatically. if you cancel yourself, we can\'t refund.'],
    ['when do I find out the venue?', 'for matched tables, 12 hours before. partner events show it straight away.'],
    ['is it safe?', 'everyone signs in with their email, and we only seat people who agreed to the [house rules](/legal/rules/).'],
  ].map(([q, a], i) => ({
    id: uid(`faq-${i}`), question: q!, answer: a!, placement: 'both', sort: (i + 1) * 10, status: 'published', created_at: created, updated_at: created,
  }));

  const audit: AuditDTO[] = [
    { id: 3, at: iso(now - 2 * D), actor_id: staff[2]!.user_id, actor_email: 'finance@whoshowz.in', action: 'payment.refund', entity_type: 'payment', entity_id: vp.id, summary: 'goodwill refund (double-booked)', before: { status: 'captured' }, after: { status: 'refund_due' }, request_id: null },
    { id: 2, at: iso(now - 3 * D), actor_id: staff[0]!.user_id, actor_email: 'owner@whoshowz.in', action: 'user.suspend', entity_type: 'user', entity_id: people[33]!.user_id, summary: 'abusive messages to hosts', before: null, after: null, request_id: null },
    { id: 1, at: iso(now - 9 * D), actor_id: staff[1]!.user_id, actor_email: 'ops@whoshowz.in', action: 'event.publish', entity_type: 'event', entity_id: events[0]!.id, summary: events[0]!.title, before: { status: 'draft' }, after: { status: 'published' }, request_id: null },
  ];

  /* messages: what the outbox would hold after a couple of months */
  const templates: MTemplate[] = SEED_TEMPLATES.map((t) => ({ ...t, updated_at: created }));
  const notifications: MNotification[] = [];
  const contacts: MContact[] = people.filter((p) => !p.is_anonymous).map((p, i) => ({
    user_id: p.user_id, news: i % 3 === 0, unsubscribed: i % 17 === 5, wa_opt_out: i % 23 === 4,
  }));
  const evVars = (e: MEvent) => ({ event_title: e.title, event_when: istWhen(e.starts_at), event_area: e.area, event_slug: e.slug });
  const nameOf = (id: string | null) => people.find((p) => p.user_id === id)?.display_name?.split(' ')[0] ?? 'there';
  const msg = (n: Partial<MNotification> & Pick<MNotification, 'user_id' | 'template' | 'created_at'>): void => {
    const status = n.status ?? 'delivered';
    const sent = ['sent', 'delivered', 'read'].includes(status);
    notifications.push({
      id: uid(`msg-${notifications.length}`), channel: 'email', consent: 'transactional', event_id: null, campaign_id: null,
      status, skip_reason: null, error: null, attempts: status === 'skipped' || status === 'queued' ? 0 : 1, scheduled_for: n.created_at,
      sent_at: sent ? n.created_at : null, delivered_at: status === 'delivered' || status === 'read' ? n.created_at : null,
      provider_id: sent ? `re_${notifications.length.toString(36).padStart(8, '0')}` : null, updated_at: n.created_at, ...n,
      vars: { name: nameOf(n.user_id), ...n.vars },
    });
  };
  for (const b of bookings.filter((x) => x.confirmed_at && x.user_id)) {
    const e = events.find((x) => x.id === b.event_id)!;
    msg({
      user_id: b.user_id!, template: 'booking_confirmed', event_id: e.id, created_at: b.confirmed_at!,
      vars: { ...evVars(e), amount: b.amount_paise ? `₹${b.amount_paise / 100}` : 'free', venue_line: 'the venue drops here 12 hrs before.' },
    });
    const start = Date.parse(e.starts_at);
    if (start < now && b.status === 'confirmed') {
      msg({ user_id: b.user_id!, template: 'event_reminder', event_id: e.id, created_at: iso(start - 24 * H), vars: evVars(e) });
      msg({ user_id: b.user_id!, template: 'venue_drop', event_id: e.id, created_at: iso(start - 12 * H), vars: { ...evVars(e), venue_name: e.venue_name ?? 'olive & oak' } });
    } else if (start > now && start - 24 * H <= now && b.status === 'confirmed') {
      // the scheduler only writes a reminder once it's due, never ahead of time
      msg({ user_id: b.user_id!, template: 'event_reminder', event_id: e.id, created_at: iso(start - 24 * H), vars: evVars(e) });
    }
  }
  const withMsgs = notifications.filter((n) => n.template === 'booking_confirmed');
  if (withMsgs[3]) Object.assign(withMsgs[3], { status: 'failed', delivered_at: null, error: 'bounced: 550 5.1.1 mailbox does not exist' });
  if (withMsgs[8]) Object.assign(withMsgs[8], { status: 'skipped', sent_at: null, delivered_at: null, provider_id: null, attempts: 0, skip_reason: 'suppressed' });
  if (withMsgs[11]) Object.assign(withMsgs[11], { status: 'read' });
  staff.forEach((st) => msg({ user_id: st.user_id, template: 'staff_invited', created_at: st.created_at, vars: { role: st.role, invited_by: 'owner@whoshowz.in' } }));
  interest.filter((i) => i.notified_at).forEach((i) => msg({
    user_id: i.user_id, template: 'seats_open', event_id: i.event_id, created_at: i.notified_at!, vars: evVars(events.find((e) => e.id === i.event_id)!),
  }));

  const campaigns: MCampaign[] = [{
    id: uid('campaign-1'), title: 'saket coffee tables', audience: { type: 'segment', city: 'new-delhi-ncr' }, channels: ['email'],
    subject: 'new: sunday coffee tables ☕', body: 'hey {{name}},\n\nsunday mornings just got better: small coffee tables in saket, 6 people, matched on vibe.\n\n[see the tables]({{events_url}})\n\nfroggy 🐸',
    wa_text: '', status: 'sent', scheduled_for: null, sent_at: iso(now - 4 * D), recipients: 0, created_by: staff[1]!.user_id, created_at: iso(now - 5 * D), updated_at: iso(now - 4 * D),
  }, {
    id: uid('campaign-2'), title: 'jaipur is next', audience: { type: 'waitlist', city: 'jaipur' }, channels: ['email'],
    subject: '{{city}} is open 🎉', body: 'hey {{name}},\n\nyou asked to hear first: whoShowz tables are now open in **{{city}}**.\n\n{{message}}\n\n[see the tables]({{events_url}})\n\nfroggy 🐸',
    wa_text: 'first tables are next weekend, and they\'re small.', status: 'draft', scheduled_for: null, sent_at: null, recipients: null,
    created_by: staff[1]!.user_id, created_at: iso(now - D), updated_at: iso(now - D),
  }];
  const news = contacts.filter((c) => c.news && !c.unsubscribed);
  news.forEach((c, i) => msg({
    user_id: c.user_id, template: 'announcement', consent: 'marketing', campaign_id: campaigns[0]!.id, created_at: iso(now - 4 * D),
    status: i % 9 === 4 ? 'failed' : 'delivered', error: i % 9 === 4 ? 'bounced: mailbox full' : null,
  }));
  campaigns[0]!.recipients = news.length;
  notifications.sort((a, b) => b.created_at.localeCompare(a.created_at));

  return {
    people, staff, formats, cities, venues, events, bookings, payments, layouts, pods, interest, notes: [], audit, settings, banners, faqs,
    templates, notifications, campaigns, contacts, seq: 100,
  };
}
