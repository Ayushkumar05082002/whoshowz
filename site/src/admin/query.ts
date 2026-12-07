/**
 * A small query cache for hq (stale-while-revalidate):
 *   useQuery(key, fn)       cached by key; shows the last data while it refetches; refetches on
 *                           window focus when older than 30 s
 *   usePaged(key, fn)       keyset pages ("load more"), same cache rules for the first page
 *   useMutation(fn, opts)   never retried; invalidates key prefixes when it succeeds
 *   invalidate(...prefixes) marks entries stale and refetches the ones on screen
 * Keys are strings like 'events', 'events/<id>', 'events?status=draft'; invalidating 'events'
 * covers all of them.
 */
import { useCallback, useEffect, useReducer, useRef, useState } from 'preact/hooks';

interface Entry {
  data?: unknown;
  error?: unknown;
  at: number;
  stale: boolean;
  inflight?: Promise<unknown>;
  fn?: () => Promise<unknown>;
  subs: Set<() => void>;
}

const cache = new Map<string, Entry>();
const STALE_MS = 30_000;

function entry(key: string): Entry {
  let e = cache.get(key);
  if (!e) {
    e = { at: 0, stale: true, subs: new Set() };
    cache.set(key, e);
  }
  return e;
}

function notify(e: Entry): void {
  for (const s of e.subs) s();
}

function load(key: string, fn: () => Promise<unknown>): Promise<unknown> {
  const e = entry(key);
  e.fn = fn;
  if (e.inflight) return e.inflight;
  const p = fn().then(
    (data) => {
      e.data = data;
      e.error = undefined;
      e.at = Date.now();
      e.stale = false;
    },
    (err: unknown) => {
      e.error = err;
      e.at = Date.now();
    },
  ).finally(() => {
    e.inflight = undefined;
    notify(e);
  });
  e.inflight = p;
  notify(e);
  return p;
}

const matches = (key: string, prefix: string) =>
  key === prefix || key.startsWith(`${prefix}/`) || key.startsWith(`${prefix}?`) || key.startsWith(`${prefix}#`);

/** Marks matching entries stale; the ones on screen refetch now. */
export function invalidate(...prefixes: string[]): void {
  for (const [key, e] of cache) {
    if (!prefixes.some((p) => matches(key, p))) continue;
    e.stale = true;
    if (e.subs.size && e.fn) void load(key, e.fn);
  }
}

/** Replaces cached data without a fetch (after a mutation returned the new row). */
export function setQueryData<T>(key: string, data: T | ((old: T | undefined) => T)): void {
  const e = entry(key);
  e.data = typeof data === 'function' ? (data as (old: T | undefined) => T)(e.data as T | undefined) : data;
  e.error = undefined;
  e.at = Date.now();
  e.stale = false;
  notify(e);
}

export function clearQueries(): void {
  cache.clear();
}

if (typeof window !== 'undefined') {
  const refreshVisible = () => {
    if (document.visibilityState !== 'visible') return;
    for (const [key, e] of cache) if (e.subs.size && e.fn && Date.now() - e.at > STALE_MS) void load(key, e.fn);
  };
  window.addEventListener('focus', refreshVisible);
  document.addEventListener('visibilitychange', refreshVisible);
}

export interface QueryResult<T> {
  data: T | undefined;
  error: unknown;
  /** No data yet. */
  loading: boolean;
  /** Has data and is fetching a newer copy. */
  refreshing: boolean;
  refetch: () => Promise<void>;
}

export function useQuery<T>(key: string | null, fn: () => Promise<T>): QueryResult<T> {
  const [, rerender] = useReducer((n: number) => n + 1, 0);
  const fnRef = useRef(fn);
  fnRef.current = fn;

  useEffect(() => {
    if (key === null) return;
    const e = entry(key);
    const sub = () => rerender(0);
    e.subs.add(sub);
    const run = () => fnRef.current();
    if (e.stale || e.data === undefined || Date.now() - e.at > STALE_MS) void load(key, run);
    else e.fn = run;
    return () => {
      e.subs.delete(sub);
    };
  }, [key]);

  const e = key === null ? undefined : cache.get(key);
  const refetch = useCallback(async () => {
    if (key !== null) await load(key, () => fnRef.current());
  }, [key]);
  return {
    data: e?.data as T | undefined,
    error: e?.data === undefined ? e?.error : undefined,
    loading: key !== null && e?.data === undefined && !e?.error,
    refreshing: Boolean(e?.inflight) && e?.data !== undefined,
    refetch,
  };
}

export interface Paged<T> {
  items: T[] | undefined;
  error: unknown;
  loading: boolean;
  refreshing: boolean;
  hasMore: boolean;
  loadingMore: boolean;
  loadMore: () => Promise<void>;
  refetch: () => Promise<void>;
}

/** Keyset pages: the first page is cached under `key`; later pages are appended in place. */
export function usePaged<T>(key: string, fn: (cursor: string | null) => Promise<{ items: T[]; next_cursor: string | null }>): Paged<T> {
  const first = useQuery(key, () => fn(null));
  const [more, setMore] = useState<{ key: string; items: T[]; cursor: string | null } | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [moreError, setMoreError] = useState<unknown>(null);

  // a new first page (refetch, filter change) drops the appended pages
  const extra = more && more.key === key && first.data ? more : null;
  const cursor = extra ? extra.cursor : (first.data?.next_cursor ?? null);
  useEffect(() => {
    setMore(null);
    setMoreError(null);
  }, [key, first.data]);

  const loadMore = async () => {
    if (!cursor || loadingMore) return;
    setLoadingMore(true);
    setMoreError(null);
    try {
      const page = await fn(cursor);
      setMore((m) => ({ key, items: [...(m && m.key === key ? m.items : []), ...page.items], cursor: page.next_cursor }));
    } catch (err) {
      setMoreError(err);
    } finally {
      setLoadingMore(false);
    }
  };

  return {
    items: first.data ? [...first.data.items, ...(extra?.items ?? [])] : undefined,
    error: first.error ?? moreError,
    loading: first.loading,
    refreshing: first.refreshing,
    hasMore: Boolean(cursor),
    loadingMore,
    loadMore,
    refetch: first.refetch,
  };
}

export interface Mutation<A, R> {
  run: (arg: A) => Promise<R | undefined>;
  pending: boolean;
  error: unknown;
  reset: () => void;
}

/**
 * Runs `fn` (never retried). On success: invalidates the given prefixes and calls onSuccess.
 * On failure: keeps the error for the form to show, calls onError, and resolves undefined.
 */
export function useMutation<A, R>(
  fn: (arg: A) => Promise<R>,
  opts: { invalidates?: string[] | ((r: R, a: A) => string[]); onSuccess?: (r: R, a: A) => void; onError?: (e: unknown) => void } = {},
): Mutation<A, R> {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const alive = useRef(true);
  useEffect(() => () => {
    alive.current = false;
  }, []);

  const run = async (arg: A): Promise<R | undefined> => {
    setPending(true);
    setError(null);
    try {
      const r = await fn(arg);
      const keys = typeof opts.invalidates === 'function' ? opts.invalidates(r, arg) : (opts.invalidates ?? []);
      if (keys.length) invalidate(...keys);
      opts.onSuccess?.(r, arg);
      return r;
    } catch (err) {
      if (alive.current) setError(err);
      opts.onError?.(err);
      return undefined;
    } finally {
      if (alive.current) setPending(false);
    }
  };
  return { run, pending, error, reset: () => setError(null) };
}
