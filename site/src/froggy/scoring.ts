/**
 * TypeScript port of private.compute_result (migrations/…_scoring.sql, …_questionnaire_v2.sql),
 * used by the mock backend and by the parity unit test. The database stays the source of truth.
 */
import type { ArchetypeDTO, OptionMetaDTO, QuestionKind, ResultDTO } from '@shared/contract.ts';
import type { Trait } from '@shared/rules.ts';

/* The content document (supabase/content/questionnaire.*.json) — includes the private weights. */
export interface ContentOption {
  key: string;
  emoji?: string;
  label: string;
  reaction?: string;
  action?: string;
  /** Public display/search data (catalog options: year, type, origin, aka). */
  meta?: OptionMetaDTO;
  /** Can only be picked on its own ("prefer not to say"). */
  exclusive?: boolean;
  /** Options sharing a group are mutually exclusive. */
  group?: string;
  traits?: Partial<Record<string, number>>;
  /** { dimension: value } — a value may be a list (a title's genres). */
  tags?: Record<string, string | string[]>;
}
export interface ContentQuestion {
  key: string;
  chapter: string;
  kind: QuestionKind;
  lead?: string;
  leadAction?: string;
  prompt: string;
  minSelect?: number;
  maxSelect?: number;
  /** false = optional (can be skipped). Default true. */
  required?: boolean;
  /** search: people may add titles that aren't in the list. */
  allowCustom?: boolean;
  /** text / custom entries: longest answer accepted. */
  maxLength?: number;
  placeholder?: string;
  help?: string;
  skipLabel?: string;
  /** search: options shown before anything is typed. */
  featured?: string[];
  reaction?: { text: string; action: string };
  scale?: {
    min: number;
    max: number;
    step: number;
    initial: number;
    left: string;
    right: string;
    traits?: Partial<Record<string, number>>;
    reactions: Array<{ upTo: number; text: string; action: string }>;
  };
  options?: ContentOption[];
}
export interface ContentDoc {
  slug: string;
  version: number;
  title: string;
  estimatedMinutes: number;
  traits: string[];
  chapters: Array<{ key: string; title: string; emoji: string; intro: string; action: string }>;
  questions: ContentQuestion[];
  archetypes: Array<ArchetypeDTO & { centroid: Partial<Record<string, number>> }>;
  cities: Array<{ slug: string; name: string; status: 'live' | 'next' | 'waitlist'; sort: number }>;
}

export interface Picks {
  [questionKey: string]: { options: string[]; scale: number | null; custom?: string[] };
}

/**
 * Postgres `round(numeric, 3)`: exact decimal, halves away from zero. Floats need a nudge —
 * 0.1125 is stored as 0.11249999…, and Math.round sends -112.5 to -112.
 */
const round3 = (n: number) => (Math.sign(n) * Math.round(Math.abs(n) * 1000 + 1e-9)) / 1000 || 0;
export const isMultiKind = (kind: QuestionKind): boolean => kind === 'multi' || kind === 'search';
const maxSelectOf = (q: ContentQuestion) => (isMultiKind(q.kind) ? (q.maxSelect ?? 1) : 1);
const tagValues = (v: string | string[]): string[] => (Array.isArray(v) ? v : [v]);

export function computeResult(doc: ContentDoc, picks: Picks): ResultDTO {
  const sums = new Map<string, number>();
  const add = (t: string, w: number) => sums.set(t, (sums.get(t) ?? 0) + w);

  // furthest reachable per trait, positive and negative separately
  const mPos = new Map<string, number>();
  const mNeg = new Map<string, number>();
  const addMax = (m: Map<string, number>, t: string, w: number) => m.set(t, (m.get(t) ?? 0) + w);

  for (const q of doc.questions) {
    const k = maxSelectOf(q);
    if (q.scale) {
      for (const [t, w = 0] of Object.entries(q.scale.traits ?? {})) {
        addMax(mPos, t, Math.abs(w));
        addMax(mNeg, t, Math.abs(w));
      }
    }
    const byTrait = new Map<string, number[]>();
    for (const o of q.options ?? []) {
      for (const [t, w = 0] of Object.entries(o.traits ?? {})) byTrait.set(t, [...(byTrait.get(t) ?? []), w]);
    }
    for (const [t, ws] of byTrait) {
      const desc = [...ws].sort((a, b) => b - a);
      const asc = [...ws].sort((a, b) => a - b);
      addMax(mPos, t, desc.slice(0, k).filter((w) => w > 0).reduce((a, b) => a + b, 0));
      addMax(mNeg, t, asc.slice(0, k).filter((w) => w < 0).reduce((a, b) => a - b, 0));
    }

    const pick = picks[q.key];
    if (!pick) continue;
    if (q.scale && pick.scale != null) {
      const mid = (q.scale.min + q.scale.max) / 2;
      const half = (q.scale.max - q.scale.min) / 2;
      for (const [t, w = 0] of Object.entries(q.scale.traits ?? {})) add(t, w * ((pick.scale - mid) / half));
    }
    for (const key of pick.options) {
      const o = q.options?.find((x) => x.key === key);
      for (const [t, w = 0] of Object.entries(o?.traits ?? {})) add(t, w);
    }
  }

  const traits = {} as Record<Trait, number>;
  for (const t of doc.traits) {
    const s = sums.get(t) ?? 0;
    const m = s >= 0 ? mPos.get(t) : mNeg.get(t);
    traits[t as Trait] = m ? round3(Math.max(-1, Math.min(1, s / m))) : 0;
  }

  // tags: per dimension, by frequency then first appearance (question, option, list position)
  const seen = new Map<string, Map<string, { n: number; first: number }>>();
  doc.questions.forEach((q, qi) => {
    const pick = picks[q.key];
    if (!pick) return;
    (q.options ?? []).forEach((o, oi) => {
      if (!pick.options.includes(o.key)) return;
      for (const [dim, raw] of Object.entries(o.tags ?? {})) {
        tagValues(raw).forEach((val, vi) => {
          const d = seen.get(dim) ?? new Map<string, { n: number; first: number }>();
          const cur = d.get(val);
          const pos = ((qi + 1) * 10000 + (oi + 1)) * 100 + (vi + 1);
          d.set(val, { n: (cur?.n ?? 0) + 1, first: Math.min(cur?.first ?? Infinity, pos) });
          seen.set(dim, d);
        });
      }
    });
  });
  const tags: Record<string, string[]> = {};
  for (const [dim, vals] of seen) {
    tags[dim] = [...vals.entries()].sort((a, b) => b[1].n - a[1].n || a[1].first - b[1].first).map(([v]) => v);
  }

  // nearest archetype centroid (ties → key order)
  let best: ArchetypeDTO | null = null;
  let bestD = Infinity;
  for (const a of [...doc.archetypes].sort((x, y) => (x.key < y.key ? -1 : 1))) {
    const d = doc.traits.reduce((acc, t) => acc + ((traits[t as Trait] ?? 0) - (a.centroid[t] ?? 0)) ** 2, 0);
    if (d < bestD) {
      bestD = d;
      best = { key: a.key, name: a.name, emoji: a.emoji, blurb: a.blurb };
    }
  }

  // favourites: catalog picks on search questions (in list order), then the person's own entries
  const favourites: string[] = [];
  for (const q of doc.questions) {
    const pick = picks[q.key];
    if (q.kind !== 'search' || !pick) continue;
    for (const o of q.options ?? []) if (pick.options.includes(o.key)) favourites.push(o.label);
    favourites.push(...(pick.custom ?? []));
  }

  return { traits, tags, archetype: best, ...(favourites.length ? { favourites } : {}) };
}
