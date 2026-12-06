/**
 * What Froggy needs from a backend. Two implementations:
 *   · SupabaseBackend (supabase.ts) — Supabase Auth + the `api` Edge Function
 *   · MockBackend (mock.ts) — in-browser, for local dev and E2E tests without Supabase
 */
import type {
  MeDTO, ProfileDTO, ProfilePatch, QuestionnaireDTO, ResponseDTO, SaveAnswerResultDTO,
} from '@shared/contract.ts';

export interface AuthUser {
  id: string;
  isAnonymous: boolean;
  email: string | null;
}

export interface AnswerBody {
  options?: string[];
  scale?: number;
  next?: string | null;
}

export type EmailCodeResult = 'sent' | 'exists';
export type SignInCodeResult = 'sent' | 'unknown';

export interface Backend {
  readonly kind: 'supabase' | 'mock';

  /* ---- auth ---- */
  /** The stored session's user, if any (never creates one). */
  restoreSession(): Promise<AuthUser | null>;
  /** Restores the stored session, or starts an anonymous one (progress saves from question one). */
  ensureSession(): Promise<AuthUser>;
  currentUser(): AuthUser | null;
  /** Anonymous → permanent: emails a 6-digit code. 'exists' = that email already has an account. */
  requestEmailCode(email: string): Promise<EmailCodeResult>;
  /** Returning user: emails a sign-in code. 'unknown' = no account with that email. */
  requestSignInCode(email: string): Promise<SignInCodeResult>;
  /** 'link' confirms the email on the current (anonymous) account; 'signin' switches to the existing account. */
  verifyCode(email: string, code: string, mode: 'link' | 'signin'): Promise<AuthUser>;
  signOut(): Promise<void>;

  /* ---- api ---- */
  getQuestionnaire(): Promise<QuestionnaireDTO>;
  me(): Promise<MeDTO>;
  start(): Promise<MeDTO>;
  saveAnswer(responseId: string, questionKey: string, body: AnswerBody): Promise<SaveAnswerResultDTO>;
  setProgress(responseId: string, questionKey: string): Promise<void>;
  submit(responseId: string): Promise<ResponseDTO>;
  patchProfile(patch: ProfilePatch): Promise<ProfileDTO>;
  deleteMe(): Promise<void>;
}

/**
 * Every failure surfaces as an ApiError. status 0 = network/timeout. `code` is the API's error
 * code (contract.ts ErrorCode) or a Supabase Auth code (e.g. otp_expired, over_email_send_rate_limit).
 */
export class ApiError extends Error {
  override name = 'ApiError';
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details?: unknown,
    readonly requestId?: string,
  ) {
    super(message);
  }

  get transient(): boolean {
    return this.status === 0 || this.status === 408 || this.status === 429 || this.status >= 500;
  }
}

export const isApiError = (e: unknown): e is ApiError => e instanceof ApiError;

/** Keys the server reports missing on submit (WS412): question keys, `profile.*`, `account.email`. */
export function missingFrom(err: unknown): string[] {
  if (!isApiError(err) || err.code !== 'incomplete') return [];
  const d = err.details as { missing?: unknown } | undefined;
  return Array.isArray(d?.missing) ? d.missing.filter((x): x is string => typeof x === 'string') : [];
}
