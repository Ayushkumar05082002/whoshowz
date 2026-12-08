/**
 * Froggy's controller: owns the session, the flow state and the save queue, and renders one
 * step at a time into the shell. Pure flow logic lives in machine.ts, copy in script.ts.
 */
import type {
  CityDTO, MeDTO, OptionDTO, PreviousResponseDTO, ProfileDTO, ProfilePatch, QuestionDTO, QuestionnaireDTO, ResultDTO,
  SaveAnswerResultDTO,
} from '@shared/contract.ts';
import {
  AGE_BRACKETS, CITY_OTHER_MAX, EMAIL_MAX, GENDERS, LANGUAGES, MAX_LANGUAGES, NAME_MAX, RULES_VERSION,
  TABLE_PREFS, isValidEmail, isValidName, cleanName, toE164,
  type AgeBracket, type Gender, type Language, type TablePref,
} from '@shared/rules.ts';
import { confetti } from '../shared/confetti.ts';
import { h, plain, reducedMotion, rich } from '../shared/dom.ts';
import { writeHandoff } from '../shared/handoff.ts';
import { toast } from '../shared/toast.ts';
import {
  answerText, bodyOf, cleanText, fromBody, fromDTO, isOptional, matchOption, normaliseSearch, optionMetaLine, sameAnswer,
  searchOptions, titleKey, type LocalAnswer,
} from './answers.ts';
import { ApiError, isApiError, missingFrom, type Backend } from './backend.ts';
import { ConfigError } from './config.ts';
import {
  entryStep, flowSteps, frontier, isChapter, isQuestion, isSatisfied, keyOf, nextAfter, nextInOrder,
  prevOf, progressOf, questionNumber, stepForMissing, type FlowState, type StepId,
} from './machine.ts';
import { FROG_SOURCES, Froggy } from './mascot/froggy.ts';
import {
  AGE_LABELS, GENDER_LABELS, LANGUAGE_LABELS, LINES, TABLE_PREF_LABELS, cityName, fill, pick,
} from './script.ts';
import { SyncQueue, type Job, type SyncStatus } from './sync.ts';
import {
  actions, multiChoice, otpField, rulesList, scaleInput, searchPicker, singleChoice, skipRow, textField, thisOrThat,
  type ChoiceItem, type SearchItem, type SkipOption,
} from './ui/controls.ts';
import { SKY_SOURCES, buildShell, type Shell } from './ui/shell.ts';
import { offsetIn, type Token } from './ui/thread.ts';

export interface OpenOptions {
  source?: string;
  /** City slug picked on the landing page ('other' = not listed). */
  city?: string;
  returnFocus?: HTMLElement;
  /**
   * For pages that stay put after the quiz (/events/): the done button closes Froggy and calls
   * this once the dialog's history entry is gone. Without it, done hands off to /events/.
   */
  onDone?: (done: FroggyDone) => void;
  /** The done button's label when `onDone` is set (e.g. "back to friday's dinner →"). */
  doneLabel?: string;
}

/** What the quiz hands back to the page that opened it. */
export interface FroggyDone {
  name: string | null;
  result: ResultDTO | null;
  profile: ProfileDTO;
}

/** Where "show me my tables" goes. */
export const EVENTS_PATH = '/events/';

interface Carry {
  /** The user's answer, echoed as a "me" bubble. */
  me?: string;
  /** Froggy's reaction to it. */
  reaction?: string | null;
  action?: string | null;
}

const IDLE_NUDGE_MS = 25_000;

let eventsPrefetched = false;
/** Warms /events/ while the reveal plays, so "show me my tables" opens straight away. */
function prefetchEvents(): void {
  if (eventsPrefetched || location.pathname.startsWith(EVENTS_PATH)) return;
  eventsPrefetched = true;
  document.head.append(h('link', { attrs: { rel: 'prefetch', href: EVENTS_PATH } }));
}

const emptyProfile = (): ProfileDTO => ({
  displayName: null, citySlug: null, cityOther: null, ageBracket: null, gender: null,
  tablePref: null, languages: [], whatsapp: null, rulesVersion: null, rulesAcceptedAt: null,
});

export class FroggyApp {
  private shell: Shell | null = null;
  private frog: Froggy | null = null;
  private questionnaire: Promise<QuestionnaireDTO> | null = null;
  private state: FlowState | null = null;
  private responseId: string | null = null;
  private result: ResultDTO | null = null;
  /** Took an older version of the quiz and hasn't submitted this one: that result still counts. */
  private previous: PreviousResponseDTO | null = null;
  private locked = false;
  private queue: SyncQueue | null = null;
  private step: StepId = 'welcome';
  private mode: 'flow' | 'edit' = 'flow';
  private walking = false;
  private emailMode: 'link' | 'signin' = 'link';
  /** Froggy's unticked "email me about new tables" box; saved once the email code is verified. */
  private newsOptIn = false;
  private token: Token = { cancelled: false };
  private isOpen = false;
  private pushedHistory = false;
  private returnFocus: HTMLElement | null = null;
  private landingCity: string | null = null;
  private idleTimer: ReturnType<typeof setTimeout> | undefined;
  private nudged = false;
  private syncHideTimer: ReturnType<typeof setTimeout> | undefined;
  private leanFrame = 0;
  private wiping = false;
  private onDone: OpenOptions['onDone'] | null = null;
  private doneLabel: string | null = null;
  private doneCard: HTMLElement | null = null;
  private leaving = false;

  constructor(private readonly backend: Backend) {}

  /* ================================================================ public */

  /** Warm caches on intent: images + the questionnaire request. */
  prefetch(): void {
    void this.loadQuestionnaire().catch(() => {});
    const wide = matchMedia('(min-width: 900px)').matches;
    const portrait = matchMedia('(orientation: portrait) and (max-width: 899px)').matches;
    for (const src of [wide || devicePixelRatio > 2 ? FROG_SOURCES.webp768 : FROG_SOURCES.webp480, portrait ? SKY_SOURCES.skyPortrait : SKY_SOURCES.sky1280]) {
      const img = new Image();
      img.decoding = 'async';
      img.src = src;
    }
  }

  async open(opts: OpenOptions = {}): Promise<void> {
    if (this.isOpen) return;
    const shell = this.mount();
    this.isOpen = true;
    this.returnFocus = opts.returnFocus ?? (document.activeElement as HTMLElement | null);
    if (opts.city) this.landingCity = opts.city;
    this.onDone = opts.onDone ?? null;
    this.doneLabel = opts.doneLabel ?? null;

    if (location.hash === '#save-my-seat') history.replaceState(history.state, '', location.pathname + location.search);
    history.pushState({ froggy: true }, '');
    this.pushedHistory = true;

    document.documentElement.classList.add('fg-lock');
    shell.dialog.showModal();
    shell.dialog.classList.add('is-open');
    this.frog!.start();
    void this.frog!.enter();

    const token = this.newToken();
    shell.thread.clear();
    shell.controls.replaceChildren();
    try {
      await this.boot();
      if (token.cancelled) return;
      await this.go(this.entry());
    } catch (err) {
      if (token.cancelled) return;
      this.showBootError(err);
    }
  }

  close(fromHistory = false): void {
    if (!this.isOpen || !this.shell) return;
    this.isOpen = false;
    this.newToken();
    clearTimeout(this.idleTimer);
    this.frog?.stop();
    const { dialog } = this.shell;
    dialog.classList.remove('is-open');
    dialog.close();
    document.documentElement.classList.remove('fg-lock');
    if (!fromHistory && this.pushedHistory && history.state?.froggy) history.back();
    this.pushedHistory = false;
    this.returnFocus?.focus?.({ preventScroll: true });
    const started = this.state && (Object.keys(this.state.answers).length > 0 || this.state.profile.displayName);
    if (started && !this.state?.submitted) toast(LINES.closeSaved, 3600);
    void this.queue?.flush(4000);
  }

  /* ============================================================== plumbing */

  private mount(): Shell {
    if (this.shell) return this.shell;
    const shell = buildShell();
    this.shell = shell;
    this.frog = new Froggy({ onPoke: (n) => this.onPoke(n) });
    shell.stage.prepend(this.frog.el);
    document.body.append(shell.dialog);

    shell.close.addEventListener('click', () => this.close());
    shell.back.addEventListener('click', () => this.back());
    shell.dialog.addEventListener('cancel', (e) => {
      e.preventDefault();
      this.close();
    });
    shell.dialog.addEventListener('keydown', (e) => this.onKey(e));
    for (const ev of ['pointerdown', 'keydown', 'input'] as const) {
      shell.dialog.addEventListener(ev, () => this.resetIdle(), { passive: true });
    }
    shell.dialog.addEventListener(
      'pointermove',
      (e) => {
        if (this.leanFrame) return;
        this.leanFrame = requestAnimationFrame(() => {
          this.leanFrame = 0;
          this.frog?.lookAt(e.clientX, e.clientY);
        });
      },
      { passive: true },
    );
    addEventListener('popstate', () => {
      if (this.isOpen) this.close(true);
    });
    // Back from /events/ can restore this page from the bfcache with the dialog still open
    addEventListener('pageshow', (e) => {
      this.leaving = false;
      if (e.persisted && this.isOpen) this.close(true);
    });
    addEventListener('online', () => this.queue?.wake());
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) this.queue?.wake();
    });
    return shell;
  }

  private loadQuestionnaire(): Promise<QuestionnaireDTO> {
    this.questionnaire ??= this.backend.getQuestionnaire().catch((e: unknown) => {
      this.questionnaire = null;
      throw e;
    });
    return this.questionnaire;
  }

  private newToken(): Token {
    this.token.cancelled = true;
    this.token = { cancelled: false };
    return this.token;
  }

  /** Loads the questionnaire and, if this browser has a session, the user's saved state. */
  private async boot(): Promise<void> {
    this.wiping = false;
    const [q, user] = await Promise.all([this.loadQuestionnaire(), this.backend.restoreSession()]);
    if (this.state && this.state.questionnaire === q && user && this.queue) return; // re-opened
    const me = user ? await this.backend.me() : null;
    this.adopt(q, me);
    if (user) this.attachQueue(user.id);
    this.shell!.progress.setCheckpoints(this.checkpoints());
  }

  private adopt(q: QuestionnaireDTO, me: MeDTO | null): void {
    const answers: FlowState['answers'] = {};
    for (const [k, a] of Object.entries(me?.response?.answers ?? {})) answers[k] = fromDTO(a);
    this.state = {
      questionnaire: q,
      profile: { ...emptyProfile(), ...(me?.profile ?? {}) },
      answers,
      user: { isAnonymous: me?.user.isAnonymous ?? true, email: me?.user.email ?? null },
      pendingEmail: null,
      submitted: me?.response?.status === 'submitted',
    };
    this.responseId = me?.response?.id ?? null;
    this.result = me?.response?.result ?? null;
    this.previous = me?.previous ?? null;
    this.locked = Boolean(me?.response?.lockedAt);
  }

  /** The result that counts right now: this version's once submitted, else an older one's. */
  private currentResult(): ResultDTO | null {
    return this.state?.submitted ? this.result : (this.previous?.result ?? this.result);
  }

  /** Has an older quiz that counts, and hasn't finished this one. */
  private get legacy(): boolean {
    return this.previous != null && !this.state?.submitted;
  }

  private attachQueue(userId: string): void {
    this.queue = new SyncQueue({
      storage: localStorage,
      storageKey: `whoshowz-froggy-queue:${userId}`,
      run: (job) => this.runJob(job),
      onStatus: (s, n) => this.showSync(s, n),
      onRejected: (job, err) => this.onRejected(job, err),
      onSaved: (job, res) => {
        if (job.kind !== 'answer' || !res || typeof res !== 'object') return;
        const saved = res as Partial<SaveAnswerResultDTO>;
        if ('result' in saved) this.result = saved.result ?? this.result;
        // own titles that match a listed one come back as picks: show what was stored, unless
        // the person has changed that answer again since
        const s = this.state;
        if (saved.answer && s && job.responseId === this.responseId && sameAnswer(s.answers[job.key], fromBody(job.body))) {
          s.answers[job.key] = fromDTO(saved.answer);
        }
      },
    });
    // replay saves this browser never confirmed (tab closed mid-save) into the local view
    for (const job of this.queue.snapshot()) this.applyLocally(job);
    this.queue.wake();
  }

  private runJob(job: Job): Promise<unknown> {
    switch (job.kind) {
      case 'answer':
        return this.backend.saveAnswer(job.responseId, job.key, job.body);
      case 'progress':
        return this.backend.setProgress(job.responseId, job.key);
      case 'profile':
        return this.backend.patchProfile(job.patch).then((p) => {
          if (this.state) this.state.profile = { ...this.state.profile, ...p };
          return p;
        });
    }
  }

  private applyLocally(job: Job): void {
    if (!this.state) return;
    if (job.kind === 'answer' && job.responseId === this.responseId) {
      this.state.answers[job.key] = fromBody(job.body);
    } else if (job.kind === 'profile') {
      this.mergeProfile(job.patch);
    }
  }

  private mergeProfile(patch: ProfilePatch): void {
    if (!this.state) return;
    const p = this.state.profile;
    if (patch.displayName !== undefined) p.displayName = cleanName(patch.displayName);
    if (patch.citySlug !== undefined) {
      p.citySlug = patch.citySlug;
      if (patch.citySlug) p.cityOther = null;
    }
    if (patch.cityOther !== undefined) {
      p.cityOther = patch.cityOther;
      if (patch.cityOther) p.citySlug = null;
    }
    if (patch.ageBracket !== undefined) p.ageBracket = patch.ageBracket;
    if (patch.gender !== undefined) {
      p.gender = patch.gender;
      if (patch.gender === 'man') p.tablePref = null;
    }
    if (patch.tablePref !== undefined) p.tablePref = patch.tablePref;
    if (patch.languages !== undefined) p.languages = [...new Set(patch.languages)];
    if (patch.whatsapp !== undefined) p.whatsapp = patch.whatsapp;
    if (patch.acceptRules) {
      p.rulesVersion = RULES_VERSION;
      p.rulesAcceptedAt ??= new Date().toISOString();
    }
  }

  private saveProfile(patch: ProfilePatch): void {
    this.mergeProfile(patch);
    this.queue?.enqueue({ kind: 'profile', patch });
  }

  private onRejected(job: Job, err: ApiError): void {
    if (this.wiping) return; // the account is being deleted; late saves are meant to fail
    console.warn('[froggy] save rejected', job.kind, err.code, err.message, err.requestId ?? '');
    if (err.code === 'locked') {
      this.locked = true;
      toast(LINES.errLocked, 4200);
    } else if (err.status === 401) {
      toast(LINES.errGeneric);
    } else {
      toast(LINES.errGeneric);
    }
  }

  private showSync(s: SyncStatus, pending: number): void {
    const el = this.shell?.sync;
    if (!el) return;
    clearTimeout(this.syncHideTimer);
    el.textContent = LINES.sync[s];
    el.dataset.state = s;
    el.classList.add('show');
    if (s === 'idle' && pending === 0) this.syncHideTimer = setTimeout(() => el.classList.remove('show'), 2200);
  }

  /** Ensures there's a session + response to save into (first "let's go"). */
  private async ensureStarted(): Promise<void> {
    if (this.responseId && this.queue) return;
    const user = await this.backend.ensureSession();
    const me = await this.backend.start();
    const q = await this.loadQuestionnaire();
    const keep = this.state;
    this.adopt(q, me);
    if (keep && this.state) this.state.pendingEmail = keep.pendingEmail;
    this.attachQueue(user.id);
    if (this.landingCity && this.state && !this.state.profile.citySlug && !this.state.profile.cityOther) {
      const known = q.cities.some((c) => c.slug === this.landingCity);
      if (known) this.saveProfile({ citySlug: this.landingCity });
    }
  }

  /* ============================================================ navigation */

  private entry(): StepId {
    const s = this.state!;
    if (!this.responseId) return this.previous ? 'refresh' : 'welcome';
    if (s.submitted) return 'done';
    return entryStep(s);
  }

  private next(from: StepId): StepId {
    const s = this.state!;
    if (this.mode === 'edit') {
      // an edit can open a new gap (e.g. gender → women-only tables question); fill it first
      const gap = flowSteps(s.questionnaire).find((x) => !isChapter(x) && !isSatisfied(x, s));
      return gap ?? 'review';
    }
    if (this.walking) {
      const n = nextInOrder(from, s);
      if (n === frontier(s) || !isSatisfied(n, s)) this.walking = false;
      return n;
    }
    return nextAfter(from, s);
  }

  private back(): void {
    if (!this.state) return;
    const prev = this.mode === 'edit' ? 'review' : this.step === 'signin' || this.step === 'signinOtp' ? 'welcome' : prevOf(this.step, this.state);
    if (!prev) return;
    if (prev === 'review') this.mode = 'flow';
    this.walking = false;
    if (isQuestion(prev) && this.responseId) this.queue?.enqueue({ kind: 'progress', responseId: this.responseId, key: keyOf(prev) });
    void this.go(prev);
  }

  private canGoBack(step: StepId): boolean {
    if (!this.state) return false;
    if (this.mode === 'edit') return step !== 'review';
    if (step === 'signin' || step === 'signinOtp') return true;
    if (['welcome', 'resume', 'refresh', 'submit', 'done', 'review', 'underage'].includes(step)) return false;
    return prevOf(step, this.state) !== null;
  }

  private updateChrome(step: StepId): void {
    const shell = this.shell!;
    shell.back.hidden = !this.canGoBack(step);
    const s = this.state;
    if (!s) return;
    const v = progressOf(step, s);
    const n = questionNumber(step, s);
    const total = s.questionnaire.questions.length;
    shell.progress.set(v, n ? `question ${n} of ${total}` : v >= 1 ? 'all done' : `${Math.round(v * 100)}% done`);
    shell.dialog.dataset.step = isQuestion(step) ? 'question' : isChapter(step) ? 'chapter' : step;
  }

  private checkpoints(): number[] {
    const s = this.state;
    if (!s) return [];
    const all = flowSteps(s.questionnaire);
    const counted = all.filter((x) => !isChapter(x) && x !== 'otp');
    const at = (step: StepId) => counted.indexOf(step) / counted.length;
    const chapterStarts = all.filter(isChapter).slice(1).map((c) => all[all.indexOf(c) + 1]!);
    return [...chapterStarts.map(at), at('city'), at('whatsapp'), 1];
  }

  /** Renders a step: optional echo + reaction, then the step's own lines and controls. */
  private async go(step: StepId, carry: Carry = {}): Promise<void> {
    const shell = this.shell!;
    const token = this.newToken();
    this.step = step;
    this.nudged = false;
    shell.thread.clear();
    shell.controls.replaceChildren();
    this.updateChrome(step);

    if (carry.me) shell.thread.me(carry.me);
    if (carry.reaction) {
      void this.frog!.play(carry.action ?? 'hop');
      await shell.thread.froggy(carry.reaction, token, { small: true });
      if (token.cancelled) return;
    }
    try {
      await this.render(step, token);
    } catch (err) {
      if (!token.cancelled) this.showError(err, () => void this.go(step));
    }
    if (!token.cancelled) this.resetIdle();
  }

  private async render(step: StepId, t: Token): Promise<void> {
    if (isQuestion(step)) return this.renderQuestion(keyOf(step), t);
    if (isChapter(step)) return this.renderChapter(keyOf(step), t);
    switch (step) {
      case 'welcome': return this.renderWelcome(t);
      case 'resume': return this.renderResume(t);
      case 'refresh': return this.renderRefresh(t);
      case 'name': return this.renderName(t);
      case 'city': return this.renderCity(t);
      case 'age': return this.renderAge(t);
      case 'underage': return this.renderUnderage(t);
      case 'gender': return this.renderGender(t);
      case 'tablePref': return this.renderTablePref(t);
      case 'languages': return this.renderLanguages(t);
      case 'whatsapp': return this.renderWhatsapp(t);
      case 'email': return this.renderEmail(t, 'link');
      case 'signin': return this.renderEmail(t, 'signin');
      case 'otp':
      case 'signinOtp': return this.renderOtp(t);
      case 'rules': return this.renderRules(t);
      case 'submit': return this.renderSubmit(t);
      case 'done': return this.renderDone(t);
      case 'review': return this.renderReview(t);
      default: return this.go(frontier(this.state!));
    }
  }

  /* ================================================================= steps */

  private vars(extra: Record<string, string | number | null | undefined> = {}) {
    return { name: this.state?.profile.displayName ?? null, ...extra };
  }

  private say(text: string, t: Token, opts?: { small?: boolean; action?: string | null }): Promise<HTMLElement | null> {
    if (opts?.action) void this.frog!.play(opts.action);
    return this.shell!.thread.froggy(text, t, { small: opts?.small });
  }

  /** The question line. Resolves with the heading id (for aria-labelledby), or null if cancelled. */
  private async ask(text: string, t: Token, action?: string | null): Promise<string | null> {
    if (action) void this.frog!.play(action);
    const bubble = await this.shell!.thread.froggy(text, t, { prompt: true });
    return bubble?.dataset.promptId ?? null;
  }

  private controls(node: HTMLElement, focus: 'heading' | 'input' | 'first' = 'heading'): void {
    const c = this.shell!.controls;
    c.replaceChildren(node);
    node.classList.add('fg-enter');
    requestAnimationFrame(() => {
      const target =
        focus === 'input'
          ? c.querySelector<HTMLElement>('input:not([type=hidden])')
          : focus === 'first'
            ? c.querySelector<HTMLElement>('button, input')
            : this.shell!.thread.el.querySelector<HTMLElement>('.fg-q');
      target?.focus({ preventScroll: true });
      this.reveal();
    });
  }

  /**
   * Scrolls the chat so the new controls are on screen, but never so far that the start of
   * Froggy's current turn (the question, ideally) scrolls out of the top.
   */
  private reveal(): void {
    const { chat, thread, controls } = this.shell!;
    if (chat.scrollHeight <= chat.clientHeight) return;
    const turn = [...thread.el.children] as HTMLElement[];
    const lastMe = turn.findLastIndex((el) => el.classList.contains('fg-me'));
    const anchor = thread.el.querySelector<HTMLElement>('.fg-prompt') ?? turn[lastMe + 1] ?? turn[0] ?? controls;
    const wantBottom = offsetIn(chat, controls) + controls.offsetHeight + 16 - chat.clientHeight;
    const maxTop = offsetIn(chat, anchor) - 12;
    const top = Math.max(0, Math.min(wantBottom, maxTop));
    if (Math.abs(top - chat.scrollTop) > 2) chat.scrollTo({ top, behavior: reducedMotion() ? 'auto' : 'smooth' });
  }

  private async renderWelcome(t: Token): Promise<void> {
    const s = this.state!;
    const [hi, getToKnow] = LINES.greeting;
    if (!(await this.say(hi, t, { action: 'enter' }))) return;
    if (!(await this.say(getToKnow, t, { action: 'love' }))) return;
    const city = this.landingCity;
    if (city && city !== 'other') {
      const known = s.questionnaire.cities.find((c) => c.slug === city);
      if (known && !(await this.say(pick(LINES.repping, { city: cityName(known.slug, null, s.questionnaire.cities) }), t, { small: true, action: 'party' }))) return;
    } else if (city === 'other') {
      if (!(await this.say(pick(LINES.reppingOther), t, { small: true }))) return;
    }
    if (t.cancelled) return;
    const meta = h('p', { class: 'fg-meta', text: fill(LINES.welcomeMeta, { minutes: s.questionnaire.estimatedMinutes, count: s.questionnaire.questions.length }) });
    const row = actions([
      { label: `${LINES.welcomeGo} 🚀`, onClick: () => void this.start(row, `${LINES.welcomeGo} 🚀`) },
      { label: LINES.welcomeSignIn, kind: 'link', onClick: () => void this.go('signin') },
    ]);
    this.controls(h('div', { class: 'fg-welcome' }, meta, row), 'first');
  }

  private async start(row: HTMLElement, echo: string): Promise<void> {
    row.querySelectorAll('button').forEach((b) => (b.disabled = true));
    row.setAttribute('aria-busy', 'true');
    try {
      await this.ensureStarted();
      void this.go(frontier(this.state!), { me: echo });
    } catch (err) {
      row.querySelectorAll('button').forEach((b) => (b.disabled = false));
      row.removeAttribute('aria-busy');
      toast(this.errorLine(err), 4200);
    }
  }

  private async renderResume(t: Token): Promise<void> {
    const s = this.state!;
    const target = frontier(s);
    if (!(await this.say(pick(LINES.resume, this.vars()), t, { action: 'double_hop' }))) return;
    const n = questionNumber(target, s);
    const where = n ? fill(LINES.resumeWhere, { n, total: s.questionnaire.questions.length }) : LINES.resumeBasics;
    if (!(await this.say(where, t))) return;
    const row = actions([
      { label: `${LINES.resumeGo} →`, onClick: () => void this.go(target) },
      { label: LINES.resumeTop, kind: 'ghost', onClick: () => { this.walking = true; void this.go('name'); } },
    ]);
    this.controls(row, 'first');
  }

  /** Took an older version of the quiz: offer the new questions (the old result counts meanwhile). */
  private async renderRefresh(t: Token): Promise<void> {
    const s = this.state!;
    if (!(await this.say(pick(LINES.refresh, this.vars()), t, { action: 'double_hop' }))) return;
    if (!(await this.say(fill(LINES.refreshWhat, { count: s.questionnaire.questions.length }), t, { action: 'idea' }))) return;
    if (!(await this.say(LINES.refreshKeep, t, { small: true }))) return;
    const row = actions([
      { label: `${LINES.refreshGo} 🚀`, onClick: () => void this.start(row, `${LINES.refreshGo} 🚀`) },
      { label: LINES.refreshLater, kind: 'ghost', onClick: () => void this.go('done', { me: LINES.refreshLater }) },
    ]);
    this.controls(row, 'first');
  }

  private async renderName(t: Token): Promise<void> {
    const id = await this.ask(LINES.askName, t, 'tilt');
    if (!id) return;
    const field = textField({
      label: LINES.askName,
      labelledBy: id,
      value: this.state!.profile.displayName,
      placeholder: LINES.namePlaceholder,
      autocomplete: 'given-name',
      maxLength: NAME_MAX,
      submitLabel: "that's me",
      validate: (v) => (isValidName(v) ? null : LINES.nameInvalid),
      onSubmit: (v) => {
        const name = cleanName(v);
        this.saveProfile({ displayName: name });
        void this.go(this.next('name'), { me: name, reaction: pick(LINES.nameReactions, { name }), action: 'love' });
      },
    });
    this.controls(field.el, 'input');
  }

  private async renderChapter(key: string, t: Token): Promise<void> {
    const q = this.state!.questionnaire;
    const i = q.chapters.findIndex((c) => c.key === key);
    const ch = q.chapters[i];
    if (!ch) return this.go(this.next(`chapter:${key}`));
    void this.frog!.play(ch.action);
    this.shell!.thread.block(
      h(
        'div',
        { class: 'fg-chapter' },
        h('p', { class: 'fg-kick', text: fill(LINES.chapterOf, { n: i + 1, total: q.chapters.length }) }),
        h('p', { class: 'fg-chapter-title' }, h('span', { text: ch.title }), ' ', h('span', { class: 'fg-chapter-emo', text: ch.emoji, attrs: { 'aria-hidden': 'true' } })),
      ),
    );
    // the intro starts "chapter 1: *your energy* ⚡ …" — the card already shows that part
    const intro = ch.intro.replace(/^(?:last )?chapter[^:]*:\s*\*[^*]+\*\s*\S*\s*/i, '') || ch.intro;
    if (!(await this.say(intro, t, { small: true }))) return;
    const go = pick(LINES.chapterGo);
    this.controls(actions([{ label: `${go} →`, onClick: () => void this.go(this.next(`chapter:${key}`), { me: go }) }]), 'first');
  }

  private question(key: string): QuestionDTO | undefined {
    return this.state!.questionnaire.questions.find((q) => q.key === key);
  }

  private async renderQuestion(key: string, t: Token): Promise<void> {
    const q = this.question(key);
    if (!q) return this.go(this.next(`q:${key}`));
    if (q.lead && !(await this.say(q.lead, t, { small: true, action: q.leadAction }))) return;
    const id = await this.ask(q.prompt, t, q.lead ? null : q.leadAction);
    if (!id) return;
    const current = this.state!.answers[key];
    const items: ChoiceItem[] = q.options.map((o) => ({
      key: o.key, label: o.label, emoji: o.emoji, selected: current?.options.includes(o.key), exclusive: o.exclusive, group: o.group,
    }));
    const skip: SkipOption | undefined = isOptional(q)
      ? { label: q.skipLabel ?? LINES.skipLabel, onSkip: () => this.answer(q, { options: [], scale: null, skipped: true }) }
      : undefined;
    const withSkip = (node: HTMLElement) => (skip ? h('div', { class: 'fg-optional' }, node, skipRow(skip)) : node);

    switch (q.kind) {
      case 'single':
        this.controls(withSkip(singleChoice({ items, labelledBy: id, layout: items.length > 4 ? 'grid' : 'list', onPick: (k) => this.answer(q, { options: [k], scale: null }) })));
        break;
      case 'this_or_that':
        this.controls(withSkip(thisOrThat({ items, labelledBy: id, onPick: (k) => this.answer(q, { options: [k], scale: null }) })));
        break;
      case 'multi':
        this.controls(
          multiChoice({
            items, labelledBy: id, min: q.minSelect, max: q.maxSelect,
            hint: fill(LINES.multiHint, { max: q.maxSelect }), submitLabel: LINES.multiGo, help: q.help, skip,
            onSubmit: (keys) => this.answer(q, { options: keys, scale: null }),
          }),
        );
        break;
      case 'search':
        this.controls(this.titlePicker(q, id, current, skip));
        break;
      case 'text': {
        const optional = isOptional(q);
        const field = textField({
          label: plain(q.prompt),
          labelledBy: id,
          value: current?.text ?? '',
          placeholder: q.placeholder ?? undefined,
          maxLength: q.maxLength ?? 80,
          help: q.help ?? undefined,
          type: 'text',
          submitLabel: LINES.textGo,
          skip,
          validate: (v) => (cleanText(v) ? null : optional ? LINES.textRequiredOptional : LINES.textRequired),
          onSubmit: (v) => this.answer(q, { options: [], scale: null, text: cleanText(v)! }),
        });
        this.controls(field.el, 'input');
        break;
      }
      case 'scale': {
        const sc = q.scale!;
        this.controls(
          withSkip(scaleInput({
            min: sc.min, max: sc.max, step: sc.step, value: current?.scale ?? sc.initial, left: sc.left, right: sc.right,
            labelledBy: id, submitLabel: LINES.scaleGo, onSubmit: (v) => this.answer(q, { options: [], scale: v }),
          })),
        );
        break;
      }
    }
  }

  /** Favourite movies & shows: search the list, or add your own. */
  private titlePicker(q: QuestionDTO, labelledBy: string, current: LocalAnswer | undefined, skip: SkipOption | undefined): HTMLElement {
    const byKey = new Map(q.options.map((o) => [o.key, o]));
    const item = (o: OptionDTO): SearchItem => ({ key: o.key, label: o.label, meta: optionMetaLine(o) });
    const listed = (keys: readonly string[]) => keys.map((k) => byKey.get(k)).filter((o): o is OptionDTO => o != null).map(item);
    const t = LINES.search;
    return searchPicker({
      labelledBy,
      min: q.minSelect,
      max: q.maxSelect,
      maxLength: q.maxLength ?? 80,
      allowCustom: Boolean(q.allowCustom),
      placeholder: q.placeholder ?? t.placeholder,
      help: q.help,
      featured: listed(q.featured ?? []),
      search: (text) => searchOptions(q.options, text).map(item),
      match: (text) => {
        const o = matchOption(q.options, text);
        return o ? item(o) : undefined;
      },
      clean: cleanText,
      sameTitle: (a, b) => titleKey(a) === titleKey(b),
      selected: listed(current?.options ?? []),
      custom: current?.custom ?? [],
      text: {
        hint: fill(t.hint, { max: q.maxSelect }),
        featured: t.featured,
        results: t.results,
        picks: t.picks,
        add: (title) => fill(t.add, { title }),
        none: t.none,
        full: fill(t.full, { max: q.maxSelect }),
        own: t.own,
        remove: (title) => fill(t.remove, { title }),
        added: (title) => fill(t.added, { title }),
        removed: (title) => fill(t.removed, { title }),
      },
      submitLabel: LINES.multiGo,
      skip,
      onSubmit: (p) => this.answer(q, { options: p.options, scale: null, ...(p.custom.length ? { custom: p.custom } : {}) }),
    });
  }

  private answer(q: QuestionDTO, given: LocalAnswer): void {
    const s = this.state!;
    if (this.locked) {
      toast(LINES.errLocked, 4200);
      void this.go('review');
      return;
    }
    // store what the server will: own titles that are in the list become picks
    const a: LocalAnswer = q.kind === 'search' && !given.skipped
      ? (({ options, custom }) => ({ options, scale: null, ...(custom.length ? { custom } : {}) }))(normaliseSearch(q, given.options, given.custom ?? []))
      : given;
    s.answers[q.key] = a;
    const nextStep = this.next(`q:${q.key}`);
    if (this.responseId) {
      this.queue?.enqueue({
        kind: 'answer',
        responseId: this.responseId,
        key: q.key,
        body: { ...bodyOf(a), ...(isQuestion(nextStep) ? { next: keyOf(nextStep) } : {}) },
      });
    }

    const scale = a.scale;
    let me: string;
    let reaction: string | null;
    let action: string | null;
    if (a.skipped) {
      me = `${q.skipLabel ?? LINES.skipLabel} ⏭️`;
      reaction = pick(LINES.skipReactions);
      action = 'wink';
    } else if (q.kind === 'text') {
      me = a.text ?? '';
      reaction = q.reaction?.text ?? null;
      action = q.reaction?.action ?? null;
    } else if (q.kind === 'scale' && scale != null && q.scale) {
      const pctv = Math.round(((scale - q.scale.min) / (q.scale.max - q.scale.min)) * 100);
      me = `🔋 ${pctv}%`;
      const bucket = q.scale.reactions.find((r) => scale <= r.upTo) ?? q.scale.reactions.at(-1);
      reaction = bucket?.text ?? null;
      action = bucket?.action ?? null;
    } else {
      const picked = a.options.map((k) => q.options.find((o) => o.key === k)).filter((o) => o != null);
      me = answerText(q, a, '');
      if ((q.kind === 'multi' || q.kind === 'search') && q.reaction) {
        reaction = q.reaction.text;
        action = q.reaction.action;
      } else {
        reaction = picked[0]?.reaction ?? null;
        action = picked[0]?.action ?? null;
      }
    }
    if (this.mode === 'edit') {
      reaction = pick(LINES.reviewSaved);
      action = 'starstruck';
    }
    void this.go(nextStep, { me, reaction, action });
  }

  /* ------------------------------------------------------------ basics */

  private async renderCity(t: Token): Promise<void> {
    const s = this.state!;
    const id = await this.ask(fill(LINES.askCity, this.vars()), t, 'think');
    if (!id) return;
    const badge = (c: CityDTO) => (c.status === 'live' ? 'live' : c.status === 'next' ? 'up next' : 'waitlist');
    const items: ChoiceItem[] = [
      ...s.questionnaire.cities.map((c) => ({ key: c.slug, label: c.name, emoji: c.status === 'live' ? '🟢' : '📍', badge: badge(c), selected: s.profile.citySlug === c.slug })),
      { key: '__other', label: LINES.cityOtherButton, emoji: '🗺️', selected: Boolean(s.profile.cityOther) },
    ];
    this.controls(
      singleChoice({
        items,
        labelledBy: id,
        onPick: (k) => {
          if (k === '__other') return void this.renderCityOther(t);
          const c = s.questionnaire.cities.find((x) => x.slug === k)!;
          this.saveProfile({ citySlug: c.slug, cityOther: null });
          const city = cityName(c.slug, null, s.questionnaire.cities);
          void this.go(this.next('city'), {
            me: `📍 ${c.name}`,
            reaction: fill(LINES.cityReaction[c.status], { city }),
            action: c.status === 'live' ? 'party' : c.status === 'next' ? 'double_hop' : 'hop',
          });
        },
      }),
    );
  }

  private async renderCityOther(t: Token): Promise<void> {
    const id = await this.ask(LINES.cityOtherPrompt, t);
    if (!id) return;
    const field = textField({
      label: LINES.cityOtherPrompt,
      labelledBy: id,
      value: this.state!.profile.cityOther,
      placeholder: LINES.cityOtherPlaceholder,
      autocomplete: 'address-level2',
      maxLength: CITY_OTHER_MAX,
      submitLabel: 'add it',
      validate: (v) => (v.trim().length >= 2 ? null : LINES.cityOtherPrompt),
      onSubmit: (v) => {
        const city = v.trim().replace(/\s+/g, ' ');
        this.saveProfile({ cityOther: city, citySlug: null });
        void this.go(this.next('city'), { me: `📍 ${city}`, reaction: fill(LINES.cityReaction.other, { city }), action: 'idea' });
      },
    });
    this.controls(field.el, 'input');
  }

  private async renderAge(t: Token): Promise<void> {
    const id = await this.ask(LINES.askAge, t, 'nerd');
    if (!id) return;
    const current = this.state!.profile.ageBracket;
    const items: ChoiceItem[] = [
      { key: 'under_18', label: LINES.ageUnder18, emoji: '🧃' },
      ...AGE_BRACKETS.map((a) => ({ key: a, label: AGE_LABELS[a], selected: current === a })),
    ];
    this.controls(
      singleChoice({
        items,
        labelledBy: id,
        layout: 'grid',
        onPick: (k) => {
          if (k === 'under_18') return void this.go('underage', { me: LINES.ageUnder18 });
          this.saveProfile({ ageBracket: k as AgeBracket });
          void this.go(this.next('age'), { me: AGE_LABELS[k as AgeBracket], reaction: pick(LINES.ageReaction), action: 'wink' });
        },
      }),
    );
  }

  private async renderUnderage(t: Token): Promise<void> {
    // under-18s: we don't keep anything
    this.wiping = true;
    const wipe = (async () => {
      try {
        this.queue?.clear();
        if (this.backend.currentUser()) await this.backend.deleteMe();
      } catch (err) {
        console.warn('[froggy] could not delete data', err);
      } finally {
        this.state = null;
        this.responseId = null;
        this.queue = null;
      }
    })();
    const [a, b] = LINES.underage;
    if (!(await this.say(a, t, { action: 'sad' }))) return;
    await wipe;
    if (!(await this.say(b, t, { action: 'love' }))) return;
    this.controls(actions([{ label: LINES.underageBye, onClick: () => this.close() }]), 'first');
  }

  private async renderGender(t: Token): Promise<void> {
    const id = await this.ask(LINES.askGender, t, 'tilt');
    if (!id) return;
    const current = this.state!.profile.gender;
    const items = GENDERS.map((g) => ({ key: g, label: GENDER_LABELS[g].label, emoji: GENDER_LABELS[g].emoji, selected: current === g }));
    this.controls(
      singleChoice({
        items,
        labelledBy: id,
        onPick: (k) => {
          this.saveProfile({ gender: k as Gender });
          void this.go(this.next('gender'), { me: `${GENDER_LABELS[k as Gender].emoji} ${GENDER_LABELS[k as Gender].label}`, reaction: pick(LINES.genderReaction), action: 'love' });
        },
      }),
    );
  }

  private async renderTablePref(t: Token): Promise<void> {
    const id = await this.ask(LINES.askTablePref, t, 'think');
    if (!id) return;
    const current = this.state!.profile.tablePref;
    const items = TABLE_PREFS.map((p) => ({ key: p, label: TABLE_PREF_LABELS[p].label, emoji: TABLE_PREF_LABELS[p].emoji, selected: current === p }));
    this.controls(
      singleChoice({
        items,
        labelledBy: id,
        onPick: (k) => {
          const pref = k as TablePref;
          this.saveProfile({ tablePref: pref });
          void this.go(this.next('tablePref'), {
            me: `${TABLE_PREF_LABELS[pref].emoji} ${TABLE_PREF_LABELS[pref].label}`,
            reaction: LINES.tablePrefReaction[pref],
            action: pref === 'women_only' ? 'cool' : 'party',
          });
        },
      }),
    );
  }

  private async renderLanguages(t: Token): Promise<void> {
    const id = await this.ask(fill(LINES.askLanguages, { max: MAX_LANGUAGES }), t, 'music');
    if (!id) return;
    const current = new Set(this.state!.profile.languages);
    const items = LANGUAGES.map((l) => ({ key: l, label: LANGUAGE_LABELS[l], selected: current.has(l) }));
    this.controls(
      multiChoice({
        items,
        labelledBy: id,
        min: 1,
        max: MAX_LANGUAGES,
        hint: fill(LINES.multiHint, { max: MAX_LANGUAGES }),
        submitLabel: LINES.multiGo,
        onSubmit: (keys) => {
          const langs = keys as Language[];
          this.saveProfile({ languages: langs });
          const one = langs.length === 1;
          void this.go(this.next('languages'), {
            me: langs.map((l) => LANGUAGE_LABELS[l]).join(' · '),
            reaction: one ? fill(LINES.languagesReactionOne, { language: LANGUAGE_LABELS[langs[0]!].split(' ').pop() }) : LINES.languagesReactionMany,
            action: one ? 'hop' : 'crown',
          });
        },
      }),
    );
  }

  private async renderWhatsapp(t: Token): Promise<void> {
    const id = await this.ask(LINES.askWhatsapp, t, 'idea');
    if (!id) return;
    this.frog!.floats('📲', 1);
    const field = textField({
      label: LINES.askWhatsapp,
      labelledBy: id,
      value: this.state!.profile.whatsapp,
      type: 'tel',
      inputmode: 'tel',
      autocomplete: 'tel',
      placeholder: '98765 43210',
      maxLength: 20,
      help: LINES.whatsappHelp,
      submitLabel: 'save',
      validate: (v) => (toE164(v) ? null : LINES.whatsappInvalid),
      onSubmit: (v) => {
        const e164 = toE164(v)!;
        this.saveProfile({ whatsapp: e164 });
        void this.go(this.next('whatsapp'), { me: `📲 ${e164}`, reaction: pick(LINES.whatsappReaction), action: 'wink' });
      },
    });
    this.controls(field.el, 'input');
  }

  /* ------------------------------------------------------------ email + code */

  private async renderEmail(t: Token, mode: 'link' | 'signin'): Promise<void> {
    const id = await this.ask(mode === 'link' ? LINES.askEmail : LINES.signinAsk, t, 'idea');
    if (!id) return;
    this.frog!.floats('✉️', 1);
    const field = textField({
      label: LINES.askEmail,
      labelledBy: id,
      value: this.state?.pendingEmail ?? this.state?.user.email ?? '',
      type: 'email',
      inputmode: 'email',
      autocomplete: 'email',
      placeholder: 'you@email.com',
      maxLength: EMAIL_MAX,
      help: mode === 'link' ? LINES.emailHelp : undefined,
      submitLabel: LINES.emailSend,
      validate: (v) => (isValidEmail(v) ? null : LINES.emailInvalid),
      onSubmit: async (v, handle) => {
        const email = v.trim();
        this.newsOptIn = news.checked;
        handle.setBusy(true);
        try {
          if (mode === 'link') {
            await this.ensureStarted();
            const res = await this.backend.requestEmailCode(email);
            if (res === 'exists') {
              const signin = await this.backend.requestSignInCode(email);
              if (signin !== 'sent') throw new ApiError(409, 'conflict', 'email_exists');
              this.emailMode = 'signin';
              this.state!.pendingEmail = email;
              void this.go('otp', { me: email, reaction: fill(LINES.emailExists, { email }), action: 'shock' });
              return;
            }
            this.emailMode = 'link';
            this.state!.pendingEmail = email;
            void this.go('otp', { me: email });
          } else {
            const res = await this.backend.requestSignInCode(email);
            if (res === 'unknown') {
              await this.ensureStarted();
              void this.go(frontier(this.state!), { me: email, reaction: fill(LINES.signinUnknown, { email }), action: 'hop' });
              return;
            }
            this.emailMode = 'signin';
            if (this.state) this.state.pendingEmail = email;
            void this.go('signinOtp', { me: email });
          }
        } catch (err) {
          handle.setBusy(false);
          handle.setError(this.errorLine(err));
        }
      },
    });
    const news = h('input', { attrs: { type: 'checkbox', name: 'news' } });
    news.checked = this.newsOptIn;
    field.el.append(h('label', { class: 'fg-check' }, news, h('span', { text: LINES.newsOptIn })));
    this.controls(field.el, 'input');
  }

  /** The news opt-in needs a real account, so it's sent only after the code is verified. */
  private saveNewsOptIn(): void {
    if (!this.newsOptIn) return;
    this.newsOptIn = false;
    this.queue?.enqueue({ kind: 'profile', patch: { marketingOptIn: true } });
  }

  private async renderOtp(t: Token): Promise<void> {
    const email = this.state?.pendingEmail;
    if (!email) return this.go(this.step === 'signinOtp' ? 'signin' : 'email');
    const id = await this.ask(fill(LINES.askOtp, { email }), t, 'peek');
    if (!id) return;
    const mode = this.emailMode;
    const otp = otpField({
      labelledBy: id,
      resendLabel: LINES.otpResend,
      resendInLabel: (sec) => fill(LINES.otpResendIn, { s: sec }),
      changeLabel: LINES.otpChange,
      cooldown: 60,
      onComplete: async (code) => {
        otp.setBusy(true);
        try {
          await this.backend.verifyCode(email, code, mode);
          if (mode === 'link') {
            this.state!.user = { isAnonymous: false, email };
            this.state!.pendingEmail = null;
            this.saveNewsOptIn();
            void this.frog!.play('party');
            confetti(innerWidth / 2, innerHeight / 3, 40, this.shell!.dialog);
            void this.go(this.next('otp'), { reaction: pick(LINES.otpReaction), action: 'party' });
          } else {
            await this.switchAccount(this.step === 'otp');
            this.saveNewsOptIn();
          }
        } catch (err) {
          otp.setBusy(false);
          otp.setError(isApiError(err) && (err.code === 'otp_expired' || err.status === 403) ? LINES.otpWrong : this.errorLine(err));
          otp.clear();
        }
      },
      onResend: async () => {
        try {
          if (mode === 'link') await this.backend.requestEmailCode(email);
          else await this.backend.requestSignInCode(email);
          toast(LINES.otpResent);
        } catch (err) {
          otp.setError(this.errorLine(err));
        }
      },
      onChange: () => {
        if (this.state) this.state.pendingEmail = null;
        void this.go(this.step === 'signinOtp' ? 'signin' : 'email');
      },
    });
    this.controls(otp.el, 'input');
  }

  /**
   * Signed in to an existing account. `carry`: the visitor answered things as a guest first —
   * bring those answers + details along (they're the newest), then continue from there.
   */
  private async switchAccount(carry: boolean): Promise<void> {
    const local = carry && this.state ? { answers: { ...this.state.answers }, profile: { ...this.state.profile } } : null;
    this.queue?.clear(); // the guest's pending saves are carried over below instead
    this.responseId = null;
    const user = this.backend.currentUser();
    const [q, me] = await Promise.all([this.loadQuestionnaire(), this.backend.start()]);
    this.adopt(q, me);
    if (user) this.attachQueue(user.id);
    this.mode = 'flow';
    this.walking = false;

    if (local && !this.locked) {
      for (const [key, a] of Object.entries(local.answers)) {
        this.state!.answers[key] = a;
        if (this.responseId) {
          this.queue?.enqueue({ kind: 'answer', responseId: this.responseId, key, body: bodyOf(a) });
        }
      }
      const p = local.profile;
      const patch: ProfilePatch = {};
      if (p.displayName) patch.displayName = p.displayName;
      if (p.citySlug) patch.citySlug = p.citySlug;
      else if (p.cityOther) patch.cityOther = p.cityOther;
      if (p.ageBracket) patch.ageBracket = p.ageBracket as AgeBracket;
      if (p.gender) patch.gender = p.gender as Gender;
      if (p.tablePref) patch.tablePref = p.tablePref as TablePref;
      if (p.languages.length) patch.languages = p.languages as Language[];
      if (p.whatsapp) patch.whatsapp = p.whatsapp;
      if (Object.keys(patch).length) this.saveProfile(patch);
    }

    const s = this.state!;
    void this.go(s.submitted ? 'done' : frontier(s), {
      reaction: pick(LINES.signinWelcome, this.vars()),
      action: 'starstruck',
    });
  }

  private async renderRules(t: Token): Promise<void> {
    const id = await this.ask(LINES.askRules, t, 'crown');
    if (!id) return;
    this.controls(
      rulesList({
        rules: LINES.rules,
        labelledBy: id,
        submitLabel: LINES.rulesGo,
        onDone: () => {
          this.saveProfile({ acceptRules: true });
          void this.go(this.next('rules'), { me: LINES.rulesGo });
        },
      }),
      'first',
    );
  }

  /* ------------------------------------------------------------ submit + done */

  private async renderSubmit(t: Token): Promise<void> {
    if (!(await this.say(pick(LINES.submitting), t, { action: 'think' }))) return;
    try {
      await this.ensureStarted();
      const flushed = await this.queue!.flush(15_000);
      if (t.cancelled) return;
      if (!flushed) throw new ApiError(0, 'network', 'sync_pending');
      const response = await this.backend.submit(this.responseId!);
      if (t.cancelled) return;
      this.state!.submitted = true;
      this.result = response.result;
      this.previous = null; // this version's result counts from now on
      this.locked = Boolean(response.lockedAt);
      void this.go('done');
    } catch (err) {
      if (t.cancelled) return;
      const missing = missingFrom(err);
      const target = missing.length ? stepForMissing(missing, this.state!) : null;
      if (target) {
        // the server knows something we don't (e.g. a save that never landed) — go fix it
        if (target === 'email' || target === 'otp') this.state!.user.isAnonymous = true;
        void this.go(target, { reaction: LINES.errGeneric, action: 'nervous' });
        return;
      }
      if (isApiError(err) && err.code === 'locked') {
        this.state!.submitted = true;
        void this.go('done');
        return;
      }
      this.showError(err, () => void this.go('submit'));
    }
  }

  private async renderDone(t: Token): Promise<void> {
    const s = this.state!;
    const shell = this.shell!;
    this.mode = 'flow';
    void this.frog!.play('backflip');
    setTimeout(() => {
      if (!t.cancelled) {
        confetti(innerWidth / 2, innerHeight * 0.35, 90, shell.dialog);
        void this.frog!.play('party');
      }
    }, reducedMotion() ? 0 : 900);
    const legacy = this.legacy;
    const result = this.currentResult();
    if (!(await this.say(fill(legacy ? LINES.doneLegacy : LINES.done, this.vars()), t))) return;

    const a = result?.archetype;
    this.doneCard = null;
    if (a) {
      this.doneCard = h(
        'div',
        { class: 'fg-card' },
        h('span', { class: 'fg-card-emo', text: a.emoji, attrs: { 'aria-hidden': 'true' } }),
        h('p', { class: 'fg-kick', text: LINES.doneVibe }),
        h('p', { class: 'fg-card-name', text: a.name }),
        h('p', { class: 'fg-card-blurb', text: a.blurb }),
      );
      shell.thread.block(this.doneCard);
      shell.thread.announce(`${LINES.doneVibe}: ${a.name}. ${a.blurb}`);
    }
    writeHandoff(s.profile.displayName, result, s.profile);
    if (!this.onDone) prefetchEvents();
    const p = s.profile;
    const city = s.questionnaire.cities.find((c) => c.slug === p.citySlug);
    const whatsapp = p.whatsapp ?? '';
    const nextLine = city?.status === 'live'
      ? fill(LINES.doneNextLive, { whatsapp })
      : fill(LINES.doneNextWait, { whatsapp, city: cityName(p.citySlug, p.cityOther, s.questionnaire.cities) });
    if (!(await this.say(nextLine, t, { small: true }))) return;
    this.controls(
      actions([
        this.onDone
          ? { label: this.doneLabel ?? LINES.doneTables, onClick: () => this.finish() }
          : { label: LINES.doneTables, onClick: () => void this.handoff() },
        legacy
          ? { label: `${LINES.doneNew} ✨`, kind: 'ghost', onClick: () => void this.startNew() }
          : { label: `${LINES.doneEdit} ✏️`, kind: 'ghost', onClick: () => void this.go('review') },
      ]),
      'first',
    );
  }

  /** From the done screen of someone who took an older version: on to the new questions. */
  private async startNew(): Promise<void> {
    try {
      await this.ensureStarted();
      void this.go(frontier(this.state!), { me: `${LINES.doneNew} ✨` });
    } catch (err) {
      toast(this.errorLine(err), 4200);
    }
  }

  /** On a page that stays put: close, and hand back once the dialog's history entry is gone. */
  private finish(): void {
    const cb = this.onDone;
    const s = this.state;
    if (!cb || !s) return this.close();
    const done: FroggyDone = { name: s.profile.displayName, result: this.currentResult(), profile: s.profile };
    if (this.pushedHistory && history.state?.froggy) {
      addEventListener('popstate', () => cb(done), { once: true });
      this.close();
    } else {
      this.close();
      cb(done);
    }
  }

  /**
   * Landing → /events/. `replace` swaps out the dialog's own history entry (so Back doesn't land
   * on a dead "froggy open" step), and the vibe card morphs into the events page's hero where the
   * browser supports cross-document view transitions.
   */
  private async handoff(): Promise<void> {
    if (this.leaving) return;
    this.leaving = true;
    this.shell?.controls.setAttribute('aria-busy', 'true');
    if (this.doneCard) this.doneCard.style.setProperty('view-transition-name', 'ws-vibe');
    await this.queue?.flush(4000);
    location.replace(`${EVENTS_PATH}?via=froggy`);
  }

  private async renderReview(t: Token): Promise<void> {
    const s = this.state!;
    this.mode = 'flow';
    const id = await this.ask(this.locked ? LINES.reviewLocked : LINES.review, t, this.locked ? 'sad' : 'nerd');
    if (!id) return;
    const list = h('ul', { class: 'fg-review', attrs: { 'aria-labelledby': id } });
    const row = (label: string, value: string, step: StepId) => {
      const btn = h(
        'button',
        { class: 'fg-review-item', attrs: { type: 'button', disabled: this.locked } },
        h('span', { class: 'fg-review-q', text: plain(label) }),
        h('span', { class: 'fg-review-a', text: value || '—' }),
      );
      btn.addEventListener('click', () => {
        this.mode = 'edit';
        void this.go(step);
      });
      list.append(h('li', {}, btn));
    };
    for (const q of s.questionnaire.questions) row(q.prompt, this.answerLabel(q), `q:${q.key}`);
    const p = s.profile;
    row(LINES.askName, p.displayName ?? '', 'name');
    row(fill(LINES.askCity, this.vars()), cityName(p.citySlug, p.cityOther, s.questionnaire.cities), 'city');
    row(LINES.askAge, p.ageBracket ? AGE_LABELS[p.ageBracket as AgeBracket] : '', 'age');
    row(LINES.askGender, p.gender ? GENDER_LABELS[p.gender as Gender].label : '', 'gender');
    if (p.gender && p.gender !== 'man') row(LINES.askTablePref, p.tablePref ? TABLE_PREF_LABELS[p.tablePref as TablePref].label : '', 'tablePref');
    row(fill(LINES.askLanguages, { max: MAX_LANGUAGES }), p.languages.map((l) => LANGUAGE_LABELS[l as Language] ?? l).join(', '), 'languages');
    row(LINES.askWhatsapp, p.whatsapp ?? '', 'whatsapp');
    this.controls(h('div', { class: 'fg-review-wrap' }, list, actions([{ label: `${LINES.reviewDone} ✓`, onClick: () => void this.go('done') }])), 'heading');
  }

  private answerLabel(q: QuestionDTO): string {
    return answerText(q, this.state!.answers[q.key], LINES.skipped);
  }

  /* ============================================================== errors */

  private errorLine(err: unknown): string {
    if (err instanceof ConfigError) return LINES.errConfig;
    if (!isApiError(err)) return LINES.errGeneric;
    if (err.code === 'over_email_send_rate_limit' || (err.status === 429 && /email/i.test(err.code))) return LINES.errEmailRate;
    if (err.status === 429) return LINES.errRateLimited;
    if (err.code === 'captcha_failed' || /captcha|turnstile/i.test(err.message)) return LINES.errCaptcha;
    if (err.status === 0) return LINES.errNetwork;
    if (err.code === 'email_address_invalid' || err.code === 'validation_failed') return LINES.emailInvalid;
    return LINES.errGeneric;
  }

  private showError(err: unknown, retry: () => void): void {
    console.error('[froggy]', err);
    const t = this.newToken();
    const shell = this.shell!;
    void this.frog?.play('nervous');
    void shell.thread.froggy(this.errorLine(err), t, { typing: false }).then(() => {
      if (!t.cancelled) this.controls(actions([{ label: `${LINES.errLoadRetry} ↻`, onClick: retry }]), 'first');
    });
  }

  private showBootError(err: unknown): void {
    const t = this.newToken();
    const shell = this.shell!;
    shell.thread.clear();
    void this.frog?.play('sad');
    const line = err instanceof ConfigError ? LINES.errConfig : LINES.errLoad;
    console.error('[froggy] boot failed', err);
    void shell.thread.froggy(line, t, { typing: false }).then(() => {
      if (t.cancelled) return;
      this.controls(
        actions([
          {
            label: `${LINES.errLoadRetry} ↻`,
            onClick: () => {
              const tk = this.newToken();
              shell.thread.clear();
              shell.controls.replaceChildren();
              this.boot().then(
                () => !tk.cancelled && void this.go(this.entry()),
                (e: unknown) => !tk.cancelled && this.showBootError(e),
              );
            },
          },
        ]),
        'first',
      );
    });
  }

  /* ============================================================== fun bits */

  private onPoke(n: number): void {
    const line = n % 7 === 0 ? LINES.pokeWin : pick(LINES.poke, this.vars());
    this.pop(line);
  }

  /** A small speech pop above Froggy that doesn't disturb the thread. */
  private pop(text: string): void {
    const stage = this.shell?.stage;
    if (!stage) return;
    stage.querySelector('.fg-pop')?.remove();
    const el = h('p', { class: 'fg-pop', attrs: { role: 'status' } }, rich(text));
    stage.append(el);
    setTimeout(() => el.classList.add('out'), 2200);
    setTimeout(() => el.remove(), 2600);
  }

  private resetIdle(): void {
    clearTimeout(this.idleTimer);
    if (!this.isOpen) return;
    this.idleTimer = setTimeout(() => {
      if (!this.isOpen || this.nudged || document.hidden) return;
      if (['submit', 'done', 'underage'].includes(this.step)) return;
      this.nudged = true;
      void this.frog?.play(Math.random() < 0.5 ? 'peek' : 'tongue');
      this.pop(pick(LINES.idle, this.vars()));
    }, IDLE_NUDGE_MS);
  }

  private onKey(e: KeyboardEvent): void {
    const target = e.target as HTMLElement;
    const typing = target.matches('input:not([type=checkbox]):not([type=range]), textarea');
    if (typing || e.ctrlKey || e.metaKey || e.altKey) return;
    if (/^[1-9]$/.test(e.key)) {
      const el = this.shell?.controls.querySelector<HTMLElement>(`[data-shortcut="${e.key}"]:not(:disabled)`);
      if (el) {
        e.preventDefault();
        el.click();
        if (el instanceof HTMLInputElement) el.focus();
      }
    } else if (e.key === 'Backspace' && !this.shell?.back.hidden) {
      e.preventDefault();
      this.back();
    }
  }
}
