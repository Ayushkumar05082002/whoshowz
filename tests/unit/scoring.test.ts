import { describe, expect, it } from 'vitest';
import { TRAITS } from '@shared/rules.ts';
import { computeResult } from '../../site/src/froggy/scoring.ts';
import { DOC, PERSONAS, randomPicks, rng, toPicks } from './fixtures.ts';

describe('computeResult (TS port of private.compute_result)', () => {
  it.each(Object.entries(PERSONAS))('%s lands on its archetype', (_name, { expected, picks }) => {
    expect(computeResult(DOC, toPicks(picks)).archetype?.key).toBe(expected);
  });

  it('every trait is present and within [-1, 1], rounded to 3 places', () => {
    const random = rng(7);
    for (let i = 0; i < 200; i++) {
      const { traits } = computeResult(DOC, toPicks(randomPicks(random)));
      expect(Object.keys(traits).sort()).toEqual([...TRAITS].sort());
      for (const v of Object.values(traits)) {
        expect(v).toBeGreaterThanOrEqual(-1);
        expect(v).toBeLessThanOrEqual(1);
        expect(Math.round(v * 1000) / 1000).toBe(v);
      }
    }
  });

  it('is deterministic and ignores the order answers arrive in', () => {
    const picks = toPicks(PERSONAS.scout!.picks);
    const reversed = Object.fromEntries(Object.entries(picks).reverse());
    expect(computeResult(DOC, reversed)).toEqual(computeResult(DOC, picks));
  });

  it('the extremes of the social battery pull energy in opposite directions', () => {
    const low = computeResult(DOC, toPicks({ ...PERSONAS.blanket!.picks }));
    const high = computeResult(DOC, toPicks({ ...PERSONAS.spark!.picks }));
    expect(high.traits.energy).toBeGreaterThan(0.5);
    expect(low.traits.energy).toBeLessThan(-0.5);
  });

  it('tags list the most frequent value first', () => {
    const { tags } = computeResult(DOC, toPicks(PERSONAS.philosopher!.picks));
    expect(tags.humour?.[0]).toBe('deadpan');
  });

  it('an empty response scores 0 everywhere but still gets a label', () => {
    const r = computeResult(DOC, {});
    expect(Object.values(r.traits).every((v) => v === 0)).toBe(true);
    expect(r.archetype).not.toBeNull();
  });
});
