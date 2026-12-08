/**
 * Pod auto-draft: splits an event's confirmed guests into tables of about `podSize`. Pure and
 * deterministic (same guests + seed → same pods), so hq can show a draft, and the team moves
 * people around and finalises it. Dependency-free (bundled into hq).
 *
 *   hard  every table shares at least one language, and anyone who asked for a women-only
 *         table isn't seated with men (both scored so high they're only broken when there's
 *         no way round it, and then flagged)
 *   soft  age brackets close together · no lone woman or lone man at a mixed table ·
 *         each table's energy near the event's average · at most two of one archetype ·
 *         nobody who doesn't drink is the only one at a table of drinkers (quiz v2)
 *
 * Method: a snake draft by energy (so tables start balanced), then pairwise swaps between tables
 * while any swap lowers the total cost.
 */

export interface PodGuest {
  id: string;
  gender: string | null;
  age_bracket: string | null;
  languages: readonly string[];
  /** The quiz's energy trait (any scale; only differences matter). null = unknown. */
  energy: number | null;
  archetype: string | null;
  /** Asked for women-only tables (profile table_pref). */
  womenOnly?: boolean;
  /** The quiz's drinking answer (v2): no · social · regular. null/missing = unknown or not shared. */
  drinks?: string | null;
}

export interface PodWarning {
  code: 'no_common_language' | 'women_only' | 'lone_gender' | 'wide_ages' | 'archetype_heavy' | 'lone_non_drinker' | 'size';
  text: string;
}

export interface PodHealth {
  size: number;
  commonLanguages: string[];
  women: number;
  men: number;
  others: number;
  ageSpread: number;
  energyMean: number | null;
  warnings: PodWarning[];
}

const AGE_ORDER = ['18_20', '21_24', '25_29', '30_34', '35_plus'];

/** k tables for n guests at about `podSize` each, sizes within one of each other. */
export function podSizes(n: number, podSize: number): number[] {
  if (n <= 0) return [];
  const k = Math.max(1, Math.round(n / Math.max(2, podSize)));
  const base = Math.floor(n / k);
  const extra = n % k;
  return Array.from({ length: k }, (_, i) => base + (i < extra ? 1 : 0));
}

export function commonLanguages(members: readonly PodGuest[]): string[] {
  if (!members.length) return [];
  let common = new Set(members[0]!.languages);
  for (const m of members.slice(1)) common = new Set(m.languages.filter((l) => common.has(l)));
  return [...common].sort();
}

const mean = (xs: number[]): number | null => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);

/** One person who doesn't drink, with two or more who do (unknowns don't count either way). */
function loneNonDrinker(members: readonly PodGuest[]): boolean {
  const no = members.filter((m) => m.drinks === 'no').length;
  const yes = members.filter((m) => m.drinks === 'social' || m.drinks === 'regular').length;
  return no === 1 && yes >= 2;
}

export function podHealth(members: readonly PodGuest[], opts: { podSize: number; targetSize?: number }): PodHealth {
  const langs = commonLanguages(members);
  const women = members.filter((m) => m.gender === 'woman').length;
  const men = members.filter((m) => m.gender === 'man').length;
  const ages = members.map((m) => AGE_ORDER.indexOf(m.age_bracket ?? '')).filter((i) => i >= 0);
  const ageSpread = ages.length ? Math.max(...ages) - Math.min(...ages) : 0;
  const energyMean = mean(members.map((m) => m.energy).filter((e): e is number => e !== null));
  const archetypes = new Map<string, number>();
  for (const m of members) if (m.archetype) archetypes.set(m.archetype, (archetypes.get(m.archetype) ?? 0) + 1);

  const warnings: PodWarning[] = [];
  if (members.length > 1 && langs.length === 0) warnings.push({ code: 'no_common_language', text: 'no language everyone speaks' });
  if (men > 0 && members.some((m) => m.womenOnly)) warnings.push({ code: 'women_only', text: 'someone asked for a women-only table' });
  if (women > 0 && men > 0 && (women === 1 || men === 1)) {
    warnings.push({ code: 'lone_gender', text: women === 1 ? 'only one woman' : 'only one man' });
  }
  if (ageSpread >= 2) warnings.push({ code: 'wide_ages', text: 'ages far apart' });
  const heavy = [...archetypes.entries()].filter(([, n]) => n > 2);
  if (heavy.length) warnings.push({ code: 'archetype_heavy', text: `${heavy[0]![1]}× the same archetype` });
  if (loneNonDrinker(members)) warnings.push({ code: 'lone_non_drinker', text: 'only one non-drinker' });
  const target = opts.targetSize ?? opts.podSize;
  if (members.length && (members.length < Math.max(2, target - 2) || members.length > target + 2)) {
    warnings.push({ code: 'size', text: `${members.length} people (aim for ${target})` });
  }
  return { size: members.length, commonLanguages: langs, women, men, others: members.length - women - men, ageSpread, energyMean, warnings };
}

/** The cost of one table (lower is better). */
export function podCost(members: readonly PodGuest[], targetEnergy: number | null): number {
  if (members.length < 2) return 0;
  let cost = 0;
  if (commonLanguages(members).length === 0) cost += 100;
  const women = members.filter((m) => m.gender === 'woman').length;
  const men = members.filter((m) => m.gender === 'man').length;
  // per man, so every swap towards an all-women table counts (no plateau for the local search)
  cost += 30 * men * members.filter((m) => m.womenOnly).length;
  if (women > 0 && men > 0 && (women === 1 || men === 1)) cost += 6;
  const ages = members.map((m) => AGE_ORDER.indexOf(m.age_bracket ?? '')).filter((i) => i >= 0);
  if (ages.length) cost += Math.max(0, Math.max(...ages) - Math.min(...ages) - 1) * 3;
  const em = mean(members.map((m) => m.energy).filter((e): e is number => e !== null));
  if (em !== null && targetEnergy !== null) cost += Math.abs(em - targetEnergy) * 4;
  const counts = new Map<string, number>();
  for (const m of members) if (m.archetype) counts.set(m.archetype, (counts.get(m.archetype) ?? 0) + 1);
  for (const n of counts.values()) if (n > 2) cost += (n - 2) * 2;
  if (loneNonDrinker(members)) cost += 3;
  return cost;
}

function rng(seed: number): () => number {
  let a = seed >>> 0 || 1;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface DraftResult {
  /** Guest ids per table. */
  pods: string[][];
  cost: number;
  health: PodHealth[];
}

export function draftPods(guests: readonly PodGuest[], opts: { podSize: number; seed?: number; maxPasses?: number }): DraftResult {
  const sizes = podSizes(guests.length, opts.podSize);
  if (!sizes.length) return { pods: [], cost: 0, health: [] };
  const random = rng(opts.seed ?? 1);
  // stable input order, then a seeded shuffle to break ties between similar guests
  const ordered = [...guests].sort((a, b) => a.id.localeCompare(b.id)).map((g) => ({ g, r: random() }));
  ordered.sort((a, b) => (b.g.energy ?? 0) - (a.g.energy ?? 0) || a.r - b.r);
  const known = guests.map((g) => g.energy).filter((e): e is number => e !== null);
  const targetEnergy = mean(known);

  // snake draft into tables with room
  const pods: PodGuest[][] = sizes.map(() => []);
  let i = 0;
  let dir = 1;
  for (const { g } of ordered) {
    let guard = 0;
    while (pods[i]!.length >= sizes[i]! && guard++ < pods.length * 2) {
      i += dir;
      if (i >= pods.length || i < 0) { dir = -dir; i += dir; }
    }
    pods[i]!.push(g);
    i += dir;
    if (i >= pods.length || i < 0) { dir = -dir; i += dir; }
  }

  // pairwise swaps while they help
  const costs = pods.map((p) => podCost(p, targetEnergy));
  const maxPasses = opts.maxPasses ?? 40;
  for (let pass = 0; pass < maxPasses; pass++) {
    let improved = false;
    for (let a = 0; a < pods.length; a++) {
      for (let b = a + 1; b < pods.length; b++) {
        const pa = pods[a]!;
        const pb = pods[b]!;
        for (let x = 0; x < pa.length; x++) {
          for (let y = 0; y < pb.length; y++) {
            const na = [...pa];
            const nb = [...pb];
            [na[x], nb[y]] = [pb[y]!, pa[x]!];
            const ca = podCost(na, targetEnergy);
            const cb = podCost(nb, targetEnergy);
            if (ca + cb < costs[a]! + costs[b]! - 1e-9) {
              pods[a] = na;
              pods[b] = nb;
              costs[a] = ca;
              costs[b] = cb;
              improved = true;
              break;
            }
          }
          if (pods[a] !== pa) break;
        }
      }
    }
    if (!improved) break;
  }

  return {
    pods: pods.map((p) => p.map((g) => g.id)),
    cost: costs.reduce((s, c) => s + c, 0),
    health: pods.map((p, k) => podHealth(p, { podSize: opts.podSize, targetSize: sizes[k] })),
  };
}
