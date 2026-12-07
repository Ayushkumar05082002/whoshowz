/**
 * The real hq backend: Supabase Auth (email code → TOTP, aal2) and the `api` Edge Function.
 *
 * The session lives in sessionStorage under its own key (createAuthClient), never in the
 * localStorage the public pages share with third-party scripts, and it ends with the tab.
 */
import { isAuthApiError, type GoTrueClient } from '@supabase/auth-js';
import type { FroggyConfig } from '../froggy/config.ts';
import { turnstileToken } from '../froggy/turnstile.ts';
import { createAuthClient } from '../shared/auth.ts';
import { ApiError, Http } from '../shared/http.ts';
import type { AdminBackend, AuthState, RequestOpts, TotpEnrolment } from './backend.ts';

export const ADMIN_AUTH_KEY = 'whoshowz-admin-auth';

function authError(err: unknown): ApiError {
  if (isAuthApiError(err)) return new ApiError(err.status, err.code ?? 'auth_error', err.message);
  const e = err as { status?: number; code?: string; message?: string } | null;
  if (e && typeof e === 'object' && 'message' in e) {
    return new ApiError(e.status ?? 0, e.code ?? (e.status ? 'auth_error' : 'network'), e.message ?? 'auth_error');
  }
  return new ApiError(0, 'network', String(err));
}

export class HttpAdminBackend implements AdminBackend {
  readonly kind = 'supabase' as const;
  private readonly gotrue: GoTrueClient;
  private readonly http: Http;
  private signedOut: Array<() => void> = [];

  constructor(private readonly cfg: FroggyConfig) {
    this.gotrue = createAuthClient({
      supabaseUrl: cfg.supabaseUrl,
      publishableKey: cfg.publishableKey,
      storageKey: ADMIN_AUTH_KEY,
      storage: window.sessionStorage,
    });
    this.gotrue.onAuthStateChange((event) => {
      if (event === 'SIGNED_OUT') for (const cb of this.signedOut) cb();
    });
    this.http = new Http({
      base: cfg.apiBase,
      apiKey: cfg.publishableKey,
      token: async () => (await this.gotrue.getSession()).data.session?.access_token ?? null,
      refresh: async () => {
        const { data, error } = await this.gotrue.refreshSession();
        return !error && Boolean(data.session);
      },
    });
  }

  onSignedOut(cb: () => void): void {
    this.signedOut.push(cb);
  }

  async auth(): Promise<AuthState | null> {
    const { data } = await this.gotrue.getSession();
    const session = data.session;
    if (!session || session.user.is_anonymous) return null;
    const [aal, factors] = await Promise.all([this.gotrue.mfa.getAuthenticatorAssuranceLevel(), this.gotrue.mfa.listFactors()]);
    if (aal.error) throw authError(aal.error);
    if (factors.error) throw authError(factors.error);
    return {
      email: session.user.email ?? null,
      aal: aal.data.currentLevel === 'aal2' ? 'aal2' : 'aal1',
      hasTotp: factors.data.totp.some((f) => f.status === 'verified'),
    };
  }

  async sendCode(email: string, captchaHost: () => HTMLElement): Promise<void> {
    const captchaToken = this.cfg.turnstileSiteKey ? await turnstileToken(this.cfg.turnstileSiteKey, captchaHost()) : undefined;
    // shouldCreateUser: false: hq never creates accounts (staff are invited from Settings).
    const { error } = await this.gotrue.signInWithOtp({ email, options: { shouldCreateUser: false, captchaToken } });
    if (error) throw authError(error);
  }

  async verifyCode(email: string, code: string): Promise<void> {
    const { error } = await this.gotrue.verifyOtp({ email, token: code, type: 'email' });
    if (error) throw authError(error);
  }

  async enrolTotp(): Promise<TotpEnrolment> {
    // A half-finished enrolment (closed tab, wrong code) blocks a new one: clear it first.
    const listed = await this.gotrue.mfa.listFactors();
    if (listed.error) throw authError(listed.error);
    for (const f of listed.data.all.filter((x) => x.factor_type === 'totp' && x.status === 'unverified')) {
      await this.gotrue.mfa.unenroll({ factorId: f.id });
    }
    const { data, error } = await this.gotrue.mfa.enroll({ factorType: 'totp', friendlyName: 'whoshowz hq', issuer: 'whoShowz hq' });
    if (error) throw authError(error);
    return { factorId: data.id, qr: data.totp.qr_code, secret: data.totp.secret };
  }

  async verifyTotp(code: string, factorId?: string): Promise<void> {
    let id = factorId;
    if (!id) {
      const listed = await this.gotrue.mfa.listFactors();
      if (listed.error) throw authError(listed.error);
      id = listed.data.totp.find((f) => f.status === 'verified')?.id;
      if (!id) throw new ApiError(400, 'mfa_not_enrolled', 'no authenticator set up');
    }
    const { error } = await this.gotrue.mfa.challengeAndVerify({ factorId: id, code });
    if (error) throw authError(error);
  }

  async signOut(): Promise<void> {
    await this.gotrue.signOut({ scope: 'local' }).catch(() => undefined);
  }

  request<T>(method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', path: string, opts: RequestOpts = {}): Promise<T> {
    return this.http.request<T>(method, path, {
      body: opts.body,
      text: opts.text,
      retries: opts.retries ?? (method === 'GET' ? 2 : 0),
      timeoutMs: method === 'GET' ? 15_000 : 30_000,
    });
  }

  upload(url: string, file: Blob, onProgress?: (p: number) => void): Promise<void> {
    // XHR (not fetch) for upload progress.
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('PUT', url);
      xhr.setRequestHeader('content-type', file.type);
      xhr.setRequestHeader('x-upsert', 'false');
      xhr.upload.onprogress = (e) => { if (e.lengthComputable) onProgress?.(e.loaded / e.total); };
      xhr.onload = () => (xhr.status >= 200 && xhr.status < 300 ? resolve() : reject(new ApiError(xhr.status, 'upload_failed', `upload ${xhr.status}`)));
      xhr.onerror = () => reject(new ApiError(0, 'network', 'upload_failed'));
      xhr.send(file);
    });
  }
}
