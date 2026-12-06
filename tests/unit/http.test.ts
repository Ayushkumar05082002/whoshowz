import { describe, expect, it, vi } from 'vitest';
import { ApiError, missingFrom } from '../../site/src/froggy/backend.ts';
import { Http, type HttpOptions } from '../../site/src/froggy/http.ts';

const json = (status: number, body?: unknown, headers: Record<string, string> = {}) =>
  new Response(body === undefined ? null : JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });

function setup(responses: Array<Response | Error>, opts: Partial<HttpOptions> = {}) {
  const fetch = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) => {
    const next = responses.shift();
    if (!next) throw new Error('no more responses');
    if (next instanceof Error) throw next;
    return next;
  });
  const sleeps: number[] = [];
  let token = 'tok-1';
  const refresh = vi.fn(async () => {
    token = 'tok-2';
    return true;
  });
  const http = new Http({
    base: 'https://x.test/functions/v1/api',
    apiKey: 'sb_publishable_test',
    token: async () => token,
    refresh,
    fetch: fetch as unknown as typeof globalThis.fetch,
    sleep: async (ms) => void sleeps.push(ms),
    random: () => 0.5,
    ...opts,
  });
  const headersOf = (i: number) => (fetch.mock.calls[i]![1]!.headers ?? {}) as Record<string, string>;
  return { http, fetch, sleeps, refresh, headersOf };
}

describe('Http', () => {
  it('sends the key, the bearer token and a JSON body, without cookies', async () => {
    const { http, fetch, headersOf } = setup([json(200, { ok: true })]);
    await expect(http.request('PUT', '/v1/x', { body: { a: 1 } })).resolves.toEqual({ ok: true });
    const [url, init] = fetch.mock.calls[0]!;
    expect(url).toBe('https://x.test/functions/v1/api/v1/x');
    expect(init!.method).toBe('PUT');
    expect(init!.body).toBe('{"a":1}');
    expect(init!.credentials).toBe('omit');
    expect(headersOf(0)).toMatchObject({ apikey: 'sb_publishable_test', authorization: 'Bearer tok-1', 'content-type': 'application/json' });
  });

  it('public requests carry no credentials at all', async () => {
    const { http, headersOf } = setup([json(200, {})]);
    await http.request('GET', '/v1/questionnaire', { auth: false });
    expect(headersOf(0)).toEqual({});
  });

  it('204 resolves to undefined', async () => {
    const { http } = setup([new Response(null, { status: 204 })]);
    await expect(http.request('DELETE', '/v1/me')).resolves.toBeUndefined();
  });

  it('retries 5xx with jittered exponential backoff', async () => {
    const { http, fetch, sleeps } = setup([json(503, {}), json(502, {}), json(200, { n: 1 })]);
    await expect(http.request('GET', '/v1/me')).resolves.toEqual({ n: 1 });
    expect(fetch).toHaveBeenCalledTimes(3);
    expect(sleeps).toEqual([300, 600]); // cap 400·2^n, half fixed + half jitter (random = .5)
  });

  it('honours Retry-After on 429, capped at 10s', async () => {
    const { http, sleeps } = setup([
      json(429, { error: { code: 'rate_limited', message: 'slow' } }, { 'retry-after': '2' }),
      json(429, { error: { code: 'rate_limited', message: 'slow' } }, { 'retry-after': '60' }),
      json(200, {}),
    ]);
    await http.request('GET', '/v1/me');
    expect(sleeps).toEqual([2000, 10_000]);
  });

  it('gives up after the retry budget and throws the last error', async () => {
    const { http, fetch } = setup([json(500, {}), json(500, {})], { retries: 1 });
    const err = await http.request('GET', '/v1/me').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).status).toBe(500);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('retries network failures, then reports them as status 0 (transient)', async () => {
    const { http, fetch } = setup([new TypeError('Failed to fetch'), new TypeError('Failed to fetch')], { retries: 1 });
    const err = (await http.request('GET', '/v1/me').catch((e: unknown) => e)) as ApiError;
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(err.status).toBe(0);
    expect(err.code).toBe('network');
    expect(err.transient).toBe(true);
  });

  it('refreshes the session once on 401 — without spending the retry budget', async () => {
    const { http, refresh, headersOf } = setup([json(401, {}), json(200, { me: true })], { retries: 0 });
    await expect(http.request('GET', '/v1/me')).resolves.toEqual({ me: true });
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(headersOf(1).authorization).toBe('Bearer tok-2');
  });

  it('a second 401 is final', async () => {
    const { http, refresh } = setup([json(401, {}), json(401, { error: { code: 'unauthorized', message: 'nope' } })]);
    const err = (await http.request('GET', '/v1/me').catch((e: unknown) => e)) as ApiError;
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(err.status).toBe(401);
    expect(err.code).toBe('unauthorized');
  });

  it('reads the error envelope (code, details, request id) and does not retry 4xx', async () => {
    const { http, fetch } = setup([
      json(412, { error: { code: 'incomplete', message: 'profile_incomplete', details: { missing: ['account.email', 'profile.city'] }, requestId: 'req-1' } }),
    ]);
    const err = (await http.request('POST', '/v1/responses/r/submit').catch((e: unknown) => e)) as ApiError;
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(err).toMatchObject({ status: 412, code: 'incomplete', message: 'profile_incomplete', requestId: 'req-1' });
    expect(err.transient).toBe(false);
    expect(missingFrom(err)).toEqual(['account.email', 'profile.city']);
  });

  it('copes with non-JSON error bodies', async () => {
    const { http } = setup([new Response('<html>bad gateway</html>', { status: 404 })]);
    const err = (await http.request('GET', '/v1/me').catch((e: unknown) => e)) as ApiError;
    expect(err).toMatchObject({ status: 404, code: 'bad_response', requestId: undefined });
  });
});

describe('missingFrom', () => {
  it('only reads incomplete errors', () => {
    expect(missingFrom(new ApiError(422, 'validation_failed', 'x', { missing: ['a'] }))).toEqual([]);
    expect(missingFrom(new Error('x'))).toEqual([]);
    expect(missingFrom(new ApiError(412, 'incomplete', 'x', { missing: ['a', 1, null] }))).toEqual(['a']);
  });
});
