/**
 * whoshowz-admin-mock: hq against in-memory demo data (`vite dev` without Supabase, and E2E).
 * Sign in as owner@ / ops@ / finance@ / support@ / viewer@whoshowz.in; every code is 123456.
 * Same routes, permissions, masking and error shapes as /v1/admin/*. Changes last for the tab
 * (sessionStorage). Never in production builds: CI greps dist for the marker above.
 */
import content from '@content/questionnaire.vibe.v2.json';
import {
  AdminProfilePatch, BannerCreateBody, BannerPatchBody, CampaignAudienceBody, CampaignCreateBody, CampaignSendBody, CampaignUpdateBody,
  NotificationsQuery, SENDER_VARS, TemplatePatchBody, CancelBookingBody, CancelEventBody, CityBody, CompBookingBody,
  EventCreateBody, EventPatchBody, FaqCreateBody, FaqPatchBody, FormatBody, MarkRefundedBody, PodsBody, RefundBody, StaffInviteBody,
  StaffPatchBody, SuspendBody, VenueCreateBody, VenuePatchBody,
  type AdminBookingDetailDTO, type AdminBookingDTO, type AdminEventDetailDTO, type AdminEventDTO, type AdminMeDTO, type AdminPaymentDTO,
  type AnalyticsDTO, type AuditDTO, type DashboardDTO, type EventStats, type NoteDTO, type PersonDetailDTO, type PersonDTO,
  type PodsBoardDTO, type QuizAnswerDTO, type RosterGuestDTO, type StaffDTO, type SystemDTO, type VenueDTO,
  type AudienceCountDTO, type AudienceInput, type CampaignDTO, type Consent, type MessageStatsDTO, type NotificationDTO, type TemplateDTO,
} from '@shared/admin-contract.ts';
import { usedVars } from '@shared/email-render.ts';
import { ROLE_PERMISSIONS, type Permission, type Role } from '@shared/admin-perms.ts';
import { BUILTIN_FORMATS } from '@shared/rules.ts';
import { checkSetting, SETTINGS } from '@shared/settings.ts';
import type { z } from 'zod';
import { ApiError } from '../../shared/http.ts';
import type { ContentDoc, ContentOption } from '../../froggy/scoring.ts';
import type { AdminBackend, AuthState, RequestOpts, TotpEnrolment } from '../backend.ts';
import {
  istWhen, MOCK_MARKER, seed, uid, type MBooking, type MCampaign, type MEvent, type MNotification, type MockDb, type MPayment, type MPerson,
} from './db.ts';

const { archetypes, chapters, questions } = content as unknown as ContentDoc;
const MOCK_JOBS = ['Product designer', 'Software engineer', 'CA', 'Founder', 'Marketing lead', 'Doctor', 'Teacher'];

const DB_KEY = `${MOCK_MARKER}-db`;
const AUTH_KEY = `${MOCK_MARKER}-auth`;
const TOTP_KEY = `${MOCK_MARKER}-totp`;
const CODE = '123456';
const H = 3_600_000;
const D = 24 * H;
const IST = 330 * 60_000;

type Body = Record<string, unknown>;
type Q = URLSearchParams;
type Handler = (m: RegExpMatchArray, q: Q, body: Body) => unknown;

const iso = (t: number) => new Date(t).toISOString();
const istDay = (t: number) => new Date(t + IST).toISOString().slice(0, 10);
const fail = (status: number, code: string, message = code, details?: unknown): never => {
  throw new ApiError(status, code, message, details, `mock-${Math.random().toString(36).slice(2, 10)}`);
};
const notFound = (): never => fail(404, 'not_found');
const authError = (code: string): never => {
  throw Object.assign(new Error(code), { code, status: 400 });
};

function parse<S extends z.ZodType>(schema: S, body: unknown): z.output<S> {
  const r = schema.safeParse(body);
  if (!r.success) {
    fail(422, 'validation_failed', 'validation_failed', r.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })));
  }
  return (r as { data: z.output<S> }).data;
}

const arch = (key: string | null) => {
  const a = key ? archetypes.find((x) => x.key === key) : undefined;
  return a ? { key: a.key, name: a.name, emoji: a.emoji } : null;
};

function maskEmail(e: string | null): string | null {
  if (!e) return e;
  const [local, domain] = e.split('@');
  return `${local!.slice(0, 1)}•••@${domain}`;
}
const maskPhone = (p: string | null) => (p ? `${p.slice(0, 3)}••••••${p.slice(-3)}` : p);

function csv(rows: Array<Record<string, unknown>>): string {
  if (!rows.length) return '';
  const cols = Object.keys(rows[0]!);
  const esc = (v: unknown) => {
    let s = v === null || v === undefined ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v);
    if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
    return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return `${[cols.join(','), ...rows.map((r) => cols.map((c) => esc(r[c])).join(','))].join('\r\n')}\r\n`;
}

function page<T>(items: T[], q: Q): { items: T[]; next_cursor: string | null } {
  const limit = Math.min(200, Math.max(1, Number(q.get('limit') ?? 50) || 50));
  const start = Number(q.get('cursor') ?? 0) || 0;
  const slice = items.slice(start, start + limit);
  return { items: slice, next_cursor: start + limit < items.length ? String(start + limit) : null };
}

function load(): MockDb {
  try {
    const raw = sessionStorage.getItem(DB_KEY);
    // a tab still holding demo data from before messages existed starts over
    if (raw) {
      const db = JSON.parse(raw) as MockDb;
      if (db.templates && db.notifications) return db;
    }
  } catch {
    /* fall through to a fresh seed */
  }
  return seed();
}

export class MockAdminBackend implements AdminBackend {
  readonly kind = 'mock' as const;
  private db: MockDb = load();
  private signedOut: Array<() => void> = [];
  private routes: Array<[string, RegExp, Handler]> = [];

  constructor() {
    this.routes = this.table();
  }

  /* ------------------------------------------------------------------ auth */

  private get session(): AuthState | null {
    try {
      return JSON.parse(sessionStorage.getItem(AUTH_KEY) ?? 'null') as AuthState | null;
    } catch {
      return null;
    }
  }

  private set session(s: AuthState | null) {
    if (s) sessionStorage.setItem(AUTH_KEY, JSON.stringify(s));
    else sessionStorage.removeItem(AUTH_KEY);
  }

  private totpEmails(): string[] {
    try {
      return JSON.parse(sessionStorage.getItem(TOTP_KEY) ?? '[]') as string[];
    } catch {
      return [];
    }
  }

  async auth(): Promise<AuthState | null> {
    await this.delay(60);
    return this.session;
  }

  async sendCode(email: string): Promise<void> {
    await this.delay(300);
    if (!/^\S+@\S+\.\S+$/.test(email)) authError('validation_failed');
    const known = this.db.people.some((p) => p.email === email.trim().toLowerCase());
    if (!known) authError('otp_disabled');
  }

  async verifyCode(email: string, code: string): Promise<void> {
    await this.delay(300);
    if (code !== CODE) authError('otp_expired');
    const e = email.trim().toLowerCase();
    this.session = { email: e, aal: 'aal1', hasTotp: this.totpEmails().includes(e) };
  }

  async enrolTotp(): Promise<TotpEnrolment> {
    await this.delay(200);
    const secret = 'JBSWY3DPEHPK3PXP';
    const qr = `data:image/svg+xml,${encodeURIComponent(
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 29 29" shape-rendering="crispEdges"><rect width="29" height="29" fill="#fff"/>'
        + Array.from({ length: 29 * 29 }, (_, i) => ((i * 7919 + (i % 29) * 31) % 5 < 2 ? `<rect x="${i % 29}" y="${Math.floor(i / 29)}" width="1" height="1"/>` : '')).join('')
        + '<rect x="1" y="1" width="7" height="7" fill="none" stroke="#000"/><rect x="21" y="1" width="7" height="7" fill="none" stroke="#000"/><rect x="1" y="21" width="7" height="7" fill="none" stroke="#000"/></svg>',
    )}`;
    return { factorId: 'mock-factor', qr, secret };
  }

  async verifyTotp(code: string): Promise<void> {
    await this.delay(250);
    const s = this.session;
    if (!s) authError('session_not_found');
    if (code !== CODE) authError('mfa_verification_failed');
    const emails = this.totpEmails();
    if (!emails.includes(s!.email!)) sessionStorage.setItem(TOTP_KEY, JSON.stringify([...emails, s!.email]));
    this.session = { ...s!, aal: 'aal2', hasTotp: true };
  }

  async signOut(): Promise<void> {
    this.session = null;
    for (const cb of this.signedOut) cb();
  }

  onSignedOut(cb: () => void): void {
    this.signedOut.push(cb);
  }

  async upload(_url: string, _file: Blob, onProgress?: (p: number) => void): Promise<void> {
    for (const p of [0.2, 0.55, 0.9, 1]) {
      await this.delay(90);
      onProgress?.(p);
    }
  }

  private delay(ms: number) {
    return new Promise((r) => setTimeout(r, ms));
  }

  private persist() {
    try {
      sessionStorage.setItem(DB_KEY, JSON.stringify(this.db));
    } catch {
      /* storage full: changes last until reload */
    }
  }

  /* ------------------------------------------------------------------ requests */

  async request<T>(method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', path: string, opts: RequestOpts = {}): Promise<T> {
    await this.delay(method === 'GET' ? 140 : 260);
    const url = new URL(path, 'https://mock.invalid');
    const sub = url.pathname.replace(/^\/v1\/admin/, '') || '/';
    const s = this.session;
    if (!s) fail(401, 'unauthorized', 'sign in first');
    const actor = this.staffFor(s!.email);
    if (!actor) fail(403, 'forbidden', 'not_staff');
    if (s!.aal !== 'aal2' && sub !== '/me') fail(403, 'mfa_required');
    if (actor!.status !== 'active' && sub !== '/me') fail(403, 'forbidden', 'staff_suspended');
    for (const [m, re, h] of this.routes) {
      if (m !== method) continue;
      const match = sub.match(re);
      if (!match) continue;
      const out = h(match, url.searchParams, (opts.body ?? {}) as Body);
      if (method !== 'GET') this.persist();
      if (opts.text && typeof out !== 'string') return JSON.stringify(out, null, 2) as T;
      return out as T;
    }
    return fail(404, 'not_found', 'route_not_found');
  }

  /* ------------------------------------------------------------------ helpers */

  private staffFor(email: string | null) {
    const p = this.db.people.find((x) => x.email === email);
    const st = p ? this.db.staff.find((x) => x.user_id === p.user_id) : undefined;
    return st && p ? { ...st, email: p.email } : null;
  }

  private get actor() {
    return this.staffFor(this.session!.email)!;
  }

  private can(p: Permission): boolean {
    return ROLE_PERMISSIONS[this.actor.role].includes(p);
  }

  private need(p: Permission) {
    if (!this.can(p)) fail(403, 'forbidden', 'missing_permission', { permission: p });
  }

  private now() {
    return Date.now();
  }

  private newId() {
    return uid(`new-${this.db.seq++}-${Date.now()}`);
  }

  private audit(action: string, entity_type: string, entity_id: string | null, summary: string | null, before: unknown = null, after: unknown = null) {
    const id = (this.db.audit[0]?.id ?? 0) + 1;
    this.db.audit.unshift({
      id, at: iso(this.now()), actor_id: this.actor.user_id, actor_email: this.actor.email, action, entity_type, entity_id, summary, before, after, request_id: null,
    });
  }

  private stale(row: { updated_at: string }, expected: unknown) {
    if (typeof expected === 'string' && expected !== row.updated_at) fail(409, 'stale');
  }

  private person(id: string | null) {
    return id ? this.db.people.find((p) => p.user_id === id) : undefined;
  }

  private event(id: string): MEvent {
    return this.db.events.find((e) => e.id === id) ?? notFound();
  }

  private email(p: MPerson | undefined) {
    return p ? (this.can('users.pii') ? p.email : maskEmail(p.email)) : null;
  }

  private phone(p: MPerson | undefined) {
    return p ? (this.can('users.pii') ? p.whatsapp : maskPhone(p.whatsapp)) : null;
  }

  private notes(entity: 'event' | 'user' | 'booking', id: string): NoteDTO[] {
    return this.db.notes.filter((n) => n.entity === entity && n.entity_id === id).map(({ id: nid, body, author_email, created_at }) => ({ id: nid, body, author_email, created_at }));
  }

  private addNote(entity: 'event' | 'user' | 'booking', id: string, body: Body): NoteDTO {
    const text = String(body.body ?? '').trim();
    if (!text) fail(422, 'validation_failed', 'validation_failed', [{ path: 'body', message: 'write something' }]);
    const n = { id: this.newId(), body: text.slice(0, 2000), author_email: this.actor.email, created_at: iso(this.now()), entity, entity_id: id };
    this.db.notes.unshift(n);
    this.audit(`${entity}.note`, entity, id, text.slice(0, 80));
    return { id: n.id, body: n.body, author_email: n.author_email, created_at: n.created_at };
  }

  private activity(entity: string, id: string) {
    return this.db.audit.filter((a) => a.entity_type === entity && a.entity_id === id).map((a) => ({ at: a.at, action: a.action, summary: a.summary, actor_email: a.actor_email }));
  }

  private liveHeld(b: MBooking) {
    return b.status === 'held' && b.hold_expires_at !== null && Date.parse(b.hold_expires_at) > this.now();
  }

  private stats(e: MEvent): EventStats {
    const bs = this.db.bookings.filter((b) => b.event_id === e.id);
    const confirmed = bs.filter((b) => b.status === 'confirmed').length;
    const held = bs.filter((b) => this.liveHeld(b)).length;
    const ids = new Set(bs.map((b) => b.id));
    const pays = this.db.payments.filter((p) => p.booking_id && ids.has(p.booking_id));
    const interest = this.db.interest.filter((i) => i.event_id === e.id);
    return {
      confirmed, held, seats_left: Math.max(0, e.capacity - confirmed - held),
      released: bs.filter((b) => b.status === 'released').length, voided: bs.filter((b) => b.status === 'voided').length,
      attended: bs.filter((b) => b.attendance === 'attended').length, no_show: bs.filter((b) => b.attendance === 'no_show').length,
      interest: interest.length, interest_waiting: interest.filter((i) => !i.notified_at).length,
      gross_paise: pays.reduce((s, p) => s + p.amount_paise, 0),
      refunded_paise: pays.filter((p) => p.status === 'refunded').reduce((s, p) => s + p.amount_paise, 0),
    };
  }

  private eventDTO(e: MEvent): AdminEventDTO {
    const v = e.venue_id ? this.db.venues.find((x) => x.id === e.venue_id) : undefined;
    const f = this.db.formats.find((x) => x.key === e.format);
    const layout = this.db.layouts.find((l) => l.event_id === e.id);
    return {
      ...e,
      stats: this.stats(e),
      venue: v ? { id: v.id, name: v.name, area: v.area, address: v.address, map_url: v.map_url, status: v.status } : null,
      format_info: f ? { key: f.key, label: f.label, emoji: f.emoji } : null,
      pods: layout ? { status: layout.status, version: layout.version, finalized_at: layout.finalized_at, count: this.db.pods.filter((p) => p.event_id === e.id).length } : null,
    };
  }

  private eventDetail(e: MEvent): AdminEventDetailDTO {
    const dto = this.eventDTO(e);
    const bs = this.db.bookings.filter((b) => b.event_id === e.id);
    const sources = [...new Set(bs.map((b) => b.source ?? 'unknown'))];
    const now = this.now();
    const start = Date.parse(e.starts_at);
    return {
      ...dto,
      funnel: sources.map((s) => ({ source: s, holds: bs.filter((b) => (b.source ?? 'unknown') === s).length, confirmed: bs.filter((b) => (b.source ?? 'unknown') === s && b.status === 'confirmed').length })),
      flags: {
        below_min: e.status === 'published' && start > now && dto.stats.confirmed < e.min_seats && Date.parse(e.booking_closes_at) < now + 2 * D,
        closing_soon: e.status === 'published' && Date.parse(e.booking_closes_at) > now && Date.parse(e.booking_closes_at) < now + D,
        pods_pending: e.kind === 'matched' && e.status === 'published' && start > now && dto.stats.confirmed > 0 && dto.pods?.status !== 'final',
      },
      can_delete: bs.length === 0,
      notes: this.notes('event', e.id),
    };
  }

  private podOf(bookingId: string) {
    return this.db.pods.find((p) => p.members.includes(bookingId)) ?? null;
  }

  private guest(b: MBooking): RosterGuestDTO {
    const p = this.person(b.user_id);
    const pod = this.podOf(b.id);
    return {
      booking_id: b.id, user_id: b.user_id, status: b.status, confirmed_at: b.confirmed_at ?? b.created_at, source: b.source,
      attendance: b.attendance, comp: b.amount_paise === 0,
      display_name: p?.display_name ?? null, email: this.email(p), whatsapp: this.phone(p),
      age_bracket: p?.age_bracket ?? null, gender: p?.gender ?? null, table_pref: p?.table_pref ?? null, languages: p?.languages ?? [],
      archetype: arch(p?.archetype ?? null), traits: p?.traits ?? null, pod_id: pod?.id ?? null, pod_label: pod?.label ?? null,
      tags: p ? this.quiz(p).tags : null,
    };
  }

  private personDTO(p: MPerson): PersonDTO {
    return {
      user_id: p.user_id, email: this.email(p), is_anonymous: p.is_anonymous, created_at: p.created_at, last_sign_in_at: p.last_sign_in_at,
      display_name: p.display_name, city_slug: p.city_slug, city_other: p.city_other, age_bracket: p.age_bracket, gender: p.gender,
      table_pref: p.table_pref, languages: p.languages, whatsapp: this.phone(p), suspended_at: p.suspended_at, suspended_reason: p.suspended_reason,
      quiz_status: p.quiz_status, archetype: arch(p.archetype),
      bookings: this.db.bookings.filter((b) => b.user_id === p.user_id && b.status === 'confirmed').length,
      staff_role: this.db.staff.find((s) => s.user_id === p.user_id)?.role ?? null,
    };
  }

  private bookingDTO(b: MBooking): AdminBookingDTO {
    const e = this.event(b.event_id);
    const p = this.person(b.user_id);
    const pay = this.db.payments.filter((x) => x.booking_id === b.id).at(-1);
    return {
      ...b,
      live_status: b.status === 'held' && !this.liveHeld(b) ? 'expired' : b.status,
      event: { id: e.id, slug: e.slug, title: e.title, starts_at: e.starts_at, status: e.status, kind: e.kind, format: e.format, price_paise: e.price_paise },
      person: p ? { user_id: p.user_id, display_name: p.display_name, email: this.email(p), whatsapp: this.phone(p) } : null,
      payment: pay ? { id: pay.id, rzp_payment_id: pay.rzp_payment_id, status: pay.status, amount_paise: pay.amount_paise, refund_reason: pay.refund_reason } : null,
      pod_label: this.podOf(b.id)?.label ?? null,
    };
  }

  private paymentDTO(x: MPayment): AdminPaymentDTO {
    const b = x.booking_id ? this.db.bookings.find((y) => y.id === x.booking_id) : undefined;
    const e = b ? this.db.events.find((y) => y.id === b.event_id) : undefined;
    const p = this.person(x.user_id);
    return {
      ...x,
      booking: b ? { id: b.id, status: b.status, event_id: b.event_id } : null,
      event: e ? { id: e.id, slug: e.slug, title: e.title, starts_at: e.starts_at } : null,
      person: p ? { user_id: p.user_id, display_name: p.display_name, email: this.email(p) } : null,
      requested_by_email: x.refund_requested_by ? this.person(x.refund_requested_by)?.email ?? null : null,
      needs_attention: this.attention(x),
    };
  }

  private attention(x: MPayment) {
    return x.status === 'refund_failed' || (x.status === 'captured' && !x.booking_id)
      || (['refund_due', 'refund_pending'].includes(x.status) && Date.parse(x.updated_at) < this.now() - D);
  }

  private staffDTO(s: MockDb['staff'][number]): StaffDTO {
    const p = this.person(s.user_id)!;
    return { ...s, email: p.email ?? '', display_name: p.display_name, last_sign_in_at: p.last_sign_in_at, created_by_email: this.person(s.created_by)?.email ?? null };
  }

  private voidBooking(b: MBooking, reason: string, refund: boolean, note: string | null) {
    const t = iso(this.now());
    b.status = refund ? 'voided' : 'released';
    b.void_reason = refund ? reason : null;
    b.ended_at = t;
    b.updated_at = t;
    for (const pod of this.db.pods) pod.members = pod.members.filter((m) => m !== b.id);
    if (refund) {
      for (const p of this.db.payments.filter((x) => x.booking_id === b.id && x.status === 'captured')) {
        Object.assign(p, { status: 'refund_pending', refund_reason: reason, refund_attempt: 1, refund_note: note, refund_requested_by: this.actor.user_id, updated_at: t });
      }
    }
  }

  /* ------------------------------------------------------------------ routes */

  private table(): Array<[string, RegExp, Handler]> {
    const ID = '([0-9a-f-]{36})';
    const r = (m: string, p: string, h: Handler): [string, RegExp, Handler] => [m, new RegExp(`^${p}$`), h];
    return [
      r('GET', '/me', () => this.me()),
      r('GET', '/search', (_, q) => this.search(q.get('q') ?? '')),
      r('GET', '/dashboard', (_, q) => { this.need('dashboard.read'); return this.dashboard(q.get('city')); }),
      r('GET', '/analytics', (_, q) => { this.need('analytics.read'); return this.analytics(q); }),
      r('GET', '/system', () => { this.need('dashboard.read'); return this.system(); }),

      // events
      r('GET', '/events', (_, q) => { this.need('events.read'); return this.listEvents(q); }),
      r('POST', '/events', (_, __, b) => this.createEvent(b)),
      r('GET', `/events/${ID}`, ([, id]) => { this.need('events.read'); return this.eventDetail(this.event(id!)); }),
      r('PATCH', `/events/${ID}`, ([, id], _, b) => this.updateEvent(id!, b)),
      r('DELETE', `/events/${ID}`, ([, id]) => this.deleteEvent(id!)),
      r('POST', `/events/${ID}/publish`, ([, id]) => this.publish(id!)),
      r('POST', `/events/${ID}/unpublish`, ([, id]) => this.unpublish(id!)),
      r('POST', `/events/${ID}/cancel`, ([, id], _, b) => this.cancelEvent(id!, b)),
      r('POST', `/events/${ID}/duplicate`, ([, id], _, b) => this.duplicate(id!, b)),
      r('GET', `/events/${ID}/roster`, ([, id], q) => this.roster(id!, q.get('format') === 'csv')),
      r('GET', `/events/${ID}/interest`, ([, id]) => this.interest(id!)),
      r('POST', `/events/${ID}/notes`, ([, id], _, b) => { this.need('events.write'); this.event(id!); return this.addNote('event', id!, b); }),
      r('POST', `/events/${ID}/attendance`, ([, id], _, b) => this.attendance(id!, b)),
      r('GET', `/events/${ID}/pods`, ([, id]) => { this.need('events.read'); return this.board(id!); }),
      r('PUT', `/events/${ID}/pods`, ([, id], _, b) => this.savePods(id!, b)),
      r('POST', `/events/${ID}/pods/finalize`, ([, id], _, b) => this.finalize(id!, b)),
      r('POST', `/events/${ID}/pods/unfinalize`, ([, id]) => this.unfinalize(id!)),

      // catalogue + content
      r('GET', '/formats', () => this.db.formats.map((f) => ({ ...f, events: this.db.events.filter((e) => e.format === f.key).length }))),
      r('PUT', '/formats/([a-z0-9_]+)', ([, key], _, b) => this.saveFormat(key!, b)),
      r('DELETE', '/formats/([a-z0-9_]+)', ([, key]) => this.deleteFormat(key!)),
      r('GET', '/venues', (_, q) => this.listVenues(q)),
      r('POST', '/venues', (_, __, b) => this.createVenue(b)),
      r('GET', `/venues/${ID}`, ([, id]) => this.venueDetail(id!)),
      r('PATCH', `/venues/${ID}`, ([, id], _, b) => this.updateVenue(id!, b)),
      r('DELETE', `/venues/${ID}`, ([, id]) => this.deleteVenue(id!)),
      r('GET', '/cities', () => this.db.cities.map((c) => this.cityRow(c.slug))),
      r('PUT', '/cities/([a-z0-9-]+)', ([, slug], _, b) => this.saveCity(slug!, b)),
      r('DELETE', '/cities/([a-z0-9-]+)', ([, slug]) => this.deleteCity(slug!)),
      r('GET', '/content', () => ({ banners: [...this.db.banners].sort((a, b) => a.sort - b.sort), faqs: [...this.db.faqs].sort((a, b) => a.sort - b.sort) })),
      r('POST', '/banners', (_, __, b) => this.createBanner(b)),
      r('PATCH', `/banners/${ID}`, ([, id], _, b) => this.updateBanner(id!, b)),
      r('DELETE', `/banners/${ID}`, ([, id]) => this.removeRow('banners', id!)),
      r('POST', '/faqs', (_, __, b) => this.createFaq(b)),
      r('POST', '/faqs/reorder', (_, __, b) => this.reorderFaqs(b)),
      r('PATCH', `/faqs/${ID}`, ([, id], _, b) => this.updateFaq(id!, b)),
      r('DELETE', `/faqs/${ID}`, ([, id]) => this.removeRow('faqs', id!)),
      r('POST', '/uploads', (_, __, b) => this.signUpload(b)),
      r('GET', '/settings', () => { this.need('dashboard.read'); return this.db.settings; }),
      r('PATCH', '/settings', (_, __, b) => this.saveSettings(b)),

      // people
      r('GET', '/users', (_, q) => { this.need('users.read'); return this.listUsers(q); }),
      r('GET', `/users/${ID}`, ([, id]) => { this.need('users.read'); return this.personDetail(id!); }),
      r('PATCH', `/users/${ID}/profile`, ([, id], _, b) => this.updateProfile(id!, b)),
      r('POST', `/users/${ID}/suspend`, ([, id], _, b) => this.suspend(id!, b)),
      r('POST', `/users/${ID}/unsuspend`, ([, id]) => this.unsuspend(id!)),
      r('POST', `/users/${ID}/unlock-quiz`, ([, id]) => this.unlockQuiz(id!)),
      r('POST', `/users/${ID}/notes`, ([, id], _, b) => { this.need('users.write'); return this.addNote('user', id!, b); }),
      r('GET', `/users/${ID}/export`, ([, id]) => this.exportUser(id!)),
      r('DELETE', `/users/${ID}`, ([, id]) => this.deleteUser(id!)),

      // bookings + payments
      r('GET', '/bookings', (_, q) => { this.need('bookings.read'); return this.listBookings(q); }),
      r('POST', '/bookings', (_, __, b) => this.comp(b)),
      r('GET', `/bookings/${ID}`, ([, id]) => this.bookingDetail(id!)),
      r('POST', `/bookings/${ID}/cancel`, ([, id], _, b) => this.cancelBooking(id!, b)),
      r('POST', `/bookings/${ID}/transfer`, ([, id], _, b) => this.transfer(id!, b)),
      r('POST', `/bookings/${ID}/notes`, ([, id], _, b) => { this.need('bookings.write'); return this.addNote('booking', id!, b); }),
      r('GET', '/payments/summary', () => { this.need('payments.read'); return this.paymentSummary(); }),
      r('GET', '/payments', (_, q) => this.listPayments(q)),
      r('POST', `/payments/${ID}/refund`, ([, id], _, b) => this.refund(id!, b)),
      r('POST', `/payments/${ID}/retry-refund`, ([, id]) => this.retryRefund(id!)),
      r('POST', `/payments/${ID}/mark-refunded`, ([, id], _, b) => this.markRefunded(id!, b)),
      r('POST', `/payments/${ID}/attach`, ([, id], _, b) => this.attach(id!, b)),

      // staff + audit
      r('GET', '/staff', () => { this.need('staff.manage'); return this.db.staff.map((s) => this.staffDTO(s)); }),
      r('POST', '/staff', (_, __, b) => this.invite(b)),
      r('PATCH', `/staff/${ID}`, ([, id], _, b) => this.updateStaff(id!, b)),
      r('DELETE', `/staff/${ID}`, ([, id]) => this.removeStaff(id!)),
      r('POST', `/staff/${ID}/reset-mfa`, ([, id]) => this.resetMfa(id!)),
      r('GET', '/audit', (_, q) => this.listAudit(q)),

      // messages
      r('GET', '/notifications', (_, q) => this.listMessages(q)),
      r('POST', `/notifications/${ID}/retry`, ([, id]) => this.retryMessage(id!)),
      r('GET', '/messages/stats', () => this.messageStats()),
      r('GET', '/templates', () => { this.need('notifications.read'); return this.db.templates.map((t) => this.templateDTO(t)); }),
      r('PATCH', '/templates/([a-z_]+)', ([, key], _, b) => this.updateTemplate(key!, b)),
      r('POST', '/templates/([a-z_]+)/test', ([, key]) => this.testSend('template', key!)),
      r('GET', '/campaigns', () => { this.need('notifications.read'); return this.db.campaigns.map((c) => this.campaignDTO(c)); }),
      r('POST', '/campaigns', (_, __, b) => this.saveCampaign(null, b)),
      r('POST', '/campaigns/audience', (_, __, b) => { this.need('notifications.read'); return this.audienceCount(parse(CampaignAudienceBody, b).audience); }),
      r('GET', `/campaigns/${ID}`, ([, id]) => { this.need('notifications.read'); return this.campaignDTO(this.campaign(id!)); }),
      r('PUT', `/campaigns/${ID}`, ([, id], _, b) => this.saveCampaign(id!, b)),
      r('POST', `/campaigns/${ID}/send`, ([, id], _, b) => this.sendCampaign(id!, b)),
      r('POST', `/campaigns/${ID}/cancel`, ([, id]) => this.cancelCampaign(id!)),
      r('POST', `/campaigns/${ID}/test`, ([, id]) => this.testSend('campaign', id!)),
      r('POST', `/events/${ID}/interest/notify`, ([, id]) => this.notifyInterest(id!)),
    ];
  }

  /* ------------------------------------------------------------------ messages */

  /** What the per-minute job would have done by now: due email goes out (WhatsApp only with its template on). */
  private tickOutbox() {
    const now = this.now();
    for (const n of this.db.notifications) {
      if (n.status !== 'queued' || Date.parse(n.scheduled_for) > now || now - Date.parse(n.updated_at) < 15_000) continue;
      const t = this.db.templates.find((x) => x.key === n.template);
      if (n.channel === 'whatsapp' && !t?.whatsapp_enabled) continue;
      Object.assign(n, { status: 'delivered', attempts: n.attempts + 1, sent_at: iso(now), delivered_at: iso(now), provider_id: `re_${n.id.slice(0, 8)}`, updated_at: iso(now) });
    }
  }

  private messageDTO(n: MNotification): NotificationDTO {
    const p = this.person(n.user_id);
    const t = this.db.templates.find((x) => x.key === n.template);
    const e = n.event_id ? this.db.events.find((x) => x.id === n.event_id) : undefined;
    const c = n.campaign_id ? this.db.campaigns.find((x) => x.id === n.campaign_id) : undefined;
    return {
      id: n.id, created_at: n.created_at, channel: n.channel, template: n.template, template_label: t?.label ?? null, consent: n.consent,
      status: n.status, skip_reason: n.skip_reason, error: n.error, attempts: n.attempts, scheduled_for: n.scheduled_for, sent_at: n.sent_at,
      delivered_at: n.delivered_at, provider_id: n.provider_id, vars: n.vars,
      user: { id: n.user_id, name: p?.display_name ?? null, to: n.channel === 'email' ? this.email(p) : this.phone(p) },
      event: e ? { id: e.id, title: e.title } : null,
      campaign: c ? { id: c.id, title: c.title } : null,
    };
  }

  private listMessages(raw: Q) {
    this.need('notifications.read');
    this.tickOutbox();
    const q = parse(NotificationsQuery, Object.fromEntries(raw));
    const text = q.q?.toLowerCase();
    const rows = this.db.notifications.filter((n) => {
      if (q.status === 'pending' ? !['queued', 'sending'].includes(n.status) : q.status && n.status !== q.status) return false;
      if (q.channel && n.channel !== q.channel) return false;
      if (q.template && n.template !== q.template) return false;
      if (q.event && n.event_id !== q.event) return false;
      if (q.user && n.user_id !== q.user) return false;
      if (q.campaign && n.campaign_id !== q.campaign) return false;
      if (text) {
        const p = this.person(n.user_id);
        if (![p?.display_name, p?.email, n.template, n.provider_id].some((x) => x?.toLowerCase().includes(text))) return false;
      }
      return true;
    });
    return page(rows.map((n) => this.messageDTO(n)), raw);
  }

  private retryMessage(id: string) {
    this.need('notifications.send');
    const n = this.db.notifications.find((x) => x.id === id) ?? notFound();
    if (n.status !== 'failed' && n.status !== 'skipped') fail(422, 'validation_failed', 'not_retryable');
    Object.assign(n, { status: 'queued', skip_reason: null, error: null, attempts: 0, scheduled_for: iso(this.now()), updated_at: iso(this.now()) });
    this.audit('message.retry', 'notification', id, `${n.template} · ${n.channel}`);
    return this.messageDTO(n);
  }

  private messageStats(): MessageStatsDTO {
    this.need('notifications.read');
    this.tickOutbox();
    const now = this.now();
    const week: MessageStatsDTO['week'] = {};
    for (const n of this.db.notifications) {
      if (Date.parse(n.created_at) < now - 7 * D) continue;
      const ch = (week[n.channel] ??= {});
      ch[n.status] = (ch[n.status] ?? 0) + 1;
    }
    const pending = this.db.notifications.filter((n) => ['queued', 'sending'].includes(n.status) && Date.parse(n.scheduled_for) <= now);
    const ist = new Date(now + IST);
    const hour = ist.getUTCHours();
    return {
      week,
      pending: pending.length,
      oldest_pending_at: pending.map((n) => n.scheduled_for).sort()[0] ?? null,
      failed_24h: this.db.notifications.filter((n) => n.status === 'failed' && Date.parse(n.updated_at) > now - D).length,
      quiet_now: hour >= 22 || hour < 8,
      receipts: { resend: { at: iso(now - 40 * 60_000), type: 'email.delivered' } },
      suppressed: 3,
      channels: { email: true, whatsapp: false },
    };
  }

  private templateDTO(t: MockDb['templates'][number]): TemplateDTO {
    const since = this.now() - 7 * D;
    return {
      ...t,
      sent_7d: this.db.notifications.filter((n) => n.template === t.key && ['sent', 'delivered', 'read'].includes(n.status) && Date.parse(n.created_at) > since).length,
    };
  }

  private updateTemplate(key: string, body: Body) {
    this.need('templates.write');
    const t = this.db.templates.find((x) => x.key === key) ?? notFound();
    const d = parse(TemplatePatchBody, body);
    this.stale(t, d.expected_updated_at);
    const p = d.patch;
    for (const v of p.wa_params ?? []) if (!t.vars.includes(v)) fail(422, 'validation_failed', 'unknown_variable', v);
    for (const v of usedVars(`${p.email_subject ?? ''} ${p.email_body ?? ''}`)) {
      if (!t.vars.includes(v) && !(SENDER_VARS as readonly string[]).includes(v)) fail(422, 'validation_failed', 'unknown_variable', v);
    }
    const next = { ...t, ...p, updated_at: iso(this.now()) };
    if (next.whatsapp_enabled && !next.wa_template) fail(422, 'validation_failed', 'check_violation');
    if (next.email_enabled && (!next.email_subject || !next.email_body)) fail(422, 'validation_failed', 'check_violation');
    const before = this.templateDTO(t);
    Object.assign(t, next);
    this.audit('template.update', 'template', key, t.label, before, this.templateDTO(t));
    return this.templateDTO(t);
  }

  private testSend(kind: 'template' | 'campaign', id: string) {
    this.need(kind === 'template' ? 'templates.write' : 'notifications.send');
    if (kind === 'template') {
      if (!this.db.templates.some((x) => x.key === id)) notFound();
    } else if (!this.campaign(id).channels.includes('email')) fail(422, 'validation_failed', 'no_email_in_campaign');
    this.audit('message.test', kind, id, `test email to ${this.actor.email}`);
    return { sent: true, to: this.actor.email };
  }

  private campaign(id: string): MCampaign {
    return this.db.campaigns.find((c) => c.id === id) ?? notFound();
  }

  private campaignTemplate(a: AudienceInput) {
    return a.type === 'event' ? 'table_update' : a.type === 'waitlist' ? 'city_launch' : 'announcement';
  }

  private campaignDTO(c: MCampaign): CampaignDTO {
    const a = c.audience;
    const counts: CampaignDTO['counts'] = {};
    for (const n of this.db.notifications) if (n.campaign_id === c.id) counts[n.status] = (counts[n.status] ?? 0) + 1;
    const city = (slug?: string) => this.db.cities.find((x) => x.slug === slug)?.name;
    return {
      ...c,
      created_by: this.db.people.find((p) => p.user_id === c.created_by)?.email ?? null,
      audience_label: a.type === 'event' ? `guests of ${this.db.events.find((e) => e.id === a.event_id)?.title ?? 'an event'}`
        : a.type === 'waitlist' ? `${city(a.city) ?? 'a'} waitlist`
        : `opted in to news${a.city ? ` · ${city(a.city)}` : ''}`,
      counts,
    };
  }

  private audiencePeople(a: AudienceInput): Array<{ person: MPerson; consent: Consent }> {
    const live = (p: MPerson | undefined): p is MPerson => Boolean(p && !p.is_anonymous && !p.suspended_at);
    if (a.type === 'event') {
      this.event(a.event_id);
      const ids = new Set(this.db.bookings.filter((b) => b.event_id === a.event_id && b.status === 'confirmed').map((b) => b.user_id));
      return [...ids].map((id) => this.person(id)).filter((p): p is MPerson => Boolean(p)).map((person) => ({ person, consent: 'transactional' }));
    }
    if (a.type === 'waitlist') {
      if (!this.db.cities.some((c) => c.slug === a.city)) fail(404, 'not_found', 'city_not_found');
      return this.db.people.filter((p) => live(p) && p.city_slug === a.city).map((person) => ({ person, consent: 'waitlist' }));
    }
    return this.db.contacts.filter((c) => c.news && !c.unsubscribed).map((c) => this.person(c.user_id)).filter(live)
      .filter((p) => !a.city || p.city_slug === a.city)
      .filter((p) => a.quiz !== 'done' || p.quiz_status === 'submitted')
      .filter((p) => {
        const mine = this.db.bookings.filter((b) => b.user_id === p.user_id);
        if (a.booked === 'never') return !mine.some((b) => ['confirmed', 'released', 'voided'].includes(b.status));
        if (a.booked === 'attended') return mine.some((b) => b.attendance === 'attended');
        return true;
      })
      .map((person) => ({ person, consent: 'marketing' }));
  }

  private audienceCount(a: AudienceInput): AudienceCountDTO {
    const people = this.audiencePeople(a);
    const contact = (id: string) => this.db.contacts.find((c) => c.user_id === id);
    const t = this.db.templates.find((x) => x.key === this.campaignTemplate(a));
    return {
      people: people.length,
      email: people.filter(({ person, consent }) => person.email && (consent === 'transactional' || !contact(person.user_id)?.unsubscribed)).length,
      whatsapp: people.filter(({ person }) => person.whatsapp && !contact(person.user_id)?.wa_opt_out).length,
      whatsapp_template_on: Boolean(t?.whatsapp_enabled && t.wa_template),
    };
  }

  private checkCampaign(a: AudienceInput, channels: string[]) {
    this.audiencePeople(a);
    if (a.type === 'segment' && channels.includes('whatsapp')) fail(422, 'validation_failed', 'news_is_email_only');
    const t = this.db.templates.find((x) => x.key === this.campaignTemplate(a));
    if (channels.includes('whatsapp') && !(t?.whatsapp_enabled && t.wa_template)) fail(422, 'validation_failed', 'whatsapp_template_off');
  }

  private saveCampaign(id: string | null, body: Body) {
    this.need('notifications.send');
    const d = id ? parse(CampaignUpdateBody, body) : parse(CampaignCreateBody, body);
    this.checkCampaign(d.audience, d.channels);
    const now = iso(this.now());
    const fields = { title: d.title, audience: d.audience, channels: d.channels, subject: d.subject, body: d.body, wa_text: d.wa_text };
    if (!id) {
      const c: MCampaign = { id: this.newId(), ...fields, status: 'draft', scheduled_for: null, sent_at: null, recipients: null, created_by: this.actor.user_id, created_at: now, updated_at: now };
      this.db.campaigns.unshift(c);
      this.audit('campaign.create', 'campaign', c.id, c.title);
      return this.campaignDTO(c);
    }
    const c = this.campaign(id);
    this.stale(c, (d as { expected_updated_at?: string | null }).expected_updated_at);
    if (c.status !== 'draft') fail(422, 'validation_failed', 'not_a_draft');
    Object.assign(c, fields, { updated_at: now });
    this.audit('campaign.update', 'campaign', c.id, c.title);
    return this.campaignDTO(c);
  }

  private expandCampaign(c: MCampaign) {
    const now = iso(this.now());
    const people = this.audiencePeople(c.audience);
    const template = this.campaignTemplate(c.audience);
    const a = c.audience;
    const e = a.type === 'event' ? this.event(a.event_id) : undefined;
    for (const { person, consent } of people) {
      for (const channel of c.channels) {
        this.db.notifications.unshift({
          id: this.newId(), user_id: person.user_id, channel, template, consent, campaign_id: c.id, event_id: e?.id ?? null,
          vars: {
            name: person.display_name?.split(' ')[0] ?? 'there', message: c.wa_text,
            ...(e ? { event_title: e.title, event_when: istWhen(e.starts_at), event_slug: e.slug } : {}),
            ...(a.type === 'waitlist' ? { city: this.db.cities.find((x) => x.slug === a.city)?.name ?? a.city } : {}),
          },
          status: 'queued', skip_reason: null, error: null, attempts: 0, scheduled_for: now, sent_at: null, delivered_at: null,
          provider_id: null, created_at: now, updated_at: now,
        });
      }
    }
    Object.assign(c, { status: 'sent', sent_at: now, scheduled_for: null, recipients: people.length, updated_at: now });
    return people.length * c.channels.length;
  }

  private sendCampaign(id: string, body: Body) {
    this.need('notifications.send');
    const c = this.campaign(id);
    const { at } = parse(CampaignSendBody, body);
    if (c.status !== 'draft' && c.status !== 'scheduled') fail(422, 'validation_failed', 'already_sent');
    this.checkCampaign(c.audience, c.channels);
    const now = this.now();
    if (at && Date.parse(at) > now + 60_000) {
      if (Date.parse(at) > now + 60 * D) fail(422, 'validation_failed', 'too_far_ahead');
      Object.assign(c, { status: 'scheduled', scheduled_for: at, updated_at: iso(now) });
      this.audit('campaign.schedule', 'campaign', c.id, `${c.title} · ${istWhen(at)}`);
    } else {
      const n = this.expandCampaign(c);
      this.audit('campaign.send', 'campaign', c.id, `${c.title} · ${n} messages`);
    }
    return this.campaignDTO(c);
  }

  private cancelCampaign(id: string) {
    this.need('notifications.send');
    const c = this.campaign(id);
    const now = iso(this.now());
    if (c.status === 'scheduled') {
      Object.assign(c, { status: 'draft', scheduled_for: null, updated_at: now });
      this.audit('campaign.unschedule', 'campaign', c.id, c.title);
    } else if (c.status === 'sent') {
      let n = 0;
      for (const m of this.db.notifications) {
        if (m.campaign_id === id && m.status === 'queued') { Object.assign(m, { status: 'skipped', skip_reason: 'cancelled', updated_at: now }); n++; }
      }
      Object.assign(c, { status: 'cancelled', updated_at: now });
      this.audit('campaign.cancel', 'campaign', c.id, `${c.title} · ${n} not sent`);
    } else if (c.status === 'draft') {
      this.db.campaigns = this.db.campaigns.filter((x) => x.id !== id);
      this.audit('campaign.delete', 'campaign', c.id, c.title);
      return null;
    }
    return this.campaignDTO(c);
  }

  private notifyInterest(id: string) {
    this.need('notifications.send');
    const e = this.event(id);
    const now = this.now();
    if (e.status !== 'published' || Date.parse(e.booking_closes_at) <= now) fail(422, 'validation_failed', 'not_bookable');
    const taken = this.db.bookings.filter((b) => b.event_id === id && (b.status === 'confirmed' || this.liveHeld(b))).length;
    const free = e.capacity - taken;
    if (free <= 0) fail(422, 'validation_failed', 'event_full');
    let n = 0;
    for (const i of this.db.interest.filter((x) => x.event_id === id && !x.notified_at)) {
      if (this.db.bookings.some((b) => b.event_id === id && b.user_id === i.user_id && ['held', 'confirmed'].includes(b.status))) continue;
      i.notified_at = iso(now);
      this.db.notifications.unshift({
        id: this.newId(), user_id: i.user_id, channel: 'email', template: 'seats_open', consent: 'transactional', campaign_id: null, event_id: id,
        vars: { name: this.person(i.user_id)?.display_name?.split(' ')[0] ?? 'there', event_title: e.title, event_when: istWhen(e.starts_at), event_slug: e.slug },
        status: 'queued', skip_reason: null, error: null, attempts: 0, scheduled_for: iso(now), sent_at: null, delivered_at: null, provider_id: null,
        created_at: iso(now), updated_at: iso(now),
      });
      n++;
    }
    this.audit('event.notify_interest', 'event', id, `${n} told seats are open`);
    return { notified: n, free };
  }

  /* ------------------------------------------------------------------ me, search */

  private me(): AdminMeDTO {
    const a = this.actor;
    return {
      user: { id: a.user_id, email: a.email },
      aal: this.session!.aal,
      staff: { userId: a.user_id, email: a.email, role: a.role, status: a.status, permissions: [...ROLE_PERMISSIONS[a.role]] },
      test_mode: true,
    };
  }

  private search(raw: string) {
    const q = raw.trim().toLowerCase();
    if (!q) fail(422, 'validation_failed', 'validation_failed', [{ path: 'q', message: 'type something' }]);
    const has = (...xs: Array<string | null | undefined>) => xs.some((x) => x?.toLowerCase().includes(q));
    return {
      users: this.can('users.read')
        ? this.db.people.filter((p) => has(p.display_name, p.email, p.whatsapp, p.user_id)).slice(0, 6).map((p) => ({ user_id: p.user_id, display_name: p.display_name, email: this.email(p) }))
        : [],
      events: this.db.events.filter((e) => has(e.title, e.slug, e.id)).slice(0, 6).map((e) => ({ id: e.id, title: e.title, slug: e.slug, starts_at: e.starts_at, status: e.status })),
      bookings: this.can('bookings.read')
        ? this.db.bookings.filter((b) => has(b.id, b.rzp_order_id)).slice(0, 5).map((b) => ({ id: b.id, status: b.status, event_title: this.event(b.event_id).title }))
        : [],
      payments: this.can('payments.read')
        ? this.db.payments.filter((p) => has(p.id, p.rzp_payment_id, p.rzp_order_id, p.refund_id)).slice(0, 5).map((p) => ({ id: p.id, rzp_payment_id: p.rzp_payment_id, status: p.status, amount_paise: p.amount_paise }))
        : [],
    };
  }

  /* ------------------------------------------------------------------ insights */

  private net(from: number, to: number, city: string | null) {
    let n = 0;
    for (const p of this.db.payments) {
      const b = p.booking_id ? this.db.bookings.find((x) => x.id === p.booking_id) : undefined;
      const e = b ? this.db.events.find((x) => x.id === b.event_id) : undefined;
      if (city && e?.city_slug !== city) continue;
      const t = Date.parse(p.created_at);
      if (t >= from && t < to) n += p.amount_paise;
      if (p.status === 'refunded' && p.refunded_at) {
        const rt = Date.parse(p.refunded_at);
        if (rt >= from && rt < to) n -= p.amount_paise;
      }
    }
    return n;
  }

  private dashboard(city: string | null): DashboardDTO {
    const now = this.now();
    const inCity = (e: MEvent) => !city || e.city_slug === city;
    const members = this.db.people.filter((p) => !p.is_anonymous && (!city || p.city_slug === city));
    const count = <T>(xs: T[], at: (x: T) => string | null, from: number, to: number) => xs.filter((x) => { const t = at(x); return t !== null && Date.parse(t) >= from && Date.parse(t) < to; }).length;
    const quiz = this.db.people.filter((p) => !city || p.city_slug === city);
    const confirmed = this.db.bookings.filter((b) => b.confirmed_at && inCity(this.event(b.event_id)));
    const upcoming = this.db.events.filter((e) => e.status === 'published' && Date.parse(e.starts_at) > now && inCity(e)).sort((a, b) => a.starts_at.localeCompare(b.starts_at));
    const stats = new Map(upcoming.map((e) => [e.id, this.stats(e)]));
    const seats = upcoming.reduce((s, e) => s + stats.get(e.id)!.confirmed, 0);
    const capacity = upcoming.reduce((s, e) => s + e.capacity, 0);
    const days = Array.from({ length: 14 }, (_, i) => istDay(now - (13 - i) * D));
    const dayOf = (t: string | null) => (t ? istDay(Date.parse(t)) : null);
    const finance = this.can('payments.read');
    return {
      generated_at: iso(now),
      kpis: {
        members: { current: count(members, (p) => p.created_at, now - 7 * D, now), previous: count(members, (p) => p.created_at, now - 14 * D, now - 7 * D), value: members.length },
        quiz_completions: { current: count(quiz, (p) => p.quiz_submitted_at, now - 7 * D, now), previous: count(quiz, (p) => p.quiz_submitted_at, now - 14 * D, now - 7 * D) },
        seats_booked: { current: count(confirmed, (b) => b.confirmed_at, now - 7 * D, now), previous: count(confirmed, (b) => b.confirmed_at, now - 14 * D, now - 7 * D) },
        net_revenue_paise: finance ? { current: this.net(now - 30 * D, now, city), previous: this.net(now - 60 * D, now - 30 * D, city) } : null,
        upcoming: { events: upcoming.length, seats, capacity, avg_fill: capacity ? seats / capacity : 0 },
      },
      series: days.map((d) => {
        const from = Date.parse(`${d}T00:00:00+05:30`);
        return {
          day: d,
          members: members.filter((p) => dayOf(p.created_at) === d).length,
          quiz: quiz.filter((p) => dayOf(p.quiz_submitted_at) === d).length,
          seats: confirmed.filter((b) => dayOf(b.confirmed_at) === d).length,
          net_paise: finance ? this.net(from, from + D, city) : null,
        };
      }),
      attention: {
        below_min: upcoming.filter((e) => stats.get(e.id)!.confirmed < e.min_seats && Date.parse(e.booking_closes_at) < now + 2 * D)
          .map((e) => ({ id: e.id, title: e.title, starts_at: e.starts_at, booking_closes_at: e.booking_closes_at, confirmed: stats.get(e.id)!.confirmed, min_seats: e.min_seats })),
        pods_pending: upcoming.filter((e) => e.kind === 'matched' && e.venue_reveal_at && Date.parse(e.venue_reveal_at) < now + D && stats.get(e.id)!.confirmed > 0
          && this.db.layouts.find((l) => l.event_id === e.id)?.status !== 'final')
          .map((e) => ({ id: e.id, title: e.title, venue_reveal_at: e.venue_reveal_at!, urgent: Date.parse(e.venue_reveal_at!) < now + 2 * H, pods: this.db.layouts.some((l) => l.event_id === e.id) ? 'draft' as const : 'none' as const })),
        payments: finance ? this.db.payments.filter((p) => this.attention(p)).length : null,
        attendance: this.db.events.filter((e) => e.status === 'published' && inCity(e) && Date.parse(e.starts_at) < now && Date.parse(e.starts_at) > now - 14 * D
          && !this.db.bookings.some((b) => b.event_id === e.id && b.attendance)).map((e) => ({ id: e.id, title: e.title, starts_at: e.starts_at })),
        ...(this.can('notifications.read') ? {
          notifications: this.db.notifications.filter((n) => n.status === 'failed' && Date.parse(n.updated_at) > this.now() - D).length,
          messages_stuck: this.db.notifications.filter((n) => ['queued', 'sending'].includes(n.status) && Date.parse(n.scheduled_for) < this.now() - 30 * 60_000).length,
        } : {}),
      },
      upcoming: upcoming.slice(0, 8).map((e) => ({
        id: e.id, slug: e.slug, title: e.title, format: e.format, kind: e.kind, starts_at: e.starts_at, capacity: e.capacity, min_seats: e.min_seats,
        confirmed: stats.get(e.id)!.confirmed, held: stats.get(e.id)!.held, pods: this.db.layouts.find((l) => l.event_id === e.id)?.status ?? null,
      })),
      activity: [
        ...confirmed.map((b) => ({ at: b.confirmed_at!, kind: 'booking' as const, id: b.id, user_id: b.user_id ?? undefined, who: this.person(b.user_id)?.display_name ?? null, what: this.event(b.event_id).title })),
        ...quiz.filter((p) => p.quiz_submitted_at).map((p) => ({ at: p.quiz_submitted_at!, kind: 'quiz' as const, id: p.user_id, user_id: p.user_id, who: p.display_name, what: arch(p.archetype)?.name ?? null })),
        ...this.db.audit.map((a) => ({ at: a.at, kind: 'staff' as const, id: a.id, who: a.actor_email, what: a.action, summary: a.summary, entity_type: a.entity_type, entity_id: a.entity_id })),
      ].filter((x) => Date.parse(x.at) <= now).sort((a, b) => b.at.localeCompare(a.at)).slice(0, 15),
    };
  }

  private analytics(q: Q): AnalyticsDTO {
    const from = Date.parse(q.get('from') ?? '') || this.now() - 30 * D;
    const to = Date.parse(q.get('to') ?? '') || this.now();
    const city = q.get('city');
    const within = (t: string | null) => t !== null && Date.parse(t) >= from && Date.parse(t) < to;
    const people = this.db.people.filter((p) => !city || p.city_slug === city);
    const days: string[] = [];
    for (let t = from; t < to; t += D) days.push(istDay(t));
    const events = this.db.events.filter((e) => e.status === 'published' && within(e.starts_at) && (!city || e.city_slug === city));
    const evIds = new Set(events.map((e) => e.id));
    const bookings = this.db.bookings.filter((b) => within(b.created_at) && (!city || this.event(b.event_id).city_slug === city));
    const seated = (e: MEvent) => this.db.bookings.filter((b) => b.event_id === e.id && b.status === 'confirmed').length;
    const group = <K extends string | number>(key: (e: MEvent) => K) => {
      const m = new Map<K, { events: number; seated: number; capacity: number }>();
      for (const e of events) {
        const k = key(e);
        const g = m.get(k) ?? { events: 0, seated: 0, capacity: 0 };
        g.events++; g.seated += seated(e); g.capacity += e.capacity;
        m.set(k, g);
      }
      return [...m.entries()].map(([k, g]) => ({ k, ...g, fill: g.capacity ? g.seated / g.capacity : null }));
    };
    const istHour = (e: MEvent) => new Date(Date.parse(e.starts_at) + IST).getUTCHours();
    const slot = (e: MEvent) => { const h = istHour(e); return h < 12 ? 'morning' : h < 17 ? 'afternoon' : h < 21 ? 'evening' : 'late'; };
    const submitted = people.filter((p) => within(p.quiz_submitted_at));
    const tally = (xs: Array<string | null>) => {
      const m = new Map<string, number>();
      for (const x of xs) if (x) m.set(x, (m.get(x) ?? 0) + 1);
      return [...m.entries()].map(([key, count]) => ({ key, count })).sort((a, b) => b.count - a.count);
    };
    const pays = this.db.payments.filter((p) => !city || (p.booking_id && this.event(this.db.bookings.find((b) => b.id === p.booking_id)!.event_id).city_slug === city));
    const refunded = pays.filter((p) => p.status === 'refunded' && within(p.refunded_at));
    const attendedRows = this.db.bookings.filter((b) => evIds.has(b.event_id) && b.status === 'confirmed' && Date.parse(this.event(b.event_id).starts_at) < this.now());
    const total = (xs: MPayment[]) => xs.reduce((s, p) => s + p.amount_paise, 0);
    return {
      range: { from: iso(from), to: iso(to), city },
      acquisition: {
        daily: days.map((d) => ({
          day: d,
          quiz_started: people.filter((p) => p.quiz_started_at && istDay(Date.parse(p.quiz_started_at)) === d).length,
          quiz_submitted: people.filter((p) => p.quiz_submitted_at && istDay(Date.parse(p.quiz_submitted_at)) === d).length,
          members: people.filter((p) => !p.is_anonymous && istDay(Date.parse(p.created_at)) === d).length,
        })),
        totals: { quiz_started: people.filter((p) => within(p.quiz_started_at)).length, quiz_submitted: submitted.length, with_account: people.filter((p) => !p.is_anonymous && within(p.created_at)).length },
        cities: tally(people.filter((p) => within(p.created_at)).map((p) => p.city_slug ?? 'other')).map((x) => ({ city: x.key, people: x.count })),
      },
      funnel: {
        quiz_submitted: submitted.length,
        held: bookings.length,
        confirmed: bookings.filter((b) => b.confirmed_at).length,
        attended: bookings.filter((b) => b.attendance === 'attended').length,
        by_source: tally(bookings.map((b) => b.source ?? 'unknown')).map((x) => ({ source: x.key, holds: x.count, confirmed: bookings.filter((b) => (b.source ?? 'unknown') === x.key && b.confirmed_at).length })),
      },
      events: {
        count: events.length,
        capacity: events.reduce((s, e) => s + e.capacity, 0),
        seated: events.reduce((s, e) => s + seated(e), 0),
        fill: events.length ? events.reduce((s, e) => s + seated(e), 0) / Math.max(1, events.reduce((s, e) => s + e.capacity, 0)) : 0,
        sold_out: events.filter((e) => seated(e) >= e.capacity).length,
        below_min: events.filter((e) => seated(e) < e.min_seats).length,
        by_format: group((e) => e.format).map((g) => ({ format: g.k, events: g.events, seated: g.seated, capacity: g.capacity, fill: g.fill })),
        by_weekday: group((e) => new Date(Date.parse(e.starts_at) + IST).getUTCDay()).sort((a, b) => a.k - b.k).map((g) => ({ dow: g.k, events: g.events, seated: g.seated, fill: g.fill })),
        by_slot: group(slot).map((g) => ({ slot: g.k, events: g.events, seated: g.seated, fill: g.fill })),
        top: [...events].sort((a, b) => seated(b) / b.capacity - seated(a) / a.capacity).slice(0, 5).map((e) => ({ id: e.id, title: e.title, starts_at: e.starts_at, seated: seated(e), capacity: e.capacity })),
      },
      attendance: {
        attended: attendedRows.filter((b) => b.attendance === 'attended').length,
        no_show: attendedRows.filter((b) => b.attendance === 'no_show').length,
        unmarked: attendedRows.filter((b) => !b.attendance).length,
      },
      revenue: this.can('payments.read') ? {
        gross_paise: total(pays.filter((p) => within(p.created_at))),
        refunded_paise: total(refunded),
        net_paise: total(pays.filter((p) => within(p.created_at))) - total(refunded),
        reasons: tally(refunded.map((p) => p.refund_reason)).map((x) => ({ reason: x.key, count: x.count, paise: total(refunded.filter((p) => p.refund_reason === x.key)) })),
        daily: days.map((d) => ({
          day: d,
          gross_paise: total(pays.filter((p) => istDay(Date.parse(p.created_at)) === d)),
          refunded_paise: total(refunded.filter((p) => istDay(Date.parse(p.refunded_at!)) === d)),
        })),
      } : null,
      audience: {
        archetypes: tally(submitted.map((p) => p.archetype)).map((x) => ({ ...x, name: arch(x.key)?.name, emoji: arch(x.key)?.emoji })),
        age: tally(submitted.map((p) => p.age_bracket)),
        gender: tally(submitted.map((p) => p.gender)),
        languages: tally(submitted.flatMap((p) => p.languages)),
        table_pref: tally(submitted.map((p) => p.table_pref)),
      },
    };
  }

  private system(): SystemDTO {
    const now = this.now();
    const job = (jobname: string, schedule: string, mins: number) => ({
      jobname, schedule, active: true, failures_24h: 0,
      last_run: { status: 'succeeded', start_time: iso(now - mins * 60_000), end_time: iso(now - mins * 60_000 + 800), message: null },
    });
    return {
      cron: [job('events-run-jobs', '* * * * *', 1), job('events-expire-holds', '*/5 * * * *', 3)],
      last_payment_webhook: iso(now - 26 * 60_000),
      refunds: {
        due: this.db.payments.filter((p) => p.status === 'refund_due').length,
        pending: this.db.payments.filter((p) => p.status === 'refund_pending').length,
        failed: this.db.payments.filter((p) => p.status === 'refund_failed').length,
      },
      holds_open: this.db.bookings.filter((b) => this.liveHeld(b)).length,
      database_time: iso(now),
      integrations: {
        razorpay: true, razorpay_webhook: true, jobs: true, storage: true,
        email: true, email_webhook: true, unsubscribe: true, whatsapp: false, whatsapp_webhook: false,
      },
      razorpay_mode: 'test',
    };
  }

  /* ------------------------------------------------------------------ events */

  private listEvents(q: Q) {
    const text = q.get('q')?.toLowerCase();
    const from = q.get('from');
    const to = q.get('to');
    const asc = q.get('order') === 'asc';
    const rows = this.db.events.filter((e) => (!text || `${e.title} ${e.slug} ${e.area}`.toLowerCase().includes(text))
      && (!q.get('status') || e.status === q.get('status')) && (!q.get('city') || e.city_slug === q.get('city'))
      && (!q.get('format') || e.format === q.get('format')) && (!from || e.starts_at >= from) && (!to || e.starts_at < to))
      .sort((a, b) => (asc ? a.starts_at.localeCompare(b.starts_at) : b.starts_at.localeCompare(a.starts_at)));
    return page(rows.map((e) => this.eventDTO(e)), q);
  }

  private derive(e: MEvent) {
    const start = Date.parse(e.starts_at);
    e.booking_closes_at = iso(start - (e.kind === 'partner' ? 2 : 24) * H);
    e.venue_reveal_at = e.kind === 'partner' ? null : iso(start - 12 * H);
  }

  private createEvent(body: Body) {
    this.need('events.write');
    const d = parse(EventCreateBody, body);
    if (this.db.events.some((e) => e.slug === d.slug)) fail(409, 'conflict', 'conflict', { constraint: 'events_slug_key' });
    const f = this.db.formats.find((x) => x.key === d.format);
    if (!f) fail(422, 'validation_failed', 'validation_failed', [{ path: 'format', message: 'unknown category' }]);
    const s = (k: string) => this.db.settings[k]?.value;
    const t = iso(this.now());
    const e: MEvent = {
      id: this.newId(), slug: d.slug, city_slug: d.city_slug, kind: d.kind ?? 'matched', format: d.format, title: d.title,
      hook: d.hook ?? null, description: d.description ?? null, area: d.area,
      venue_id: d.venue_id ?? null, venue_name: d.venue_name ?? null, venue_address: d.venue_address ?? null, venue_map_url: d.venue_map_url ?? null,
      host_name: d.host_name ?? null, host_blurb: d.host_blurb ?? null, starts_at: d.starts_at, ends_at: d.ends_at ?? null,
      booking_closes_at: '', venue_reveal_at: null,
      price_paise: d.price_paise ?? (s('events.default_price_paise') as number), price_note: d.price_note ?? null, spend_note: d.spend_note ?? null,
      capacity: d.capacity ?? (s('events.default_capacity') as number) ?? 12, min_seats: d.min_seats ?? 4, pod_size: d.pod_size ?? 6,
      women_only: d.women_only ?? false, languages: d.languages ?? ['english', 'hindi'], age_brackets: d.age_brackets ?? null,
      energy: d.energy ?? 0, depth: d.depth ?? 0, tags: d.tags ?? [], for_archetypes: d.for_archetypes ?? [], cover_url: d.cover_url ?? null,
      status: 'draft', cancel_reason: null, published_at: null, cancelled_at: null, created_at: t, updated_at: t,
    };
    this.derive(e);
    if (d.booking_closes_at) e.booking_closes_at = d.booking_closes_at;
    this.db.events.push(e);
    this.audit('event.create', 'event', e.id, e.title, null, { slug: e.slug, starts_at: e.starts_at });
    return this.eventDetail(e);
  }

  private updateEvent(id: string, body: Body) {
    this.need('events.write');
    const e = this.event(id);
    const { patch, expected_updated_at } = parse(EventPatchBody, body);
    this.stale(e, expected_updated_at);
    if (e.status === 'cancelled') fail(422, 'validation_failed', 'event_cancelled');
    const st = this.stats(e);
    if (patch.capacity !== undefined && patch.capacity < st.confirmed + st.held) fail(422, 'validation_failed', 'capacity_below_booked');
    if (patch.slug && this.db.events.some((x) => x.slug === patch.slug && x.id !== id)) fail(409, 'conflict', 'conflict', { constraint: 'events_slug_key' });
    const before = Object.fromEntries(Object.keys(patch).map((k) => [k, e[k as keyof MEvent]]));
    Object.assign(e, patch);
    if (patch.starts_at || patch.kind) this.derive(e);
    if (patch.booking_closes_at) e.booking_closes_at = patch.booking_closes_at;
    e.updated_at = iso(this.now());
    this.audit('event.update', 'event', id, e.title, before, patch);
    return this.eventDetail(e);
  }

  private publish(id: string) {
    this.need('events.publish');
    const e = this.event(id);
    if (e.status !== 'draft') fail(422, 'validation_failed', 'not_a_draft');
    if (Date.parse(e.starts_at) < this.now()) fail(422, 'validation_failed', 'starts_in_past');
    if (!this.db.formats.find((f) => f.key === e.format)?.active) fail(422, 'validation_failed', 'format_inactive');
    if (e.kind === 'partner' && !e.venue_id && !e.venue_name) {
      fail(422, 'validation_failed', 'validation_failed', [{ path: 'venue_id', message: 'partner events need a venue before they go live' }]);
    }
    const t = iso(this.now());
    Object.assign(e, { status: 'published', published_at: t, updated_at: t });
    this.audit('event.publish', 'event', id, e.title, { status: 'draft' }, { status: 'published' });
    return this.eventDetail(e);
  }

  private unpublish(id: string) {
    this.need('events.publish');
    const e = this.event(id);
    const st = this.stats(e);
    if (st.confirmed + st.held > 0) fail(409, 'in_use', 'has_live_seats');
    Object.assign(e, { status: 'draft', published_at: null, updated_at: iso(this.now()) });
    this.audit('event.unpublish', 'event', id, e.title, { status: 'published' }, { status: 'draft' });
    return this.eventDetail(e);
  }

  private cancelEvent(id: string, body: Body) {
    this.need('events.publish');
    const e = this.event(id);
    const { reason } = parse(CancelEventBody, body);
    if (e.status === 'cancelled') fail(422, 'validation_failed', 'event_cancelled');
    for (const b of this.db.bookings.filter((x) => x.event_id === id && (x.status === 'confirmed' || this.liveHeld(x)))) this.voidBooking(b, 'event_cancelled', true, null);
    const t = iso(this.now());
    Object.assign(e, { status: 'cancelled', cancel_reason: reason, cancelled_at: t, updated_at: t });
    this.audit('event.cancel', 'event', id, `${e.title}: ${reason}`);
    return this.eventDetail(e);
  }

  private duplicate(id: string, body: Body) {
    this.need('events.write');
    const src = this.event(id);
    const startsAt = String(body.starts_at ?? '');
    if (!Date.parse(startsAt)) fail(422, 'validation_failed', 'validation_failed', [{ path: 'starts_at', message: 'pick a date' }]);
    const tag = new Date(Date.parse(startsAt) + IST).toISOString().slice(5, 10).replace('-', '');
    let slug = `${src.slug.replace(/-\d{4}$/, '').slice(0, 54)}-${tag}`;
    for (let i = 2; this.db.events.some((x) => x.slug === slug); i++) slug = `${src.slug.slice(0, 52)}-${tag}-${i}`;
    const t = iso(this.now());
    const e: MEvent = { ...src, id: this.newId(), slug, starts_at: new Date(Date.parse(startsAt)).toISOString(), ends_at: null, status: 'draft', cancel_reason: null, published_at: null, cancelled_at: null, created_at: t, updated_at: t };
    if (src.ends_at) e.ends_at = iso(Date.parse(e.starts_at) + (Date.parse(src.ends_at) - Date.parse(src.starts_at)));
    this.derive(e);
    this.db.events.push(e);
    this.audit('event.duplicate', 'event', e.id, `${e.title} (from ${src.slug})`);
    return this.eventDetail(e);
  }

  private deleteEvent(id: string) {
    this.need('events.delete');
    const e = this.event(id);
    if (this.db.bookings.some((b) => b.event_id === id)) fail(409, 'in_use', 'has_bookings');
    this.db.events = this.db.events.filter((x) => x.id !== id);
    this.db.interest = this.db.interest.filter((x) => x.event_id !== id);
    this.audit('event.delete', 'event', id, e.title);
    return undefined;
  }

  private roster(id: string, asCsv: boolean) {
    this.need('events.read');
    this.event(id);
    const rows = this.db.bookings.filter((b) => b.event_id === id && b.status === 'confirmed').map((b) => this.guest(b));
    if (!asCsv) return rows;
    this.need('data.export');
    this.audit('event.roster_export', 'event', id, `${rows.length} guests`);
    return csv(rows.map((g) => ({
      name: g.display_name, email: g.email, whatsapp: g.whatsapp, age: g.age_bracket, gender: g.gender, languages: g.languages.join(' '),
      archetype: g.archetype?.name ?? '', table: g.pod_label ?? '', source: g.source, comp: g.comp ? 'yes' : '', attendance: g.attendance ?? '', booking_id: g.booking_id,
    })));
  }

  private interest(id: string) {
    this.need('events.read');
    return this.db.interest.filter((i) => i.event_id === id).map((i) => {
      const p = this.person(i.user_id);
      return {
        user_id: i.user_id, display_name: p?.display_name ?? null, email: this.email(p), created_at: i.created_at, notified_at: i.notified_at,
        booked: this.db.bookings.some((b) => b.event_id === id && b.user_id === i.user_id && b.status === 'confirmed'),
      };
    });
  }

  private attendance(id: string, body: Body) {
    this.need('bookings.write');
    this.event(id);
    const items = (body.items ?? []) as Array<{ booking_id: string; attendance: 'attended' | 'no_show' | null }>;
    const t = iso(this.now());
    let marked = 0;
    for (const it of items) {
      const b = this.db.bookings.find((x) => x.id === it.booking_id && x.event_id === id && x.status === 'confirmed');
      if (!b) continue;
      b.attendance = it.attendance;
      b.attendance_marked_at = it.attendance ? t : null;
      marked++;
    }
    this.audit('event.attendance', 'event', id, `${marked} guests marked`);
    return { marked };
  }

  /* ------------------------------------------------------------------ pods */

  private board(id: string): PodsBoardDTO {
    const e = this.event(id);
    const layout = this.db.layouts.find((l) => l.event_id === id) ?? null;
    const v = e.venue_id ? this.db.venues.find((x) => x.id === e.venue_id) : undefined;
    return {
      event: {
        id: e.id, slug: e.slug, title: e.title, kind: e.kind, city_slug: e.city_slug, starts_at: e.starts_at, venue_reveal_at: e.venue_reveal_at,
        pod_size: e.pod_size, women_only: e.women_only, capacity: e.capacity, status: e.status,
        venue: v ? { name: v.name, address: v.address, mapUrl: v.map_url } : e.venue_name ? { name: e.venue_name, address: e.venue_address, mapUrl: e.venue_map_url } : null,
      },
      layout: layout ? { ...layout, finalized_by_email: this.person(layout.finalized_by)?.email ?? null } : null,
      pods: this.db.pods.filter((p) => p.event_id === id).sort((a, b) => a.sort - b.sort),
      guests: this.db.bookings.filter((b) => b.event_id === id && b.status === 'confirmed').map((b) => this.guest(b)),
    };
  }

  private savePods(id: string, body: Body) {
    this.need('pods.write');
    const e = this.event(id);
    const { version, pods } = parse(PodsBody, body);
    const layout = this.db.layouts.find((l) => l.event_id === id);
    if ((layout?.version ?? 0) !== version) fail(409, 'stale');
    if (layout?.status === 'final') fail(422, 'validation_failed', 'pods_final');
    const confirmed = new Set(this.db.bookings.filter((b) => b.event_id === id && b.status === 'confirmed').map((b) => b.id));
    const seen = new Set<string>();
    for (const p of pods) {
      for (const m of p.members) {
        if (seen.has(m)) fail(422, 'validation_failed', 'guest_in_two_pods');
        if (!confirmed.has(m)) fail(422, 'validation_failed', 'not_confirmed');
        seen.add(m);
      }
    }
    const t = iso(this.now());
    this.db.pods = this.db.pods.filter((p) => p.event_id !== id);
    pods.forEach((p, i) => {
      const venue = p.venue_id ? this.db.venues.find((v) => v.id === p.venue_id) : undefined;
      this.db.pods.push({
        id: p.id ?? this.newId(), event_id: id, label: p.label, table_label: p.table_label ?? null, venue_id: p.venue_id ?? null, venue_name: venue?.name ?? null,
        meet_note: p.meet_note ?? null, internal_note: p.internal_note ?? null, sort: i, created_at: t, members: p.members,
      });
    });
    if (layout) Object.assign(layout, { version: version + 1, updated_at: t });
    else this.db.layouts.push({ event_id: id, status: 'draft', version: 1, finalized_at: null, finalized_by: null, updated_at: t });
    this.audit('pods.save', 'pods', id, `${e.title}: ${pods.length} tables`);
    return this.board(id);
  }

  private finalize(id: string, body: Body) {
    this.need('pods.write');
    const e = this.event(id);
    const layout = this.db.layouts.find((l) => l.event_id === id);
    if (!layout || layout.version !== Number(body.version)) fail(409, 'stale');
    const board = this.board(id);
    if (!body.force && board.guests.some((g) => !g.pod_id)) fail(422, 'validation_failed', 'unseated_guests');
    const t = iso(this.now());
    Object.assign(layout!, { status: 'final', finalized_at: t, finalized_by: this.actor.user_id, updated_at: t, version: layout!.version + 1 });
    this.audit('pods.finalize', 'pods', id, e.title);
    return this.board(id);
  }

  private unfinalize(id: string) {
    this.need('pods.write');
    const layout = this.db.layouts.find((l) => l.event_id === id) ?? notFound();
    Object.assign(layout, { status: 'draft', finalized_at: null, finalized_by: null, updated_at: iso(this.now()), version: layout.version + 1 });
    this.audit('pods.unfinalize', 'pods', id, this.event(id).title);
    return this.board(id);
  }

  /* ------------------------------------------------------------------ catalogue */

  private saveFormat(key: string, body: Body) {
    this.need('content.write');
    const d = parse(FormatBody, body);
    const t = iso(this.now());
    let f = this.db.formats.find((x) => x.key === key);
    if (f) {
      this.stale(f, d.expected_updated_at);
      Object.assign(f, { label: d.label, plural: d.plural ?? f.plural, emoji: d.emoji === undefined ? f.emoji : d.emoji, sort: d.sort ?? f.sort, cover_url: d.cover_url === undefined ? f.cover_url : d.cover_url, active: d.active ?? f.active, updated_at: t });
      this.audit('format.update', 'format', key, f.label);
    } else {
      f = { key, label: d.label, plural: d.plural ?? `${d.label}s`, emoji: d.emoji ?? null, sort: d.sort ?? 100, cover_url: d.cover_url ?? null, active: d.active ?? true, created_at: t, updated_at: t, events: 0, builtin: false };
      this.db.formats.push(f);
      this.audit('format.create', 'format', key, f.label);
    }
    return { ...f, events: this.db.events.filter((e) => e.format === key).length };
  }

  private deleteFormat(key: string) {
    this.need('content.write');
    const f = this.db.formats.find((x) => x.key === key) ?? notFound();
    if ((BUILTIN_FORMATS as readonly string[]).includes(key)) fail(409, 'in_use', 'builtin_format');
    if (this.db.events.some((e) => e.format === key)) fail(409, 'in_use', 'format_in_use');
    this.db.formats = this.db.formats.filter((x) => x.key !== key);
    this.audit('format.delete', 'format', key, f.label);
    return undefined;
  }

  private venueRow(v: VenueDTO): VenueDTO {
    const now = this.now();
    const evs = this.db.events.filter((e) => e.venue_id === v.id || this.db.pods.some((p) => p.event_id === e.id && p.venue_id === v.id));
    return { ...v, upcoming: evs.filter((e) => Date.parse(e.starts_at) > now && e.status !== 'cancelled').length, past: evs.filter((e) => Date.parse(e.starts_at) <= now).length };
  }

  private listVenues(q: Q) {
    const text = q.get('q')?.toLowerCase();
    return this.db.venues.filter((v) => (!text || `${v.name} ${v.area ?? ''}`.toLowerCase().includes(text)) && (!q.get('city') || v.city_slug === q.get('city'))
      && (!q.get('status') || q.get('status') === 'all' || v.status === q.get('status'))).sort((a, b) => a.name.localeCompare(b.name)).map((v) => this.venueRow(v));
  }

  private venueDetail(id: string): VenueDTO {
    const v = this.db.venues.find((x) => x.id === id) ?? notFound();
    const evs = this.db.events.filter((e) => e.venue_id === id || this.db.pods.some((p) => p.event_id === e.id && p.venue_id === id));
    return { ...this.venueRow(v), events: evs.sort((a, b) => b.starts_at.localeCompare(a.starts_at)).map((e) => ({ id: e.id, slug: e.slug, title: e.title, starts_at: e.starts_at, status: e.status, kind: e.kind })) };
  }

  private createVenue(body: Body) {
    this.need('venues.write');
    const d = parse(VenueCreateBody, body);
    const t = iso(this.now());
    const v: VenueDTO = {
      id: this.newId(), city_slug: d.city_slug, name: d.name, type: d.type ?? 'other', area: d.area ?? null, address: d.address ?? null, map_url: d.map_url ?? null,
      contact_name: d.contact_name ?? null, contact_phone: d.contact_phone ?? null, contact_email: d.contact_email ?? null, capacity_note: d.capacity_note ?? null,
      notes: d.notes ?? null, cover_url: d.cover_url ?? null, status: d.status ?? 'active', created_at: t, updated_at: t, upcoming: 0, past: 0,
    };
    this.db.venues.push(v);
    this.audit('venue.create', 'venue', v.id, v.name);
    return this.venueDetail(v.id);
  }

  private updateVenue(id: string, body: Body) {
    this.need('venues.write');
    const v = this.db.venues.find((x) => x.id === id) ?? notFound();
    const { patch, expected_updated_at } = parse(VenuePatchBody, body);
    this.stale(v, expected_updated_at);
    Object.assign(v, patch, { updated_at: iso(this.now()) });
    this.audit(patch.status === 'archived' ? 'venue.archive' : 'venue.update', 'venue', id, v.name);
    return this.venueDetail(id);
  }

  private deleteVenue(id: string) {
    this.need('venues.write');
    const v = this.db.venues.find((x) => x.id === id) ?? notFound();
    if (this.db.events.some((e) => e.venue_id === id) || this.db.pods.some((p) => p.venue_id === id)) fail(409, 'in_use', 'venue_in_use');
    this.db.venues = this.db.venues.filter((x) => x.id !== id);
    this.audit('venue.delete', 'venue', id, v.name);
    return undefined;
  }

  private cityRow(slug: string) {
    const c = this.db.cities.find((x) => x.slug === slug) ?? notFound();
    return {
      ...c,
      people: this.db.people.filter((p) => p.city_slug === slug).length,
      events: this.db.events.filter((e) => e.city_slug === slug).length,
      venues: this.db.venues.filter((v) => v.city_slug === slug).length,
    };
  }

  private saveCity(slug: string, body: Body) {
    this.need('settings.write');
    const d = parse(CityBody, body);
    const t = iso(this.now());
    const c = this.db.cities.find((x) => x.slug === slug);
    if (c) {
      this.stale(c, d.expected_updated_at);
      Object.assign(c, { name: d.name ?? c.name, status: d.status ?? c.status, sort: d.sort ?? c.sort, updated_at: t });
      this.audit('city.update', 'city', slug, c.name);
    } else {
      if (!d.name) fail(422, 'validation_failed', 'validation_failed', [{ path: 'name', message: 'required' }]);
      this.db.cities.push({ slug, name: d.name!, status: d.status ?? 'waitlist', sort: d.sort ?? 100, created_at: t, updated_at: t, people: 0, events: 0, venues: 0 });
      this.audit('city.create', 'city', slug, d.name!);
    }
    return this.cityRow(slug);
  }

  private deleteCity(slug: string) {
    this.need('settings.write');
    const row = this.cityRow(slug);
    if (row.people || row.events || row.venues) fail(409, 'in_use', 'city_in_use');
    this.db.cities = this.db.cities.filter((c) => c.slug !== slug);
    this.audit('city.delete', 'city', slug, row.name);
    return undefined;
  }

  private createBanner(body: Body) {
    this.need('content.write');
    const d = parse(BannerCreateBody, body);
    const t = iso(this.now());
    const b = {
      id: this.newId(), message: d.message, link_url: d.link_url ?? null, link_label: d.link_label ?? null, tone: d.tone ?? 'info', placement: d.placement ?? 'all',
      city_slug: d.city_slug ?? null, starts_at: d.starts_at ?? null, ends_at: d.ends_at ?? null, status: d.status ?? 'draft', sort: d.sort ?? 100, created_at: t, updated_at: t,
    } as const;
    this.db.banners.push({ ...b });
    this.audit('banner.create', 'banner', b.id, b.message);
    return b;
  }

  private updateBanner(id: string, body: Body) {
    this.need('content.write');
    const b = this.db.banners.find((x) => x.id === id) ?? notFound();
    const { patch, expected_updated_at } = parse(BannerPatchBody, body);
    this.stale(b, expected_updated_at);
    Object.assign(b, patch, { updated_at: iso(this.now()) });
    this.audit('banner.update', 'banner', id, b.message);
    return b;
  }

  private createFaq(body: Body) {
    this.need('content.write');
    const d = parse(FaqCreateBody, body);
    const t = iso(this.now());
    const f = {
      id: this.newId(), question: d.question, answer: d.answer, placement: d.placement ?? 'both', status: d.status ?? 'draft',
      sort: d.sort ?? Math.max(0, ...this.db.faqs.map((x) => x.sort)) + 10, created_at: t, updated_at: t,
    } as const;
    this.db.faqs.push({ ...f });
    this.audit('faq.create', 'faq', f.id, f.question);
    return f;
  }

  private updateFaq(id: string, body: Body) {
    this.need('content.write');
    const f = this.db.faqs.find((x) => x.id === id) ?? notFound();
    const { patch, expected_updated_at } = parse(FaqPatchBody, body);
    this.stale(f, expected_updated_at);
    Object.assign(f, patch, { updated_at: iso(this.now()) });
    this.audit('faq.update', 'faq', id, f.question);
    return f;
  }

  private reorderFaqs(body: Body) {
    this.need('content.write');
    const ids = (body.ids ?? []) as string[];
    ids.forEach((id, i) => {
      const f = this.db.faqs.find((x) => x.id === id);
      if (f) f.sort = (i + 1) * 10;
    });
    this.audit('faq.reorder', 'faq', null, `${ids.length} questions`);
    return { ok: true };
  }

  private removeRow(table: 'banners' | 'faqs', id: string) {
    this.need('content.write');
    const before = this.db[table].length;
    if (table === 'banners') this.db.banners = this.db.banners.filter((x) => x.id !== id);
    else this.db.faqs = this.db.faqs.filter((x) => x.id !== id);
    if (this.db[table].length === before) notFound();
    this.audit(`${table.slice(0, -1)}.delete`, table.slice(0, -1), id, null);
    return undefined;
  }

  private signUpload(body: Body) {
    const folder = String(body.folder ?? '');
    this.need(folder === 'events' ? 'events.write' : folder === 'venues' ? 'venues.write' : 'content.write');
    const ext = body.content_type === 'image/png' ? 'png' : body.content_type === 'image/jpeg' ? 'jpg' : 'webp';
    const path = `${folder}/${this.newId()}.${ext}`;
    return { upload_url: `https://media.mock.invalid/upload/${path}`, public_url: `https://media.mock.invalid/${path}`, path };
  }

  private saveSettings(body: Body) {
    this.need('settings.write');
    const t = iso(this.now());
    const errors = Object.entries(body).map(([k, v]) => {
      const e = k in SETTINGS ? checkSetting(k, v) : 'unknown setting';
      return e ? { path: k, message: e } : null;
    }).filter(Boolean);
    if (errors.length) fail(422, 'validation_failed', 'validation_failed', errors);
    for (const [k, v] of Object.entries(body)) {
      this.audit('settings.update', 'settings', k, `${k} → ${JSON.stringify(v)}`, { value: this.db.settings[k]?.value }, { value: v });
      this.db.settings[k] = { value: v, updated_at: t, updated_by: this.actor.email };
    }
    return this.db.settings;
  }

  /* ------------------------------------------------------------------ people */

  private listUsers(q: Q) {
    const text = q.get('q')?.toLowerCase();
    const account = q.get('account') ?? 'permanent';
    const hb = q.get('has_bookings');
    const rows = this.db.people.filter((p) => {
      if (account === 'permanent' && p.is_anonymous) return false;
      if (account === 'anonymous' && !p.is_anonymous) return false;
      if (text && !`${p.display_name ?? ''} ${p.email ?? ''} ${p.whatsapp ?? ''} ${p.user_id}`.toLowerCase().includes(text)) return false;
      const city = q.get('city');
      if (city === 'other' ? p.city_slug !== null : city && p.city_slug !== city) return false;
      const quiz = q.get('quiz');
      if (quiz && (quiz === 'none' ? p.quiz_status !== null : p.quiz_status !== quiz)) return false;
      if (q.get('status') === 'suspended' && !p.suspended_at) return false;
      if (q.get('status') === 'active' && p.suspended_at) return false;
      if (hb) {
        const has = this.db.bookings.some((b) => b.user_id === p.user_id && b.status === 'confirmed');
        if ((hb === 'true') !== has) return false;
      }
      return true;
    }).sort((a, b) => b.created_at.localeCompare(a.created_at));
    return page(rows.map((p) => this.personDTO(p)), q);
  }

  /** A made-up but stable quiz (current version) for a demo person: answers, and the tags they give. */
  private quiz(p: MPerson): { answers: QuizAnswerDTO[]; tags: Record<string, string[]> | null; favourites: string[] } {
    if (p.quiz_status !== 'submitted') return { answers: [], tags: null, favourites: [] };
    let h = 0;
    for (const ch of p.user_id) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
    const chapter = (key: string) => chapters.find((c) => c.key === key)?.title ?? key;
    const tags: Record<string, string[]> = {};
    const favourites: string[] = [];
    const answers = questions.map((qn, i): QuizAnswerDTO => {
      const base = { key: qn.key, chapter: chapter(qn.chapter), prompt: qn.prompt, kind: qn.kind, scale: null, options: [] as string[] };
      if (qn.required === false && (h + i) % 3 === 0) return { ...base, skipped: true };
      if (qn.kind === 'text') return { ...base, text: MOCK_JOBS[(h + i) % MOCK_JOBS.length]! };
      const all = qn.options ?? [];
      // mostly ordinary picks; now and then the stand-alone option ("i don't drink or smoke")
      const solo = all.filter((o) => o.exclusive);
      const picked: ContentOption[] = [];
      if (solo.length && (h + i) % 5 === 0) picked.push(solo[(h + i) % solo.length]!);
      const opts = all.filter((o) => !o.exclusive);
      const want = qn.kind === 'multi' || qn.kind === 'search' ? Math.min(2, qn.maxSelect ?? 1) : 1;
      if (!picked.length) {
        for (let k = 0; picked.length < want && k < opts.length; k++) {
          const o = opts[(h + i * 7 + k * 3) % opts.length]!;
          if (!picked.includes(o) && !(o.group && picked.some((x) => x.group === o.group))) picked.push(o);
        }
      }
      for (const o of picked) {
        for (const [dim, v] of Object.entries(o.tags ?? {})) {
          for (const x of Array.isArray(v) ? v : [v]) if (!(tags[dim] ??= []).includes(x)) tags[dim].push(x);
        }
      }
      if (qn.kind === 'search') favourites.push(...picked.map((o) => o.label));
      return { ...base, options: picked.map((o) => (o.emoji ? `${o.emoji} ${o.label}` : o.label)) };
    });
    return { answers, tags, favourites };
  }

  private personDetail(id: string): PersonDetailDTO {
    const p = this.person(id) ?? notFound();
    const base = this.personDTO(p);
    const a = archetypes.find((x) => x.key === p.archetype);
    return {
      ...base,
      profile: p.display_name ? { displayName: p.display_name, citySlug: p.city_slug, cityOther: p.city_other, ageBracket: p.age_bracket, gender: p.gender, tablePref: p.table_pref, languages: p.languages, whatsapp: this.phone(p), updatedAt: p.profile_updated_at } : null,
      quiz: p.quiz_status ? {
        response_id: uid(`response-${p.user_id}`), status: p.quiz_status, started_at: p.quiz_started_at!, submitted_at: p.quiz_submitted_at,
        last_activity_at: p.quiz_submitted_at ?? p.quiz_started_at!, locked_at: p.quiz_locked_at,
        version: 2, current: true,
        result: p.quiz_status === 'submitted' ? { archetype: a ? { key: a.key, name: a.name, emoji: a.emoji, blurb: a.blurb } : undefined, traits: p.traits ?? undefined, tags: this.quiz(p).tags ?? undefined, favourites: this.quiz(p).favourites } : null,
        answers: this.quiz(p).answers,
      } : null,
      bookings: this.db.bookings.filter((b) => b.user_id === id).map((b) => this.bookingDTO(b)),
      payments: this.can('payments.read') ? this.db.payments.filter((x) => x.user_id === id).map((x) => this.paymentDTO(x)) : [],
      interest: this.db.interest.filter((i) => i.user_id === id).map((i) => ({ event_id: i.event_id, title: this.event(i.event_id).title, starts_at: this.event(i.event_id).starts_at, created_at: i.created_at, notified_at: i.notified_at })),
      notes: this.notes('user', id),
      activity: this.activity('user', id),
    };
  }

  private updateProfile(id: string, body: Body) {
    this.need('users.write');
    const p = this.person(id) ?? notFound();
    const d = parse(AdminProfilePatch, body);
    if (d.whatsapp !== undefined) this.need('users.pii');
    const map: Record<string, keyof MPerson> = { displayName: 'display_name', citySlug: 'city_slug', cityOther: 'city_other', ageBracket: 'age_bracket', gender: 'gender', tablePref: 'table_pref', languages: 'languages', whatsapp: 'whatsapp' };
    const before: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(d)) {
      const col = map[k]!;
      before[col] = p[col];
      (p as unknown as Record<string, unknown>)[col] = v;
    }
    p.profile_updated_at = iso(this.now());
    this.audit('user.profile_update', 'user', id, Object.keys(d).join(', '), before, d);
    return this.personDetail(id);
  }

  private suspend(id: string, body: Body) {
    this.need('users.suspend');
    const p = this.person(id) ?? notFound();
    if (this.db.staff.some((s) => s.user_id === id)) fail(409, 'in_use', 'is_staff');
    const { reason } = parse(SuspendBody, body);
    p.suspended_at = iso(this.now());
    p.suspended_reason = reason;
    this.audit('user.suspend', 'user', id, reason);
    return this.personDTO(p);
  }

  private unsuspend(id: string) {
    this.need('users.suspend');
    const p = this.person(id) ?? notFound();
    p.suspended_at = null;
    p.suspended_reason = null;
    this.audit('user.unsuspend', 'user', id, null);
    return this.personDTO(p);
  }

  private unlockQuiz(id: string) {
    this.need('users.write');
    const p = this.person(id) ?? notFound();
    p.quiz_locked_at = null;
    this.audit('user.unlock_quiz', 'user', id, null);
    return { ok: true };
  }

  private exportUser(id: string) {
    this.need('data.export');
    this.need('users.pii');
    const p = this.person(id) ?? notFound();
    this.audit('user.export', 'user', id, null);
    return JSON.stringify({
      exported_at: iso(this.now()), person: p,
      bookings: this.db.bookings.filter((b) => b.user_id === id), payments: this.db.payments.filter((x) => x.user_id === id),
      interest: this.db.interest.filter((i) => i.user_id === id), quiz_answers: this.quiz(p).answers,
    }, null, 2);
  }

  private deleteUser(id: string) {
    this.need('users.delete');
    const p = this.person(id) ?? notFound();
    if (this.db.staff.some((s) => s.user_id === id)) fail(409, 'in_use', 'is_staff');
    for (const b of this.db.bookings.filter((x) => x.user_id === id && (x.status === 'confirmed' || this.liveHeld(x)))) this.voidBooking(b, 'goodwill', false, 'account deleted');
    for (const b of this.db.bookings.filter((x) => x.user_id === id)) b.user_id = null;
    for (const x of this.db.payments.filter((y) => y.user_id === id)) x.user_id = null;
    this.db.interest = this.db.interest.filter((i) => i.user_id !== id);
    this.db.people = this.db.people.filter((x) => x.user_id !== id);
    this.audit('user.delete', 'user', id, p.display_name);
    return undefined;
  }

  /* ------------------------------------------------------------------ bookings */

  private listBookings(q: Q) {
    const text = q.get('q')?.toLowerCase();
    const rows = this.db.bookings.filter((b) => {
      if (q.get('event') && b.event_id !== q.get('event')) return false;
      if (q.get('status') && b.status !== q.get('status')) return false;
      if (q.get('source') && b.source !== q.get('source')) return false;
      const att = q.get('attendance');
      if (att && (att === 'unmarked' ? b.attendance !== null || b.status !== 'confirmed' : b.attendance !== att)) return false;
      if (text) {
        const p = this.person(b.user_id);
        if (!`${b.id} ${b.rzp_order_id ?? ''} ${p?.display_name ?? ''} ${p?.email ?? ''} ${this.event(b.event_id).title}`.toLowerCase().includes(text)) return false;
      }
      return true;
    }).sort((a, b) => b.created_at.localeCompare(a.created_at));
    return page(rows.map((b) => this.bookingDTO(b)), q);
  }

  private booking(id: string): MBooking {
    return this.db.bookings.find((b) => b.id === id) ?? notFound();
  }

  private bookingDetail(id: string): AdminBookingDetailDTO {
    this.need('bookings.read');
    const b = this.booking(id);
    return {
      ...this.bookingDTO(b),
      payments: this.can('payments.read') ? this.db.payments.filter((x) => x.booking_id === id).map((x) => this.paymentDTO(x)) : [],
      notes: this.notes('booking', id),
      activity: this.activity('booking', id),
    };
  }

  private comp(body: Body) {
    this.need('bookings.write');
    const d = parse(CompBookingBody, body);
    const e = this.event(d.event_id);
    const p = this.person(d.user_id) ?? notFound();
    if (e.status !== 'published') fail(422, 'validation_failed', e.status === 'cancelled' ? 'event_cancelled' : 'not_a_draft');
    if (p.suspended_at) fail(403, 'account_suspended');
    if (this.db.bookings.some((b) => b.event_id === e.id && b.user_id === p.user_id && (b.status === 'confirmed' || this.liveHeld(b)))) {
      fail(409, 'conflict', 'conflict', { constraint: 'bookings_one_live_per_user' });
    }
    if (!d.override && this.stats(e).seats_left <= 0) fail(422, 'validation_failed', 'event_full');
    const t = iso(this.now());
    const b: MBooking = {
      id: this.newId(), event_id: e.id, user_id: p.user_id, status: 'confirmed', amount_paise: 0, hold_expires_at: null, rzp_order_id: null, source: 'hq',
      confirmed_at: t, ended_at: null, created_at: t, updated_at: t, attendance: null, attendance_marked_at: null, void_reason: null, transferred_from: null,
      created_by: this.actor.user_id, comp_reason: d.reason,
    };
    this.db.bookings.push(b);
    this.audit('booking.comp', 'booking', b.id, `${p.display_name} → ${e.title}: ${d.reason}`);
    return this.bookingDTO(b);
  }

  private cancelBooking(id: string, body: Body) {
    this.need('bookings.write');
    const b = this.booking(id);
    const d = parse(CancelBookingBody, body);
    if (d.refund) this.need('refunds.write');
    if (b.status !== 'confirmed' && !this.liveHeld(b)) fail(422, 'validation_failed', 'not_confirmed');
    this.voidBooking(b, d.reason, d.refund, d.note ?? null);
    this.audit(d.refund ? 'booking.cancel_refund' : 'booking.cancel', 'booking', id, d.note ?? d.reason);
    return this.bookingDTO(b);
  }

  private transfer(id: string, body: Body) {
    this.need('bookings.write');
    const b = this.booking(id);
    const to = this.event(String(body.to_event_id ?? ''));
    const from = this.event(b.event_id);
    if (b.status !== 'confirmed') fail(422, 'validation_failed', 'not_confirmed');
    if (to.id === from.id) fail(422, 'validation_failed', 'same_event');
    if (to.status !== 'published') fail(422, 'validation_failed', 'event_cancelled');
    if (to.price_paise !== from.price_paise && !body.override) fail(422, 'validation_failed', 'price_differs');
    if (this.stats(to).seats_left <= 0 && !body.override) fail(422, 'validation_failed', 'event_full');
    const t = iso(this.now());
    const nb: MBooking = { ...b, id: this.newId(), event_id: to.id, source: 'transfer', transferred_from: b.id, attendance: null, attendance_marked_at: null, created_at: t, updated_at: t, confirmed_at: t, created_by: this.actor.user_id };
    for (const pod of this.db.pods) pod.members = pod.members.filter((m) => m !== b.id);
    Object.assign(b, { status: 'released', ended_at: t, updated_at: t });
    for (const x of this.db.payments.filter((y) => y.booking_id === b.id)) x.booking_id = nb.id;
    this.db.bookings.push(nb);
    this.audit('booking.transfer', 'booking', b.id, `${from.title} → ${to.title}`);
    return this.bookingDTO(nb);
  }

  /* ------------------------------------------------------------------ payments */

  private payment(id: string): MPayment {
    return this.db.payments.find((x) => x.id === id) ?? notFound();
  }

  private listPayments(q: Q) {
    this.need('payments.read');
    const text = q.get('q')?.toLowerCase();
    const rows = this.db.payments.filter((x) => {
      if (q.get('status') && x.status !== q.get('status')) return false;
      if (q.get('reason') && x.refund_reason !== q.get('reason')) return false;
      if (q.get('attention') === 'true' && !this.attention(x)) return false;
      if (text && !`${x.id} ${x.rzp_payment_id} ${x.rzp_order_id ?? ''} ${x.refund_id ?? ''} ${this.person(x.user_id)?.email ?? ''}`.toLowerCase().includes(text)) return false;
      return true;
    }).sort((a, b) => b.created_at.localeCompare(a.created_at));
    if (q.get('format') === 'csv') {
      this.need('data.export');
      this.audit('payments.export', 'payment', null, `${rows.length} payments`);
      return csv(rows.map((x) => {
        const d = this.paymentDTO(x);
        return {
          created_at: x.created_at, payment_id: x.rzp_payment_id, order_id: x.rzp_order_id, amount_inr: x.amount_paise / 100, status: x.status,
          refund_reason: x.refund_reason, refund_id: x.refund_id, refunded_at: x.refunded_at, event: d.event?.title ?? '', person: d.person?.email ?? '',
        };
      }));
    }
    return page(rows.map((x) => this.paymentDTO(x)), q);
  }

  private paymentSummary() {
    const ps = this.db.payments;
    const sum = (f: (p: MPayment) => boolean) => ps.filter(f).reduce((s, p) => s + p.amount_paise, 0);
    const gross = sum(() => true);
    const refunded = sum((p) => p.status === 'refunded');
    return {
      gross_paise: gross, refunded_paise: refunded, refunding_paise: sum((p) => p.status === 'refund_due' || p.status === 'refund_pending'),
      failed_paise: sum((p) => p.status === 'refund_failed'), net_paise: gross - refunded, payments: ps.length,
      refunds: ps.filter((p) => p.status !== 'captured').length, attention: ps.filter((p) => this.attention(p)).length,
    };
  }

  private refund(id: string, body: Body) {
    this.need('refunds.write');
    const x = this.payment(id);
    const d = parse(RefundBody, body);
    if (x.status !== 'captured') fail(422, 'validation_failed', 'validation_failed', [{ path: 'status', message: 'only captured payments can be refunded' }]);
    const b = x.booking_id ? this.db.bookings.find((y) => y.id === x.booking_id) : undefined;
    if (b && !d.keep_seat && (b.status === 'confirmed' || this.liveHeld(b))) this.voidBooking(b, 'goodwill', true, d.note);
    else Object.assign(x, { status: 'refund_pending', refund_reason: 'goodwill', refund_attempt: 1, refund_note: d.note, refund_requested_by: this.actor.user_id, updated_at: iso(this.now()) });
    this.audit('payment.refund', 'payment', id, `${d.keep_seat ? 'kept seat' : 'cancelled seat'}: ${d.note}`, { status: 'captured' }, { status: x.status });
    return this.paymentDTO(x);
  }

  private retryRefund(id: string) {
    this.need('refunds.write');
    const x = this.payment(id);
    if (x.status !== 'refund_failed') fail(422, 'validation_failed', 'validation_failed', [{ path: 'status', message: 'only failed refunds can be retried' }]);
    Object.assign(x, { status: 'refund_pending', refund_attempt: x.refund_attempt + 1, refund_error: null, updated_at: iso(this.now()) });
    this.audit('payment.retry_refund', 'payment', id, `attempt ${x.refund_attempt}`);
    return this.paymentDTO(x);
  }

  private markRefunded(id: string, body: Body) {
    this.need('refunds.write');
    const x = this.payment(id);
    const d = parse(MarkRefundedBody, body);
    const t = iso(this.now());
    Object.assign(x, { status: 'refunded', refund_id: d.refund_id ?? x.refund_id, refunded_at: t, refund_error: null, refund_note: d.note, refund_reason: x.refund_reason ?? 'goodwill', updated_at: t });
    this.audit('payment.mark_refunded', 'payment', id, d.note);
    return this.paymentDTO(x);
  }

  private attach(id: string, body: Body) {
    this.need('refunds.write');
    const x = this.payment(id);
    const b = this.booking(String(body.booking_id ?? ''));
    if (x.booking_id) fail(409, 'conflict', 'conflict', { constraint: 'payments_booking' });
    x.booking_id = b.id;
    x.user_id ??= b.user_id;
    x.updated_at = iso(this.now());
    if (b.status !== 'confirmed') Object.assign(b, { status: 'confirmed', confirmed_at: x.updated_at, hold_expires_at: null, updated_at: x.updated_at });
    this.audit('payment.attach', 'payment', id, `to booking ${b.id.slice(0, 8)}`);
    return this.paymentDTO(x);
  }

  /* ------------------------------------------------------------------ staff, audit */

  private invite(body: Body) {
    this.need('staff.manage');
    const d = parse(StaffInviteBody, body);
    if (d.role === 'owner' && this.actor.role !== 'owner') fail(403, 'forbidden', 'owners_only');
    const email = d.email.toLowerCase();
    let p = this.db.people.find((x) => x.email === email);
    const t = iso(this.now());
    if (!p) {
      p = {
        user_id: this.newId(), email, is_anonymous: false, created_at: t, last_sign_in_at: null, display_name: null, city_slug: null, city_other: null,
        age_bracket: null, gender: null, table_pref: null, languages: [], whatsapp: null, suspended_at: null, suspended_reason: null, quiz_status: null,
        archetype: null, traits: null, quiz_started_at: null, quiz_submitted_at: null, quiz_locked_at: null, profile_updated_at: t,
      };
      this.db.people.push(p);
    }
    if (this.db.staff.some((s) => s.user_id === p!.user_id)) fail(409, 'conflict', 'conflict', { constraint: 'staff_email' });
    const s = { user_id: p.user_id, role: d.role, status: 'active' as const, created_by: this.actor.user_id, created_at: t, updated_at: t, last_seen_at: null };
    this.db.staff.push(s);
    this.audit('staff.invite', 'staff', p.user_id, `${email} as ${d.role}`);
    return this.staffDTO(s);
  }

  private guardStaff(id: string, nextRole?: Role) {
    if (id === this.actor.user_id) fail(403, 'forbidden', 'cannot_change_self');
    const s = this.db.staff.find((x) => x.user_id === id) ?? notFound();
    if ((s.role === 'owner' || nextRole === 'owner') && this.actor.role !== 'owner') fail(403, 'forbidden', 'owners_only');
    return s;
  }

  private updateStaff(id: string, body: Body) {
    this.need('staff.manage');
    const d = parse(StaffPatchBody, body);
    const s = this.guardStaff(id, d.role);
    const owners = this.db.staff.filter((x) => x.role === 'owner' && x.status === 'active');
    if (s.role === 'owner' && (d.role !== 'owner' || d.status !== 'active') && owners.length <= 1) fail(409, 'in_use', 'last_owner');
    const before = { role: s.role, status: s.status };
    Object.assign(s, { role: d.role, status: d.status, updated_at: iso(this.now()) });
    this.audit('staff.update', 'staff', id, `${this.person(id)?.email}: ${d.role}, ${d.status}`, before, d);
    return this.staffDTO(s);
  }

  private removeStaff(id: string) {
    this.need('staff.manage');
    const s = this.guardStaff(id);
    if (s.role === 'owner' && this.db.staff.filter((x) => x.role === 'owner').length <= 1) fail(409, 'in_use', 'last_owner');
    this.db.staff = this.db.staff.filter((x) => x.user_id !== id);
    this.audit('staff.remove', 'staff', id, this.person(id)?.email ?? null);
    return undefined;
  }

  private resetMfa(id: string) {
    this.need('staff.manage');
    this.guardStaff(id);
    const email = this.person(id)?.email;
    sessionStorage.setItem(TOTP_KEY, JSON.stringify(this.totpEmails().filter((e) => e !== email)));
    this.audit('staff.reset_mfa', 'staff', id, email ?? null);
    return { removed: 1 };
  }

  private listAudit(q: Q) {
    this.need('audit.read');
    const action = q.get('action');
    const rows: AuditDTO[] = this.db.audit.filter((a) => (!action || a.action.startsWith(action) || a.action.includes(action))
      && (!q.get('entity_type') || a.entity_type === q.get('entity_type')) && (!q.get('entity_id') || a.entity_id === q.get('entity_id'))
      && (!q.get('by') || a.actor_id === q.get('by')));
    return page(rows, q);
  }
}
