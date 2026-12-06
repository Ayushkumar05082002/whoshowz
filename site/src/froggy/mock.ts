/**
 * In-browser mock backend — the same contract as the Edge Function, persisted in localStorage.
 * For `vite dev` without Supabase and for E2E tests (VITE_FROGGY_MOCK=1). Never in production
 * builds unless explicitly enabled.
 *
 *   · any 6-digit code verifies, except 000000 (→ invalid code)
 *   · taken@example.com (or any email already used in this browser) behaves like an existing account
 */
import content from '@content/questionnaire.vibe.v1.json';
import type {
  AnswerDTO, MeDTO, ProfileDTO, ProfilePatch, QuestionnaireDTO, ResponseDTO, SaveAnswerResultDTO,
} from '@shared/contract.ts';
import {
  CITY_SLUG_RE, E164_RE, LANGUAGES, OTP_RE, RULES_VERSION, cleanName, isValidName, showsTablePref,
  type Gender,
} from '@shared/rules.ts';
import {
  ApiError, type AnswerBody, type AuthUser, type Backend, type EmailCodeResult, type SignInCodeResult,
} from './backend.ts';
import { computeResult, type ContentDoc, type Picks } from './scoring.ts';

const DOC = content as unknown as ContentDoc;
const KEY = 'whoshowz-froggy-mock';

interface MockUser {
  id: string;
  email: string | null;
  isAnonymous: boolean;
  profile: ProfileDTO | null;
  response: ResponseDTO | null;
}
interface MockDb {
  users: Record<string, MockUser>;
  session: string | null;
  pending: { email: string; mode: 'link' | 'signin' } | null;
}

const emptyProfile = (): ProfileDTO => ({
  displayName: null, citySlug: null, cityOther: null, ageBracket: null, gender: null,
  tablePref: null, languages: [], whatsapp: null, rulesVersion: null, rulesAcceptedAt: null,
});

export function toQuestionnaireDTO(doc: ContentDoc): QuestionnaireDTO {
  return {
    slug: doc.slug,
    version: doc.version,
    title: doc.title,
    estimatedMinutes: doc.estimatedMinutes,
    chapters: doc.chapters.map(({ key, title, emoji, intro, action }) => ({ key, title, emoji, intro, action })),
    questions: doc.questions.map((q) => ({
      key: q.key,
      chapter: q.chapter,
      kind: q.kind,
      prompt: q.prompt,
      lead: q.lead ?? null,
      leadAction: q.leadAction ?? null,
      minSelect: q.kind === 'multi' ? (q.minSelect ?? 1) : q.kind === 'scale' ? 0 : 1,
      maxSelect: q.kind === 'multi' ? (q.maxSelect ?? 1) : q.kind === 'scale' ? 0 : 1,
      scale: q.scale
        ? { min: q.scale.min, max: q.scale.max, step: q.scale.step, initial: q.scale.initial, left: q.scale.left, right: q.scale.right, reactions: q.scale.reactions }
        : null,
      reaction: q.reaction ?? null,
      options: (q.options ?? []).map((o) => ({
        key: o.key, label: o.label, emoji: o.emoji ?? null, reaction: o.reaction ?? null, action: o.action ?? null,
      })),
    })),
    cities: [...doc.cities].sort((a, b) => a.sort - b.sort).map(({ slug, name, status }) => ({ slug, name, status })),
  };
}

const invalid = (message: string) => new ApiError(422, 'validation_failed', message);

export class MockBackend implements Backend {
  readonly kind = 'mock' as const;
  private db: MockDb;

  constructor(
    private readonly storage: Storage = localStorage,
    private readonly latency: () => number = () => 120 + Math.random() * 260,
  ) {
    this.db = this.load();
  }

  private load(): MockDb {
    try {
      const raw = this.storage.getItem(KEY);
      if (raw) return JSON.parse(raw) as MockDb;
    } catch {
      /* fresh */
    }
    return { users: {}, session: null, pending: null };
  }
  private save(): void {
    this.storage.setItem(KEY, JSON.stringify(this.db));
  }
  private async tick(): Promise<void> {
    await new Promise((r) => setTimeout(r, this.latency()));
  }
  private me_(): MockUser {
    const u = this.db.session ? this.db.users[this.db.session] : undefined;
    if (!u) throw new ApiError(401, 'unauthorized', 'invalid_or_missing_token');
    return u;
  }
  private authUser(u: MockUser): AuthUser {
    return { id: u.id, isAnonymous: u.isAnonymous, email: u.email };
  }
  private byEmail(email: string): MockUser | undefined {
    const e = email.trim().toLowerCase();
    return Object.values(this.db.users).find((u) => u.email?.toLowerCase() === e);
  }

  /* ------------------------------------------------------------------ auth */

  async restoreSession(): Promise<AuthUser | null> {
    await this.tick();
    return this.currentUser();
  }

  async ensureSession(): Promise<AuthUser> {
    await this.tick();
    const cur = this.db.session ? this.db.users[this.db.session] : undefined;
    if (cur) return this.authUser(cur);
    const u: MockUser = { id: crypto.randomUUID(), email: null, isAnonymous: true, profile: null, response: null };
    this.db.users[u.id] = u;
    this.db.session = u.id;
    this.save();
    return this.authUser(u);
  }

  currentUser(): AuthUser | null {
    const u = this.db.session ? this.db.users[this.db.session] : undefined;
    return u ? this.authUser(u) : null;
  }

  async requestEmailCode(email: string): Promise<EmailCodeResult> {
    await this.tick();
    this.me_();
    if (email.trim().toLowerCase() === 'taken@example.com' || this.byEmail(email)) return 'exists';
    this.db.pending = { email: email.trim(), mode: 'link' };
    this.save();
    return 'sent';
  }

  async requestSignInCode(email: string): Promise<SignInCodeResult> {
    await this.tick();
    if (email.trim().toLowerCase() === 'taken@example.com' && !this.byEmail(email)) {
      const u: MockUser = { id: crypto.randomUUID(), email: 'taken@example.com', isAnonymous: false, profile: null, response: null };
      this.db.users[u.id] = u;
    }
    if (!this.byEmail(email)) return 'unknown';
    this.db.pending = { email: email.trim(), mode: 'signin' };
    this.save();
    return 'sent';
  }

  async verifyCode(email: string, code: string, mode: 'link' | 'signin'): Promise<AuthUser> {
    await this.tick();
    if (!OTP_RE.test(code) || code === '000000' || this.db.pending?.email !== email.trim() || this.db.pending.mode !== mode) {
      throw new ApiError(403, 'otp_expired', 'Token has expired or is invalid');
    }
    this.db.pending = null;
    if (mode === 'link') {
      const u = this.me_();
      u.email = email.trim();
      u.isAnonymous = false;
      this.save();
      return this.authUser(u);
    }
    const target = this.byEmail(email);
    if (!target) throw new ApiError(403, 'otp_expired', 'Token has expired or is invalid');
    this.db.session = target.id;
    this.save();
    return this.authUser(target);
  }

  async signOut(): Promise<void> {
    this.db.session = null;
    this.save();
  }

  /* ------------------------------------------------------------------- api */

  async getQuestionnaire(): Promise<QuestionnaireDTO> {
    await this.tick();
    return toQuestionnaireDTO(DOC);
  }

  async me(): Promise<MeDTO> {
    await this.tick();
    const u = this.me_();
    return { user: this.authUser(u), profile: u.profile, response: u.response && this.withProgress(u.response) };
  }

  async start(): Promise<MeDTO> {
    await this.tick();
    const u = this.me_();
    u.response ??= {
      id: crypto.randomUUID(), version: DOC.version, status: 'in_progress', currentQuestionKey: null,
      startedAt: new Date().toISOString(), submittedAt: null, lockedAt: null, answers: {},
      progress: { answered: 0, total: DOC.questions.length }, result: null,
    };
    this.save();
    return { user: this.authUser(u), profile: u.profile, response: this.withProgress(u.response) };
  }

  private ownResponse(id: string): ResponseDTO {
    const r = this.me_().response;
    if (!r || r.id !== id) throw new ApiError(404, 'not_found', 'response_not_found');
    return r;
  }

  private withProgress(r: ResponseDTO): ResponseDTO {
    r.progress = { answered: Object.keys(r.answers).length, total: DOC.questions.length };
    return r;
  }

  private picks(r: ResponseDTO): Picks {
    const out: Picks = {};
    for (const [k, a] of Object.entries(r.answers)) out[k] = { options: a.options, scale: a.scale };
    return out;
  }

  async saveAnswer(responseId: string, questionKey: string, body: AnswerBody): Promise<SaveAnswerResultDTO> {
    await this.tick();
    const r = this.ownResponse(responseId);
    if (r.lockedAt) throw new ApiError(409, 'locked', 'response_locked');
    const q = DOC.questions.find((x) => x.key === questionKey);
    if (!q) throw new ApiError(404, 'not_found', 'question_not_found');
    if (body.next != null && !DOC.questions.some((x) => x.key === body.next)) throw invalid('unknown_next_question');

    let answer: AnswerDTO;
    if (q.kind === 'scale') {
      const s = q.scale!;
      if (body.scale == null || body.options) throw invalid('scale_value_required');
      if (body.scale < s.min || body.scale > s.max || (body.scale - s.min) % s.step !== 0) throw invalid('scale_out_of_range');
      answer = { options: [], scale: body.scale, updatedAt: new Date().toISOString() };
    } else {
      const opts = body.options ?? [];
      const min = q.kind === 'multi' ? (q.minSelect ?? 1) : 1;
      const max = q.kind === 'multi' ? (q.maxSelect ?? 1) : 1;
      if (body.scale != null) throw invalid('options_required');
      if (opts.length < min || opts.length > max) throw invalid('wrong_number_of_options');
      if (new Set(opts).size !== opts.length) throw invalid('duplicate_options');
      if (opts.some((k) => !q.options?.some((o) => o.key === k))) throw invalid('unknown_option');
      answer = { options: opts, scale: null, updatedAt: new Date().toISOString() };
    }
    r.answers[questionKey] = answer;
    if (body.next !== undefined) r.currentQuestionKey = body.next;
    if (r.status === 'submitted') r.result = computeResult(DOC, this.picks(r));
    this.withProgress(r);
    this.save();
    return { status: r.status, currentQuestionKey: r.currentQuestionKey, progress: r.progress, result: r.result };
  }

  async setProgress(responseId: string, questionKey: string): Promise<void> {
    await this.tick();
    const r = this.ownResponse(responseId);
    if (!DOC.questions.some((x) => x.key === questionKey)) throw new ApiError(404, 'not_found', 'question_not_found');
    r.currentQuestionKey = questionKey;
    this.save();
  }

  async submit(responseId: string): Promise<ResponseDTO> {
    await this.tick();
    const u = this.me_();
    const r = this.ownResponse(responseId);
    const missing = DOC.questions.filter((q) => q.required !== false && !r.answers[q.key]).map((q) => q.key);
    if (missing.length) throw new ApiError(412, 'incomplete', 'response_incomplete', { missing });
    const p = u.profile ?? emptyProfile();
    const profileMissing = [
      (u.isAnonymous || !u.email) && 'account.email',
      !p.displayName && 'profile.displayName',
      !p.citySlug && !p.cityOther && 'profile.city',
      !p.ageBracket && 'profile.ageBracket',
      !p.gender && 'profile.gender',
      !p.languages.length && 'profile.languages',
      !p.whatsapp && 'profile.whatsapp',
      p.rulesVersion !== RULES_VERSION && 'profile.rules',
    ].filter((x): x is string => Boolean(x));
    if (profileMissing.length) throw new ApiError(412, 'incomplete', 'profile_incomplete', { missing: profileMissing });

    r.status = 'submitted';
    r.submittedAt ??= new Date().toISOString();
    r.currentQuestionKey = null;
    r.result = computeResult(DOC, this.picks(r));
    this.withProgress(r);
    this.save();
    return r;
  }

  async patchProfile(patch: ProfilePatch): Promise<ProfileDTO> {
    await this.tick();
    const u = this.me_();
    const p = (u.profile ??= emptyProfile());
    if (patch.citySlug && patch.cityOther) throw invalid('city_conflict');
    if (patch.displayName !== undefined) {
      if (!isValidName(patch.displayName)) throw invalid('invalid_name');
      p.displayName = cleanName(patch.displayName);
    }
    if (patch.citySlug !== undefined) {
      if (patch.citySlug && (!CITY_SLUG_RE.test(patch.citySlug) || !DOC.cities.some((c) => c.slug === patch.citySlug))) {
        throw invalid('unknown_city');
      }
      p.citySlug = patch.citySlug;
      if (patch.citySlug) p.cityOther = null;
    }
    if (patch.cityOther !== undefined) {
      p.cityOther = patch.cityOther?.trim() || null;
      if (p.cityOther) p.citySlug = null;
    }
    if (patch.ageBracket !== undefined) p.ageBracket = patch.ageBracket;
    if (patch.gender !== undefined) p.gender = patch.gender;
    if (patch.tablePref !== undefined) p.tablePref = patch.tablePref;
    if (!showsTablePref(p.gender as Gender | null)) p.tablePref = null;
    if (patch.languages !== undefined) {
      if (patch.languages.some((l) => !(LANGUAGES as readonly string[]).includes(l))) throw invalid('invalid_value');
      p.languages = [...new Set(patch.languages)];
    }
    if (patch.whatsapp !== undefined) {
      if (!E164_RE.test(patch.whatsapp)) throw invalid('invalid_value');
      p.whatsapp = patch.whatsapp;
    }
    if (patch.acceptRules) {
      p.rulesVersion = RULES_VERSION;
      p.rulesAcceptedAt = new Date().toISOString();
    }
    this.save();
    return p;
  }

  async deleteMe(): Promise<void> {
    await this.tick();
    const u = this.me_();
    delete this.db.users[u.id];
    this.db.session = null;
    this.save();
  }
}
