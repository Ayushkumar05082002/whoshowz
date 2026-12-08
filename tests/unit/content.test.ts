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
import { titleKey } from '../../site/src/froggy/answers.ts';
import { DOC, DOC_V1 } from './fixtures.ts';

const MIGRATIONS = join(process.cwd(), 'supabase/migrations');
const CONTENT = [
  { version: 1, doc: DOC_V1, sql: readFileSync(join(MIGRATIONS, '20261206000500_content_vibe_v1.sql'), 'utf8') },
  { version: 2, doc: DOC, sql: readFileSync(join(MIGRATIONS, '20261210000200_content_vibe_v2.sql'), 'utf8') },
];
// Cities change after launch through their own migrations; the newest one that seeds them wins.
const citiesMigration = readdirSync(MIGRATIONS)
  .filter((f) => f.endsWith('.sql'))
  .sort()
  .map((f) => readFileSync(join(MIGRATIONS, f), 'utf8'))
  // the seeds, not hq's admin_save_city (which inserts one city with its values on the next line)
  .filter((sql) => /insert into public\.cities \(slug, name, status, sort\) values\r?\n/.test(sql))
  .at(-1)!;

describe('content JSON ↔ generated migration', () => {
  it.each(CONTENT)('v$version: the migration publishes exactly the JSON (run `npm run content:migration` after editing it)', ({ doc, sql }) => {
    const embedded = sql.match(/\$froggy_content\$(.*)\$froggy_content\$/s)?.[1];
    expect(embedded, 'no published JSON found in the migration').toBeTruthy();
    const { cities: _cities, ...questionnaire } = doc;
    expect(JSON.parse(embedded!)).toEqual(questionnaire);
  });

  it('later versions leave cities alone (hq edits them in production)', () => {
    expect(CONTENT[1]!.sql).not.toMatch(/public\.cities/);
    expect(DOC.cities).toEqual(DOC_V1.cities);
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
        expect(q.maxSelect ?? 1, q.key).toBeLessThanOrEqual(q.options!.filter((o) => !o.exclusive).length);
      } else if (q.kind === 'search') {
        expect(q.maxSelect, q.key).toBeGreaterThan(1);
        for (const f of q.featured ?? []) expect(q.options!.map((o) => o.key), `${q.key} features ${f}`).toContain(f);
      } else if (q.kind === 'text') {
        expect(q.options ?? [], q.key).toHaveLength(0);
        expect(q.maxLength, q.key).toBeGreaterThan(0);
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

describe('v2: the india-focused questions', () => {
  const titles = DOC.questions.find((q) => q.key === 'favourite_titles')!;

  it('13 questions, the two optional ones skippable', () => {
    expect(DOC.questions).toHaveLength(13);
    expect(DOC.questions.filter((q) => q.required === false).map((q) => q.key)).toEqual(['job_title', 'drinks_smoking']);
    for (const q of DOC.questions.filter((x) => x.required === false)) expect(q.skipLabel, q.key).toBeTruthy();
  });

  it('every listed title has a year, a type, an origin and at least one genre', () => {
    for (const o of titles.options!) {
      expect(o.meta?.year, o.key).toBeGreaterThan(1900);
      expect(['movie', 'show', 'anime'], o.key).toContain(o.meta?.type);
      expect(o.meta?.origin, o.key).toBeTruthy();
      expect((o.tags?.genres as string[] | undefined)?.length ?? 0, o.key).toBeGreaterThan(0);
    }
  });

  it('titles cover bollywood, regional indian cinema, hollywood, anime and international shows', () => {
    const origins = new Set(titles.options!.map((o) => o.meta?.origin));
    for (const o of ['bollywood', 'tamil', 'telugu', 'malayalam', 'kannada', 'marathi', 'bengali', 'punjabi', 'hollywood', 'korean', 'anime', 'international']) {
      expect(origins, o).toContain(o);
    }
  });

  it('no two titles share a name or alias (so a typed title matches exactly one)', () => {
    const seen = new Map<string, string>();
    for (const o of titles.options!) {
      for (const name of [o.label, ...(o.meta?.aka ?? [])]) {
        const k = titleKey(name);
        const other = seen.get(k);
        expect(other === undefined || other === o.key, `"${name}" (${o.key}) clashes with ${other}`).toBe(true);
        seen.set(k, o.key);
      }
    }
  });

  it('drinking & smoking: one habit each, and the two stand-alone answers', () => {
    const q = DOC.questions.find((x) => x.key === 'drinks_smoking')!;
    expect(q.options!.filter((o) => o.exclusive).map((o) => o.key)).toEqual(['neither', 'prefer_not_to_say']);
    expect(q.options!.filter((o) => o.group === 'drinking').map((o) => o.key)).toEqual(['drinks_socially', 'drinks_regularly']);
    expect(q.options!.filter((o) => o.group === 'smoking').map((o) => o.key)).toEqual(['smokes_occasionally', 'smokes_regularly']);
    for (const o of q.options!) expect(o.traits ?? {}, o.key).toEqual({}); // never part of the personality score
  });

  it('keeps the six archetypes (and their centroids) from v1', () => {
    expect(DOC.archetypes).toEqual(DOC_V1.archetypes);
  });
});
