/**
 * hq (/admin/) API: /api/v1/admin/*. Every route needs a verified, non-anonymous session with
 * MFA done (aal2), except GET /v1/admin/me, which hq calls first to learn who you are and whether
 * the TOTP step is still to do.
 *
 * Authorisation lives in the database: each api.admin_* function takes the caller (p_actor),
 * checks their role's permission and writes the audit row in the same transaction. Actions only
 * this function can do (Auth bans, invites, MFA resets, uploads) ask the database first
 * (api.admin_assert) and record themselves (api.admin_audit).
 */
import type { Context, Hono, MiddlewareHandler } from 'hono';
import type { z } from 'zod';
import {
  AnalyticsQuery, AttachPaymentBody, AttendanceBody, AuditQuery, BannerCreateBody, BannerPatchBody, BookingsQuery,
  CampaignAudienceBody, CampaignCreateBody, CampaignSendBody, CampaignUpdateBody, NotificationsQuery, TemplatePatchBody,
  TemplateTestBody, TEMPLATE_KEY_RE, CancelBookingBody, CancelEventBody, CityBody, CityQuery, CompBookingBody, CsvQuery, DuplicateEventBody,
  EventCreateBody, EventPatchBody, EventsQuery, FaqCreateBody, FaqPatchBody, FinalizePodsBody, FormatPatchBody, AdminProfilePatch, MarkRefundedBody, NoteBody, PaymentsQuery, PodsBody, RefundBody, ReorderBody,
  SearchQuery, SettingsBody, StaffInviteBody, StaffPatchBody, SuspendBody, TransferBookingBody, UploadBody, Uuid,
  UsersQuery, VenueCreateBody, VenuePatchBody, CitySlug, FormatKey,
  type AdminMeDTO, type AdminPaymentDTO, type CampaignDTO, type DashboardDTO, type MessageStatsDTO, type Page,
  type RosterGuestDTO, type StaffDTO, type SystemDTO, type TemplateDTO, type UploadDTO,
} from '../_shared/admin-contract.ts';
import { AdminListQuery, type AdminListDTO } from '../_shared/contract.ts';
import { footerReason, renderEmail, type Vars } from '../_shared/email-render.ts';
import { ApiError } from '../_shared/errors.ts';
import { checkSetting } from '../_shared/settings.ts';
import type { Env, MessagingConfig } from './app.ts';
import { standardVars, type Links } from './notify.ts';

/** hq bodies can be larger than the quiz's (an event description, a pods board). */
export const MAX_ADMIN_BODY_BYTES = 128 * 1024;

/** Auth operations hq needs that only the service role can do. */
export interface AuthAdminOps {
  /** Suspended accounts are banned in Auth too, so they're signed out at the next token refresh. */
  setBanned(userId: string, banned: boolean): Promise<void>;
  /** Creates a confirmed account for a new staff member (they sign in with an email code). */
  createUser(email: string): Promise<{ id: string }>;
  /** Removes every MFA factor: they enrol a new authenticator at their next sign-in. */
  resetMfa(userId: string): Promise<number>;
}

export interface StorageOps {
  /** A one-time signed upload URL for `path` in the public media bucket, and its public URL. */
  signUpload(path: string): Promise<{ uploadUrl: string; publicUrl: string }>;
}

export interface AdminDeps {
  authAdmin?: AuthAdminOps;
  /** null while the media bucket isn't set up. */
  storage?: () => StorageOps | null;
  /** Which integrations have their secrets set (never the values). */
  integrations?: () => SystemDTO['integrations'];
  razorpayMode?: () => 'test' | 'live' | null;
}

export interface AdminContext {
  call<T>(fn: string, args: Record<string, unknown>): Promise<T>;
  readJson<S extends z.ZodType>(c: Context<Env>, schema: S, maxBytes?: number): Promise<z.output<S>>;
  parse<S extends z.ZodType>(schema: S, raw: unknown): z.output<S>;
  noStore(c: Context<Env>): void;
  deleteUser(userId: string): Promise<void>;
  defaultSlug: string;
  log(line: Record<string, unknown>): void;
  newId(): string;
  /** Email + WhatsApp senders (test sends) and the links messages carry. */
  messaging(): MessagingConfig;
  links(): Links;
  deps: AdminDeps;
}

const UPLOAD_PERM = { events: 'events.write', venues: 'venues.write', banners: 'content.write', formats: 'content.write' } as const;
const EXT = { 'image/webp': 'webp', 'image/jpeg': 'jpg', 'image/png': 'png' } as const;

export function registerAdmin(app: Hono<Env>, ctx: AdminContext) {
  const { call, readJson: read, parse, noStore } = ctx;
  const readJson = <S extends z.ZodType>(c: Context<Env>, schema: S) => read(c, schema, MAX_ADMIN_BODY_BYTES);
  const actor = (c: Context<Env>) => c.get('user').id;
  const id = (c: Context<Env>, name = 'id') => parse(Uuid, c.req.param(name));
  const assertPerm = (c: Context<Env>, perm: string) => call<string>('admin_assert', { p_actor: actor(c), p_perm: perm });
  const audit = (c: Context<Env>, action: string, entityType: string, entityId: string | null, summary: string | null, after: unknown = null) =>
    call('admin_audit', { p_actor: actor(c), p_action: action, p_entity_type: entityType, p_entity_id: entityId, p_summary: summary, p_after: after });
  const authAdmin = (): AuthAdminOps => {
    if (!ctx.deps.authAdmin) throw new ApiError(503, 'internal', 'auth_admin_unavailable');
    return ctx.deps.authAdmin;
  };
  /** JSON, never cached (hq data is personal and changes under you). */
  const json = (c: Context<Env>, body: unknown, status: 200 | 201 = 200) => {
    noStore(c);
    return c.json(body as object, status);
  };
  const csv = (c: Context<Env>, filename: string, body: string) => {
    noStore(c);
    c.header('content-type', 'text/csv; charset=utf-8');
    c.header('content-disposition', `attachment; filename="${filename}"`);
    return c.body(body);
  };
  /** An Auth/Storage call failed after the database part succeeded: say so, safely retryable. */
  const upstream = (c: Context<Env>, op: string, e: unknown) => {
    ctx.log({ level: 'error', msg: 'admin_upstream', op, requestId: c.get('requestId'), error: e instanceof Error ? e.message : String(e) });
    return new ApiError(502, 'gateway_error', `${op}_failed`);
  };

  /* ---------------------------------------------------------------- session gate */

  const requireStaff: MiddlewareHandler<Env> = async (c, next) => {
    const user = c.get('user');
    if (user.isAnonymous) throw new ApiError(403, 'forbidden', 'staff_only');
    const isMe = c.req.method === 'GET' && c.req.path === '/api/v1/admin/me';
    if (!isMe && user.aal !== 'aal2') throw new ApiError(403, 'mfa_required', 'mfa_required');
    await next();
  };
  app.use('/v1/admin/*', requireStaff);

  /* ---------------------------------------------------------------- me, search, insights */

  app.get('/v1/admin/me', async (c) => {
    const user = c.get('user');
    const staff = await call<AdminMeDTO['staff']>('admin_whoami', { p_actor: user.id });
    return json(c, {
      user: { id: user.id, email: user.email },
      aal: user.aal === 'aal2' ? 'aal2' : 'aal1',
      staff,
      test_mode: ctx.deps.razorpayMode?.() === 'test',
    } satisfies AdminMeDTO);
  });

  app.get('/v1/admin/search', async (c) => {
    const q = parse(SearchQuery, c.req.query());
    return json(c, await call('admin_search', { p_actor: actor(c), p_q: q.q }));
  });

  app.get('/v1/admin/dashboard', async (c) => {
    const q = parse(CityQuery, c.req.query());
    const [dash, messages] = await Promise.all([
      call<DashboardDTO>('admin_dashboard', { p_actor: actor(c), p_city: q.city ?? null }),
      call<{ failed: number; stuck: number } | null>('admin_message_attention', { p_actor: actor(c) }),
    ]);
    if (messages && dash?.attention) Object.assign(dash.attention, { notifications: messages.failed, messages_stuck: messages.stuck });
    return json(c, dash);
  });

  app.get('/v1/admin/analytics', async (c) => {
    const q = parse(AnalyticsQuery, c.req.query());
    return json(c, await call('admin_analytics', { p_actor: actor(c), p_from: q.from, p_to: q.to, p_city: q.city ?? null }));
  });

  app.get('/v1/admin/system', async (c) => {
    const base = await call<Omit<SystemDTO, 'integrations' | 'razorpay_mode'>>('admin_system', { p_actor: actor(c) });
    const integrations = ctx.deps.integrations?.() ?? {
      razorpay: false, razorpay_webhook: false, jobs: false, storage: false,
      email: false, email_webhook: false, unsubscribe: false, whatsapp: false, whatsapp_webhook: false,
    };
    return json(c, { ...base, integrations, razorpay_mode: ctx.deps.razorpayMode?.() ?? null } satisfies SystemDTO);
  });

  /* ---------------------------------------------------------------- events */

  app.get('/v1/admin/events', async (c) => {
    const q = parse(EventsQuery, c.req.query());
    return json(c, await call('admin_list_events', {
      p_actor: actor(c), p_q: q.q ?? null, p_status: q.status ?? null, p_city: q.city ?? null, p_format: q.format ?? null,
      p_from: q.from ?? null, p_to: q.to ?? null, p_order: q.order, p_limit: q.limit, p_cursor: q.cursor ?? null,
    }));
  });

  app.post('/v1/admin/events', async (c) => {
    const body = await readJson(c, EventCreateBody);
    return json(c, await call('admin_create_event', { p_actor: actor(c), p_data: body }), 201);
  });

  app.get('/v1/admin/events/:id', async (c) =>
    json(c, await call('admin_get_event', { p_actor: actor(c), p_id: id(c) })));

  app.patch('/v1/admin/events/:id', async (c) => {
    const body = await readJson(c, EventPatchBody);
    return json(c, await call('admin_update_event', {
      p_actor: actor(c), p_id: id(c), p_patch: body.patch, p_expected: body.expected_updated_at ?? null,
    }));
  });

  app.post('/v1/admin/events/:id/publish', async (c) =>
    json(c, await call('admin_publish_event', { p_actor: actor(c), p_id: id(c) })));

  app.post('/v1/admin/events/:id/unpublish', async (c) =>
    json(c, await call('admin_unpublish_event', { p_actor: actor(c), p_id: id(c) })));

  app.post('/v1/admin/events/:id/cancel', async (c) => {
    const body = await readJson(c, CancelEventBody);
    return json(c, await call('admin_cancel_event', { p_actor: actor(c), p_id: id(c), p_reason: body.reason, p_notify: body.notify }));
  });

  app.post('/v1/admin/events/:id/duplicate', async (c) => {
    const body = await readJson(c, DuplicateEventBody);
    return json(c, await call('admin_duplicate_event', { p_actor: actor(c), p_id: id(c), p_starts_at: body.starts_at }), 201);
  });

  app.delete('/v1/admin/events/:id', async (c) => {
    await call('admin_delete_event', { p_actor: actor(c), p_id: id(c) });
    return c.body(null, 204);
  });

  app.get('/v1/admin/events/:id/roster', async (c) => {
    const q = parse(CsvQuery, c.req.query());
    const eventId = id(c);
    if (q.format === 'csv') await assertPerm(c, 'data.export');
    const guests = await call<RosterGuestDTO[]>('admin_event_roster', { p_actor: actor(c), p_id: eventId });
    if (q.format === 'json') return json(c, guests);
    await audit(c, 'event.export_roster', 'event', eventId, `${guests.length} guests`);
    return csv(c, `roster-${eventId.slice(0, 8)}.csv`, toCsv(guests, [
      ['name', (g) => g.display_name], ['email', (g) => g.email], ['whatsapp', (g) => g.whatsapp],
      ['pod', (g) => g.pod_label], ['age', (g) => g.age_bracket], ['gender', (g) => g.gender],
      ['languages', (g) => g.languages.join(' ')], ['archetype', (g) => g.archetype?.name ?? null],
      ['source', (g) => g.source], ['comp', (g) => (g.comp ? 'yes' : '')], ['attendance', (g) => g.attendance],
      ['confirmed_at', (g) => g.confirmed_at], ['booking_id', (g) => g.booking_id],
    ]));
  });

  app.get('/v1/admin/events/:id/interest', async (c) =>
    json(c, await call('admin_event_interest', { p_actor: actor(c), p_id: id(c) })));

  // Seats opened up on a full event: tell everyone who tapped "notify me" (each person once).
  app.post('/v1/admin/events/:id/interest/notify', async (c) =>
    json(c, await call('admin_notify_interest', { p_actor: actor(c), p_event: id(c) })));

  app.post('/v1/admin/events/:id/notes', async (c) => {
    const body = await readJson(c, NoteBody);
    return json(c, await call('admin_add_note', { p_actor: actor(c), p_entity: 'event', p_id: id(c), p_body: body.body }), 201);
  });

  app.post('/v1/admin/events/:id/attendance', async (c) => {
    id(c);
    const body = await readJson(c, AttendanceBody);
    const marked = await call<number>('admin_set_attendance', { p_actor: actor(c), p_items: body.items });
    return json(c, { marked });
  });

  /* ---------------------------------------------------------------- pods */

  app.get('/v1/admin/events/:id/pods', async (c) =>
    json(c, await call('admin_get_pods', { p_actor: actor(c), p_event: id(c) })));

  app.put('/v1/admin/events/:id/pods', async (c) => {
    const body = await readJson(c, PodsBody);
    return json(c, await call('admin_save_pods', { p_actor: actor(c), p_event: id(c), p_version: body.version, p_pods: body.pods }));
  });

  app.post('/v1/admin/events/:id/pods/finalize', async (c) => {
    const body = await readJson(c, FinalizePodsBody);
    return json(c, await call('admin_finalize_pods', {
      p_actor: actor(c), p_event: id(c), p_version: body.version, p_force: body.force, p_notify: body.notify,
    }));
  });

  app.post('/v1/admin/events/:id/pods/unfinalize', async (c) =>
    json(c, await call('admin_unfinalize_pods', { p_actor: actor(c), p_event: id(c) })));

  /* ---------------------------------------------------------------- formats, venues, cities */

  app.get('/v1/admin/formats', async (c) => json(c, await call('admin_list_formats', { p_actor: actor(c) })));

  app.put('/v1/admin/formats/:key', async (c) => {
    const key = parse(FormatKey, c.req.param('key'));
    const { expected_updated_at, ...data } = await readJson(c, FormatPatchBody);
    return json(c, await call('admin_save_format', { p_actor: actor(c), p_key: key, p_data: data, p_expected: expected_updated_at ?? null }));
  });

  app.delete('/v1/admin/formats/:key', async (c) => {
    await call('admin_delete_format', { p_actor: actor(c), p_key: parse(FormatKey, c.req.param('key')) });
    return c.body(null, 204);
  });

  app.get('/v1/admin/venues', async (c) => {
    const q = c.req.query();
    return json(c, await call('admin_list_venues', {
      p_actor: actor(c),
      p_q: q.q?.trim().slice(0, 80) || null,
      p_city: q.city ? parse(CitySlug, q.city) : null,
      p_status: q.status === 'active' || q.status === 'archived' ? q.status : null,
    }));
  });

  app.post('/v1/admin/venues', async (c) => {
    const body = await readJson(c, VenueCreateBody);
    return json(c, await call('admin_save_venue', { p_actor: actor(c), p_id: null, p_data: body, p_expected: null }), 201);
  });

  app.get('/v1/admin/venues/:id', async (c) => json(c, await call('admin_get_venue', { p_actor: actor(c), p_id: id(c) })));

  app.patch('/v1/admin/venues/:id', async (c) => {
    const body = await readJson(c, VenuePatchBody);
    return json(c, await call('admin_save_venue', {
      p_actor: actor(c), p_id: id(c), p_data: body.patch, p_expected: body.expected_updated_at ?? null,
    }));
  });

  app.delete('/v1/admin/venues/:id', async (c) => {
    await call('admin_delete_venue', { p_actor: actor(c), p_id: id(c) });
    return c.body(null, 204);
  });

  app.get('/v1/admin/cities', async (c) => json(c, await call('admin_list_cities', { p_actor: actor(c) })));

  app.put('/v1/admin/cities/:slug', async (c) => {
    const slug = parse(CitySlug, c.req.param('slug'));
    const { expected_updated_at, ...data } = await readJson(c, CityBody);
    return json(c, await call('admin_save_city', { p_actor: actor(c), p_slug: slug, p_data: data, p_expected: expected_updated_at ?? null }));
  });

  app.delete('/v1/admin/cities/:slug', async (c) => {
    await call('admin_delete_city', { p_actor: actor(c), p_slug: parse(CitySlug, c.req.param('slug')) });
    return c.body(null, 204);
  });

  /* ---------------------------------------------------------------- content */

  app.get('/v1/admin/content', async (c) => json(c, await call('admin_list_content', { p_actor: actor(c) })));

  app.post('/v1/admin/banners', async (c) => {
    const body = await readJson(c, BannerCreateBody);
    return json(c, await call('admin_save_banner', { p_actor: actor(c), p_id: null, p_data: body, p_expected: null }), 201);
  });

  app.patch('/v1/admin/banners/:id', async (c) => {
    const body = await readJson(c, BannerPatchBody);
    return json(c, await call('admin_save_banner', {
      p_actor: actor(c), p_id: id(c), p_data: body.patch, p_expected: body.expected_updated_at ?? null,
    }));
  });

  app.delete('/v1/admin/banners/:id', async (c) => {
    await call('admin_delete_banner', { p_actor: actor(c), p_id: id(c) });
    return c.body(null, 204);
  });

  app.post('/v1/admin/faqs', async (c) => {
    const body = await readJson(c, FaqCreateBody);
    return json(c, await call('admin_save_faq', { p_actor: actor(c), p_id: null, p_data: body, p_expected: null }), 201);
  });

  // registered before /faqs/:id so "reorder" isn't read as an id
  app.post('/v1/admin/faqs/reorder', async (c) => {
    const body = await readJson(c, ReorderBody);
    await call('admin_reorder_faqs', { p_actor: actor(c), p_ids: body.ids });
    return json(c, { ok: true });
  });

  app.patch('/v1/admin/faqs/:id', async (c) => {
    const body = await readJson(c, FaqPatchBody);
    return json(c, await call('admin_save_faq', {
      p_actor: actor(c), p_id: id(c), p_data: body.patch, p_expected: body.expected_updated_at ?? null,
    }));
  });

  app.delete('/v1/admin/faqs/:id', async (c) => {
    await call('admin_delete_faq', { p_actor: actor(c), p_id: id(c) });
    return c.body(null, 204);
  });

  app.post('/v1/admin/uploads', async (c) => {
    const body = await readJson(c, UploadBody);
    await assertPerm(c, UPLOAD_PERM[body.folder]);
    const storage = ctx.deps.storage?.() ?? null;
    if (!storage) throw new ApiError(503, 'internal', 'storage_not_configured');
    const path = `${body.folder}/${new Date().toISOString().slice(0, 10)}-${ctx.newId().slice(0, 12)}.${EXT[body.content_type]}`;
    let signed: { uploadUrl: string; publicUrl: string };
    try {
      signed = await storage.signUpload(path);
    } catch (e) {
      throw upstream(c, 'sign_upload', e);
    }
    await audit(c, 'media.upload', 'media', path, `${body.content_type}, ${body.bytes} bytes`);
    return json(c, { upload_url: signed.uploadUrl, public_url: signed.publicUrl, path } satisfies UploadDTO, 201);
  });

  /* ---------------------------------------------------------------- settings */

  app.get('/v1/admin/settings', async (c) => json(c, await call('admin_get_settings', { p_actor: actor(c) })));

  app.patch('/v1/admin/settings', async (c) => {
    const body = await readJson(c, SettingsBody);
    const problems = Object.entries(body)
      .map(([key, value]) => ({ path: key, message: checkSetting(key, value) }))
      .filter((p) => p.message !== null);
    if (problems.length) throw new ApiError(422, 'validation_failed', 'invalid_settings', problems);
    return json(c, await call('admin_update_settings', { p_actor: actor(c), p_values: body }));
  });

  /* ---------------------------------------------------------------- people */

  app.get('/v1/admin/users', async (c) => {
    const q = parse(UsersQuery, c.req.query());
    return json(c, await call('admin_list_users', {
      p_actor: actor(c), p_q: q.q ?? null, p_city: q.city ?? null, p_quiz: q.quiz ?? null, p_account: q.account,
      p_status: q.status ?? null, p_has_bookings: q.has_bookings ?? null, p_limit: q.limit, p_cursor: q.cursor ?? null,
    }));
  });

  app.get('/v1/admin/users/:id', async (c) => json(c, await call('admin_get_user', { p_actor: actor(c), p_id: id(c) })));

  app.patch('/v1/admin/users/:id/profile', async (c) => {
    const body = await readJson(c, AdminProfilePatch);
    return json(c, await call('admin_update_profile', { p_actor: actor(c), p_user: id(c), p_patch: body }));
  });

  // Database first (it checks the permission, the reason and that they aren't staff), then Auth.
  app.post('/v1/admin/users/:id/suspend', async (c) => {
    const userId = id(c);
    const body = await readJson(c, SuspendBody);
    const person = await call('admin_set_suspended', { p_actor: actor(c), p_user: userId, p_suspended: true, p_reason: body.reason });
    try {
      await authAdmin().setBanned(userId, true);
    } catch (e) {
      throw upstream(c, 'auth_ban', e);
    }
    return json(c, person);
  });

  app.post('/v1/admin/users/:id/unsuspend', async (c) => {
    const userId = id(c);
    const person = await call('admin_set_suspended', { p_actor: actor(c), p_user: userId, p_suspended: false, p_reason: null });
    try {
      await authAdmin().setBanned(userId, false);
    } catch (e) {
      throw upstream(c, 'auth_unban', e);
    }
    return json(c, person);
  });

  app.post('/v1/admin/users/:id/unlock-quiz', async (c) =>
    json(c, await call('admin_unlock_quiz', { p_actor: actor(c), p_user: id(c) })));

  app.post('/v1/admin/users/:id/notes', async (c) => {
    const body = await readJson(c, NoteBody);
    return json(c, await call('admin_add_note', { p_actor: actor(c), p_entity: 'user', p_id: id(c), p_body: body.body }), 201);
  });

  // DPDP access request: everything held about one person, as a JSON download.
  app.get('/v1/admin/users/:id/export', async (c) => {
    const userId = id(c);
    const data = await call('admin_export_user', { p_actor: actor(c), p_user: userId });
    noStore(c);
    c.header('content-disposition', `attachment; filename="whoshowz-person-${userId.slice(0, 8)}.json"`);
    return c.json(data as object);
  });

  // Erasure: live seats go back to the pool (no refund), then the account goes (rows cascade;
  // bookings and payments stay, anonymised, for the accounts).
  app.delete('/v1/admin/users/:id', async (c) => {
    const userId = id(c);
    await call('admin_prepare_delete_user', { p_actor: actor(c), p_user: userId });
    try {
      await ctx.deleteUser(userId);
    } catch (e) {
      throw upstream(c, 'delete_user', e);
    }
    return c.body(null, 204);
  });

  /* ---------------------------------------------------------------- bookings */

  app.get('/v1/admin/bookings', async (c) => {
    const q = parse(BookingsQuery, c.req.query());
    return json(c, await call('admin_list_bookings', {
      p_actor: actor(c), p_event: q.event ?? null, p_status: q.status ?? null, p_source: q.source ?? null,
      p_attendance: q.attendance ?? null, p_q: q.q ?? null, p_from: q.from ?? null, p_to: q.to ?? null,
      p_limit: q.limit, p_cursor: q.cursor ?? null,
    }));
  });

  // A comp seat (free, confirmed, from hq).
  app.post('/v1/admin/bookings', async (c) => {
    const body = await readJson(c, CompBookingBody);
    return json(c, await call('admin_comp_booking', {
      p_actor: actor(c), p_event: body.event_id, p_user: body.user_id, p_reason: body.reason, p_override: body.override,
    }), 201);
  });

  app.get('/v1/admin/bookings/:id', async (c) => json(c, await call('admin_get_booking', { p_actor: actor(c), p_id: id(c) })));

  app.post('/v1/admin/bookings/:id/cancel', async (c) => {
    const body = await readJson(c, CancelBookingBody);
    return json(c, await call('admin_cancel_booking', {
      p_actor: actor(c), p_id: id(c), p_refund: body.refund, p_reason: body.reason, p_note: body.note ?? null, p_notify: body.notify,
    }));
  });

  app.post('/v1/admin/bookings/:id/transfer', async (c) => {
    const body = await readJson(c, TransferBookingBody);
    return json(c, await call('admin_transfer_booking', {
      p_actor: actor(c), p_id: id(c), p_to_event: body.to_event_id, p_override: body.override,
    }));
  });

  app.post('/v1/admin/bookings/:id/notes', async (c) => {
    const body = await readJson(c, NoteBody);
    return json(c, await call('admin_add_note', { p_actor: actor(c), p_entity: 'booking', p_id: id(c), p_body: body.body }), 201);
  });

  /* ---------------------------------------------------------------- payments */

  app.get('/v1/admin/payments', async (c) => {
    const q = parse(PaymentsQuery, c.req.query());
    if (q.format === 'csv') await assertPerm(c, 'data.export');
    const page = await call<Page<AdminPaymentDTO>>('admin_list_payments', {
      p_actor: actor(c), p_status: q.status ?? null, p_reason: q.reason ?? null, p_q: q.q ?? null, p_from: q.from ?? null,
      p_to: q.to ?? null, p_attention: q.attention, p_limit: q.format === 'csv' ? 200 : q.limit, p_cursor: q.cursor ?? null,
    });
    if (q.format === 'json') return json(c, page);
    await audit(c, 'payment.export', 'payment', null, `${page.items.length} rows`);
    return csv(c, 'payments.csv', toCsv(page.items, [
      ['created_at', (p) => p.created_at], ['payment_id', (p) => p.rzp_payment_id], ['order_id', (p) => p.rzp_order_id],
      ['amount_inr', (p) => (p.amount_paise / 100).toFixed(2)], ['status', (p) => p.status],
      ['refund_reason', (p) => p.refund_reason], ['refund_id', (p) => p.refund_id], ['refunded_at', (p) => p.refunded_at],
      ['event', (p) => p.event?.title ?? null], ['event_date', (p) => p.event?.starts_at ?? null],
      ['person', (p) => p.person?.display_name ?? null], ['email', (p) => p.person?.email ?? null],
      ['booking_id', (p) => p.booking_id], ['note', (p) => p.refund_note],
    ]));
  });

  app.get('/v1/admin/payments/summary', async (c) => {
    const q = c.req.query();
    return json(c, await call('admin_payment_summary', {
      p_actor: actor(c),
      p_from: q.from ? parse(AnalyticsQuery.shape.from, q.from) : null,
      p_to: q.to ? parse(AnalyticsQuery.shape.to, q.to) : null,
    }));
  });

  app.post('/v1/admin/payments/:id/refund', async (c) => {
    const body = await readJson(c, RefundBody);
    return json(c, await call('admin_refund_payment', { p_actor: actor(c), p_id: id(c), p_keep_seat: body.keep_seat, p_note: body.note }));
  });

  app.post('/v1/admin/payments/:id/retry-refund', async (c) =>
    json(c, await call('admin_retry_refund', { p_actor: actor(c), p_id: id(c) })));

  app.post('/v1/admin/payments/:id/mark-refunded', async (c) => {
    const body = await readJson(c, MarkRefundedBody);
    return json(c, await call('admin_mark_refunded', {
      p_actor: actor(c), p_id: id(c), p_refund_id: body.refund_id ?? null, p_note: body.note,
    }));
  });

  app.post('/v1/admin/payments/:id/attach', async (c) => {
    const body = await readJson(c, AttachPaymentBody);
    return json(c, await call('admin_attach_payment', { p_actor: actor(c), p_id: id(c), p_booking: body.booking_id }));
  });

  /* ---------------------------------------------------------------- messages */

  const templateKey = (c: Context<Env>) => {
    const key = c.req.param('key') ?? '';
    if (!TEMPLATE_KEY_RE.test(key)) throw new ApiError(404, 'not_found', 'template_not_found');
    return key;
  };

  app.get('/v1/admin/notifications', async (c) => {
    const q = parse(NotificationsQuery, c.req.query());
    return json(c, await call('admin_list_notifications', {
      p_actor: actor(c), p_status: q.status ?? null, p_channel: q.channel ?? null, p_template: q.template ?? null,
      p_event: q.event ?? null, p_user: q.user ?? null, p_campaign: q.campaign ?? null, p_q: q.q ?? null,
      p_limit: q.limit, p_cursor: q.cursor ?? null,
    }));
  });

  app.post('/v1/admin/notifications/:id/retry', async (c) =>
    json(c, await call('admin_retry_notification', { p_actor: actor(c), p_id: id(c) })));

  app.get('/v1/admin/messages/stats', async (c) => {
    const stats = await call<Omit<MessageStatsDTO, 'channels'>>('admin_message_stats', { p_actor: actor(c) });
    const m = ctx.messaging();
    return json(c, { ...stats, channels: { email: m.email !== null, whatsapp: m.whatsapp !== null } } satisfies MessageStatsDTO);
  });

  app.get('/v1/admin/templates', async (c) => json(c, await call('admin_list_templates', { p_actor: actor(c) })));

  app.patch('/v1/admin/templates/:key', async (c) => {
    const key = templateKey(c);
    const body = await readJson(c, TemplatePatchBody);
    return json(c, await call('admin_update_template', {
      p_actor: actor(c), p_key: key, p_patch: body.patch, p_expected_updated_at: body.expected_updated_at ?? null,
    }));
  });

  /** Sends one email to the signed-in staff member (never through the outbox), marked [test]. */
  async function testEmail(c: Context<Env>, entity: ['template' | 'campaign', string], input: { subject: string; body: string; vars: Vars; consent: 'transactional' | 'waitlist' | 'marketing' }) {
    const sender = ctx.messaging().email;
    if (!sender) throw new ApiError(503, 'unavailable', 'email_not_configured');
    const to = c.get('user').email;
    if (!to) throw new ApiError(422, 'validation_failed', 'no_email_on_account');
    const { vars, prefsUrl, unsubscribeUrl } = await standardVars(ctx.links(), actor(c), input.vars);
    const rendered = renderEmail({
      subject: `[test] ${input.subject}`, body: input.body, vars,
      footer: { reason: footerReason(input.consent), prefsUrl, unsubscribeUrl: input.consent === 'transactional' ? null : unsubscribeUrl },
    });
    try {
      await sender.send({ to, ...rendered, tags: [{ name: 'template', value: 'test' }] });
    } catch (e) {
      throw upstream(c, 'test_send', e);
    }
    await audit(c, 'message.test', entity[0], entity[1], `test email to ${to}`);
    return json(c, { sent: true, to });
  }

  app.post('/v1/admin/templates/:key/test', async (c) => {
    const key = templateKey(c);
    const body = await readJson(c, TemplateTestBody);
    await assertPerm(c, 'templates.write');
    const t = (await call<TemplateDTO[]>('admin_list_templates', { p_actor: actor(c) })).find((x) => x.key === key);
    if (!t) throw new ApiError(404, 'not_found', 'template_not_found');
    return testEmail(c, ['template', key], {
      subject: body.email_subject ?? t.email_subject,
      body: body.email_body ?? t.email_body,
      vars: t.sample,
      consent: t.kind === 'announcement' ? 'marketing' : 'transactional',
    });
  });

  app.get('/v1/admin/campaigns', async (c) => json(c, await call('admin_list_campaigns', { p_actor: actor(c) })));

  app.post('/v1/admin/campaigns', async (c) => {
    const body = await readJson(c, CampaignCreateBody);
    return json(c, await call('admin_save_campaign', { p_actor: actor(c), p_id: null, p_body: body, p_expected_updated_at: null }), 201);
  });

  app.get('/v1/admin/campaigns/:id', async (c) => json(c, await call('admin_get_campaign', { p_actor: actor(c), p_id: id(c) })));

  app.put('/v1/admin/campaigns/:id', async (c) => {
    const { expected_updated_at, ...body } = await readJson(c, CampaignUpdateBody);
    return json(c, await call('admin_save_campaign', {
      p_actor: actor(c), p_id: id(c), p_body: body, p_expected_updated_at: expected_updated_at ?? null,
    }));
  });

  app.post('/v1/admin/campaigns/audience', async (c) => {
    const body = await readJson(c, CampaignAudienceBody);
    return json(c, await call('admin_campaign_audience', { p_actor: actor(c), p_audience: body.audience }));
  });

  app.post('/v1/admin/campaigns/:id/send', async (c) => {
    const body = await readJson(c, CampaignSendBody);
    return json(c, await call('admin_send_campaign', { p_actor: actor(c), p_id: id(c), p_at: body.at ?? null }));
  });

  // Scheduled → back to draft; sent → stop what hasn't gone out; draft → deleted (returns null).
  app.post('/v1/admin/campaigns/:id/cancel', async (c) =>
    json(c, await call('admin_cancel_campaign', { p_actor: actor(c), p_id: id(c) })));

  app.post('/v1/admin/campaigns/:id/test', async (c) => {
    const campaignId = id(c);
    await assertPerm(c, 'notifications.send');
    const camp = await call<CampaignDTO>('admin_get_campaign', { p_actor: actor(c), p_id: campaignId });
    if (!camp.channels.includes('email')) throw new ApiError(422, 'validation_failed', 'no_email_in_campaign');
    return testEmail(c, ['campaign', campaignId], {
      subject: camp.subject, body: camp.body, vars: { name: 'there', message: camp.wa_text },
      consent: camp.audience.type === 'segment' ? 'marketing' : camp.audience.type === 'waitlist' ? 'waitlist' : 'transactional',
    });
  });

  /* ---------------------------------------------------------------- staff */

  app.get('/v1/admin/staff', async (c) => json(c, await call('admin_list_staff', { p_actor: actor(c) })));

  // Invite: an existing account becomes staff; otherwise a confirmed account is created for the
  // email (they sign in at /admin/ with an email code, then set up their authenticator).
  app.post('/v1/admin/staff', async (c) => {
    const body = await readJson(c, StaffInviteBody);
    await assertPerm(c, 'staff.manage');
    let userId = await call<string | null>('admin_find_user_by_email', { p_actor: actor(c), p_email: body.email });
    if (!userId) {
      try {
        userId = (await authAdmin().createUser(body.email.trim().toLowerCase())).id;
      } catch (e) {
        throw upstream(c, 'create_user', e);
      }
      await audit(c, 'staff.invite', 'staff', userId, `${body.email.trim().toLowerCase()} (new account)`);
    }
    return json(c, await call('admin_save_staff', { p_actor: actor(c), p_user: userId, p_role: body.role, p_status: 'active' }), 201);
  });

  app.patch('/v1/admin/staff/:id', async (c) => {
    const body = await readJson(c, StaffPatchBody);
    return json(c, await call('admin_save_staff', { p_actor: actor(c), p_user: id(c), p_role: body.role, p_status: body.status }));
  });

  app.delete('/v1/admin/staff/:id', async (c) => {
    await call('admin_remove_staff', { p_actor: actor(c), p_user: id(c) });
    return c.body(null, 204);
  });

  // Lost phone: their authenticator is removed; they enrol a new one at the next sign-in.
  app.post('/v1/admin/staff/:id/reset-mfa', async (c) => {
    const target = id(c);
    const myRole = await assertPerm(c, 'staff.manage');
    if (target === actor(c)) throw new ApiError(403, 'forbidden', 'cannot_change_self');
    const staff = await call<StaffDTO[]>('admin_list_staff', { p_actor: actor(c) });
    const member = staff.find((s) => s.user_id === target);
    if (!member) throw new ApiError(404, 'not_found', 'staff_not_found');
    if (member.role === 'owner' && myRole !== 'owner') throw new ApiError(403, 'forbidden', 'owners_only');
    let removed: number;
    try {
      removed = await authAdmin().resetMfa(target);
    } catch (e) {
      throw upstream(c, 'reset_mfa', e);
    }
    await audit(c, 'staff.reset_mfa', 'staff', target, `${member.email}: ${removed} factor(s) removed`);
    return json(c, { removed });
  });

  /* ---------------------------------------------------------------- audit + legacy export */

  app.get('/v1/admin/audit', async (c) => {
    const q = parse(AuditQuery, c.req.query());
    return json(c, await call('admin_list_audit', {
      p_actor: actor(c), p_by: q.by ?? null, p_entity_type: q.entity_type ?? null, p_entity_id: q.entity_id ?? null,
      p_action: q.action ?? null, p_from: q.from ?? null, p_to: q.to ?? null, p_limit: q.limit, p_cursor: q.cursor ?? null,
    }));
  });

  // The quiz responses export (pre-hq; still handy for a quick look).
  app.get('/v1/admin/responses', async (c) => {
    const q = parse(AdminListQuery, c.req.query());
    const page = await call<AdminListDTO>('admin_list_responses', {
      p_actor: actor(c),
      p_slug: ctx.defaultSlug,
      p_limit: q.limit,
      p_cursor: q.cursor ?? null,
      p_city: q.city ?? null,
      p_status: q.status ?? null,
    });
    return json(c, page);
  });
}

/* ------------------------------------------------------------------ CSV */

/**
 * RFC 4180 CSV with a BOM (Excel opens it as UTF-8). Cells that a spreadsheet would run as a
 * formula (= + - @, tab, CR) are prefixed with ' so an exported name can't execute.
 */
export function toCsv<T>(rows: T[], columns: Array<[string, (row: T) => unknown]>): string {
  const cell = (v: unknown): string => {
    if (v === null || v === undefined) return '';
    let s = typeof v === 'string' ? v : typeof v === 'number' || typeof v === 'boolean' ? String(v) : JSON.stringify(v);
    if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
    return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const lines = [columns.map(([h]) => cell(h)).join(',')];
  for (const r of rows) lines.push(columns.map(([, get]) => cell(get(r))).join(','));
  return `﻿${lines.join('\r\n')}\r\n`;
}
