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

/** One answer: exactly one of options (+ custom on search questions), scale, text or skip. */
export interface AnswerBody {
  options?: string[];
  /** search questions: titles that aren't in the list. */
  custom?: string[];
  scale?: number;
  text?: string;
  /** Pass over an optional question. */
  skip?: true;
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

export { ApiError, isApiError } from '../shared/http.ts';
import { isApiError } from '../shared/http.ts';

/** Keys the server reports missing on submit (WS412): question keys, `profile.*`, `account.email`. */
export function missingFrom(err: unknown): string[] {
  if (!isApiError(err) || err.code !== 'incomplete') return [];
  const d = err.details as { missing?: unknown } | undefined;
  return Array.isArray(d?.missing) ? d.missing.filter((x): x is string => typeof x === 'string') : [];
}
