/**
 * Optimistic save queue. The UI updates instantly; saves run in order in the background.
 *   · coalesced: one pending answer per question (latest wins), one merged profile patch,
 *     one resume pointer
 *   · durable: persisted to localStorage, replayed on the next visit if the tab closed mid-save
 *   · resilient: transient failures (offline, 5xx, 429) keep the job and retry with backoff and on
 *     `online` / tab focus; permanent failures (4xx) are dropped and reported
 */
import type { ProfilePatch } from '@shared/contract.ts';
import { ApiError, type AnswerBody } from './backend.ts';

export type Job =
  | { kind: 'answer'; responseId: string; key: string; body: AnswerBody }
  | { kind: 'progress'; responseId: string; key: string }
  | { kind: 'profile'; patch: ProfilePatch };

export type SyncStatus = 'idle' | 'saving' | 'offline' | 'error';

export interface SyncDeps {
  run(job: Job): Promise<unknown>;
  onStatus?(status: SyncStatus, pending: number): void;
  /** A job the server rejected for good (validation, locked, not found…). */
  onRejected?(job: Job, err: ApiError): void;
  /** Called with the result of each successful job (e.g. to pick up recomputed results). */
  onSaved?(job: Job, result: unknown): void;
  storage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null;
  storageKey?: string;
  isOnline?: () => boolean;
  /** Retry delays after transient failures (ms); the last one repeats. */
  retryDelays?: number[];
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (t: unknown) => void;
}

const sameTarget = (a: Job, b: Job): boolean =>
  a.kind === b.kind && (a.kind !== 'answer' || (b.kind === 'answer' && a.key === b.key));

export class SyncQueue {
  private jobs: Job[] = [];
  private inFlight: Job | null = null;
  private status: SyncStatus = 'idle';
  private failures = 0;
  private retryTimer: unknown = null;
  private waiters: Array<() => void> = [];
  private readonly d: Required<Omit<SyncDeps, 'onStatus' | 'onRejected' | 'onSaved' | 'storage' | 'storageKey'>> & SyncDeps;

  constructor(deps: SyncDeps) {
    this.d = {
      isOnline: () => (typeof navigator === 'undefined' ? true : navigator.onLine !== false),
      retryDelays: [2000, 5000, 15000, 30000],
      setTimer: (fn, ms) => setTimeout(fn, ms),
      clearTimer: (t) => clearTimeout(t as ReturnType<typeof setTimeout>),
      ...deps,
    };
    this.restore();
  }

  get pending(): number {
    return this.jobs.length + (this.inFlight ? 1 : 0);
  }

  get state(): SyncStatus {
    return this.status;
  }

  /** Jobs not yet confirmed by the server (for showing "unsaved" state, tests). */
  snapshot(): Job[] {
    return [...(this.inFlight ? [this.inFlight] : []), ...this.jobs];
  }

  enqueue(job: Job): void {
    if (job.kind === 'profile') {
      const existing = this.jobs.find((j): j is Extract<Job, { kind: 'profile' }> => j.kind === 'profile');
      if (existing) {
        existing.patch = { ...existing.patch, ...job.patch };
        this.persist();
        this.kick();
        return;
      }
    } else {
      this.jobs = this.jobs.filter((j) => !sameTarget(j, job));
    }
    this.jobs.push(job);
    this.persist();
    this.kick();
  }

  /** Retry now (e.g. on `online` or when the tab becomes visible). */
  wake(): void {
    if (this.retryTimer) {
      this.d.clearTimer(this.retryTimer);
      this.retryTimer = null;
    }
    this.kick();
  }

  /** Resolves true once everything is saved, false if still pending after `timeoutMs`. */
  flush(timeoutMs = 15_000): Promise<boolean> {
    this.wake();
    if (this.pending === 0) return Promise.resolve(true);
    return new Promise((resolve) => {
      const timer = this.d.setTimer(() => {
        this.waiters = this.waiters.filter((w) => w !== done);
        resolve(false);
      }, timeoutMs);
      const done = () => {
        this.d.clearTimer(timer);
        resolve(true);
      };
      this.waiters.push(done);
    });
  }

  /** Forget everything (sign-out, account switch, data deletion). */
  clear(): void {
    this.jobs = [];
    this.persist();
    this.setStatus('idle');
  }

  private kick(): void {
    if (this.inFlight || this.retryTimer) return;
    void this.pump();
  }

  private async pump(): Promise<void> {
    while (!this.inFlight && this.jobs.length) {
      if (!this.d.isOnline()) {
        this.setStatus('offline');
        return; // resumed by wake() on the `online` event
      }
      const job = this.jobs.shift()!;
      this.inFlight = job;
      this.setStatus('saving');
      try {
        const result = await this.d.run(job);
        this.failures = 0;
        this.inFlight = null;
        this.persist();
        this.d.onSaved?.(job, result);
      } catch (err) {
        this.inFlight = null;
        const e = err instanceof ApiError ? err : new ApiError(0, 'network', String(err));
        if (e.transient) {
          // put it back unless a newer version of the same job arrived meanwhile
          if (!this.jobs.some((j) => sameTarget(j, job))) this.jobs.unshift(job);
          else if (job.kind === 'profile') {
            const newer = this.jobs.find((j): j is Extract<Job, { kind: 'profile' }> => j.kind === 'profile')!;
            newer.patch = { ...job.patch, ...newer.patch };
          }
          this.persist();
          const delays = this.d.retryDelays;
          const delay = delays[Math.min(this.failures, delays.length - 1)] ?? 30_000;
          this.failures++;
          this.setStatus(this.d.isOnline() && e.status !== 0 ? 'error' : 'offline');
          this.retryTimer = this.d.setTimer(() => {
            this.retryTimer = null;
            void this.pump();
          }, delay);
          return;
        }
        this.persist();
        this.d.onRejected?.(job, e);
      }
    }
    if (!this.inFlight && this.jobs.length === 0) {
      this.setStatus('idle');
      const ws = this.waiters;
      this.waiters = [];
      ws.forEach((w) => w());
    }
  }

  private setStatus(s: SyncStatus): void {
    this.status = s;
    this.d.onStatus?.(s, this.pending);
  }

  private persist(): void {
    const { storage, storageKey } = this.d;
    if (!storage || !storageKey) return;
    try {
      const all = this.snapshot();
      if (all.length) storage.setItem(storageKey, JSON.stringify(all));
      else storage.removeItem(storageKey);
    } catch {
      /* quota / private mode: the queue still works in memory */
    }
  }

  private restore(): void {
    const { storage, storageKey } = this.d;
    if (!storage || !storageKey) return;
    try {
      const raw = storage.getItem(storageKey);
      const jobs = raw ? (JSON.parse(raw) as Job[]) : [];
      if (Array.isArray(jobs)) this.jobs = jobs.filter((j) => j && typeof j === 'object' && 'kind' in j);
    } catch {
      this.jobs = [];
    }
  }
}
