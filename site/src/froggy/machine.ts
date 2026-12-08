/**
 * Froggy's flow as pure functions: which step comes next, which can be skipped, where "back"
 * goes. No DOM, no network — the controller (app.ts) owns side effects.
 *
 * Steps are strings so they persist and test easily:
 *   name · chapter:<key> · q:<key> · city · age · gender · tablePref · languages · whatsapp ·
 *   email · otp · rules   (+ out-of-flow: welcome, resume, refresh, signin, signinOtp, submit,
 *   done, review, underage)
 */
import type { ProfileDTO, QuestionnaireDTO } from '@shared/contract.ts';
import { RULES_VERSION, showsTablePref, type Gender } from '@shared/rules.ts';
import type { LocalAnswer } from './answers.ts';

export type StepId = string;

export const BASICS = ['city', 'age', 'gender', 'tablePref', 'languages'] as const;
export const CONTACT = ['whatsapp', 'email', 'otp', 'rules'] as const;

export interface FlowState {
  questionnaire: QuestionnaireDTO;
  profile: ProfileDTO;
  /** Answered questions (a skipped optional question counts: it holds `skipped: true`). */
  answers: Record<string, LocalAnswer>;
  user: { isAnonymous: boolean; email: string | null };
  /** A code was sent to this address and awaits verification. */
  pendingEmail: string | null;
  submitted: boolean;
}

export const isQuestion = (s: StepId): boolean => s.startsWith('q:');
export const isChapter = (s: StepId): boolean => s.startsWith('chapter:');
export const keyOf = (s: StepId): string => s.slice(s.indexOf(':') + 1);

/** The ordered steps of the main flow. */
export function flowSteps(q: QuestionnaireDTO): StepId[] {
  const out: StepId[] = ['name'];
  let chapter = '';
  for (const question of q.questions) {
    if (question.chapter !== chapter) {
      chapter = question.chapter;
      out.push(`chapter:${chapter}`);
    }
    out.push(`q:${question.key}`);
  }
  out.push(...BASICS, ...CONTACT);
  return out;
}

export function isSatisfied(step: StepId, s: FlowState): boolean {
  const p = s.profile;
  if (isQuestion(step)) return keyOf(step) in s.answers;
  if (isChapter(step)) {
    const ch = keyOf(step);
    return s.questionnaire.questions.some((q) => q.chapter === ch && q.key in s.answers);
  }
  switch (step) {
    case 'name':
      return Boolean(p.displayName);
    case 'city':
      return Boolean(p.citySlug || p.cityOther);
    case 'age':
      return Boolean(p.ageBracket);
    case 'gender':
      return Boolean(p.gender);
    case 'tablePref':
      return !showsTablePref(p.gender as Gender | null) || Boolean(p.tablePref);
    case 'languages':
      return p.languages.length > 0;
    case 'whatsapp':
      return Boolean(p.whatsapp);
    case 'email':
      return !s.user.isAnonymous || s.pendingEmail != null;
    case 'otp':
      return !s.user.isAnonymous;
    case 'rules':
      return p.rulesVersion === RULES_VERSION;
    default:
      return false;
  }
}

/** First unfinished step of the flow; 'submit' when everything is in; 'done' once submitted. */
export function frontier(s: FlowState): StepId {
  if (s.submitted) return 'done';
  return flowSteps(s.questionnaire).find((step) => !isSatisfied(step, s)) ?? 'submit';
}

/** Where to go after finishing `step`: the next unfinished step after it, else the frontier. */
export function nextAfter(step: StepId, s: FlowState): StepId {
  if (s.submitted) return 'done';
  const steps = flowSteps(s.questionnaire);
  const i = steps.indexOf(step);
  const later = i < 0 ? undefined : steps.slice(i + 1).find((x) => !isSatisfied(x, s));
  return later ?? frontier(s);
}

/**
 * The very next step in order, answered or not — for walking through the flow again ("from the
 * top"). Interludes still show; settled steps that can't be revisited are skipped.
 */
export function nextInOrder(step: StepId, s: FlowState): StepId {
  if (s.submitted) return 'done';
  const steps = flowSteps(s.questionnaire);
  for (let j = steps.indexOf(step) + 1; j > 0 && j < steps.length; j++) {
    const cand = steps[j]!;
    if (!isChapter(cand) && !revisitable(cand, s) && isSatisfied(cand, s)) continue;
    return cand;
  }
  return frontier(s);
}

/** Steps "back" can land on: real questions + basics, not interludes or the code screen. */
function revisitable(step: StepId, s: FlowState): boolean {
  if (isChapter(step)) return false;
  if (step === 'otp') return false;
  if (step === 'email') return s.user.isAnonymous; // once verified, the email is settled
  if (step === 'tablePref') return showsTablePref(s.profile.gender as Gender | null);
  return true;
}

export function prevOf(step: StepId, s: FlowState): StepId | null {
  if (step === 'otp') return 'email';
  const steps = flowSteps(s.questionnaire);
  const i = steps.indexOf(step);
  if (i <= 0) return null;
  for (let j = i - 1; j >= 0; j--) {
    const cand = steps[j]!;
    if (revisitable(cand, s)) return cand;
  }
  return null;
}

/** Where to (re)enter when Froggy opens. */
export function entryStep(s: FlowState): StepId {
  if (s.submitted) return 'done';
  const started = Object.keys(s.answers).length > 0 || Boolean(s.profile.displayName);
  return started ? 'resume' : 'welcome';
}

/** 0..1 through the flow (interludes and the code screen don't count). */
export function progressOf(step: StepId, s: FlowState): number {
  if (s.submitted || step === 'submit' || step === 'done' || step === 'review') return 1;
  const all = flowSteps(s.questionnaire);
  let target = step === 'otp' ? 'email' : step;
  if (isChapter(target)) target = all[all.indexOf(target) + 1] ?? target; // an interlude sits on its first question
  const counted = all.filter((x) => !isChapter(x) && x !== 'otp');
  const i = counted.indexOf(target);
  return i < 0 ? 0 : i / counted.length;
}

/** Human question number (1-based) for "we stopped at question 7". */
export function questionNumber(step: StepId, s: FlowState): number | null {
  if (!isQuestion(step)) return null;
  const i = s.questionnaire.questions.findIndex((q) => q.key === keyOf(step));
  return i < 0 ? null : i + 1;
}

/** Server "missing" keys (WS412) → the step that collects them. */
export function stepForMissing(missing: string[], s: FlowState): StepId | null {
  const order = flowSteps(s.questionnaire);
  const map: Record<string, StepId> = {
    'account.email': 'email',
    'profile.displayName': 'name',
    'profile.city': 'city',
    'profile.ageBracket': 'age',
    'profile.gender': 'gender',
    'profile.languages': 'languages',
    'profile.whatsapp': 'whatsapp',
    'profile.rules': 'rules',
  };
  const steps = missing.map((m) => map[m] ?? `q:${m}`).filter((x) => order.includes(x));
  steps.sort((a, b) => order.indexOf(a) - order.indexOf(b));
  return steps[0] ?? null;
}
