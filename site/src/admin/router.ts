/**
 * Hash routing for hq (/admin/#/events/<id>?tab=pods): no server rewrites needed, and filters
 * live in the URL so a view can be shared or reloaded.
 */
import { signal } from '@preact/signals';

export interface Route {
  path: string;
  parts: string[];
  query: URLSearchParams;
}

export function parseHash(hash: string): Route {
  const raw = hash.replace(/^#/, '') || '/';
  const [p = '/', q = ''] = raw.split('?', 2);
  const path = `/${p.split('/').filter(Boolean).map(decodeURIComponent).join('/')}`;
  return { path, parts: path.split('/').filter(Boolean), query: new URLSearchParams(q) };
}

export const route = signal<Route>(parseHash(typeof location === 'undefined' ? '' : location.hash));

if (typeof window !== 'undefined') {
  window.addEventListener('hashchange', () => {
    route.value = parseHash(location.hash);
  });
}

type QueryInit = Record<string, string | number | boolean | null | undefined>;

export function href(path: string, query: QueryInit = {}): string {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(query)) if (v !== undefined && v !== null && v !== '' && v !== false) p.set(k, String(v));
  const enc = path.split('/').map((s) => encodeURIComponent(s)).join('/');
  const s = p.toString();
  return `#${enc}${s ? `?${s}` : ''}`;
}

export function navigate(path: string, query: QueryInit = {}, opts: { replace?: boolean } = {}): void {
  const next = href(path, query);
  if (opts.replace) {
    history.replaceState(history.state, '', next);
    route.value = parseHash(next);
  } else {
    location.hash = next;
  }
}

/** Merges into the current query string (filters); replaces the history entry. */
export function setQuery(patch: QueryInit): void {
  const r = route.value;
  const merged: QueryInit = Object.fromEntries(r.query.entries());
  for (const [k, v] of Object.entries(patch)) merged[k] = v;
  navigate(r.path, merged, { replace: true });
}

/** Reads the current query as a plain object. */
export const queryOf = (r: Route): Record<string, string> => Object.fromEntries(r.query.entries());
