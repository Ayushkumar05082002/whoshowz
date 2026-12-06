import { assert, assertEquals, assertExists } from '@std/assert';
import { DbError } from '../_shared/errors.ts';
import { createApp, MAX_BODY_BYTES, type Deps } from './app.ts';

const RID = '11111111-1111-4111-8111-111111111111';
const ORIGIN = 'https://www.whoshowz.in';

type Call = { fn: string; args: Record<string, unknown> };

function setup(overrides: Partial<Deps> & { rpcImpl?: (fn: string, args: Record<string, unknown>) => unknown } = {}) {
  const calls: Call[] = [];
  const deleted: string[] = [];
  const logs: Record<string, unknown>[] = [];
  const app = createApp({
    // "Bearer user:<id>[:anon][:admin]" → a verified user; anything else → 401
    async verifyUser(req) {
      const m = /^Bearer user:([\w-]+)(:anon)?(:admin)?$/.exec(req.headers.get('authorization') ?? '');
      if (!m) return { ok: false, status: 401, reason: 'invalid_token' };
      return { ok: true, user: { id: m[1]!, isAnonymous: !!m[2], email: m[2] ? null : 'a@b.co', isAdmin: !!m[3] } };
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

Deno.test('PUT answer: zod rejects bad bodies before the database is touched', async () => {
  const { req, calls } = setup();
  const cases: Array<[string, string]> = [
    [JSON.stringify({}), 'neither options nor scale'],
    [JSON.stringify({ options: ['a'], scale: 3 }), 'both options and scale'],
    [JSON.stringify({ options: ['Bad Key!'] }), 'invalid option key'],
    [JSON.stringify({ scale: 1.5 }), 'non-integer scale'],
    [JSON.stringify({ options: ['ok'], extra: true }), 'unknown field'],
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

Deno.test('DELETE /me erases the caller only', async () => {
  const { req, deleted } = setup();
  const res = await req('/v1/me', { method: 'DELETE', user: 'u-9' });
  assertEquals(res.status, 204);
  assertEquals(deleted, ['u-9']);
});

Deno.test('admin routes: 403 for users and anonymous admins, 200 for admins', async () => {
  const { req, calls } = setup({ rpcImpl: () => ({ items: [], nextCursor: null }) });
  assertEquals((await req('/v1/admin/responses', { user: 'u1' })).status, 403);
  assertEquals((await req('/v1/admin/responses', { user: 'u1:anon:admin' })).status, 403);
  const ok = await req('/v1/admin/responses?limit=10&status=submitted', { user: 'u1:admin' });
  assertEquals(ok.status, 200);
  assertEquals(calls[0]!.args, { p_slug: 'vibe', p_limit: 10, p_cursor: null, p_city: null, p_status: 'submitted' });
  assertEquals((await req('/v1/admin/responses?limit=9999', { user: 'u1:admin' })).status, 422);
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
