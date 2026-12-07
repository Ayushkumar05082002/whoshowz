/**
 * Froggy → /events/ handoff: what the events page needs to render a personal hero on its very
 * first frame, before any request comes back. sessionStorage (this tab only), no contact details,
 * and only trusted for 30 minutes — the page re-checks everything against GET /v1/me.
 */
import type { ProfileDTO, ResultDTO } from '@shared/contract.ts';

export const HANDOFF_KEY = 'ws:handoff';
export const HANDOFF_TTL_MS = 30 * 60_000;

export type HandoffProfile = Pick<ProfileDTO, 'citySlug' | 'cityOther' | 'ageBracket' | 'gender' | 'tablePref' | 'languages'>;

export interface Handoff {
  at: number;
  name: string | null;
  result: ResultDTO | null;
  profile: HandoffProfile | null;
}

export function writeHandoff(name: string | null, result: ResultDTO | null, profile: ProfileDTO | null): void {
  const p: HandoffProfile | null = profile && {
    citySlug: profile.citySlug,
    cityOther: profile.cityOther,
    ageBracket: profile.ageBracket,
    gender: profile.gender,
    tablePref: profile.tablePref,
    languages: profile.languages,
  };
  try {
    sessionStorage.setItem(HANDOFF_KEY, JSON.stringify({ at: Date.now(), name, result, profile: p } satisfies Handoff));
  } catch {
    /* private mode / quota: the page just renders a moment later */
  }
}

export function readHandoff(now = Date.now()): Handoff | null {
  try {
    const raw = sessionStorage.getItem(HANDOFF_KEY);
    if (!raw) return null;
    const h = JSON.parse(raw) as Handoff;
    if (typeof h?.at !== 'number' || now - h.at > HANDOFF_TTL_MS || now < h.at - 60_000) return null;
    return h;
  } catch {
    return null;
  }
}

export function clearHandoff(): void {
  try {
    sessionStorage.removeItem(HANDOFF_KEY);
  } catch {
    /* ignore */
  }
}
