/**
 * Froggy API — routes, validation and error handling. Dependencies (auth, database, admin auth
 * calls) are injected so the whole app runs in tests without a network (see app.test.ts).
 */
import { Hono, type Context, type MiddlewareHandler } from 'hono';
import type { z } from 'zod';
import {
  AdminListQuery, KeySchema, ProfilePatchBody, ProgressBody, SaveAnswerBody, SlugSchema, UuidSchema,
  type AdminListDTO, type MeDTO, type ProfileDTO, type QuestionnaireDTO, type ResponseDTO,
  type SaveAnswerResultDTO, type UserDTO,
} from '../_shared/contract.ts';
import { corsHeaders, isAllowedOrigin } from '../_shared/cors.ts';
import { ApiError, DbError, envelope, fromDbError } from '../_shared/errors.ts';

export interface AuthedUser {
  id: string;
  isAnonymous: boolean;
  email: string | null;
  isAdmin: boolean;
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
  /** For tests: deterministic ids + clock. */
  newRequestId?: () => string;
  now?: () => number;
  log?: (line: Record<string, unknown>) => void;
}

type Env = { Variables: { requestId: string; user: AuthedUser } };

export const MAX_BODY_BYTES = 16 * 1024;
const QUESTIONNAIRE_TTL_MS = 60_000;

export function createApp(deps: Deps) {
  const newId = deps.newRequestId ?? (() => crypto.randomUUID());
  const now = deps.now ?? (() => Date.now());
  const log = deps.log ?? ((line) => console.log(JSON.stringify(line)));
  const questionnaireCache = new Map<string, { at: number; body: QuestionnaireDTO; etag: string }>();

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

  const requireAdmin: MiddlewareHandler<Env> = async (c, next) => {
    const user = c.get('user');
    if (!user.isAdmin || user.isAnonymous) throw new ApiError(403, 'forbidden', 'admin_only');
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

  async function readJson<S extends z.ZodType>(c: Context<Env>, schema: S): Promise<z.output<S>> {
    const declared = Number(c.req.header('content-length') ?? 0);
    if (declared > MAX_BODY_BYTES) throw new ApiError(413, 'payload_too_large', 'body_too_large');
    const text = await c.req.text();
    if (new TextEncoder().encode(text).byteLength > MAX_BODY_BYTES) {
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

  app.use('/v1/me', requireUser);
  app.use('/v1/me/*', requireUser);
  app.use('/v1/responses', requireUser);
  app.use('/v1/responses/*', requireUser);
  app.use('/v1/admin/*', requireUser, requireAdmin);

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
    const patch = await readJson(c, ProfilePatchBody);
    const profile = await call<ProfileDTO>('upsert_profile', { p_user: user.id, p_patch: patch });
    noStore(c);
    return c.json(profile);
  });

  // Right to erasure: removes the auth user; every row cascades.
  app.delete('/v1/me', async (c) => {
    await deps.deleteUser(c.get('user').id);
    return c.body(null, 204);
  });

  app.get('/v1/admin/responses', async (c) => {
    const q = parse(AdminListQuery, c.req.query());
    const page = await call<AdminListDTO>('admin_list_responses', {
      p_slug: deps.defaultSlug,
      p_limit: q.limit,
      p_cursor: q.cursor ?? null,
      p_city: q.city ?? null,
      p_status: q.status ?? null,
    });
    noStore(c);
    return c.json(page);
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
