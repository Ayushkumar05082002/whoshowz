import { describe, expect, it } from 'vitest';
import { TRAITS } from '@shared/rules.ts';
import { computeResult } from '../../site/src/froggy/scoring.ts';
import { DOC, DOC_V1, PERSONAS, PERSONAS_V1, randomPicks, rng, toPicks } from './fixtures.ts';

describe('computeResult (TS port of private.compute_result)', () => {
  it.each(Object.entries(PERSONAS))('%s lands on its archetype', (_name, { expected, picks }) => {
    expect(computeResult(DOC, toPicks(picks)).archetype?.key).toBe(expected);
  });

  it.each(Object.entries(PERSONAS_V1))('v1: %s still lands on its archetype', (_name, { expected, picks }) => {
    expect(computeResult(DOC_V1, toPicks(picks, DOC_V1)).archetype?.key).toBe(expected);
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

  it('energy separates the spark from the comfort blanket', () => {
    const low = computeResult(DOC, toPicks({ ...PERSONAS.blanket!.picks }));
    const high = computeResult(DOC, toPicks({ ...PERSONAS.spark!.picks }));
    expect(high.traits.energy).toBeGreaterThan(0.5);
    expect(low.traits.energy).toBeLessThan(-0.5);
  });

  it('tags list the most frequent value first, then the first picked', () => {
    // travel is picked first, but food comes up twice (topics + hangout)
    const { tags } = computeResult(DOC, toPicks({
      talk_topics: ['travel', 'food_cafes', 'psychology_philosophy'], hangout_scene: ['street_food'],
    }));
    expect(tags.interests).toEqual(['food', 'travel', 'books']);
    expect(computeResult(DOC_V1, toPicks(PERSONAS_V1.philosopher!.picks, DOC_V1)).tags.humour?.[0]).toBe('deadpan');
  });

  it('list-valued tags (a title\'s genres) are counted per value', () => {
    const { tags, favourites } = computeResult(DOC, toPicks({ favourite_titles: ['three_idiots', 'dark'] }));
    expect(tags.genres).toEqual(['comedy', 'drama', 'coming_of_age', 'sci_fi', 'mystery', 'thriller']);
    expect(tags.screen).toEqual(['bollywood', 'international']);
    expect(favourites).toEqual(['3 Idiots', 'Dark']);
  });

  it('own titles are favourites but carry no tags; skipped and text answers carry nothing', () => {
    const r = computeResult(DOC, toPicks({ favourite_titles: { options: [], custom: ['Delhi 6'] }, job_title: 'CA', drinks_smoking: null }));
    expect(r.favourites).toEqual(['Delhi 6']);
    expect(r.tags).toEqual({});
    expect(Object.values(r.traits).every((v) => v === 0)).toBe(true);
  });

  it('drinking & smoking become structured tags', () => {
    expect(computeResult(DOC, toPicks({ drinks_smoking: ['drinks_socially', 'smokes_occasionally'] })).tags)
      .toMatchObject({ drinks: ['social'], smokes: ['occasional'] });
    expect(computeResult(DOC, toPicks({ drinks_smoking: ['neither'] })).tags).toMatchObject({ drinks: ['no'], smokes: ['no'] });
    expect(computeResult(DOC, toPicks({ drinks_smoking: ['prefer_not_to_say'] })).tags).toEqual({});
  });

  it('an empty response scores 0 everywhere but still gets a label', () => {
    const r = computeResult(DOC, {});
    expect(Object.values(r.traits).every((v) => v === 0)).toBe(true);
    expect(r.archetype).not.toBeNull();
  });
});
