// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { commonLanguages, draftPods, podCost, podHealth, podSizes, type PodGuest } from '@shared/pods.ts';

const g = (id: string, over: Partial<PodGuest> = {}): PodGuest => ({
  id, gender: 'woman', age_bracket: '21_24', languages: ['english', 'hindi'], energy: 0, archetype: null, ...over,
});

describe('podSizes', () => {
  it.each([
    [0, 6, []],
    [1, 6, [1]],
    [6, 6, [6]],
    [8, 6, [8]],
    [9, 6, [5, 4]],
    [12, 6, [6, 6]],
    [13, 6, [7, 6]],
    [20, 6, [7, 7, 6]],
  ])('%i guests, pods of %i → %j', (n, size, want) => expect(podSizes(n, size)).toEqual(want));

  it('sizes are within one of each other and add up', () => {
    for (let n = 1; n < 80; n++) {
      const s = podSizes(n, 6);
      expect(s.reduce((a, b) => a + b, 0)).toBe(n);
      expect(Math.max(...s) - Math.min(...s)).toBeLessThanOrEqual(1);
    }
  });
});

describe('health + cost', () => {
  it('finds the languages everyone speaks', () => {
    expect(commonLanguages([g('a'), g('b', { languages: ['hindi', 'punjabi'] })])).toEqual(['hindi']);
    expect(commonLanguages([g('a', { languages: ['tamil'] }), g('b', { languages: ['hindi'] })])).toEqual([]);
  });

  it('flags a lone man, a missing common language, wide ages and too many of one archetype', () => {
    const h = podHealth([
      g('a'), g('b'), g('c', { gender: 'man', languages: ['tamil'], age_bracket: '35_plus' }),
      g('d', { archetype: 'the_spark' }), g('e', { archetype: 'the_spark' }), g('f', { archetype: 'the_spark' }),
    ], { podSize: 6 });
    expect(h.warnings.map((w) => w.code).sort()).toEqual(['archetype_heavy', 'lone_gender', 'no_common_language', 'wide_ages']);
  });

  it('an all-women table has no lone-gender problem', () => {
    expect(podHealth([g('a'), g('b'), g('c')], { podSize: 3 }).warnings).toEqual([]);
    expect(podCost([g('a'), g('b'), g('c')], 0)).toBe(0);
  });
});

describe('drinking (quiz v2): nobody is the only non-drinker at a table of drinkers', () => {
  const table = (drinks: Array<string | null>) =>
    drinks.map((d, i) => g(`d${i}`, { gender: i % 2 ? 'man' : 'woman', drinks: d }));

  it('warns about, and costs, a lone non-drinker', () => {
    const lone = table(['no', 'social', 'regular', 'social']);
    expect(podHealth(lone, { podSize: 4 }).warnings.map((w) => w.code)).toContain('lone_non_drinker');
    expect(podCost(lone, null)).toBe(podCost(table(['social', 'social', 'regular', 'social']), null) + 3);
  });

  it('two non-drinkers, or answers nobody gave, are fine', () => {
    for (const t of [['no', 'no', 'social', 'regular'], ['no', null, null, 'social'], [null, null, null, null]]) {
      expect(podHealth(table(t), { podSize: 4 }).warnings.map((w) => w.code), t.join()).not.toContain('lone_non_drinker');
    }
  });

  it('the draft pairs non-drinkers up when it can', () => {
    const guests = [
      ...['no', 'no'].map((d, i) => g(`n${i}`, { drinks: d })),
      ...Array.from({ length: 6 }, (_, i) => g(`y${i}`, { drinks: 'social' })),
    ];
    const r = draftPods(guests, { podSize: 4, seed: 3 });
    for (const h of r.health) expect(h.warnings.map((w) => w.code)).not.toContain('lone_non_drinker');
  });
});

describe('draftPods', () => {
  const crowd: PodGuest[] = Array.from({ length: 18 }, (_, i) => g(`guest-${String(i).padStart(2, '0')}`, {
    gender: i % 3 === 0 ? 'man' : i % 3 === 1 ? 'woman' : 'non_binary',
    age_bracket: ['18_20', '21_24', '25_29', '30_34'][i % 4]!,
    languages: i === 5 ? ['tamil', 'english'] : ['english', 'hindi'],
    energy: (i % 5) - 2,
    archetype: ['the_spark', 'the_2am_philosopher', 'the_chaos_goblin'][i % 3]!,
  }));

  it('seats everyone exactly once, in balanced tables', () => {
    const r = draftPods(crowd, { podSize: 6 });
    expect(r.pods.map((p) => p.length)).toEqual([6, 6, 6]);
    expect(r.pods.flat().sort()).toEqual(crowd.map((c) => c.id).sort());
  });

  it('is deterministic for the same input and seed, whatever order the guests come in', () => {
    const a = draftPods(crowd, { podSize: 6, seed: 7 });
    const b = draftPods([...crowd].reverse(), { podSize: 6, seed: 7 });
    expect(b.pods).toEqual(a.pods);
  });

  it('never does worse than the starting draft and keeps a shared language everywhere it can', () => {
    const r = draftPods(crowd, { podSize: 6 });
    for (const h of r.health) expect(h.commonLanguages.length).toBeGreaterThan(0);
    const noSwaps = draftPods(crowd, { podSize: 6, maxPasses: 0 });
    expect(r.cost).toBeLessThanOrEqual(noSwaps.cost);
  });

  it('avoids a lone man when the numbers allow it', () => {
    const guests = [
      ...Array.from({ length: 8 }, (_, i) => g(`w${i}`)),
      g('m1', { gender: 'man' }), g('m2', { gender: 'man' }), g('m3', { gender: 'man' }), g('m4', { gender: 'man' }),
    ];
    const r = draftPods(guests, { podSize: 6 });
    for (const h of r.health) expect(h.warnings.map((w) => w.code)).not.toContain('lone_gender');
  });

  it('keeps people who asked for a women-only table away from men', () => {
    const guests = [
      g('w1', { womenOnly: true }), g('w2', { womenOnly: true }), g('w3'), g('w4'), g('w5'), g('w6'),
      g('m1', { gender: 'man' }), g('m2', { gender: 'man' }), g('m3', { gender: 'man' }),
      g('m4', { gender: 'man' }), g('m5', { gender: 'man' }), g('m6', { gender: 'man' }),
    ];
    const r = draftPods(guests, { podSize: 6 });
    const tableOf = (id: string) => r.pods.findIndex((p) => p.includes(id));
    for (const id of ['w1', 'w2']) expect(r.pods[tableOf(id)]!.some((x) => x.startsWith('m'))).toBe(false);
    for (const h of r.health) expect(h.warnings.map((w) => w.code)).not.toContain('women_only');
  });

  it('handles nobody and one person', () => {
    expect(draftPods([], { podSize: 6 }).pods).toEqual([]);
    expect(draftPods([g('solo')], { podSize: 6 }).pods).toEqual([['solo']]);
  });
});
