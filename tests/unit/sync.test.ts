import { describe, expect, it, vi } from 'vitest';
import { ApiError } from '../../site/src/froggy/backend.ts';
import { SyncQueue, type Job, type SyncDeps, type SyncStatus } from '../../site/src/froggy/sync.ts';

const tick = () => new Promise((r) => setTimeout(r, 0));

const answer = (key: string, option: string): Job => ({ kind: 'answer', responseId: 'r1', key, body: { options: [option] } });

class MemoryStorage {
  data = new Map<string, string>();
  getItem = (k: string) => this.data.get(k) ?? null;
  setItem = (k: string, v: string) => void this.data.set(k, v);
  removeItem = (k: string) => void this.data.delete(k);
}

/** A queue with manual timers and a run() whose calls we settle by hand. */
function setup(extra: Partial<SyncDeps> = {}) {
  const calls: Array<{ job: Job; resolve: (v?: unknown) => void; reject: (e: unknown) => void }> = [];
  const run = vi.fn((job: Job) => new Promise((resolve, reject) => calls.push({ job, resolve, reject })));
  const timers: Array<{ fn: () => void; ms: number }> = [];
  const statuses: SyncStatus[] = [];
  const rejected: Array<[Job, ApiError]> = [];
  const q = new SyncQueue({
    run,
    onStatus: (s) => statuses.push(s),
    onRejected: (job, err) => rejected.push([job, err]),
    setTimer: (fn, ms) => {
      const t = { fn, ms };
      timers.push(t);
      return t;
    },
    clearTimer: (t) => {
      const i = timers.indexOf(t as (typeof timers)[number]);
      if (i >= 0) timers.splice(i, 1);
    },
    ...extra,
  });
  const fire = async (ms?: number) => {
    const i = ms == null ? 0 : timers.findIndex((t) => t.ms === ms);
    const [t] = timers.splice(i, 1);
    t?.fn();
    await tick();
  };
  return { q, run, calls, timers, statuses, rejected, fire };
}

describe('SyncQueue', () => {
  it('saves in order and coalesces answers per question (latest wins)', async () => {
    const { q, run, calls } = setup();
    q.enqueue(answer('a', '1')); // goes in flight right away
    q.enqueue(answer('a', '2'));
    q.enqueue(answer('b', 'x'));
    q.enqueue(answer('a', '3'));
    expect(q.pending).toBe(3);
    for (let i = 0; i < 3; i++) {
      calls[i]!.resolve();
      await tick();
    }
    expect(run.mock.calls.map(([j]) => (j.kind === 'answer' ? `${j.key}${j.body.options![0]}` : j.kind))).toEqual(['a1', 'bx', 'a3']);
    expect(q.pending).toBe(0);
    expect(q.state).toBe('idle');
  });

  it('merges profile patches into one save', async () => {
    const { q, calls } = setup();
    q.enqueue(answer('a', '1'));
    q.enqueue({ kind: 'profile', patch: { displayName: 'Riya' } });
    q.enqueue({ kind: 'profile', patch: { gender: 'woman' } });
    q.enqueue({ kind: 'profile', patch: { displayName: 'Riya S' } });
    calls[0]!.resolve();
    await tick();
    expect(calls[1]!.job).toEqual({ kind: 'profile', patch: { displayName: 'Riya S', gender: 'woman' } });
  });

  it('keeps a job through transient failures and retries with backoff', async () => {
    const { q, calls, timers, statuses, fire } = setup();
    q.enqueue(answer('a', '1'));
    calls[0]!.reject(new ApiError(503, 'internal', 'boom'));
    await tick();
    expect(q.state).toBe('error');
    expect(q.pending).toBe(1);
    expect(timers.map((t) => t.ms)).toEqual([2000]);

    await fire();
    calls[1]!.reject(new ApiError(429, 'rate_limited', 'slow down'));
    await tick();
    expect(timers.map((t) => t.ms)).toEqual([5000]);

    await fire();
    calls[2]!.resolve();
    await tick();
    expect(q.pending).toBe(0);
    expect(statuses.at(-1)).toBe('idle');
  });

  it('shows "offline" for network failures and resumes on wake()', async () => {
    let online = false;
    const { q, run, calls } = setup({ isOnline: () => online });
    q.enqueue(answer('a', '1'));
    expect(run).not.toHaveBeenCalled();
    expect(q.state).toBe('offline');
    online = true;
    q.wake();
    calls[0]!.reject(new ApiError(0, 'network', 'Failed to fetch'));
    await tick();
    expect(q.state).toBe('offline');
    q.wake(); // e.g. the `online` event: retry now instead of waiting for the timer
    expect(run).toHaveBeenCalledTimes(2);
  });

  it('drops permanently rejected jobs, reports them, and carries on', async () => {
    const { q, calls, rejected } = setup();
    q.enqueue(answer('a', '1'));
    q.enqueue(answer('b', '2'));
    calls[0]!.reject(new ApiError(409, 'locked', 'response_locked'));
    await tick();
    expect(rejected).toHaveLength(1);
    expect(rejected[0]![1].code).toBe('locked');
    expect(calls[1]!.job).toEqual(answer('b', '2'));
  });

  it("doesn't resurrect a failed answer when a newer one for the same question is queued", async () => {
    const { q, calls, fire } = setup();
    q.enqueue(answer('a', 'old'));
    q.enqueue(answer('a', 'new'));
    calls[0]!.reject(new ApiError(502, 'internal', 'bad gateway'));
    await tick();
    expect(q.snapshot()).toEqual([answer('a', 'new')]);
    await fire();
    expect(calls[1]!.job).toEqual(answer('a', 'new'));
  });

  it('a failed profile save merges under a newer patch (newer fields win)', async () => {
    const { q, calls } = setup();
    q.enqueue({ kind: 'profile', patch: { displayName: 'Old', gender: 'man' } });
    q.enqueue({ kind: 'profile', patch: { displayName: 'New' } });
    calls[0]!.reject(new ApiError(500, 'internal', 'x'));
    await tick();
    expect(q.snapshot()).toEqual([{ kind: 'profile', patch: { displayName: 'New', gender: 'man' } }]);
  });

  it('persists unsaved jobs and restores them on the next visit (without auto-running)', async () => {
    const storage = new MemoryStorage();
    const first = setup({ storage, storageKey: 'k' });
    first.q.enqueue(answer('a', '1'));
    first.q.enqueue(answer('b', '2'));
    expect(JSON.parse(storage.getItem('k')!)).toHaveLength(2);

    const second = setup({ storage, storageKey: 'k' });
    expect(second.q.snapshot()).toEqual([answer('a', '1'), answer('b', '2')]);
    expect(second.run).not.toHaveBeenCalled();
    second.q.wake();
    second.calls[0]!.resolve();
    await tick();
    second.calls[1]!.resolve();
    await tick();
    expect(storage.getItem('k')).toBeNull();
  });

  it('flush() resolves true once drained, false on timeout', async () => {
    const { q, calls, fire } = setup();
    expect(await q.flush()).toBe(true);

    q.enqueue(answer('a', '1'));
    const drained = q.flush(1000);
    calls[0]!.resolve();
    expect(await drained).toBe(true);

    q.enqueue(answer('b', '1'));
    const stuck = q.flush(1000);
    await fire(1000);
    expect(await stuck).toBe(false);
  });

  it('clear() forgets everything, including the stored copy', () => {
    const storage = new MemoryStorage();
    const { q } = setup({ storage, storageKey: 'k', isOnline: () => false });
    q.enqueue(answer('a', '1'));
    q.clear();
    expect(q.pending).toBe(0);
    expect(storage.getItem('k')).toBeNull();
  });
});
