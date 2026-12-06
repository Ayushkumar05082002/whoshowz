/**
 * Supabase Edge Function `api` — entrypoint. Wires real dependencies into the app:
 *   · JWT verification via @supabase/server (JWKS / asymmetric signing keys)
 *   · database access through the service-role client, `api` schema only
 * Platform JWT verification is off (`verify_jwt: false`) because the questionnaire route is
 * public and the new publishable keys aren't JWTs; protected routes verify in-code.
 */
import { createAdminClient, verifyAuth } from '@supabase/server/core';
import { parseOrigins } from '../_shared/cors.ts';
import { DbError } from '../_shared/errors.ts';
import { QUESTIONNAIRE_SLUG } from '../_shared/rules.ts';
import { createApp, type VerifyResult } from './app.ts';

const admin = createAdminClient();

const app = createApp({
  async verifyUser(req): Promise<VerifyResult> {
    const { data, error } = await verifyAuth(req, { auth: 'user' });
    if (error || !data?.jwtClaims) return { ok: false, status: error?.status ?? 401, reason: error?.code ?? 'invalid_token' };
    const claims = data.jwtClaims;
    if (claims.role !== 'authenticated') return { ok: false, status: 401, reason: 'not_a_user_token' };
    return {
      ok: true,
      user: {
        id: claims.sub,
        isAnonymous: claims.is_anonymous === true,
        email: typeof claims.email === 'string' && claims.email ? claims.email : null,
        isAdmin: (claims.app_metadata as Record<string, unknown> | undefined)?.role === 'admin',
      },
    };
  },
  async rpc<T>(fn: string, args: Record<string, unknown>): Promise<T> {
    const { data, error } = await admin.schema('api').rpc(fn, args);
    if (error) throw new DbError(error.code ?? 'unknown', error.message, error.details);
    return data as T;
  },
  async deleteUser(userId) {
    const { error } = await admin.auth.admin.deleteUser(userId);
    if (error) throw new Error(`delete_user_failed: ${error.message}`);
  },
  allowedOrigins: parseOrigins(Deno.env.get('ALLOWED_ORIGINS')),
  defaultSlug: QUESTIONNAIRE_SLUG,
});

Deno.serve(app.fetch);
