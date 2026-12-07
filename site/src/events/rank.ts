/**
 * Froggy's picks, computed in the browser from the quiz result (so the events list stays one
 * public, cacheable response). Pure: no DOM, no clock.
 *
 *   eligibility  mirrors api.hold_seat (women-only, age, a shared language)
 *   fit          .40 trait fit + .35 tag overlap + .25 archetype (+.10 women-only, if asked for)
 *   picks        top 3 bookable in the next 14 days, spread across formats and days
 *   reasons      at most 2 per event, only from parts of the score that actually fired
 */
import type { EventDTO, EventInfoDTO, ResultDTO } from '@shared/contract.ts';
import { isOpen } from './badges.ts';
import { dayKey } from './format.ts';

export interface Person {
  gender: string | null;
  ageBracket: string | null;
  languages: string[];
  tablePref: string | null;
}

export type Ineligible = 'women_only' | 'age' | 'language';

/** Why this person can't take a seat here (null = they can, or we don't know who they are yet). */
export function ineligible(e: Pick<EventInfoDTO, 'womenOnly' | 'ageBrackets' | 'languages'>, p: Person | null): Ineligible | null {
  if (!p) return null;
  if (e.womenOnly && (p.gender ?? 'man') === 'man') return 'women_only';
  if (e.ageBrackets && (!p.ageBracket || !e.ageBrackets.includes(p.ageBracket))) return 'age';
  if (!p.languages.some((l) => e.languages.includes(l))) return 'language';
  return null;
}

export interface Taste {
  /** −1…1, from the quiz. */
  energy: number;
  depth: number;
  tags: ReadonlySet<string>;
  archetype: string | null;
}

const TAG_DIMENSIONS = ['interests', 'scenes', 'intent', 'group'] as const;
export const INTERESTS: ReadonlySet<string> = new Set([
  'art', 'books', 'dance', 'fashion', 'food', 'games', 'movies', 'music', 'sports', 'tech', 'travel', 'wellness',
]);

export function tasteOf(r: ResultDTO): Taste {
  const tags = new Set<string>();
  for (const dim of TAG_DIMENSIONS) for (const t of r.tags[dim] ?? []) tags.add(t);
  return { energy: r.traits.energy ?? 0, depth: r.traits.depth ?? 0, tags, archetype: r.archetype?.key ?? null };
}

export type Reason =
  | { kind: 'archetype'; key: string }
  | { kind: 'women_only' }
  | { kind: 'tag'; tag: string }
  | { kind: 'depth' }
  | { kind: 'energy'; high: boolean }
  | { kind: 'language'; languages: string[] };

export interface Fit {
  score: number;
  reasons: Reason[];
}

const round3 = (x: number): number => Math.round(x * 1000) / 1000;

export function fitOf(e: EventInfoDTO, t: Taste, p: Person | null): Fit {
  const E = e.energy / 2;
  const D = e.depth / 2;
  const traitFit = 1 - (Math.abs(t.energy - E) + Math.abs(t.depth - D)) / 4;
  const overlap = e.tags.filter((x) => t.tags.has(x));
  const tagFit = e.tags.length ? 1 - 0.5 ** overlap.length : 0.3;
  const forMe = Boolean(t.archetype && e.forArchetypes.includes(t.archetype));
  const archFit = e.forArchetypes.length === 0 ? 0.5 : forMe ? 1 : 0;
  const womenPref = e.womenOnly && p?.tablePref === 'women_only';
  const score = 0.4 * traitFit + 0.35 * tagFit + 0.25 * archFit + (womenPref ? 0.1 : 0);

  const reasons: Reason[] = [];
  if (forMe) reasons.push({ kind: 'archetype', key: t.archetype! });
  if (womenPref) reasons.push({ kind: 'women_only' });
  const tag = overlap.find((x) => INTERESTS.has(x)) ?? overlap[0];
  if (tag) reasons.push({ kind: 'tag', tag });
  if (traitFit >= 0.75) {
    if (D >= 0.5 && t.depth > 0.2) reasons.push({ kind: 'depth' });
    else reasons.push({ kind: 'energy', high: E > 0 });
  }
  const local = (p?.languages ?? []).filter((l) => l !== 'english' && e.languages.includes(l));
  if (local.length) reasons.push({ kind: 'language', languages: e.languages.includes('english') ? [...local, 'english'] : local });
  return { score: round3(score), reasons: reasons.slice(0, 2) };
}

export interface Picked {
  event: EventDTO;
  fit: Fit;
}

export const PICK_WINDOW_MS = 14 * 86_400_000;

/**
 * The top `n` events for this person: bookable, with a seat, in the next 14 days, not hidden.
 * Greedy, with a nudge towards variety (−.15 for a format already picked, −.10 for a day already
 * picked). Formats the person waved off ("not my vibe") count −.10.
 */
export function topPicks(
  events: readonly EventDTO[],
  t: Taste,
  p: Person | null,
  now: number,
  hidden: ReadonlySet<string> = new Set(),
  n = 3,
): Picked[] {
  const demoted = new Set(events.filter((e) => hidden.has(e.id)).map((e) => e.format));
  const pool = events
    .filter((e) => isOpen(e, now) && e.seatsLeft > 0 && !hidden.has(e.id) && !ineligible(e, p) && Date.parse(e.startsAt) - now <= PICK_WINDOW_MS)
    .map((event) => ({ event, fit: fitOf(event, t, p) }));
  const out: Picked[] = [];
  while (out.length < n && pool.length) {
    let best = 0;
    let bestScore = -Infinity;
    pool.forEach((c, i) => {
      let s = c.fit.score - (demoted.has(c.event.format) ? 0.1 : 0);
      if (out.some((o) => o.event.format === c.event.format)) s -= 0.15;
      if (out.some((o) => dayKey(o.event.startsAt) === dayKey(c.event.startsAt))) s -= 0.1;
      const sooner = Date.parse(c.event.startsAt) < Date.parse(pool[best]!.event.startsAt);
      if (s > bestScore + 1e-9 || (Math.abs(s - bestScore) <= 1e-9 && sooner)) {
        best = i;
        bestScore = s;
      }
    });
    out.push(pool.splice(best, 1)[0]!);
  }
  return out;
}
