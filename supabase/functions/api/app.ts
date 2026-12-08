/**
 * Froggy API — routes, validation and error handling. Dependencies (auth, database, admin auth
 * calls, Razorpay) are injected so the whole app runs in tests without a network (see app.test.ts).
 */
import { Hono, type Context, type MiddlewareHandler } from 'hono';
import type { z } from 'zod';
import {
  ContentQuery, EventsQuery, HoldBody, KeySchema, PrefsBody, PrefsQuery, ProfilePatchBody, ProgressBody, RZP_ORDER_RE,
  RZP_PAYMENT_RE, RZP_SIGNATURE_RE, SaveAnswerBody, SlugSchema, UuidSchema, VerifyBody,
  type BookingDTO, type CheckoutDTO, type ContentDTO, type EventListDTO, type MeDTO, type MyBookingDTO,
  type MyBookingsDTO, type PrefsDTO, type ProfileDTO, type QuestionnaireDTO, type ResponseDTO, type SaveAnswerResultDTO,
  type UserDTO, type VerifyResultDTO,
} from '../_shared/contract.ts';
import { corsHeaders, isAllowedOrigin } from '../_shared/cors.ts';
import { ApiError, DbError, envelope, fromDbError } from '../_shared/errors.ts';
import { registerAdmin, type AdminDeps } from './admin.ts';
import { readUnsubscribeToken, runNotifications, type Links } from './notify.ts';
import { GatewayError, safeEqual, verifyWebhookSignature, type Gateway, type RzpPayment } from './razorpay.ts';
import { RESEND_EVENTS, verifySvix, type EmailSender } from './resend.ts';
import { parseWhatsAppWebhook, verifyMetaSignature, type WhatsAppSender } from './whatsapp.ts';

export interface AuthedUser {
  id: string;
  isAnonymous: boolean;
  email: string | null;
  /** Authenticator assurance level from the JWT: 'aal2' once the TOTP step is done (hq needs it). */
  aal: 'aal1' | 'aal2' | null;
}

export type VerifyResult = { ok: true; user: AuthedUser } | { ok: false; status: number; reason: string };

export interface Deps {
  /** Verifies the `Authorization: Bearer <jwt>` header. */
  verifyUser(req: Request): Promise<VerifyResult>;
  /** Calls an `api.*` Postgres function as the service role. Throws DbError on failure. */
  rpc<T>(fn: string, args: Record<string, unknown>): Promise<T>;
  /** Deletes an auth user (cascades to all their data). */
  deleteUser(userId: string): Promise<void>;
  allowedOrigins: string[];
  defaultSlug: string;
  /** Shared with the pg_cron job that calls /v1/internal/jobs/run (null: the route is closed). */
  internalSecret?: () => string | null;
  /** hq: Auth admin calls, media uploads, integration status. */
  admin?: AdminDeps;
  /**
   * Razorpay and the payment secrets, read on first use: when they aren't set, only booking
   * answers 503 payments_unavailable — the quiz and the events list keep working.
   */
  payments?: () => PaymentsConfig;
  /** Email (Resend) and WhatsApp, read on first use: a channel without its secrets just doesn't send. */
  messaging?: () => MessagingConfig;
  /** For tests: deterministic ids + clock. */
  newRequestId?: () => string;
  now?: () => number;
  log?: (line: Record<string, unknown>) => void;
}

export interface PaymentsConfig {
  /** null until RAZORPAY_KEY_ID + RAZORPAY_KEY_SECRET are set. */
  gateway: Gateway | null;
  webhookSecret: string | null;
  /** Where the redirect callback sends people back to (defaults to the first allowed origin). */
  siteUrl: string | null;
}

export interface MessagingConfig {
  email: EmailSender | null;
  whatsapp: WhatsAppSender | null;
  resendWebhookSecret: string | null;
  whatsappAppSecret: string | null;
  whatsappVerifyToken: string | null;
  /** Signs the unsubscribe / email-preference links. */
  unsubscribeSecret: string | null;
  /** This function's public URL (…/functions/v1/api), for one-click unsubscribe. */
  apiUrl: string | null;
}

export type Env = { Variables: { requestId: string; user: AuthedUser } };

export const MAX_BODY_BYTES = 16 * 1024;
export const MAX_WEBHOOK_BYTES = 256 * 1024;
const QUESTIONNAIRE_TTL_MS = 60_000;
const EVENTS_TTL_MS = 15_000;
const CONTENT_TTL_MS = 60_000;
const RAZORPAY_EVENT_ID_RE = /^[A-Za-z0-9_-]{6,100}$/;
const NO_PAYMENTS: PaymentsConfig = { gateway: null, webhookSecret: null, siteUrl: null };
const NO_MESSAGING: MessagingConfig = {
  email: null, whatsapp: null, resendWebhookSecret: null, whatsappAppSecret: null, whatsappVerifyToken: null,
  unsubscribeSecret: null, apiUrl: null,
};

type Settled = { status: VerifyResultDTO['status']; booking: BookingDTO | null };
type RefundClaim = { id: string; paymentId: string; amountPaise: number; reason: string; attempt?: number };

/** Razorpay's idempotency key: the ledger id, plus the attempt after hq retried a failed refund. */
export const refundKey = (r: RefundClaim): string => (r.attempt ? `${r.id}-r${r.attempt}` : r.id);

export function createApp(deps: Deps) {
  const newId = deps.newRequestId ?? (() => crypto.randomUUID());
  const now = deps.now ?? (() => Date.now());
  const log = deps.log ?? ((line) => console.log(JSON.stringify(line)));
  const questionnaireCache = new Map<string, { at: number; body: QuestionnaireDTO; etag: string }>();
  const eventsCache = new Map<string, { at: number; body: EventListDTO; etag: string }>();
  const contentCache = new Map<string, { at: number; body: ContentDTO; etag: string }>();
  const payments = (): PaymentsConfig => deps.payments?.() ?? NO_PAYMENTS;
  const messaging = (): MessagingConfig => deps.messaging?.() ?? NO_MESSAGING;
  /** The public site (for links in messages): SITE_URL, else the first https allowed origin. */
  const siteUrl = (): string | null =>
    (payments().siteUrl ?? deps.allowedOrigins.find((o) => o.startsWith('https://')) ?? null)?.replace(/\/+$/, '') ?? null;
  const links = (): Links => ({ site: siteUrl(), api: messaging().apiUrl, unsubscribeSecret: messaging().unsubscribeSecret });

  const app = new Hono<Env>().basePath('/api');

  /* ---------------------------------------------------------------- middleware */

  // request id, CORS, access log (no personal data)
  app.use('*', async (c, next) => {
    const started = now();
    const incoming = c.req.header('x-request-id');
    const requestId = incoming && /^[A-Za-z0-9-]{8,64}$/.test(incoming) ? incoming : newId();
    c.set('requestId', requestId);
    const origin = c.req.header('origin') ?? null;

    if (c.req.method === 'OPTIONS') {
      const allowed = isAllowedOrigin(origin, deps.allowedOrigins);
      return new Response(null, {
        status: allowed ? 204 : 403,
        headers: { ...corsHeaders(origin, deps.allowedOrigins), 'x-request-id': requestId },
      });
    }

    await next();

    for (const [k, v] of Object.entries(corsHeaders(origin, deps.allowedOrigins))) c.res.headers.set(k, v);
    c.res.headers.set('x-request-id', requestId);
    c.res.headers.set('x-content-type-options', 'nosniff');
    log({
      level: c.res.status >= 500 ? 'error' : 'info',
      msg: 'request',
      requestId,
      method: c.req.method,
      route: c.req.routePath,
      status: c.res.status,
      ms: now() - started,
    });
  });

  const requireUser: MiddlewareHandler<Env> = async (c, next) => {
    const result = await deps.verifyUser(c.req.raw);
    if (!result.ok) throw new ApiError(401, 'unauthorized', result.reason || 'invalid_or_missing_token');
    c.set('user', result.user);
    await next();
  };

  /* ---------------------------------------------------------------- helpers */

  async function call<T>(fn: string, args: Record<string, unknown>): Promise<T> {
    try {
      return await deps.rpc<T>(fn, args);
    } catch (e) {
      if (e instanceof DbError) throw fromDbError(e);
      throw e;
    }
  }

  async function readJson<S extends z.ZodType>(c: Context<Env>, schema: S, maxBytes = MAX_BODY_BYTES): Promise<z.output<S>> {
    const declared = Number(c.req.header('content-length') ?? 0);
    if (declared > maxBytes) throw new ApiError(413, 'payload_too_large', 'body_too_large');
    const text = await c.req.text();
    if (new TextEncoder().encode(text).byteLength > maxBytes) {
      throw new ApiError(413, 'payload_too_large', 'body_too_large');
    }
    let raw: unknown;
    try {
      raw = text ? JSON.parse(text) : {};
    } catch {
      throw new ApiError(400, 'bad_request', 'invalid_json');
    }
    return parse(schema, raw);
  }

  function parse<S extends z.ZodType>(schema: S, raw: unknown): z.output<S> {
    const r = schema.safeParse(raw);
    if (!r.success) {
      throw new ApiError(422, 'validation_failed', 'invalid_request', r.error.issues.map((i) => ({
        path: i.path.join('.'),
        message: i.message,
      })));
    }
    return r.data;
  }

  const userDTO = (u: AuthedUser): UserDTO => ({ id: u.id, isAnonymous: u.isAnonymous, email: u.email });
  const noStore = (c: Context<Env>) => c.header('cache-control', 'no-store');

  function requireGateway(): Gateway {
    const gateway = payments().gateway;
    if (!gateway) throw new ApiError(503, 'payments_unavailable', 'payments_not_configured');
    return gateway;
  }

  /** A Razorpay failure the caller can retry (no details leak to the client). */
  function gatewayFailure(e: unknown, requestId: string, op: string): ApiError {
    if (e instanceof ApiError) return e;
    log({
      level: 'error', msg: 'razorpay', op, requestId,
      status: e instanceof GatewayError ? e.status : null,
      code: e instanceof GatewayError ? e.code : (e instanceof Error ? e.name : 'unknown'),
    });
    return new ApiError(502, 'gateway_error', 'payment_provider_unavailable');
  }

  /**
   * After Checkout: is this payment real, captured, and for this booking's order? Then it's
   * recorded (the same path the webhook takes, so whichever arrives first wins and the other is a
   * no-op). `userId` null = the redirect callback, where the signed order id is the proof.
   */
  async function settle(
    gateway: Gateway,
    requestId: string,
    p: { userId: string | null; bookingId: string; orderId: string; paymentId: string; signature: string },
  ): Promise<Settled> {
    if (!(await gateway.verifyPaymentSignature(p.orderId, p.paymentId, p.signature))) {
      throw new ApiError(400, 'bad_signature', 'invalid_payment_signature');
    }
    let payment: RzpPayment;
    try {
      payment = await gateway.fetchPayment(p.paymentId);
    } catch (e) {
      throw gatewayFailure(e, requestId, 'fetch_payment');
    }
    if (payment.order_id !== p.orderId) throw new ApiError(400, 'bad_signature', 'payment_order_mismatch');

    if (payment.status === 'captured') {
      const booking = await call<BookingDTO>('confirm_verified_payment', {
        p_user: p.userId,
        p_booking: p.bookingId,
        p_payment: payment.id,
        p_order: p.orderId,
        p_amount: payment.amount,
        p_currency: payment.currency,
      });
      return { status: booking.status === 'confirmed' ? 'confirmed' : 'refund', booking };
    }
    // authorized/created: money is on its way, the webhook (or reconciliation) will confirm it
    return { status: payment.status === 'failed' ? 'failed' : 'pending', booking: null };
  }

  function siteBase(): string {
    const site = payments().siteUrl ?? deps.allowedOrigins.find((o) => o.startsWith('https://')) ?? null;
    if (!site) throw new ApiError(503, 'payments_unavailable', 'site_url_missing');
    return site.replace(/\/+$/, '');
  }

  async function runRefunds(gateway: Gateway, requestId: string) {
    const claimed = await call<RefundClaim[]>('claim_refunds', { p_limit: 10, p_lease_seconds: 600 });
    const out = { processed: 0, pending: 0, failed: 0, retry: 0 };
    for (const r of claimed) {
      try {
        const refund = await gateway.refund({
          paymentId: r.paymentId,
          amountPaise: r.amountPaise,
          idempotencyKey: refundKey(r),
          notes: { reason: r.reason, ledger: r.id },
        });
        const status = refund.status === 'processed' ? 'processed' : refund.status === 'failed' ? 'failed' : 'pending';
        await call('mark_refund', { p_payment: r.id, p_refund_id: refund.id, p_status: status, p_error: null });
        out[status]++;
      } catch (e) {
        // 400/404/422: Razorpay won't ever do this one → refund_failed (a human looks at it)
        if (e instanceof GatewayError && [400, 404, 422].includes(e.status)) {
          await call('mark_refund', { p_payment: r.id, p_refund_id: null, p_status: 'failed', p_error: `${e.code}: ${e.message}` });
          out.failed++;
        } else {
          // 409 (already in progress), 429, 5xx, network, our own bad keys: the lease runs out and it's asked again
          if (!(e instanceof GatewayError && e.status === 409)) gatewayFailure(e, requestId, 'refund');
          out.retry++;
        }
      }
    }
    return out;
  }

  async function runReconcile(gateway: Gateway, requestId: string) {
    const candidates = await call<Array<{ bookingId: string; orderId: string }>>('reconcile_candidates', { p_limit: 20 });
    let found = 0;
    for (const cand of candidates) {
      let list: RzpPayment[];
      try {
        list = await gateway.orderPayments(cand.orderId);
      } catch (e) {
        gatewayFailure(e, requestId, 'order_payments');
        continue;
      }
      for (const pay of list) {
        if (pay.status !== 'captured' || !RZP_PAYMENT_RE.test(pay.id)) continue;
        await call('record_gateway_payment', {
          p_payment: pay.id,
          p_order: cand.orderId,
          p_amount: pay.amount,
          p_currency: pay.currency,
          p_booking: cand.bookingId,
        });
        found++;
      }
    }
    return { checked: candidates.length, found };
  }

  /* ---------------------------------------------------------------- routes */

  app.get('/v1/health', (c) => c.json({ ok: true }));

  // Public: the active questionnaire (no weights). Cached in the isolate, the CDN and the browser.
  app.get('/v1/questionnaire/:slug?', async (c) => {
    const slug = parse(SlugSchema, c.req.param('slug') ?? deps.defaultSlug);
    let hit = questionnaireCache.get(slug);
    if (!hit || now() - hit.at > QUESTIONNAIRE_TTL_MS) {
      const body = await call<QuestionnaireDTO>('get_active_questionnaire', { p_slug: slug });
      hit = { at: now(), body, etag: `W/"${slug}@${body.version}-${hash(JSON.stringify(body))}"` };
      questionnaireCache.set(slug, hit);
    }
    c.header('etag', hit.etag);
    c.header('cache-control', 'public, max-age=300, s-maxage=300, stale-while-revalidate=3600');
    if (c.req.header('if-none-match') === hit.etag) return c.body(null, 304);
    return c.json(hit.body);
  });

  // Public: upcoming events with live seat numbers (no venues for matched tables). Short-lived
  // caches: seat counts move, and booking re-checks capacity in the database anyway.
  app.get('/v1/events', async (c) => {
    const q = parse(EventsQuery, c.req.query());
    const key = q.city ?? '*';
    let hit = eventsCache.get(key);
    if (!hit || now() - hit.at > EVENTS_TTL_MS) {
      const body = await call<EventListDTO>('list_events', { p_city: q.city ?? null });
      hit = { at: now(), body, etag: `W/"ev-${key}-${hash(JSON.stringify([body.events, body.formats ?? []]))}"` };
      eventsCache.set(key, hit);
    }
    c.header('etag', hit.etag);
    c.header('cache-control', 'public, max-age=30, s-maxage=30, stale-while-revalidate=120');
    if (c.req.header('if-none-match') === hit.etag) return c.body(null, 304);
    return c.json(hit.body);
  });

  // Public: site banners, FAQs and event formats (all edited in hq). A minute behind at most.
  app.get('/v1/content', async (c) => {
    const q = parse(ContentQuery, c.req.query());
    const key = `${q.page}:${q.city ?? '*'}`;
    let hit = contentCache.get(key);
    if (!hit || now() - hit.at > CONTENT_TTL_MS) {
      const body = await call<ContentDTO>('get_content', { p_page: q.page, p_city: q.city ?? null });
      const { generatedAt: _ignored, ...stable } = body;
      hit = { at: now(), body, etag: `W/"ct-${key}-${hash(JSON.stringify(stable))}"` };
      contentCache.set(key, hit);
    }
    c.header('etag', hit.etag);
    c.header('cache-control', 'public, max-age=60, s-maxage=60, stale-while-revalidate=300');
    if (c.req.header('if-none-match') === hit.etag) return c.body(null, 304);
    return c.json(hit.body);
  });

  // Guards go before the routes they protect (Hono runs middleware in registration order).
  // `/v1/events` itself stays public: only the notify route below it is guarded.
  app.use('/v1/me', requireUser);
  app.use('/v1/me/*', requireUser);
  app.use('/v1/responses', requireUser);
  app.use('/v1/responses/*', requireUser);
  app.use('/v1/bookings', requireUser);
  app.use('/v1/bookings/*', requireUser);
  app.use('/v1/events/:id/notify', requireUser);
  app.use('/v1/admin/*', requireUser);
  registerAdmin(app, {
    call, readJson, parse, noStore, log, newId, messaging, links,
    deleteUser: (userId) => deps.deleteUser(userId),
    defaultSlug: deps.defaultSlug,
    deps: deps.admin ?? {},
  });

  // Resume / read back: profile + response + answers + progress + result
  app.get('/v1/me', async (c) => {
    const user = c.get('user');
    const state = await call<{ profile: ProfileDTO | null; response: ResponseDTO | null }>(
      'get_state', { p_user: user.id, p_slug: deps.defaultSlug },
    );
    noStore(c);
    return c.json<MeDTO>({ user: userDTO(user), ...state });
  });

  app.post('/v1/responses', async (c) => {
    const user = c.get('user');
    const state = await call<{ profile: ProfileDTO | null; response: ResponseDTO | null }>(
      'start_response', { p_user: user.id, p_slug: deps.defaultSlug },
    );
    noStore(c);
    return c.json<MeDTO>({ user: userDTO(user), ...state }, 201);
  });

  app.put('/v1/responses/:id/answers/:questionKey', async (c) => {
    const user = c.get('user');
    const id = parse(UuidSchema, c.req.param('id'));
    const questionKey = parse(KeySchema, c.req.param('questionKey'));
    const body = await readJson(c, SaveAnswerBody);
    const result = await call<SaveAnswerResultDTO>('save_answer', {
      p_user: user.id,
      p_response_id: id,
      p_question_key: questionKey,
      p_option_keys: body.options ?? null,
      p_scale_value: body.scale ?? null,
      p_next_key: body.next ?? null,
      // v2 answer kinds; sent only when used, so plain answers make the same call as before
      ...(body.custom !== undefined ? { p_custom: body.custom } : {}),
      ...(body.text !== undefined ? { p_text: body.text } : {}),
      ...(body.skip ? { p_skip: true } : {}),
    });
    noStore(c);
    return c.json(result);
  });

  app.patch('/v1/responses/:id/progress', async (c) => {
    const user = c.get('user');
    const id = parse(UuidSchema, c.req.param('id'));
    const body = await readJson(c, ProgressBody);
    const result = await call('set_progress', { p_user: user.id, p_response_id: id, p_question_key: body.question });
    noStore(c);
    return c.json(result);
  });

  app.post('/v1/responses/:id/submit', async (c) => {
    const user = c.get('user');
    const id = parse(UuidSchema, c.req.param('id'));
    const response = await call<ResponseDTO>('submit_response', { p_user: user.id, p_response_id: id });
    noStore(c);
    return c.json(response);
  });

  app.patch('/v1/me/profile', async (c) => {
    const user = c.get('user');
    const { marketingOptIn, ...patch } = await readJson(c, ProfilePatchBody);
    const profile = await call<ProfileDTO>('upsert_profile', { p_user: user.id, p_patch: patch });
    // news opt-in needs a real (signed-in) account; Froggy only sends it after the email code
    if (marketingOptIn && !user.isAnonymous) await call('set_contact_prefs', { p_user: user.id, p_news: true, p_whatsapp: null });
    noStore(c);
    return c.json(profile);
  });

  // Right to erasure: removes the auth user; every row cascades. Live seats go back to the pool
  // first (bookings and payments outlive the account, anonymised, for the accounts).
  app.delete('/v1/me', async (c) => {
    const id = c.get('user').id;
    await call('release_user_seats', { p_user: id });
    await deps.deleteUser(id);
    return c.body(null, 204);
  });

  /* ---------------------------------------------------------------- bookings */

  app.get('/v1/me/bookings', async (c) => {
    const bookings = await call<MyBookingDTO[]>('my_bookings', { p_user: c.get('user').id });
    noStore(c);
    return c.json<MyBookingsDTO>({ bookings });
  });

  // Hold a seat for 15 minutes and hand Checkout an order. Safe to retry: the same hold (and
  // the same order) comes back.
  app.post('/v1/bookings', async (c) => {
    const user = c.get('user');
    if (user.isAnonymous) throw new ApiError(403, 'account_required', 'verified_email_required');
    const body = await readJson(c, HoldBody);
    noStore(c);

    let booking = await call<BookingDTO>('hold_seat', { p_user: user.id, p_event: body.eventId, p_source: body.source ?? null });
    if (booking.status === 'confirmed') return c.json<CheckoutDTO>({ booking, checkout: null }, 201); // free event
    if (booking.status !== 'held') throw new ApiError(409, 'hold_expired', 'hold_not_active');

    const gateway = payments().gateway;
    if (!gateway) {
      await call('release_hold', { p_user: user.id, p_booking: booking.id });
      throw new ApiError(503, 'payments_unavailable', 'payments_not_configured');
    }
    if (!booking.orderId) {
      let orderId: string;
      try {
        const order = await gateway.createOrder({
          amountPaise: booking.amountPaise,
          receipt: booking.id,
          notes: { booking: booking.id, event: booking.eventId },
        });
        if (!RZP_ORDER_RE.test(order.id ?? '')) throw new GatewayError(502, 'bad_order_id', 'unexpected order id');
        orderId = order.id;
      } catch (e) {
        throw gatewayFailure(e, c.get('requestId'), 'create_order');
      }
      // only the first order sticks: a concurrent retry gets the stored one back
      booking = await call<BookingDTO>('attach_order', { p_user: user.id, p_booking: booking.id, p_order: orderId });
    }
    if (booking.status !== 'held' || !booking.orderId) throw new ApiError(409, 'hold_expired', 'hold_not_active');
    return c.json<CheckoutDTO>({
      booking,
      checkout: { keyId: gateway.keyId, orderId: booking.orderId, amountPaise: booking.amountPaise, currency: 'INR' },
    }, 201);
  });

  // Checkout's success handler. The webhook is the source of truth; this only gets there first.
  app.post('/v1/bookings/:id/verify', async (c) => {
    const user = c.get('user');
    const id = parse(UuidSchema, c.req.param('id'));
    const body = await readJson(c, VerifyBody);
    const gateway = requireGateway();
    noStore(c);
    const current = await call<BookingDTO>('get_booking', { p_user: user.id, p_booking: id });
    if (current.orderId !== body.orderId) throw new ApiError(404, 'not_found', 'booking_not_found');
    const r = await settle(gateway, c.get('requestId'), { userId: user.id, bookingId: id, ...body });
    return c.json<VerifyResultDTO>({ status: r.status, booking: r.booking ?? current });
  });

  // "let it go": give up an unpaid hold.
  app.post('/v1/bookings/:id/release-hold', async (c) => {
    const id = parse(UuidSchema, c.req.param('id'));
    const booking = await call<BookingDTO>('release_hold', { p_user: c.get('user').id, p_booking: id });
    noStore(c);
    return c.json(booking);
  });

  // "can't make it": the seat goes back to the pool, no refund (stated before paying).
  app.post('/v1/bookings/:id/release-seat', async (c) => {
    const id = parse(UuidSchema, c.req.param('id'));
    const booking = await call<BookingDTO>('release_seat', { p_user: c.get('user').id, p_booking: id });
    noStore(c);
    return c.json(booking);
  });

  // Sold out → "tell me if a seat opens up". Needs an email to tell you at.
  app.post('/v1/events/:id/notify', async (c) => {
    const user = c.get('user');
    if (user.isAnonymous) throw new ApiError(403, 'account_required', 'verified_email_required');
    const id = parse(UuidSchema, c.req.param('id'));
    await call('notify_me', { p_user: user.id, p_event: id });
    noStore(c);
    return c.json({ ok: true });
  });

  /* ---------------------------------------------------------------- Razorpay → us */

  // Webhook: signed raw body, de-duplicated by event id, applied in one transaction. A 2xx tells
  // Razorpay to stop; any failure is a 5xx so it retries (for up to 24 hours).
  app.post('/v1/payments/razorpay/webhook', async (c) => {
    const secret = payments().webhookSecret;
    if (!secret) throw new ApiError(503, 'payments_unavailable', 'webhook_not_configured');
    if (Number(c.req.header('content-length') ?? 0) > MAX_WEBHOOK_BYTES) throw new ApiError(413, 'payload_too_large', 'body_too_large');
    const raw = new Uint8Array(await c.req.arrayBuffer());
    if (raw.byteLength > MAX_WEBHOOK_BYTES) throw new ApiError(413, 'payload_too_large', 'body_too_large');
    if (!(await verifyWebhookSignature(secret, raw, c.req.header('x-razorpay-signature')))) {
      throw new ApiError(400, 'bad_signature', 'invalid_webhook_signature');
    }
    const eventId = c.req.header('x-razorpay-event-id') ?? '';
    if (!RAZORPAY_EVENT_ID_RE.test(eventId)) throw new ApiError(400, 'bad_request', 'missing_event_id');
    let body: { event?: unknown; payload?: unknown };
    try {
      body = JSON.parse(new TextDecoder().decode(raw));
    } catch {
      throw new ApiError(400, 'bad_request', 'invalid_json');
    }
    const type = typeof body?.event === 'string' ? body.event.slice(0, 60) : '';
    const payload = body?.payload && typeof body.payload === 'object' ? body.payload : {};
    const result = await call<{ outcome: string }>('apply_payment_event', { p_event_id: eventId, p_type: type, p_payload: payload });
    log({ level: 'info', msg: 'razorpay_webhook', requestId: c.get('requestId'), type, outcome: result.outcome });
    return c.json({ ok: true, outcome: result.outcome });
  });

  // Redirect-mode Checkout (in-app browsers): Razorpay POSTs the form here, we settle it and send
  // the person back to the events page. Never strands anyone on an API error: when in doubt the
  // page is told "pending" and asks /v1/me/bookings (the webhook confirms either way).
  app.post('/v1/payments/razorpay/callback', async (c) => {
    const bookingParam = c.req.query('booking') ?? '';
    const bookingId = UuidSchema.safeParse(bookingParam).success ? bookingParam : null;
    const site = siteBase();
    const back = (status: 'paid' | 'pending' | 'failed' | 'refund') =>
      c.redirect(`${site}/events/?${new URLSearchParams({ ...(bookingId ? { booking: bookingId } : {}), status })}`, 303);

    if (Number(c.req.header('content-length') ?? 0) > MAX_BODY_BYTES) return back('pending');
    const text = await c.req.text();
    if (new TextEncoder().encode(text).byteLength > MAX_BODY_BYTES) return back('pending');
    const form = new URLSearchParams(text);
    const paymentId = form.get('razorpay_payment_id') ?? '';
    const orderId = form.get('razorpay_order_id') ?? '';
    const signature = form.get('razorpay_signature') ?? '';
    if (!paymentId && form.has('error[code]')) return back('failed');
    const gateway = payments().gateway;
    if (!bookingId || !gateway || !RZP_PAYMENT_RE.test(paymentId) || !RZP_ORDER_RE.test(orderId) || !RZP_SIGNATURE_RE.test(signature)) {
      return back('pending');
    }
    try {
      const r = await settle(gateway, c.get('requestId'), { userId: null, bookingId, orderId, paymentId, signature });
      return back(r.status === 'confirmed' ? 'paid' : r.status);
    } catch (e) {
      log({ level: 'warn', msg: 'razorpay_callback', requestId: c.get('requestId'), error: e instanceof ApiError ? e.message : 'unexpected' });
      return back('pending');
    }
  });

  /* ---------------------------------------------------------------- messages: preferences + receipts */

  async function prefsUser(token: string): Promise<string> {
    const secret = messaging().unsubscribeSecret;
    if (!secret) throw new ApiError(503, 'unavailable', 'messages_not_configured');
    const userId = await readUnsubscribeToken(secret, token);
    if (!userId) throw new ApiError(404, 'not_found', 'link_not_valid');
    return userId;
  }

  // The email-preferences page (/unsubscribe/?t=…): no sign-in, the signed link is the key.
  app.get('/v1/email-prefs', async (c) => {
    const q = parse(PrefsQuery, c.req.query());
    const prefs = await call<PrefsDTO | null>('get_contact_prefs', { p_user: await prefsUser(q.t) });
    if (!prefs) throw new ApiError(404, 'not_found', 'link_not_valid');
    noStore(c);
    return c.json(prefs);
  });

  app.post('/v1/email-prefs', async (c) => {
    const body = await readJson(c, PrefsBody);
    const prefs = await call<PrefsDTO>('set_contact_prefs', {
      p_user: await prefsUser(body.t), p_news: body.news ?? null, p_whatsapp: body.whatsapp ?? null,
      p_announcements: body.announcements ?? null,
    });
    noStore(c);
    return c.json(prefs);
  });

  // List-Unsubscribe: mail apps POST here (RFC 8058 one-click); a person who opens the link in a
  // browser (GET) lands on the preferences page instead.
  app.post('/v1/unsubscribe', async (c) => {
    const userId = await prefsUser(c.req.query('t') ?? '');
    await call('unsubscribe_email', { p_user: userId });
    noStore(c);
    return c.text('unsubscribed');
  });

  app.get('/v1/unsubscribe', (c) => {
    const site = siteUrl();
    const t = c.req.query('t') ?? '';
    if (!site) throw new ApiError(503, 'unavailable', 'site_url_missing');
    return c.redirect(`${site}/unsubscribe/?${new URLSearchParams({ t })}`, 303);
  });

  async function rawBody(c: Context<Env>): Promise<Uint8Array> {
    if (Number(c.req.header('content-length') ?? 0) > MAX_WEBHOOK_BYTES) throw new ApiError(413, 'payload_too_large', 'body_too_large');
    const raw = new Uint8Array(await c.req.arrayBuffer());
    if (raw.byteLength > MAX_WEBHOOK_BYTES) throw new ApiError(413, 'payload_too_large', 'body_too_large');
    return raw;
  }

  // Resend delivery receipts (Svix-signed): delivered, bounced, complained.
  app.post('/v1/webhooks/resend', async (c) => {
    const secret = messaging().resendWebhookSecret;
    if (!secret) throw new ApiError(503, 'unavailable', 'webhook_not_configured');
    const raw = await rawBody(c);
    const ok = await verifySvix(secret, {
      id: c.req.header('svix-id'), timestamp: c.req.header('svix-timestamp'), signature: c.req.header('svix-signature'),
    }, raw, now());
    if (!ok) throw new ApiError(400, 'bad_signature', 'invalid_webhook_signature');
    let body: { type?: unknown; data?: { email_id?: unknown; bounce?: { message?: unknown } } };
    try {
      body = JSON.parse(new TextDecoder().decode(raw));
    } catch {
      throw new ApiError(400, 'bad_request', 'invalid_json');
    }
    const status = typeof body.type === 'string' ? RESEND_EVENTS[body.type] : undefined;
    const emailId = typeof body.data?.email_id === 'string' ? body.data.email_id.slice(0, 200) : null;
    let outcome = 'ignored';
    if (status && emailId) {
      const detail = typeof body.data?.bounce?.message === 'string' ? body.data.bounce.message.slice(0, 300) : (body.type as string);
      outcome = await call<string>('apply_delivery_status', { p_channel: 'email', p_provider_id: emailId, p_status: status, p_detail: detail });
    }
    log({ level: 'info', msg: 'resend_webhook', requestId: c.get('requestId'), type: typeof body.type === 'string' ? body.type.slice(0, 40) : null, outcome });
    return c.json({ ok: true, outcome });
  });

  // WhatsApp: Meta checks the endpoint with a GET handshake, then POSTs signed updates.
  app.get('/v1/webhooks/whatsapp', async (c) => {
    const token = messaging().whatsappVerifyToken;
    if (!token) throw new ApiError(503, 'unavailable', 'webhook_not_configured');
    const challenge = c.req.query('hub.challenge') ?? '';
    if (c.req.query('hub.mode') !== 'subscribe' || !(await safeEqual(c.req.query('hub.verify_token') ?? '', token)) || !/^[A-Za-z0-9_-]{1,200}$/.test(challenge)) {
      throw new ApiError(403, 'forbidden', 'bad_verify_token');
    }
    return c.text(challenge);
  });

  app.post('/v1/webhooks/whatsapp', async (c) => {
    const secret = messaging().whatsappAppSecret;
    if (!secret) throw new ApiError(503, 'unavailable', 'webhook_not_configured');
    const raw = await rawBody(c);
    if (!(await verifyMetaSignature(secret, raw, c.req.header('x-hub-signature-256')))) {
      throw new ApiError(400, 'bad_signature', 'invalid_webhook_signature');
    }
    let body: unknown;
    try {
      body = JSON.parse(new TextDecoder().decode(raw));
    } catch {
      throw new ApiError(400, 'bad_request', 'invalid_json');
    }
    const update = parseWhatsAppWebhook(body);
    for (const s of update.statuses) {
      await call('apply_delivery_status', { p_channel: 'whatsapp', p_provider_id: s.id, p_status: s.status, p_detail: s.error });
    }
    let optedOut = 0;
    for (const n of update.optOuts) optedOut += await call<number>('whatsapp_opt_out', { p_e164: n });
    log({ level: 'info', msg: 'whatsapp_webhook', requestId: c.get('requestId'), statuses: update.statuses.length, opt_outs: update.optOuts.length });
    return c.json({ ok: true, statuses: update.statuses.length, opted_out: optedOut });
  });

  /* ---------------------------------------------------------------- jobs (pg_cron, every minute) */

  // Independent sub-jobs: one failing (or not being configured) never stops the others.
  //   scheduler: always (venue drops, reminders, scheduled announcements → the outbox)
  //   messages:  whenever email or WhatsApp is configured
  //   refunds + reconcile: only when Razorpay is configured
  app.post('/v1/internal/jobs/run', async (c) => {
    const secret = deps.internalSecret?.() ?? null;
    if (!secret || !(await safeEqual(c.req.header('x-internal-secret') ?? '', secret))) {
      throw new ApiError(401, 'unauthorized', 'bad_internal_secret');
    }
    const requestId = c.get('requestId');
    const gateway = payments().gateway;
    const run = async <T>(name: string, job: () => Promise<T>): Promise<T | { error: string } | { skipped: true }> => {
      try {
        return await job();
      } catch (e) {
        log({ level: 'error', msg: 'job_failed', job: name, requestId, error: e instanceof Error ? `${e.name}: ${e.message}` : String(e) });
        return { error: e instanceof ApiError ? e.message : 'failed' };
      }
    };
    const skipped = { skipped: true } as const;
    const refunds = gateway ? await run('refunds', () => runRefunds(gateway, requestId)) : skipped;
    const reconcile = gateway ? await run('reconcile', () => runReconcile(gateway, requestId)) : skipped;
    const scheduler = await run('scheduler', () => call<Record<string, number>>('run_notification_scheduler', {}));
    const m = messaging();
    const messages = await run('messages', () =>
      runNotifications({ call, email: m.email, whatsapp: m.whatsapp, links: links(), log }, requestId));
    log({ level: 'info', msg: 'jobs', requestId, refunds, reconcile, scheduler, messages });
    noStore(c);
    return c.json({ refunds, reconcile, scheduler, messages });
  });

  /* ---------------------------------------------------------------- errors */

  app.notFound((c) => c.json(envelope(new ApiError(404, 'not_found', 'route_not_found'), c.get('requestId') ?? newId()), 404));

  app.onError((err, c) => {
    const requestId = c.get('requestId') ?? newId();
    const apiErr = err instanceof ApiError ? err : new ApiError(500, 'internal', 'internal_error');
    if (apiErr.status >= 500) {
      log({ level: 'error', msg: 'unhandled', requestId, error: err instanceof Error ? `${err.name}: ${err.message}` : String(err) });
    }
    if (apiErr.status === 429) c.header('retry-after', '60');
    return c.json(envelope(apiErr, requestId), apiErr.status as 400);
  });

  return app;
}

/** FNV-1a — a cheap, stable content hash for ETags. */
function hash(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(36);
}
