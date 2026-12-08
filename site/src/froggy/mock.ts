/**
 * In-browser mock backend — the same contract as the Edge Function, persisted in localStorage.
 * For `vite dev` without Supabase and for E2E tests (VITE_FROGGY_MOCK=1). Never in production
 * builds unless explicitly enabled.
 *
 *   · any 6-digit code verifies, except 000000 (→ invalid code)
 *   · taken@example.com (or any email already used in this browser) behaves like an existing account
 *   · a stored response to an older questionnaire version becomes `previous` (as on the server)
 */
import content from '@content/questionnaire.vibe.v2.json';
import type {
  AnswerDTO, MeDTO, PreviousResponseDTO, ProfileDTO, ProfilePatch, QuestionDTO, QuestionnaireDTO, ResponseDTO,
  SaveAnswerResultDTO,
} from '@shared/contract.ts';
import {
  CITY_SLUG_RE, E164_RE, LANGUAGES, OTP_RE, RULES_VERSION, cleanName, isValidName, showsTablePref,
  type Gender,
} from '@shared/rules.ts';
import {
  ApiError, type AnswerBody, type AuthUser, type Backend, type EmailCodeResult, type SignInCodeResult,
} from './backend.ts';
import { choiceProblem, cleanText, normaliseSearch } from './answers.ts';
import { computeResult, isMultiKind, type ContentDoc, type Picks } from './scoring.ts';

const DOC = content as unknown as ContentDoc;
const REQUIRED = DOC.questions.filter((q) => q.required !== false).map((q) => q.key);
const KEY = 'whoshowz-froggy-mock';

interface MockUser {
  id: string;
  email: string | null;
  isAnonymous: boolean;
  profile: ProfileDTO | null;
  response: ResponseDTO | null;
  /** A submitted response to an older questionnaire version. */
  previous?: ResponseDTO | null;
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
      required: q.required !== false,
      minSelect: isMultiKind(q.kind) ? (q.minSelect ?? 1) : q.kind === 'scale' ? 0 : 1,
      maxSelect: isMultiKind(q.kind) ? (q.maxSelect ?? 1) : q.kind === 'scale' ? 0 : 1,
      allowCustom: Boolean(q.allowCustom),
      maxLength: q.maxLength ?? (q.kind === 'text' || q.kind === 'search' ? 80 : null),
      placeholder: q.placeholder ?? null,
      help: q.help ?? null,
      skipLabel: q.skipLabel ?? null,
      featured: q.featured ?? [],
      scale: q.scale
        ? { min: q.scale.min, max: q.scale.max, step: q.scale.step, initial: q.scale.initial, left: q.scale.left, right: q.scale.right, reactions: q.scale.reactions }
        : null,
      reaction: q.reaction ?? null,
      options: (q.options ?? []).map((o) => ({
        key: o.key, label: o.label, emoji: o.emoji ?? null, reaction: o.reaction ?? null, action: o.action ?? null,
        meta: o.meta && Object.keys(o.meta).length ? o.meta : null, exclusive: Boolean(o.exclusive), group: o.group ?? null,
      })),
    })),
    cities: [...doc.cities].sort((a, b) => a.sort - b.sort).map(({ slug, name, status }) => ({ slug, name, status })),
  };
}

const invalid = (message: string) => new ApiError(422, 'validation_failed', message);
const QUESTIONS: ReadonlyMap<string, QuestionDTO> = new Map(toQuestionnaireDTO(DOC).questions.map((q) => [q.key, q]));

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

  /** A response to an older version: a submitted one is kept as `previous`, an unfinished one dropped. */
  private upgrade(u: MockUser): void {
    if (!u.response || u.response.version === DOC.version) return;
    if (u.response.status === 'submitted') u.previous = u.response;
    u.response = null;
    this.save();
  }

  private previousOf(u: MockUser): PreviousResponseDTO | null {
    const p = u.previous;
    if (!p || p.status !== 'submitted' || u.response?.status === 'submitted') return null;
    return { id: p.id, version: p.version, submittedAt: p.submittedAt ?? p.startedAt, result: p.result };
  }

  private state(u: MockUser): MeDTO {
    return { user: this.authUser(u), profile: u.profile, response: u.response && this.withProgress(u.response), previous: this.previousOf(u) };
  }

  async me(): Promise<MeDTO> {
    await this.tick();
    const u = this.me_();
    this.upgrade(u);
    return this.state(u);
  }

  async start(): Promise<MeDTO> {
    await this.tick();
    const u = this.me_();
    this.upgrade(u);
    u.response ??= {
      id: crypto.randomUUID(), version: DOC.version, status: 'in_progress', currentQuestionKey: null,
      startedAt: new Date().toISOString(), submittedAt: null, lockedAt: null, answers: {},
      progress: { answered: 0, total: REQUIRED.length }, result: null,
    };
    this.save();
    return this.state(u);
  }

  private ownResponse(id: string): ResponseDTO {
    const r = this.me_().response;
    if (!r || r.id !== id) throw new ApiError(404, 'not_found', 'response_not_found');
    return r;
  }

  /** As on the server: progress counts the required questions. */
  private withProgress(r: ResponseDTO): ResponseDTO {
    r.progress = { answered: REQUIRED.filter((k) => k in r.answers).length, total: REQUIRED.length };
    return r;
  }

  private picks(r: ResponseDTO): Picks {
    const out: Picks = {};
    for (const [k, a] of Object.entries(r.answers)) out[k] = { options: a.options, scale: a.scale, custom: a.custom ?? [] };
    return out;
  }

  async saveAnswer(responseId: string, questionKey: string, body: AnswerBody): Promise<SaveAnswerResultDTO> {
    await this.tick();
    const r = this.ownResponse(responseId);
    if (r.lockedAt) throw new ApiError(409, 'locked', 'response_locked');
    const q = DOC.questions.find((x) => x.key === questionKey);
    if (!q) throw new ApiError(404, 'not_found', 'question_not_found');
    if (body.next != null && !DOC.questions.some((x) => x.key === body.next)) throw invalid('unknown_next_question');

    // the same rules (and messages) as api.save_answer
    const dto = QUESTIONS.get(q.key)!;
    const now = new Date().toISOString();
    const blank = { options: [] as string[], scale: null, text: null, custom: [] as string[], skipped: false, updatedAt: now };
    const hasInput = body.options !== undefined || body.custom !== undefined || body.scale !== undefined || body.text !== undefined;
    let answer: AnswerDTO;
    if (body.skip) {
      if (q.required !== false) throw invalid('answer_required');
      if (hasInput) throw invalid('skip_conflict');
      answer = { ...blank, skipped: true };
    } else if (q.kind === 'scale') {
      const s = q.scale!;
      if (body.scale == null || body.options || body.text !== undefined) throw invalid('scale_value_required');
      if (body.scale < s.min || body.scale > s.max || (body.scale - s.min) % s.step !== 0) throw invalid('scale_out_of_range');
      answer = { ...blank, scale: body.scale };
    } else if (q.kind === 'text') {
      if (body.options || body.custom || body.scale != null) throw invalid('text_required');
      const text = cleanText(body.text);
      if (!text) throw invalid('text_required');
      if (text.length > (dto.maxLength ?? 80)) throw invalid('text_too_long');
      answer = { ...blank, text };
    } else {
      if (body.scale != null || body.text !== undefined) throw invalid('options_required');
      const keys = body.options ?? [];
      if (new Set(keys).size !== keys.length) throw invalid('duplicate_options');
      if (keys.some((k) => !dto.options.some((o) => o.key === k))) throw invalid('unknown_option');
      if (body.custom?.length && !(q.kind === 'search' && q.allowCustom)) throw invalid('custom_not_allowed');
      if (body.custom?.some((c) => (cleanText(c)?.length ?? 0) > (dto.maxLength ?? 80))) throw invalid('custom_too_long');
      const { options, custom } = q.kind === 'search' ? normaliseSearch(dto, keys, body.custom ?? []) : { options: keys, custom: [] };
      const total = options.length + custom.length;
      if (total < Math.max(dto.minSelect, 1) || total > dto.maxSelect) throw invalid('selection_count_invalid');
      const problem = choiceProblem(dto, options);
      if (problem) throw invalid(problem);
      answer = { ...blank, options, custom };
    }
    r.answers[questionKey] = answer;
    if (body.next !== undefined) r.currentQuestionKey = body.next;
    if (r.status === 'submitted') r.result = computeResult(DOC, this.picks(r));
    this.withProgress(r);
    this.save();
    return { status: r.status, currentQuestionKey: r.currentQuestionKey, progress: r.progress, result: r.result, answer };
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
