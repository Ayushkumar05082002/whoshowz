/**
 * The real backend: Supabase Auth (anonymous sessions → email OTP) + the `api` Edge Function.
 * Uses @supabase/auth-js on its own (not all of supabase-js) to keep Froggy's chunk small.
 */
import { GoTrueClient, isAuthApiError, type User } from '@supabase/auth-js';
import type {
  MeDTO, ProfileDTO, ProfilePatch, QuestionnaireDTO, ResponseDTO, SaveAnswerResultDTO,
} from '@shared/contract.ts';
import {
  ApiError, type AnswerBody, type AuthUser, type Backend, type EmailCodeResult, type SignInCodeResult,
} from './backend.ts';
import type { FroggyConfig } from './config.ts';
import { Http } from './http.ts';
import { turnstileToken } from './turnstile.ts';

const toUser = (u: User): AuthUser => ({
  id: u.id,
  isAnonymous: u.is_anonymous === true,
  email: u.email || null,
});

/** Supabase Auth errors → ApiError, keeping GoTrue's error code (otp_expired, email_exists, …). */
function authError(err: unknown): ApiError {
  if (isAuthApiError(err)) return new ApiError(err.status, err.code ?? 'auth_error', err.message);
  const e = err as { status?: number; code?: string; message?: string } | null;
  if (e && typeof e === 'object' && 'message' in e) {
    return new ApiError(e.status ?? 0, e.code ?? (e.status ? 'auth_error' : 'network'), e.message ?? 'auth_error');
  }
  return new ApiError(0, 'network', String(err));
}

export class SupabaseBackend implements Backend {
  readonly kind = 'supabase' as const;
  private readonly auth: GoTrueClient;
  private readonly http: Http;
  private user: AuthUser | null = null;
  private questionnaire: Promise<QuestionnaireDTO> | null = null;

  constructor(
    private readonly cfg: FroggyConfig,
    /** Where Turnstile may render a challenge, if Cloudflare asks for one. */
    private readonly captchaHost: () => HTMLElement,
  ) {
    this.auth = new GoTrueClient({
      url: `${cfg.supabaseUrl}/auth/v1`,
      headers: { apikey: cfg.publishableKey },
      storageKey: 'whoshowz-froggy-auth',
      persistSession: true,
      autoRefreshToken: true,
      detectSessionInUrl: false,
    });
    this.auth.onAuthStateChange((_event, session) => {
      this.user = session?.user ? toUser(session.user) : null;
    });
    this.http = new Http({
      base: cfg.apiBase,
      apiKey: cfg.publishableKey,
      token: async () => (await this.auth.getSession()).data.session?.access_token ?? null,
      refresh: async () => {
        const { data, error } = await this.auth.refreshSession();
        return !error && Boolean(data.session);
      },
    });
  }

  private async captcha(): Promise<string | undefined> {
    if (!this.cfg.turnstileSiteKey) return undefined;
    return turnstileToken(this.cfg.turnstileSiteKey, this.captchaHost());
  }

  /* ------------------------------------------------------------------ auth */

  async restoreSession(): Promise<AuthUser | null> {
    const { data } = await this.auth.getSession();
    this.user = data.session?.user ? toUser(data.session.user) : null;
    return this.user;
  }

  async ensureSession(): Promise<AuthUser> {
    const { data } = await this.auth.getSession();
    if (data.session?.user) {
      this.user = toUser(data.session.user);
      return this.user;
    }
    const { data: signed, error } = await this.auth.signInAnonymously({
      options: { captchaToken: await this.captcha() },
    });
    if (error || !signed.user) throw authError(error ?? new Error('anonymous_sign_in_failed'));
    this.user = toUser(signed.user);
    return this.user;
  }

  currentUser(): AuthUser | null {
    return this.user;
  }

  async requestEmailCode(email: string): Promise<EmailCodeResult> {
    const { error } = await this.auth.updateUser({ email });
    if (!error) return 'sent';
    if (error.code === 'email_exists' || /already been registered/i.test(error.message)) return 'exists';
    throw authError(error);
  }

  async requestSignInCode(email: string): Promise<SignInCodeResult> {
    const { error } = await this.auth.signInWithOtp({
      email,
      options: { shouldCreateUser: false, captchaToken: await this.captcha() },
    });
    if (!error) return 'sent';
    if (error.code === 'otp_disabled' || error.code === 'user_not_found' || /signups not allowed/i.test(error.message)) {
      return 'unknown';
    }
    throw authError(error);
  }

  async verifyCode(email: string, code: string, mode: 'link' | 'signin'): Promise<AuthUser> {
    const { data, error } = await this.auth.verifyOtp({
      email,
      token: code,
      type: mode === 'link' ? 'email_change' : 'email',
    });
    if (error) throw authError(error);
    // the email-change verification upgrades the user; refresh so the JWT's is_anonymous flips too
    if (mode === 'link') await this.auth.refreshSession();
    const user = data.user ?? (await this.auth.getUser()).data.user;
    if (!user) throw new ApiError(401, 'unauthorized', 'no_user_after_verify');
    this.user = toUser(user);
    return this.user;
  }

  async signOut(): Promise<void> {
    await this.auth.signOut({ scope: 'local' });
    this.user = null;
  }

  /* ------------------------------------------------------------------- api */

  getQuestionnaire(): Promise<QuestionnaireDTO> {
    this.questionnaire ??= this.http
      .request<QuestionnaireDTO>('GET', `/v1/questionnaire/${this.cfg.slug}`, { auth: false })
      .catch((e: unknown) => {
        this.questionnaire = null;
        throw e;
      });
    return this.questionnaire;
  }

  me(): Promise<MeDTO> {
    return this.http.request('GET', '/v1/me');
  }

  start(): Promise<MeDTO> {
    return this.http.request('POST', '/v1/responses');
  }

  saveAnswer(responseId: string, questionKey: string, body: AnswerBody): Promise<SaveAnswerResultDTO> {
    return this.http.request('PUT', `/v1/responses/${responseId}/answers/${questionKey}`, { body });
  }

  async setProgress(responseId: string, questionKey: string): Promise<void> {
    await this.http.request('PATCH', `/v1/responses/${responseId}/progress`, { body: { question: questionKey } });
  }

  submit(responseId: string): Promise<ResponseDTO> {
    return this.http.request('POST', `/v1/responses/${responseId}/submit`);
  }

  patchProfile(patch: ProfilePatch): Promise<ProfileDTO> {
    return this.http.request('PATCH', '/v1/me/profile', { body: patch });
  }

  async deleteMe(): Promise<void> {
    await this.http.request('DELETE', '/v1/me', { retries: 1 });
    await this.signOut();
  }
}
