/**
 * hq's backend: staff sign-in (email code, then an authenticator app) and the /v1/admin API.
 *   · HttpAdminBackend (http-backend.ts): Supabase Auth + the `api` Edge Function
 *   · MockAdminBackend (mock/backend.ts): in-browser, for `vite dev` and E2E (never in production)
 */
import type { FroggyConfig } from '../froggy/config.ts';

export interface TotpEnrolment {
  factorId: string;
  /** An SVG data: URL of the QR code. */
  qr: string;
  /** The same secret as text, for typing in by hand. */
  secret: string;
}

export interface AuthState {
  email: string | null;
  /** aal1 = email code done; aal2 = authenticator done (what every hq route needs). */
  aal: 'aal1' | 'aal2';
  /** Has a verified authenticator (so: challenge it) or not (so: set one up). */
  hasTotp: boolean;
}

export interface RequestOpts {
  body?: unknown;
  /** Return the body as text (CSV downloads). */
  text?: boolean;
  /** Retries for transient failures. Mutations never retry. */
  retries?: number;
}

export interface AdminBackend {
  readonly kind: 'supabase' | 'mock';
  /** The current sign-in, or null when signed out. */
  auth(): Promise<AuthState | null>;
  sendCode(email: string, captchaHost: () => HTMLElement): Promise<void>;
  verifyCode(email: string, code: string): Promise<void>;
  enrolTotp(): Promise<TotpEnrolment>;
  /** Proves the authenticator (enrolment or sign-in); the session becomes aal2. */
  verifyTotp(code: string, factorId?: string): Promise<void>;
  signOut(): Promise<void>;
  /** Called when the session ends underneath us (expired, revoked, signed out in another tab). */
  onSignedOut(cb: () => void): void;
  request<T>(method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', path: string, opts?: RequestOpts): Promise<T>;
  /** PUT a file to a signed upload URL, with progress (0–1). */
  upload(url: string, file: Blob, onProgress?: (p: number) => void): Promise<void>;
}

export async function createAdminBackend(cfg: FroggyConfig): Promise<AdminBackend> {
  // Statically false in production builds (unless VITE_FROGGY_MOCK=1), so the mock is dropped.
  if (import.meta.env.VITE_FROGGY_MOCK === '1' || (import.meta.env.DEV && cfg.mock)) {
    const { MockAdminBackend } = await import('./mock/backend.ts');
    return new MockAdminBackend();
  }
  const { HttpAdminBackend } = await import('./http-backend.ts');
  return new HttpAdminBackend(cfg);
}
