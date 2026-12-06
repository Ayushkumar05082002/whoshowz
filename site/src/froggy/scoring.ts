/**
 * TypeScript port of private.compute_result (migrations/…_scoring.sql), used by the mock backend
 * and by the parity unit test. The database stays the source of truth in production.
 */
import type { ArchetypeDTO, ResultDTO } from '@shared/contract.ts';
import type { Trait } from '@shared/rules.ts';

/* The content document (supabase/content/questionnaire.*.json) — includes the private weights. */
export interface ContentOption {
  key: string;
  emoji?: string;
  label: string;
  reaction?: string;
  action?: string;
  traits?: Partial<Record<string, number>>;
  tags?: Record<string, string>;
}
export interface ContentQuestion {
  key: string;
  chapter: string;
  kind: 'single' | 'multi' | 'this_or_that' | 'scale';
  lead?: string;
  leadAction?: string;
  prompt: string;
  minSelect?: number;
  maxSelect?: number;
  required?: boolean;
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
  [questionKey: string]: { options: string[]; scale: number | null };
}

/**
 * Postgres `round(numeric, 3)`: exact decimal, halves away from zero. Floats need a nudge —
 * 0.1125 is stored as 0.11249999…, and Math.round sends -112.5 to -112.
 */
const round3 = (n: number) => (Math.sign(n) * Math.round(Math.abs(n) * 1000 + 1e-9)) / 1000 || 0;
const maxSelectOf = (q: ContentQuestion) => (q.kind === 'multi' ? (q.maxSelect ?? 1) : 1);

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

  // tags: per dimension, by frequency then first appearance
  const seen = new Map<string, Map<string, { n: number; first: number }>>();
  doc.questions.forEach((q, qi) => {
    const pick = picks[q.key];
    if (!pick) return;
    (q.options ?? []).forEach((o, oi) => {
      if (!pick.options.includes(o.key)) return;
      for (const [dim, val] of Object.entries(o.tags ?? {})) {
        const d = seen.get(dim) ?? new Map<string, { n: number; first: number }>();
        const cur = d.get(val);
        d.set(val, { n: (cur?.n ?? 0) + 1, first: Math.min(cur?.first ?? Infinity, (qi + 1) * 100 + (oi + 1)) });
        seen.set(dim, d);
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

  return { traits, tags, archetype: best };
}
