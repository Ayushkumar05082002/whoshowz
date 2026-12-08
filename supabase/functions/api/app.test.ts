import { assert, assertEquals, assertExists } from '@std/assert';
import type { BookingDTO } from '../_shared/contract.ts';
import { DbError } from '../_shared/errors.ts';
import { createApp, MAX_BODY_BYTES, type Deps, type PaymentsConfig } from './app.ts';
import { GatewayError, hmacHex, type Gateway, type RzpPayment } from './razorpay.ts';

const RID = '11111111-1111-4111-8111-111111111111';
const ORIGIN = 'https://www.whoshowz.in';

type Call = { fn: string; args: Record<string, unknown> };

function setup(overrides: Partial<Deps> & { rpcImpl?: (fn: string, args: Record<string, unknown>) => unknown } = {}) {
  const calls: Call[] = [];
  const deleted: string[] = [];
  const logs: Record<string, unknown>[] = [];
  const app = createApp({
    // "Bearer user:<id>[:anon][:mfa]" → a verified user (aal2 with :mfa); anything else → 401
    async verifyUser(req) {
      const m = /^Bearer user:([\w-]+)(:anon)?(:mfa)?$/.exec(req.headers.get('authorization') ?? '');
      if (!m) return { ok: false, status: 401, reason: 'invalid_token' };
      return { ok: true, user: { id: m[1]!, isAnonymous: !!m[2], email: m[2] ? null : 'a@b.co', aal: m[3] ? 'aal2' : 'aal1' } };
    },
    async rpc<T>(fn: string, args: Record<string, unknown>) {
      calls.push({ fn, args });
      return (overrides.rpcImpl ? overrides.rpcImpl(fn, args) : { ok: true }) as T;
    },
    async deleteUser(id) { deleted.push(id); },
    allowedOrigins: [ORIGIN],
    defaultSlug: 'vibe',
    newRequestId: () => 'req-00000001',
    log: (l) => logs.push(l),
    ...overrides,
  });
  const req = (path: string, init: RequestInit & { user?: string } = {}) => {
    const headers = new Headers(init.headers);
    headers.set('origin', ORIGIN);
    if (init.user) headers.set('authorization', `Bearer user:${init.user}`);
    if (init.body && !headers.has('content-type')) headers.set('content-type', 'application/json');
    return app.request(`/api${path}`, { ...init, headers });
  };
  return { app, req, calls, deleted, logs };
}

Deno.test('health + CORS + request id on every response', async () => {
  const { req } = setup();
  const res = await req('/v1/health');
  assertEquals(res.status, 200);
  assertEquals(res.headers.get('access-control-allow-origin'), ORIGIN);
  assertEquals(res.headers.get('x-request-id'), 'req-00000001');
  assertEquals(res.headers.get('x-content-type-options'), 'nosniff');
});

Deno.test('preflight: allowed origin 204, unknown origin 403 without CORS headers', async () => {
  const { app } = setup();
  const ok = await app.request('/api/v1/me', { method: 'OPTIONS', headers: { origin: ORIGIN } });
  assertEquals(ok.status, 204);
  assert(ok.headers.get('access-control-allow-methods')?.includes('PUT'));
  const bad = await app.request('/api/v1/me', { method: 'OPTIONS', headers: { origin: 'https://evil.example' } });
  assertEquals(bad.status, 403);
  assertEquals(bad.headers.get('access-control-allow-origin'), null);
});

Deno.test('questionnaire is public, cached, and supports ETag revalidation', async () => {
  const { req, calls } = setup({ rpcImpl: () => ({ slug: 'vibe', version: 1, questions: [], chapters: [], cities: [] }) });
  const a = await req('/v1/questionnaire');
  assertEquals(a.status, 200);
  const etag = a.headers.get('etag');
  assertExists(etag);
  assert(a.headers.get('cache-control')?.includes('max-age=300'));
  const b = await req('/v1/questionnaire', { headers: { 'if-none-match': etag! } });
  assertEquals(b.status, 304);
  assertEquals(calls.length, 1, 'second request served from the isolate cache');
  assertEquals(calls[0]!.args, { p_slug: 'vibe' });
});

Deno.test('questionnaire rejects a malformed slug', async () => {
  const { req } = setup();
  const res = await req('/v1/questionnaire/NOT_OK!');
  assertEquals(res.status, 422);
});

Deno.test('protected routes require a verified user (401 envelope, CORS still set)', async () => {
  const { req } = setup();
  const res = await req('/v1/me');
  assertEquals(res.status, 401);
  const body = await res.json();
  assertEquals(body.error.code, 'unauthorized');
  assertEquals(body.error.requestId, 'req-00000001');
  assertEquals(res.headers.get('access-control-allow-origin'), ORIGIN);
});

Deno.test('GET /me passes the verified user id and returns user info', async () => {
  const { req, calls } = setup({ rpcImpl: () => ({ profile: null, response: null }) });
  const res = await req('/v1/me', { user: 'u-123:anon' });
  assertEquals(res.status, 200);
  assertEquals(res.headers.get('cache-control'), 'no-store');
  const body = await res.json();
  assertEquals(body.user, { id: 'u-123', isAnonymous: true, email: null });
  assertEquals(calls[0], { fn: 'get_state', args: { p_user: 'u-123', p_slug: 'vibe' } });
});

Deno.test('POST /responses starts (201)', async () => {
  const { req, calls } = setup({ rpcImpl: () => ({ profile: null, response: { id: RID } }) });
  const res = await req('/v1/responses', { method: 'POST', user: 'u1' });
  assertEquals(res.status, 201);
  assertEquals(calls[0]!.fn, 'start_response');
});

Deno.test('PUT answer: validated body is mapped onto save_answer', async () => {
  const { req, calls } = setup();
  const res = await req(`/v1/responses/${RID}/answers/side_quests`, {
    method: 'PUT', user: 'u1', body: JSON.stringify({ options: ['food', 'music'], next: 'dream_sunday' }),
  });
  assertEquals(res.status, 200);
  assertEquals(calls[0], {
    fn: 'save_answer',
    args: { p_user: 'u1', p_response_id: RID, p_question_key: 'side_quests', p_option_keys: ['food', 'music'], p_scale_value: null, p_next_key: 'dream_sunday' },
  });
});

Deno.test('PUT answer: text, own titles and skips reach save_answer', async () => {
  const { req, calls } = setup();
  const put = (key: string, body: unknown) =>
    req(`/v1/responses/${RID}/answers/${key}`, { method: 'PUT', user: 'u1', body: JSON.stringify(body) });
  assertEquals((await put('job_title', { text: 'Product designer', next: 'drinks_smoking' })).status, 200);
  assertEquals((await put('favourite_titles', { options: ['rrr'], custom: ['Delhi 6'] })).status, 200);
  assertEquals((await put('drinks_smoking', { skip: true })).status, 200);
  assertEquals(calls.map((c) => c.args), [
    { p_user: 'u1', p_response_id: RID, p_question_key: 'job_title', p_option_keys: null, p_scale_value: null, p_next_key: 'drinks_smoking', p_text: 'Product designer' },
    { p_user: 'u1', p_response_id: RID, p_question_key: 'favourite_titles', p_option_keys: ['rrr'], p_scale_value: null, p_next_key: null, p_custom: ['Delhi 6'] },
    { p_user: 'u1', p_response_id: RID, p_question_key: 'drinks_smoking', p_option_keys: null, p_scale_value: null, p_next_key: null, p_skip: true },
  ]);
});

Deno.test('PUT answer: zod rejects bad bodies before the database is touched', async () => {
  const { req, calls } = setup();
  const cases: Array<[string, string]> = [
    [JSON.stringify({}), 'neither options nor scale'],
    [JSON.stringify({ options: ['a'], scale: 3 }), 'both options and scale'],
    [JSON.stringify({ options: ['Bad Key!'] }), 'invalid option key'],
    [JSON.stringify({ scale: 1.5 }), 'non-integer scale'],
    [JSON.stringify({ options: ['ok'], extra: true }), 'unknown field'],
    [JSON.stringify({ text: 'hi', options: ['a'] }), 'both text and options'],
    [JSON.stringify({ skip: true, text: 'hi' }), 'skip and an answer'],
    [JSON.stringify({ skip: false }), 'skip must be true'],
    [JSON.stringify({ custom: ['Delhi 6'] }), 'custom without options'],
    [JSON.stringify({ text: 'x'.repeat(201) }), 'text too long'],
    [JSON.stringify({ options: [], custom: Array(13).fill('x') }), 'too many own entries'],
  ];
  for (const [body, why] of cases) {
    const res = await req(`/v1/responses/${RID}/answers/humour`, { method: 'PUT', user: 'u1', body });
    assertEquals(res.status, 422, why);
  }
  const notJson = await req(`/v1/responses/${RID}/answers/humour`, { method: 'PUT', user: 'u1', body: '{nope' });
  assertEquals(notJson.status, 400);
  const badId = await req('/v1/responses/not-a-uuid/answers/humour', { method: 'PUT', user: 'u1', body: '{"options":["puns"]}' });
  assertEquals(badId.status, 422);
  assertEquals(calls.length, 0);
});

Deno.test('oversized bodies are rejected with 413', async () => {
  const { req } = setup();
  const res = await req('/v1/me/profile', {
    method: 'PATCH', user: 'u1', body: JSON.stringify({ displayName: 'x'.repeat(MAX_BODY_BYTES) }),
  });
  assertEquals(res.status, 413);
});

Deno.test('database SQLSTATEs map to HTTP statuses', async () => {
  const table: Array<[string, number, string]> = [
    ['WS404', 404, 'not_found'],
    ['WS422', 422, 'validation_failed'],
    ['WS409', 409, 'locked'],
    ['WS412', 412, 'incomplete'],
    ['WS429', 429, 'rate_limited'],
    ['23514', 422, 'validation_failed'],
    ['42501', 500, 'internal'],
  ];
  for (const [code, status, apiCode] of table) {
    const { req } = setup({ rpcImpl: () => { throw new DbError(code, 'boom', code === 'WS412' ? 'a,b' : null); } });
    const res = await req(`/v1/responses/${RID}/submit`, { method: 'POST', user: 'u1' });
    assertEquals(res.status, status, code);
    const body = await res.json();
    assertEquals(body.error.code, apiCode, code);
    if (code === 'WS412') assertEquals(body.error.details, { missing: ['a', 'b'] });
    if (code === 'WS429') assertEquals(res.headers.get('retry-after'), '60');
    if (status === 500) assertEquals(body.error.message, 'internal_error', 'internals are not leaked');
  }
});

Deno.test('PATCH profile validates + normalises', async () => {
  const { req, calls } = setup();
  const ok = await req('/v1/me/profile', {
    method: 'PATCH', user: 'u1', body: JSON.stringify({ displayName: '  Riya   Sharma ', languages: ['hindi', 'english'], acceptRules: true }),
  });
  assertEquals(ok.status, 200);
  assertEquals(calls[0]!.args.p_patch, { displayName: 'Riya Sharma', languages: ['hindi', 'english'], acceptRules: true });

  for (const body of [{}, { whatsapp: '9876543210' }, { gender: 'robot' }, { acceptRules: false }, { citySlug: 'gurgaon', cityOther: 'X' }]) {
    const res = await req('/v1/me/profile', { method: 'PATCH', user: 'u1', body: JSON.stringify(body) });
    assertEquals(res.status, 422, JSON.stringify(body));
  }
});

Deno.test('DELETE /me releases live seats, then erases the caller only', async () => {
  const { req, deleted, calls } = setup({ rpcImpl: () => 0 });
  const res = await req('/v1/me', { method: 'DELETE', user: 'u-9' });
  assertEquals(res.status, 204);
  assertEquals(calls, [{ fn: 'release_user_seats', args: { p_user: 'u-9' } }]);
  assertEquals(deleted, ['u-9']);
});

Deno.test('admin responses export: staff only (the database checks the role), MFA required', async () => {
  const { req, calls } = setup({ rpcImpl: () => ({ items: [], nextCursor: null }) });
  assertEquals((await req('/v1/admin/responses')).status, 401);
  assertEquals((await req('/v1/admin/responses', { user: 'u1:anon:mfa' })).status, 403);
  const noMfa = await req('/v1/admin/responses', { user: 'u1' });
  assertEquals(noMfa.status, 403);
  assertEquals((await noMfa.json()).error.code, 'mfa_required');
  assertEquals(calls.length, 0);
  const ok = await req('/v1/admin/responses?limit=10&status=submitted', { user: 'u1:mfa' });
  assertEquals(ok.status, 200);
  assertEquals(calls[0]!.args, { p_actor: 'u1', p_slug: 'vibe', p_limit: 10, p_cursor: null, p_city: null, p_status: 'submitted' });
  assertEquals((await req('/v1/admin/responses?limit=9999', { user: 'u1:mfa' })).status, 422);
});

Deno.test('unknown routes → 404 envelope; unexpected errors → 500 without details', async () => {
  const { req, logs } = setup({ rpcImpl: () => { throw new TypeError('kaboom'); } });
  const nf = await req('/v1/nope');
  assertEquals(nf.status, 404);
  assertEquals((await nf.json()).error.code, 'not_found');
  const boom = await req('/v1/me', { user: 'u1' });
  assertEquals(boom.status, 500);
  const body = await boom.json();
  assertEquals(body.error.message, 'internal_error');
  assert(logs.some((l) => l.msg === 'unhandled'), 'unexpected errors are logged');
  assert(logs.every((l) => !JSON.stringify(l).includes('a@b.co')), 'logs carry no emails');
});

/* ======================================================================= events + bookings */

const EID = '22222222-2222-4222-8222-222222222222';
const ORDER = 'order_TEST000001';
const PAY = 'pay_TEST0000001';
const SIG = 'a'.repeat(64);
const WEBHOOK_SECRET = 'whsec_test';
const INTERNAL_SECRET = 'internal-test-secret';

const booking = (over: Partial<BookingDTO> = {}): BookingDTO => ({
  id: RID, eventId: EID, status: 'held', amountPaise: 29900, holdExpiresAt: '2026-12-08T10:15:00Z', orderId: null,
  confirmedAt: null, createdAt: '2026-12-08T10:00:00Z', refund: null, ...over,
});

function fakeGateway(over: Partial<Gateway> = {}) {
  const seen: Array<[string, unknown]> = [];
  const payment = (id: string, status: RzpPayment['status'] = 'captured'): RzpPayment =>
    ({ id, order_id: ORDER, amount: 29900, currency: 'INR', status });
  const gateway: Gateway = {
    keyId: 'rzp_test_key',
    async createOrder(i) { seen.push(['createOrder', i]); return { id: 'order_NEW0000001', amount: i.amountPaise, currency: 'INR', receipt: i.receipt, status: 'created' }; },
    async fetchPayment(id) { seen.push(['fetchPayment', id]); return payment(id); },
    async orderPayments(id) { seen.push(['orderPayments', id]); return []; },
    async refund(i) { seen.push(['refund', i]); return { id: 'rfnd_TEST000001', payment_id: i.paymentId, amount: i.amountPaise, status: 'processed' }; },
    async verifyPaymentSignature(_o, _p, s) { return s === SIG; },
    ...over,
  };
  return { gateway, seen, payment };
}

const withPayments = (gateway: Gateway | null, extra: Partial<PaymentsConfig> = {}) => ({
  payments: (): PaymentsConfig => ({ gateway, webhookSecret: WEBHOOK_SECRET, siteUrl: 'https://www.whoshowz.in', ...extra }),
  internalSecret: () => INTERNAL_SECRET,
});

Deno.test('GET /events is public, cached, ETag-revalidated, and validates the city', async () => {
  const { req, calls } = setup({ rpcImpl: () => ({ generatedAt: '2026-12-08T10:00:00Z', events: [{ id: EID, seatsLeft: 4 }] }) });
  const a = await req('/v1/events?city=new-delhi-ncr');
  assertEquals(a.status, 200, 'no auth needed (the notify guard must not catch the bare path)');
  assert(a.headers.get('cache-control')?.includes('public'));
  const etag = a.headers.get('etag');
  assertExists(etag);
  const b = await req('/v1/events?city=new-delhi-ncr', { headers: { 'if-none-match': etag! } });
  assertEquals(b.status, 304);
  assertEquals(calls, [{ fn: 'list_events', args: { p_city: 'new-delhi-ncr' } }], 'second request served from the isolate cache');
  assertEquals((await req('/v1/events')).status, 200);
  assertEquals(calls[1]!.args, { p_city: null });
  assertEquals((await req('/v1/events?city=Not%20A%20City')).status, 422);
});

Deno.test('booking routes need a verified user; anonymous users get account_required', async () => {
  const { req, calls } = setup(withPayments(fakeGateway().gateway));
  for (const [path, method] of [['/v1/bookings', 'POST'], [`/v1/bookings/${RID}/verify`, 'POST'], [`/v1/events/${EID}/notify`, 'POST'], ['/v1/me/bookings', 'GET']] as const) {
    assertEquals((await req(path, { method })).status, 401, path);
  }
  const anon = await req('/v1/bookings', { method: 'POST', user: 'u1:anon', body: JSON.stringify({ eventId: EID }) });
  assertEquals(anon.status, 403);
  assertEquals((await anon.json()).error.code, 'account_required');
  assertEquals(calls.length, 0);
});

Deno.test('POST /bookings: holds, creates the order, attaches it, returns Checkout options', async () => {
  const { gateway, seen } = fakeGateway();
  const { req, calls } = setup({
    ...withPayments(gateway),
    rpcImpl: (fn, args) => fn === 'attach_order' ? booking({ orderId: args.p_order as string }) : booking(),
  });
  const res = await req('/v1/bookings', { method: 'POST', user: 'u1', body: JSON.stringify({ eventId: EID, source: 'froggy_pick' }) });
  assertEquals(res.status, 201);
  assertEquals(res.headers.get('cache-control'), 'no-store');
  const body = await res.json();
  assertEquals(body.checkout, { keyId: 'rzp_test_key', orderId: 'order_NEW0000001', amountPaise: 29900, currency: 'INR' });
  assertEquals(calls[0], { fn: 'hold_seat', args: { p_user: 'u1', p_event: EID, p_source: 'froggy_pick' } });
  assertEquals(calls[1], { fn: 'attach_order', args: { p_user: 'u1', p_booking: RID, p_order: 'order_NEW0000001' } });
  assertEquals(seen[0], ['createOrder', { amountPaise: 29900, receipt: RID, notes: { booking: RID, event: EID } }]);
});

Deno.test('POST /bookings: a retry reuses the stored order; a raced order loses to the stored one', async () => {
  const reuse = fakeGateway();
  const a = setup({ ...withPayments(reuse.gateway), rpcImpl: () => booking({ orderId: ORDER }) });
  const res = await a.req('/v1/bookings', { method: 'POST', user: 'u1', body: JSON.stringify({ eventId: EID }) });
  assertEquals((await res.json()).checkout.orderId, ORDER);
  assertEquals(reuse.seen.length, 0, 'no second order for the same hold');

  const race = fakeGateway();
  const b = setup({ ...withPayments(race.gateway), rpcImpl: (fn) => fn === 'attach_order' ? booking({ orderId: ORDER }) : booking() });
  const raced = await b.req('/v1/bookings', { method: 'POST', user: 'u1', body: JSON.stringify({ eventId: EID }) });
  assertEquals((await raced.json()).checkout.orderId, ORDER, 'the order stored first wins');
});

Deno.test('POST /bookings: free events confirm without Razorpay; no keys → 503 and the hold is let go', async () => {
  const free = setup({ rpcImpl: () => booking({ status: 'confirmed', amountPaise: 0, holdExpiresAt: null }) });
  const ok = await free.req('/v1/bookings', { method: 'POST', user: 'u1', body: JSON.stringify({ eventId: EID }) });
  assertEquals(ok.status, 201);
  assertEquals((await ok.json()).checkout, null);

  const off = setup({ rpcImpl: () => booking() });
  const res = await off.req('/v1/bookings', { method: 'POST', user: 'u1', body: JSON.stringify({ eventId: EID }) });
  assertEquals(res.status, 503);
  assertEquals((await res.json()).error.code, 'payments_unavailable');
  assertEquals(off.calls.map((x) => x.fn), ['hold_seat', 'release_hold']);
});

Deno.test('POST /bookings: Razorpay down → 502 gateway_error (logged, no details leaked)', async () => {
  const { gateway } = fakeGateway({ createOrder: () => Promise.reject(new GatewayError(500, 'SERVER_ERROR', 'secret internals')) });
  const { req, logs } = setup({ ...withPayments(gateway), rpcImpl: () => booking() });
  const res = await req('/v1/bookings', { method: 'POST', user: 'u1', body: JSON.stringify({ eventId: EID }) });
  assertEquals(res.status, 502);
  const body = await res.json();
  assertEquals(body.error.code, 'gateway_error');
  assert(!JSON.stringify(body).includes('secret internals'));
  assert(logs.some((l) => l.msg === 'razorpay' && l.op === 'create_order'));
});

Deno.test('booking SQLSTATEs map to friendly errors', async () => {
  const table: Array<[string, number, string]> = [
    ['WSB01', 409, 'sold_out'], ['WSB02', 409, 'booking_closed'], ['WSB03', 403, 'not_eligible'],
    ['WSB04', 409, 'already_booked'], ['WSB05', 409, 'conflict'], ['WSB06', 403, 'quiz_required'],
  ];
  for (const [code, status, apiCode] of table) {
    const { req } = setup({ ...withPayments(fakeGateway().gateway), rpcImpl: () => { throw new DbError(code, 'x', code === 'WSB03' ? 'women_only' : null); } });
    const res = await req('/v1/bookings', { method: 'POST', user: 'u1', body: JSON.stringify({ eventId: EID }) });
    assertEquals(res.status, status, code);
    const body = await res.json();
    assertEquals(body.error.code, apiCode, code);
    if (code === 'WSB03') assertEquals(body.error.details, { reason: 'women_only' });
  }
});

Deno.test('verify: checks signature, ownership + order, then records the captured payment', async () => {
  const { gateway, seen } = fakeGateway();
  const { req, calls } = setup({
    ...withPayments(gateway),
    rpcImpl: (fn) => fn === 'get_booking' ? booking({ orderId: ORDER }) : booking({ orderId: ORDER, status: 'confirmed' }),
  });
  const body = (over = {}) => JSON.stringify({ orderId: ORDER, paymentId: PAY, signature: SIG, ...over });

  const bad = await req(`/v1/bookings/${RID}/verify`, { method: 'POST', user: 'u1', body: body({ signature: 'b'.repeat(64) }) });
  assertEquals(bad.status, 400);
  assertEquals((await bad.json()).error.code, 'bad_signature');

  const other = await req(`/v1/bookings/${RID}/verify`, { method: 'POST', user: 'u1', body: body({ orderId: 'order_SOMEONEELSE' }) });
  assertEquals(other.status, 404, "an order that isn't this booking's");

  const ok = await req(`/v1/bookings/${RID}/verify`, { method: 'POST', user: 'u1', body: body() });
  assertEquals(ok.status, 200);
  assertEquals((await ok.json()).status, 'confirmed');
  assertEquals(calls.at(-1), {
    fn: 'confirm_verified_payment',
    args: { p_user: 'u1', p_booking: RID, p_payment: PAY, p_order: ORDER, p_amount: 29900, p_currency: 'INR' },
  });
  assert(seen.some(([op]) => op === 'fetchPayment'), 'the amount comes from Razorpay, not the browser');

  const junk = await req(`/v1/bookings/${RID}/verify`, { method: 'POST', user: 'u1', body: body({ paymentId: 'nope' }) });
  assertEquals(junk.status, 422);
});

Deno.test('verify: authorized → pending, failed → failed, seat lost → refund', async () => {
  for (const [status, booked, want] of [['authorized', 'held', 'pending'], ['failed', 'held', 'failed'], ['captured', 'expired', 'refund']] as const) {
    const { gateway, payment } = fakeGateway();
    gateway.fetchPayment = async (id) => payment(id, status);
    const { req } = setup({
      ...withPayments(gateway),
      rpcImpl: (fn) => fn === 'get_booking' ? booking({ orderId: ORDER }) : booking({ orderId: ORDER, status: booked }),
    });
    const res = await req(`/v1/bookings/${RID}/verify`, { method: 'POST', user: 'u1', body: JSON.stringify({ orderId: ORDER, paymentId: PAY, signature: SIG }) });
    assertEquals((await res.json()).status, want, status);
  }
});

async function webhook(req: ReturnType<typeof setup>['req'], body: string, headers: Record<string, string> = {}) {
  return req('/v1/payments/razorpay/webhook', {
    method: 'POST', body,
    headers: { 'x-razorpay-signature': await hmacHex(WEBHOOK_SECRET, body), 'x-razorpay-event-id': 'evt_TEST0001', ...headers },
  });
}

Deno.test('webhook: signed + de-duplicated by event id; bad signature 400; database failure 5xx (Razorpay retries)', async () => {
  const payload = { payment: { entity: { id: PAY, order_id: ORDER, amount: 29900, currency: 'INR', status: 'captured' } } };
  const raw = JSON.stringify({ event: 'payment.captured', payload });

  const { req, calls } = setup({ ...withPayments(null), rpcImpl: () => ({ outcome: 'seated' }) });
  const ok = await webhook(req, raw);
  assertEquals(ok.status, 200, 'works without Razorpay keys: only the webhook secret is needed');
  assertEquals(calls[0], { fn: 'apply_payment_event', args: { p_event_id: 'evt_TEST0001', p_type: 'payment.captured', p_payload: payload } });

  const forged = await webhook(req, raw, { 'x-razorpay-signature': 'f'.repeat(64) });
  assertEquals(forged.status, 400);
  const noId = await webhook(req, raw, { 'x-razorpay-event-id': '' });
  assertEquals(noId.status, 400);
  assertEquals(calls.length, 1, 'nothing unsigned reaches the database');

  const down = setup({ ...withPayments(null), rpcImpl: () => { throw new DbError('40001', 'serialization_failure'); } });
  assertEquals((await webhook(down.req, raw)).status, 500);

  const unset = setup({ ...withPayments(null, { webhookSecret: null }) });
  assertEquals((await webhook(unset.req, raw)).status, 503);
});

Deno.test('redirect callback: settles and 303s back to the events page', async () => {
  const { gateway } = fakeGateway();
  const { req, calls } = setup({ ...withPayments(gateway), rpcImpl: () => booking({ orderId: ORDER, status: 'confirmed' }) });
  const post = (form: Record<string, string>, query = `?booking=${RID}`) =>
    req(`/v1/payments/razorpay/callback${query}`, {
      method: 'POST',
      body: new URLSearchParams(form).toString(),
      headers: { 'content-type': 'application/x-www-form-urlencoded', origin: 'https://api.razorpay.com' },
    });

  const paid = await post({ razorpay_payment_id: PAY, razorpay_order_id: ORDER, razorpay_signature: SIG });
  assertEquals(paid.status, 303);
  assertEquals(paid.headers.get('location'), `https://www.whoshowz.in/events/?booking=${RID}&status=paid`);
  assertEquals(calls[0]!.args.p_user, null, 'no session on a redirect: the signed order is the proof');

  const failed = await post({ 'error[code]': 'BAD_REQUEST_ERROR', 'error[description]': 'Payment failed' });
  assertEquals(failed.headers.get('location'), `https://www.whoshowz.in/events/?booking=${RID}&status=failed`);

  const forged = await post({ razorpay_payment_id: PAY, razorpay_order_id: ORDER, razorpay_signature: 'c'.repeat(64) });
  assertEquals(forged.headers.get('location'), `https://www.whoshowz.in/events/?booking=${RID}&status=pending`, 'never a dead end');

  const lost = await post({ razorpay_payment_id: PAY, razorpay_order_id: ORDER, razorpay_signature: SIG }, '');
  assertEquals(lost.headers.get('location'), 'https://www.whoshowz.in/events/?status=pending');
  assertEquals(calls.length, 1, 'only the genuine, complete callback touched the database');
});

Deno.test('jobs: secret required; refunds processed / failed / retried; reconciliation records captured payments', async () => {
  const { gateway, seen, payment } = fakeGateway();
  gateway.refund = async (i) => {
    seen.push(['refund', i]);
    if (i.paymentId === 'pay_FAILS00001') throw new GatewayError(400, 'BAD_REQUEST_ERROR', 'fully refunded already');
    if (i.paymentId === 'pay_BUSY000001') throw new GatewayError(409, 'CONFLICT', 'in progress');
    return { id: 'rfnd_TEST000001', payment_id: i.paymentId, amount: i.amountPaise, status: 'processed' };
  };
  gateway.orderPayments = async (id) => [payment('pay_MISSED0001'), { ...payment('pay_NOPE000001', 'failed'), order_id: id }];
  const { req, calls } = setup({
    ...withPayments(gateway),
    rpcImpl: (fn) => {
      if (fn === 'claim_refunds') {
        return ['pay_OK00000001', 'pay_FAILS00001', 'pay_BUSY000001'].map((p, i) => ({ id: `ledger-${i}`, paymentId: p, amountPaise: 29900, reason: 'duplicate', attempt: i === 2 ? 2 : 0 }));
      }
      if (fn === 'reconcile_candidates') return [{ bookingId: RID, orderId: ORDER }];
      return { outcome: 'seated' };
    },
  });

  const denied = await req('/v1/internal/jobs/run', { method: 'POST', headers: { 'x-internal-secret': 'wrong' } });
  assertEquals(denied.status, 401);
  assertEquals(calls.length, 0);

  const res = await req('/v1/internal/jobs/run', { method: 'POST', headers: { 'x-internal-secret': INTERNAL_SECRET } });
  assertEquals(res.status, 200);
  const out = await res.json();
  assertEquals(out.refunds, { processed: 1, pending: 0, failed: 1, retry: 1 });
  assertEquals(out.reconcile, { checked: 1, found: 1 });
  const marks = calls.filter((x) => x.fn === 'mark_refund').map((x) => [x.args.p_payment, x.args.p_status]);
  assertEquals(marks, [['ledger-0', 'processed'], ['ledger-1', 'failed']], 'a 409 is left for the lease to run out');
  assertEquals(seen.find(([op]) => op === 'refund')![1], { paymentId: 'pay_OK00000001', amountPaise: 29900, idempotencyKey: 'ledger-0', notes: { reason: 'duplicate', ledger: 'ledger-0' } });
  assertEquals((seen.filter(([op]) => op === 'refund')[2]![1] as { idempotencyKey: string }).idempotencyKey, 'ledger-2-r2', 'a retried refund is a new Razorpay request');
  assertEquals(calls.find((x) => x.fn === 'record_gateway_payment')!.args, { p_payment: 'pay_MISSED0001', p_order: ORDER, p_amount: 29900, p_currency: 'INR', p_booking: RID });
});

Deno.test('jobs: without Razorpay the run still succeeds (payment jobs skipped); one failing job does not stop the rest', async () => {
  const none = setup({ ...withPayments(null) });
  const a = await none.req('/v1/internal/jobs/run', { method: 'POST', headers: { 'x-internal-secret': INTERNAL_SECRET } });
  assertEquals(a.status, 200);
  assertEquals(await a.json(), {
    refunds: { skipped: true }, reconcile: { skipped: true }, scheduler: { ok: true }, messages: { skipped: true },
  }, 'the scheduler always runs; sending waits for email or WhatsApp to be configured');

  const { gateway } = fakeGateway();
  const broken = setup({
    ...withPayments(gateway),
    rpcImpl: (fn) => {
      if (fn === 'claim_refunds') throw new DbError('XX000', 'boom');
      if (fn === 'reconcile_candidates') return [];
      return {};
    },
  });
  const b = await broken.req('/v1/internal/jobs/run', { method: 'POST', headers: { 'x-internal-secret': INTERNAL_SECRET } });
  assertEquals(b.status, 200);
  assertEquals(await b.json(), {
    refunds: { error: 'internal_error' }, reconcile: { checked: 0, found: 0 }, scheduler: {}, messages: { skipped: true },
  });
  assert(broken.logs.some((l) => l.msg === 'job_failed' && l.job === 'refunds'));
});

Deno.test('my bookings, release and notify call the database as the caller', async () => {
  const { req, calls } = setup({ ...withPayments(null), rpcImpl: (fn) => fn === 'my_bookings' ? [] : booking({ status: 'released' }) });
  assertEquals(await (await req('/v1/me/bookings', { user: 'u1' })).json(), { bookings: [] });
  assertEquals((await req(`/v1/bookings/${RID}/release-hold`, { method: 'POST', user: 'u1' })).status, 200);
  assertEquals((await req(`/v1/bookings/${RID}/release-seat`, { method: 'POST', user: 'u1' })).status, 200);
  assertEquals((await req(`/v1/events/${EID}/notify`, { method: 'POST', user: 'u1' })).status, 200);
  assertEquals(calls.map((x) => [x.fn, x.args.p_user]), [['my_bookings', 'u1'], ['release_hold', 'u1'], ['release_seat', 'u1'], ['notify_me', 'u1']]);
  assertEquals((await req('/v1/bookings/not-a-uuid/release-seat', { method: 'POST', user: 'u1' })).status, 422);
});
