// @vitest-environment node
/**
 * Questionnaire content checks: the shipped migration matches the JSON it was generated from,
 * and the content only references things the app actually has (keys, actions, traits).
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { KEY_RE, TRAITS } from '@shared/rules.ts';
import { ACTIONS } from '../../site/src/froggy/mascot/actions.ts';
import { DOC } from './fixtures.ts';

const MIGRATIONS = join(process.cwd(), 'supabase/migrations');
const migration = readFileSync(join(MIGRATIONS, '20261206000500_content_vibe_v1.sql'), 'utf8');
// Cities change after launch through their own migrations; the newest one that seeds them wins.
const citiesMigration = readdirSync(MIGRATIONS)
  .filter((f) => f.endsWith('.sql'))
  .sort()
  .map((f) => readFileSync(join(MIGRATIONS, f), 'utf8'))
  // the seeds, not hq's admin_save_city (which inserts one city with its values on the next line)
  .filter((sql) => /insert into public\.cities \(slug, name, status, sort\) values\r?\n/.test(sql))
  .at(-1)!;

describe('content JSON ↔ generated migration', () => {
  it('the migration publishes exactly the JSON (run `npm run content:migration` after editing it)', () => {
    const embedded = migration.match(/\$froggy_content\$(.*)\$froggy_content\$/s)?.[1];
    expect(embedded, 'no published JSON found in the migration').toBeTruthy();
    const { cities: _cities, ...questionnaire } = DOC;
    expect(JSON.parse(embedded!)).toEqual(questionnaire);
  });

  it('the newest cities migration seeds the same cities', () => {
    for (const c of DOC.cities) {
      expect(citiesMigration).toContain(`('${c.slug}', '${c.name.replaceAll("'", "''")}', '${c.status}', ${c.sort})`);
    }
  });
});

describe('content is well-formed', () => {
  const actions = new Set(Object.keys(ACTIONS));
  const used: Array<[string, string | undefined]> = [
    ...DOC.chapters.map((c) => [`chapter ${c.key}`, c.action] as [string, string]),
    ...DOC.questions.flatMap((q) => [
      [`${q.key}.leadAction`, q.leadAction] as [string, string | undefined],
      [`${q.key}.reaction`, q.reaction?.action] as [string, string | undefined],
      ...(q.options ?? []).map((o) => [`${q.key}.${o.key}`, o.action] as [string, string | undefined]),
      ...(q.scale?.reactions ?? []).map((r) => [`${q.key}.scale≤${r.upTo}`, r.action] as [string, string | undefined]),
    ]),
  ];

  it.each(used.filter(([, a]) => a != null))('%s uses a mascot action that exists (%s)', (_where, action) => {
    expect(actions.has(action!)).toBe(true);
  });

  it('keys are valid and unique', () => {
    const qKeys = DOC.questions.map((q) => q.key);
    expect(new Set(qKeys).size).toBe(qKeys.length);
    for (const q of DOC.questions) {
      expect(q.key).toMatch(KEY_RE);
      for (const o of q.options ?? []) expect(o.key).toMatch(KEY_RE);
    }
  });

  it('every question belongs to a chapter, and chapters appear in order', () => {
    const order = DOC.chapters.map((c) => c.key);
    const seen = DOC.questions.map((q) => order.indexOf(q.chapter));
    expect(seen.every((i) => i >= 0)).toBe(true);
    expect([...seen].sort((a, b) => a - b)).toEqual(seen);
  });

  it('selection limits make sense', () => {
    for (const q of DOC.questions) {
      if (q.kind === 'scale') {
        expect(q.scale, q.key).toBeTruthy();
        expect((q.scale!.initial - q.scale!.min) % q.scale!.step, q.key).toBe(0);
        expect(q.scale!.reactions.at(-1)!.upTo, q.key).toBeGreaterThanOrEqual(q.scale!.max);
      } else if (q.kind === 'multi') {
        expect(q.maxSelect ?? 1, q.key).toBeLessThanOrEqual(q.options!.length);
      } else if (q.kind === 'this_or_that') {
        expect(q.options, q.key).toHaveLength(2);
      }
    }
  });

  it('weights only use known traits, and every archetype has a centroid on them', () => {
    expect([...DOC.traits].sort()).toEqual([...TRAITS].sort());
    for (const q of DOC.questions) {
      for (const o of q.options ?? []) for (const t of Object.keys(o.traits ?? {})) expect(TRAITS, `${q.key}.${o.key}`).toContain(t);
      for (const t of Object.keys(q.scale?.traits ?? {})) expect(TRAITS, q.key).toContain(t);
    }
    for (const a of DOC.archetypes) expect(Object.keys(a.centroid).every((t) => (TRAITS as readonly string[]).includes(t)), a.key).toBe(true);
  });
});
