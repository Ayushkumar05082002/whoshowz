/**
 * Supabase Edge Function `api` — entrypoint. Wires real dependencies into the app:
 *   · JWT verification via @supabase/server (JWKS / asymmetric signing keys)
 *   · database access through the service-role client, `api` schema only
 *   · Auth admin (hq: bans, invites, MFA resets) and Storage (hq: signed image uploads)
 * Platform JWT verification is off (`verify_jwt: false`) because the questionnaire route is
 * public and the new publishable keys aren't JWTs; protected routes verify in-code.
 */
import { createAdminClient, verifyAuth } from '@supabase/server/core';
import { parseOrigins } from '../_shared/cors.ts';
import { DbError } from '../_shared/errors.ts';
import { QUESTIONNAIRE_SLUG } from '../_shared/rules.ts';
import type { AuthAdminOps, StorageOps } from './admin.ts';
import { createApp, type MessagingConfig, type PaymentsConfig, type VerifyResult } from './app.ts';
import { createRazorpay } from './razorpay.ts';
import { createResend } from './resend.ts';
import { createWhatsApp } from './whatsapp.ts';

const admin = createAdminClient();
const MEDIA_BUCKET = 'media';
/** "Suspended" in Auth: banned for ~100 years (lifted with 'none'). */
const BAN_FOREVER = '876000h';

/** Secrets are read on first use, so a missing one only switches its feature off. */
const secret = (name: string): string | null => Deno.env.get(name)?.trim() || null;
let paymentsConfig: PaymentsConfig | undefined;
function payments(): PaymentsConfig {
  if (!paymentsConfig) {
    const keyId = secret('RAZORPAY_KEY_ID');
    const keySecret = secret('RAZORPAY_KEY_SECRET');
    paymentsConfig = {
      gateway: keyId && keySecret ? createRazorpay({ keyId, keySecret }) : null,
      webhookSecret: secret('RAZORPAY_WEBHOOK_SECRET'),
      siteUrl: secret('SITE_URL'),
    };
  }
  return paymentsConfig;
}

let messagingConfig: MessagingConfig | undefined;
function messaging(): MessagingConfig {
  if (!messagingConfig) {
    const resendKey = secret('RESEND_API_KEY');
    const waToken = secret('WHATSAPP_TOKEN');
    const waPhone = secret('WHATSAPP_PHONE_NUMBER_ID');
    const supabaseUrl = secret('SUPABASE_URL');
    messagingConfig = {
      email: resendKey
        ? createResend({
          apiKey: resendKey,
          from: secret('EMAIL_FROM') ?? 'Froggy from whoShowz <contact@whoshowz.in>',
          replyTo: secret('EMAIL_REPLY_TO'),
        })
        : null,
      whatsapp: waToken && waPhone
        ? createWhatsApp({ token: waToken, phoneNumberId: waPhone, apiVersion: secret('WHATSAPP_API_VERSION') ?? undefined })
        : null,
      resendWebhookSecret: secret('RESEND_WEBHOOK_SECRET'),
      whatsappAppSecret: secret('WHATSAPP_APP_SECRET'),
      whatsappVerifyToken: secret('WHATSAPP_VERIFY_TOKEN'),
      unsubscribeSecret: secret('UNSUBSCRIBE_SECRET'),
      apiUrl: supabaseUrl ? `${supabaseUrl.replace(/\/+$/, '')}/functions/v1/api` : null,
    };
  }
  return messagingConfig;
}

const authAdmin: AuthAdminOps = {
  async setBanned(userId, banned) {
    const { error } = await admin.auth.admin.updateUserById(userId, { ban_duration: banned ? BAN_FOREVER : 'none' });
    if (error) throw new Error(`ban: ${error.message}`);
  },
  async createUser(email) {
    const { data, error } = await admin.auth.admin.createUser({ email, email_confirm: true });
    if (error || !data.user) throw new Error(`create_user: ${error?.message ?? 'no user'}`);
    return { id: data.user.id };
  },
  async resetMfa(userId) {
    const { data, error } = await admin.auth.admin.mfa.listFactors({ userId });
    if (error) throw new Error(`list_factors: ${error.message}`);
    let removed = 0;
    for (const f of data?.factors ?? []) {
      const { error: delError } = await admin.auth.admin.mfa.deleteFactor({ id: f.id, userId });
      if (delError) throw new Error(`delete_factor: ${delError.message}`);
      removed++;
    }
    return removed;
  },
};

const storage: StorageOps = {
  async signUpload(path) {
    const bucket = admin.storage.from(MEDIA_BUCKET);
    const { data, error } = await bucket.createSignedUploadUrl(path);
    if (error || !data) throw new Error(`sign_upload: ${error?.message ?? 'no url'}`);
    return { uploadUrl: data.signedUrl, publicUrl: bucket.getPublicUrl(path).data.publicUrl };
  },
};

const app = createApp({
  async verifyUser(req): Promise<VerifyResult> {
    const { data, error } = await verifyAuth(req, { auth: 'user' });
    if (error || !data?.jwtClaims) return { ok: false, status: error?.status ?? 401, reason: error?.code ?? 'invalid_token' };
    const claims = data.jwtClaims;
    if (claims.role !== 'authenticated') return { ok: false, status: 401, reason: 'not_a_user_token' };
    const aal = (claims as Record<string, unknown>).aal;
    return {
      ok: true,
      user: {
        id: claims.sub,
        isAnonymous: claims.is_anonymous === true,
        email: typeof claims.email === 'string' && claims.email ? claims.email : null,
        aal: aal === 'aal2' ? 'aal2' : aal === 'aal1' ? 'aal1' : null,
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
  payments,
  messaging,
  internalSecret: () => secret('INTERNAL_SECRET'),
  admin: {
    authAdmin,
    storage: () => storage,
    integrations: () => ({
      razorpay: payments().gateway !== null,
      razorpay_webhook: payments().webhookSecret !== null,
      jobs: secret('INTERNAL_SECRET') !== null,
      storage: true,
      email: messaging().email !== null,
      email_webhook: messaging().resendWebhookSecret !== null,
      unsubscribe: messaging().unsubscribeSecret !== null,
      whatsapp: messaging().whatsapp !== null,
      whatsapp_webhook: messaging().whatsappAppSecret !== null && messaging().whatsappVerifyToken !== null,
    }),
    razorpayMode: () => {
      const keyId = secret('RAZORPAY_KEY_ID');
      return keyId ? (keyId.startsWith('rzp_test_') ? 'test' : 'live') : null;
    },
  },
});

Deno.serve(app.fetch);
