import { assert, assertEquals, assertStringIncludes } from '@std/assert';
import { DbError } from '../_shared/errors.ts';
import type { AuthAdminOps, StorageOps } from './admin.ts';
import { MAX_ADMIN_BODY_BYTES, toCsv } from './admin.ts';
import { createApp, MAX_BODY_BYTES } from './app.ts';

const ORIGIN = 'https://www.whoshowz.in';
const EID = '22222222-2222-4222-8222-222222222222';
const UID = '33333333-3333-4333-8333-333333333333';
const STAFF = 'staff-1';

type Call = { fn: string; args: Record<string, unknown> };
type Rpc = (fn: string, args: Record<string, unknown>) => unknown;

function setup(opts: { db?: Rpc; authAdmin?: Partial<AuthAdminOps>; storage?: StorageOps | null } = {}) {
  const calls: Call[] = [];
  const deleted: string[] = [];
  const auth: Array<[string, unknown]> = [];
  const logs: Record<string, unknown>[] = [];
  const authAdmin: AuthAdminOps = {
    async setBanned(id, banned) { auth.push(['ban', [id, banned]]); },
    async createUser(email) { auth.push(['create', email]); return { id: 'new-user' }; },
    async resetMfa(id) { auth.push(['mfa', id]); return 1; },
    ...opts.authAdmin,
  };
  const app = createApp({
    // "Bearer user:<id>[:anon][:mfa]"
    async verifyUser(req) {
      const m = /^Bearer user:([\w-]+)(:anon)?(:mfa)?$/.exec(req.headers.get('authorization') ?? '');
      if (!m) return { ok: false, status: 401, reason: 'invalid_token' };
      return { ok: true, user: { id: m[1]!, isAnonymous: !!m[2], email: 'team@whoshowz.in', aal: m[3] ? 'aal2' : 'aal1' } };
    },
    async rpc<T>(fn: string, args: Record<string, unknown>) {
      calls.push({ fn, args });
      return (opts.db ? opts.db(fn, args) : { ok: true }) as T;
    },
    async deleteUser(id) { deleted.push(id); },
    allowedOrigins: [ORIGIN],
    defaultSlug: 'vibe',
    newRequestId: () => 'abcdef12-0000-4000-8000-000000000000',
    log: (l) => logs.push(l),
    admin: {
      authAdmin,
      storage: () => (opts.storage === undefined ? {
        async signUpload(path) { return { uploadUrl: `https://x.supabase.co/upload/${path}?token=t`, publicUrl: `https://x.supabase.co/public/${path}` }; },
      } : opts.storage),
      integrations: () => ({
        razorpay: true, razorpay_webhook: true, jobs: true, storage: true,
        email: false, email_webhook: false, unsubscribe: false, whatsapp: false, whatsapp_webhook: false,
      }),
      razorpayMode: () => 'test',
    },
  });
  const req = (path: string, init: RequestInit & { user?: string; json?: unknown } = {}) => {
    const headers = new Headers(init.headers);
    headers.set('origin', ORIGIN);
    headers.set('authorization', `Bearer user:${init.user ?? `${STAFF}:mfa`}`);
    let body = init.body;
    if (init.json !== undefined) {
      body = JSON.stringify(init.json);
      headers.set('content-type', 'application/json');
    }
    return app.request(`/api${path}`, { ...init, body, headers });
  };
  return { req, calls, deleted, auth, logs };
}

/* ------------------------------------------------------------------ the session gate */

Deno.test('admin: signed-in staff with MFA only; /me works before the TOTP step', async () => {
  const { req, calls } = setup({ db: () => ({ userId: STAFF, role: 'ops', status: 'active', permissions: ['events.read'] }) });
  assertEquals((await req('/v1/admin/events', { headers: { authorization: '' }, user: 'x y' })).status, 401);
  assertEquals((await req('/v1/admin/events', { user: 'u1:anon:mfa' })).status, 403);
  const aal1 = await req('/v1/admin/events', { user: STAFF });
  assertEquals(aal1.status, 403);
  assertEquals((await aal1.json()).error.code, 'mfa_required');
  assertEquals(calls.length, 0, 'nothing reaches the database without MFA');

  const me = await req('/v1/admin/me', { user: STAFF });
  assertEquals(me.status, 200);
  const body = await me.json();
  assertEquals(body.aal, 'aal1');
  assertEquals(body.staff.role, 'ops');
  assertEquals(body.test_mode, true);
  assertEquals(me.headers.get('cache-control'), 'no-store');
  assertEquals(calls, [{ fn: 'admin_whoami', args: { p_actor: STAFF } }]);
});

Deno.test('admin: database permission errors map to 403 / 409', async () => {
  const cases: Array<[DbError, number, string]> = [
    [new DbError('WS403', 'forbidden', 'events.write'), 403, 'forbidden'],
    [new DbError('WS403', 'not_staff'), 403, 'forbidden'],
    [new DbError('WSA09', 'stale'), 409, 'stale'],
    [new DbError('WSA10', 'venue_in_use'), 409, 'in_use'],
    [new DbError('23505', 'duplicate key value violates unique constraint "events_slug_key"'), 409, 'conflict'],
    [new DbError('23514', 'new row for relation "events" violates check constraint "events_slug_check"'), 422, 'validation_failed'],
  ];
  for (const [err, status, code] of cases) {
    const { req } = setup({ db: () => { throw err; } });
    const res = await req(`/v1/admin/events/${EID}`);
    assertEquals(res.status, status, err.code);
    const body = await res.json();
    assertEquals(body.error.code, code);
    if (err.code === '23505') assertEquals(body.error.details, { constraint: 'events_slug_key' });
    if (err.code === '23514') assertEquals(body.error.details, { constraint: 'events_slug_check' });
    if (err.message === 'forbidden') assertEquals(body.error.details, { permission: 'events.write' });
  }
});

/* ------------------------------------------------------------------ catalogue */

Deno.test('admin events: list query → RPC args, with the caller as p_actor', async () => {
  const { req, calls } = setup({ db: () => ({ items: [], next_cursor: null }) });
  const res = await req('/v1/admin/events?q=dinner&status=published&city=new-delhi-ncr&order=asc&limit=20');
  assertEquals(res.status, 200);
  assertEquals(calls[0], {
    fn: 'admin_list_events',
    args: { p_actor: STAFF, p_q: 'dinner', p_status: 'published', p_city: 'new-delhi-ncr', p_format: null, p_from: null, p_to: null, p_order: 'asc', p_limit: 20, p_cursor: null },
  });
  assertEquals((await req('/v1/admin/events?status=nope')).status, 422);
  assertEquals((await req('/v1/admin/events?limit=500')).status, 422);
  assertEquals((await req('/v1/admin/events?sneaky=1')).status, 422, 'unknown query keys are refused');
});

Deno.test('admin events: create validates strictly and sends snake_case data', async () => {
  const { req, calls } = setup({ db: () => ({ id: EID }) });
  const good = {
    slug: 'friday-dinner', city_slug: 'new-delhi-ncr', format: 'dinner', title: 'friday dinner', area: 'hauz khas',
    starts_at: '2027-01-15T20:00:00+05:30', capacity: 12, min_seats: 4,
  };
  const res = await req('/v1/admin/events', { method: 'POST', json: good });
  assertEquals(res.status, 201);
  assertEquals(calls[0]!.fn, 'admin_create_event');
  assertEquals(calls[0]!.args.p_data, good);

  const bad = await req('/v1/admin/events', { method: 'POST', json: { ...good, status: 'published' } });
  assertEquals(bad.status, 422, 'status is not a field (publish is an action)');
  const seats = await req('/v1/admin/events', { method: 'POST', json: { ...good, min_seats: 20 } });
  assertEquals(seats.status, 422);
  assert(JSON.stringify(await seats.json()).includes('min_seats'), 'the error names the field');
  assertEquals((await req('/v1/admin/events', { method: 'POST', json: { ...good, cover_url: 'javascript:alert(1)' } })).status, 422);
  assertEquals(calls.length, 1);
});

Deno.test('admin events: edits carry expected_updated_at; actions map to their functions', async () => {
  const { req, calls } = setup({ db: () => ({ id: EID }) });
  const ts = '2026-12-07T10:00:00.123456+00:00';
  assertEquals((await req(`/v1/admin/events/${EID}`, { method: 'PATCH', json: { patch: { title: 'new title' }, expected_updated_at: ts } })).status, 200);
  assertEquals(calls[0]!.args, { p_actor: STAFF, p_id: EID, p_patch: { title: 'new title' }, p_expected: ts });
  assertEquals((await req(`/v1/admin/events/${EID}`, { method: 'PATCH', json: { patch: {} } })).status, 422, 'empty patch');
  await req(`/v1/admin/events/${EID}/publish`, { method: 'POST' });
  await req(`/v1/admin/events/${EID}/cancel`, { method: 'POST', json: { reason: 'venue flooded' } });
  await req(`/v1/admin/events/${EID}/duplicate`, { method: 'POST', json: { starts_at: '2027-02-01T20:00:00+05:30' } });
  assertEquals((await req(`/v1/admin/events/${EID}`, { method: 'DELETE' })).status, 204);
  assertEquals(calls.slice(1).map((c) => c.fn), ['admin_publish_event', 'admin_cancel_event', 'admin_duplicate_event', 'admin_delete_event']);
  assertEquals(calls[2]!.args.p_notify, true, 'cancelling notifies guests unless told not to');
  assertEquals((await req('/v1/admin/events/not-a-uuid/publish', { method: 'POST' })).status, 422);
});

Deno.test('admin bodies: up to 128 KB (the quiz stays at 16 KB)', async () => {
  const { req } = setup({ db: () => ({}) });
  const big = 'x'.repeat(MAX_BODY_BYTES + 100);
  const ok = await req(`/v1/admin/events/${EID}/notes`, { method: 'POST', json: { body: big.slice(0, 2000) }, headers: { 'x-pad': '1' } });
  assertEquals(ok.status, 201);
  const pods = await req(`/v1/admin/events/${EID}/pods`, {
    method: 'PUT',
    json: { version: 0, pods: [{ label: 'a', members: [], internal_note: 'y'.repeat(400) }], pad: big },
  });
  assertEquals(pods.status, 422, 'over 16 KB is read (then refused for the unknown key, not the size)');
  const huge = await req(`/v1/admin/events/${EID}/notes`, { method: 'POST', body: 'z'.repeat(MAX_ADMIN_BODY_BYTES + 1), headers: { 'content-type': 'application/json' } });
  assertEquals(huge.status, 413);
});

Deno.test('admin settings: unknown keys and bad values are refused before the database', async () => {
  const { req, calls } = setup({ db: () => ({}) });
  const unknown = await req('/v1/admin/settings', { method: 'PATCH', json: { 'secret.key': 1 } });
  assertEquals(unknown.status, 422);
  const bad = await req('/v1/admin/settings', { method: 'PATCH', json: { 'events.default_capacity': 0 } });
  assertEquals(bad.status, 422);
  assertStringIncludes(JSON.stringify(await bad.json()), 'events.default_capacity');
  assertEquals(calls.length, 0);
  assertEquals((await req('/v1/admin/settings', { method: 'PATCH', json: { 'booking.enabled': false } })).status, 200);
  assertEquals(calls[0], { fn: 'admin_update_settings', args: { p_actor: STAFF, p_values: { 'booking.enabled': false } } });
});

Deno.test('admin uploads: permission by folder, a dated random path, 503 without storage', async () => {
  const { req, calls } = setup({ db: (fn) => (fn === 'admin_assert' ? 'ops' : null) });
  const res = await req('/v1/admin/uploads', { method: 'POST', json: { folder: 'venues', content_type: 'image/webp', bytes: 50_000 } });
  assertEquals(res.status, 201);
  const body = await res.json();
  assert(/^venues\/\d{4}-\d{2}-\d{2}-[a-f0-9-]{12}\.webp$/.test(body.path), body.path);
  assertEquals(calls[0], { fn: 'admin_assert', args: { p_actor: STAFF, p_perm: 'venues.write' } });
  assertEquals(calls[1]!.fn, 'admin_audit');
  assertEquals((await req('/v1/admin/uploads', { method: 'POST', json: { folder: 'venues', content_type: 'image/svg+xml', bytes: 10 } })).status, 422, 'no SVG');
  assertEquals((await req('/v1/admin/uploads', { method: 'POST', json: { folder: 'venues', content_type: 'image/png', bytes: 5_000_000 } })).status, 422, '1 MB cap');
  const none = setup({ db: () => 'ops', storage: null });
  assertEquals((await none.req('/v1/admin/uploads', { method: 'POST', json: { folder: 'events', content_type: 'image/png', bytes: 10 } })).status, 503);
});

/* ------------------------------------------------------------------ people */

Deno.test('admin suspend: database first (checks + reason), then the Auth ban', async () => {
  const ok = setup({ db: () => ({ user_id: UID }) });
  assertEquals((await ok.req(`/v1/admin/users/${UID}/suspend`, { method: 'POST', json: { reason: 'harassment report' } })).status, 200);
  assertEquals(ok.calls[0], { fn: 'admin_set_suspended', args: { p_actor: STAFF, p_user: UID, p_suspended: true, p_reason: 'harassment report' } });
  assertEquals(ok.auth, [['ban', [UID, true]]]);

  const refused = setup({ db: () => { throw new DbError('WS403', 'forbidden', 'users.suspend'); } });
  assertEquals((await refused.req(`/v1/admin/users/${UID}/suspend`, { method: 'POST', json: { reason: 'harassment report' } })).status, 403);
  assertEquals(refused.auth, [], 'no ban when the database said no');

  const authDown = setup({ db: () => ({}), authAdmin: { setBanned: () => Promise.reject(new Error('auth 500')) } });
  const res = await authDown.req(`/v1/admin/users/${UID}/suspend`, { method: 'POST', json: { reason: 'harassment report' } });
  assertEquals(res.status, 502);
  assertEquals((await res.json()).error.message, 'auth_ban_failed');

  const un = setup({ db: () => ({}) });
  await un.req(`/v1/admin/users/${UID}/unsuspend`, { method: 'POST' });
  assertEquals(un.auth, [['ban', [UID, false]]]);
});

Deno.test('admin delete person: seats released in the database, then the account', async () => {
  const { req, calls, deleted } = setup({ db: () => 1 });
  assertEquals((await req(`/v1/admin/users/${UID}`, { method: 'DELETE' })).status, 204);
  assertEquals(calls, [{ fn: 'admin_prepare_delete_user', args: { p_actor: STAFF, p_user: UID } }]);
  assertEquals(deleted, [UID]);
  const refused = setup({ db: () => { throw new DbError('WS422', 'is_staff'); } });
  assertEquals((await refused.req(`/v1/admin/users/${UID}`, { method: 'DELETE' })).status, 422);
  assertEquals(refused.deleted, []);
});

Deno.test('admin profile edits use the quiz rules and never accept the rules for someone', async () => {
  const { req, calls } = setup({ db: () => ({}) });
  assertEquals((await req(`/v1/admin/users/${UID}/profile`, { method: 'PATCH', json: { acceptRules: true } })).status, 422);
  assertEquals((await req(`/v1/admin/users/${UID}/profile`, { method: 'PATCH', json: { whatsapp: '98765' } })).status, 422);
  assertEquals((await req(`/v1/admin/users/${UID}/profile`, { method: 'PATCH', json: { displayName: 'Riya' } })).status, 200);
  assertEquals(calls, [{ fn: 'admin_update_profile', args: { p_actor: STAFF, p_user: UID, p_patch: { displayName: 'Riya' } } }]);
});

/* ------------------------------------------------------------------ staff */

Deno.test('admin invite: an existing account becomes staff; a new email gets a confirmed account', async () => {
  const existing = setup({ db: (fn) => (fn === 'admin_find_user_by_email' ? UID : fn === 'admin_assert' ? 'owner' : { user_id: UID }) });
  assertEquals((await existing.req('/v1/admin/staff', { method: 'POST', json: { email: 'riya@example.com', role: 'support' } })).status, 201);
  assertEquals(existing.auth, []);
  assertEquals(existing.calls.at(-1), { fn: 'admin_save_staff', args: { p_actor: STAFF, p_user: UID, p_role: 'support', p_status: 'active' } });

  const fresh = setup({ db: (fn) => (fn === 'admin_find_user_by_email' ? null : fn === 'admin_assert' ? 'owner' : {}) });
  assertEquals((await fresh.req('/v1/admin/staff', { method: 'POST', json: { email: ' New@Example.com ', role: 'ops' } })).status, 422, 'emails are validated');
  assertEquals((await fresh.req('/v1/admin/staff', { method: 'POST', json: { email: 'new@example.com', role: 'ops' } })).status, 201);
  assertEquals(fresh.auth, [['create', 'new@example.com']]);
  assertEquals(fresh.calls.map((c) => c.fn), ['admin_assert', 'admin_find_user_by_email', 'admin_audit', 'admin_save_staff']);
  assertEquals((await fresh.req('/v1/admin/staff', { method: 'POST', json: { email: 'x@example.com', role: 'god' } })).status, 422);
});

Deno.test('admin MFA reset: not yourself, owners only for owners, audited', async () => {
  const staff = [
    { user_id: UID, role: 'owner', email: 'boss@whoshowz.in' },
    { user_id: EID, role: 'support', email: 'help@whoshowz.in' },
  ];
  const asAdmin = setup({ db: (fn) => (fn === 'admin_assert' ? 'admin' : fn === 'admin_list_staff' ? staff : null) });
  assertEquals((await asAdmin.req(`/v1/admin/staff/${UID}/reset-mfa`, { method: 'POST' })).status, 403, 'an admin can\'t reset an owner');
  assertEquals((await asAdmin.req(`/v1/admin/staff/${EID}/reset-mfa`, { method: 'POST' })).status, 200);
  assertEquals(asAdmin.auth, [['mfa', EID]]);
  assert(asAdmin.calls.some((c) => c.fn === 'admin_audit' && c.args.p_action === 'staff.reset_mfa'));

  const self = setup({ db: (fn) => (fn === 'admin_assert' ? 'owner' : staff) });
  assertEquals((await self.req(`/v1/admin/staff/${UID}/reset-mfa`, { method: 'POST', user: `${UID}:mfa` })).status, 403);
  assertEquals(self.auth, []);
});

/* ------------------------------------------------------------------ money + CSV */

Deno.test('admin payments CSV: needs data.export, is audited, and neutralises formulas', async () => {
  const items = [{
    created_at: '2026-12-07T10:00:00Z', rzp_payment_id: 'pay_ABCDEF123', rzp_order_id: 'order_ABCDEF123', amount_paise: 29900,
    status: 'captured', refund_reason: null, refund_id: null, refunded_at: null, event: { title: 'friday, dinner' },
    person: { display_name: '=HYPERLINK("http://evil")', email: 'r•••@gmail.com' }, booking_id: null, refund_note: null,
  }];
  const { req, calls } = setup({ db: (fn) => (fn === 'admin_assert' ? 'finance' : fn === 'admin_list_payments' ? { items, next_cursor: null } : null) });
  const res = await req('/v1/admin/payments?format=csv');
  assertEquals(res.status, 200);
  assertEquals(res.headers.get('content-type'), 'text/csv; charset=utf-8');
  assertStringIncludes(res.headers.get('content-disposition') ?? '', 'payments.csv');
  const text = await res.text();
  assertStringIncludes(text, `"'=HYPERLINK(""http://evil"")"`);
  assertStringIncludes(text, '"friday, dinner"');
  assertStringIncludes(text, ',299.00,');
  assertEquals(calls.map((c) => c.fn), ['admin_assert', 'admin_list_payments', 'admin_audit']);
  assertEquals(calls[0]!.args.p_perm, 'data.export');
});

Deno.test('toCsv: quotes, newlines, BOM, formula prefixes', () => {
  const out = toCsv([{ a: 'x,y', b: 'line\nbreak', c: '+1', d: -5, e: null }], [
    ['a', (r) => r.a], ['b', (r) => r.b], ['c', (r) => r.c], ['d', (r) => r.d], ['e', (r) => r.e],
  ]);
  assertEquals(out, `﻿a,b,c,d,e\r\n"x,y","line\nbreak",'+1,'-5,\r\n`);
});

Deno.test('admin refunds and pods: bodies map to their functions', async () => {
  const PID = '44444444-4444-4444-8444-444444444444';
  const { req, calls } = setup({ db: () => ({}) });
  await req(`/v1/admin/payments/${PID}/refund`, { method: 'POST', json: { keep_seat: true, note: 'venue was late' } });
  await req(`/v1/admin/bookings/${PID}/cancel`, { method: 'POST', json: { refund: true, note: 'unwell' } });
  await req(`/v1/admin/events/${EID}/pods`, { method: 'PUT', json: { version: 2, pods: [{ label: 'table a', members: [PID] }] } });
  await req(`/v1/admin/events/${EID}/pods/finalize`, { method: 'POST', json: { version: 3 } });
  assertEquals(calls.map((c) => [c.fn, c.args]), [
    ['admin_refund_payment', { p_actor: STAFF, p_id: PID, p_keep_seat: true, p_note: 'venue was late' }],
    ['admin_cancel_booking', { p_actor: STAFF, p_id: PID, p_refund: true, p_reason: 'goodwill', p_note: 'unwell', p_notify: true }],
    ['admin_save_pods', { p_actor: STAFF, p_event: EID, p_version: 2, p_pods: [{ label: 'table a', members: [PID] }] }],
    ['admin_finalize_pods', { p_actor: STAFF, p_event: EID, p_version: 3, p_force: false, p_notify: true }],
  ]);
  assertEquals((await req(`/v1/admin/payments/${PID}/refund`, { method: 'POST', json: { keep_seat: true } })).status, 422, 'a refund needs a note');
  assertEquals((await req(`/v1/admin/bookings/${PID}/cancel`, { method: 'POST', json: { refund: true, reason: 'duplicate' } })).status, 422);
});

/* ------------------------------------------------------------------ public content */

Deno.test('GET /v1/content: public, cached, ETag ignores generatedAt', async () => {
  let n = 0;
  const { req, calls } = setup({ db: () => ({ generatedAt: `t${n++}`, banners: [], faqs: [{ id: 'f', question: 'q?', answer: 'a' }], formats: [] }) });
  const a = await req('/v1/content?page=landing', { headers: { authorization: '' } });
  assertEquals(a.status, 200);
  assertStringIncludes(a.headers.get('cache-control') ?? '', 'max-age=60');
  const etag = a.headers.get('etag')!;
  const b = await req('/v1/content?page=landing', { headers: { 'if-none-match': etag } });
  assertEquals(b.status, 304);
  assertEquals(calls, [{ fn: 'get_content', args: { p_page: 'landing', p_city: null } }], 'served from the isolate cache');
  assertEquals((await req('/v1/content?page=admin')).status, 422);
});
