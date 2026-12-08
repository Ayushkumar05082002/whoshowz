// @vitest-environment node
/**
 * The TS scoring port must agree with the database exactly — the mock (and anything else that
 * previews results) depends on it. Runs the real migrations in PGlite and compares both
 * implementations on the six personas plus a batch of random answer sets — for the published
 * questionnaire (v2) and for responses still pinned to v1.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ResultDTO } from '@shared/contract.ts';
import { computeResult } from '../../site/src/froggy/scoring.ts';
import { DOC, DOC_V1, PERSONAS, PERSONAS_V1, randomPicks, rng, toPicks, type PickSet } from './fixtures.ts';

const dir = (p: string) => join(process.cwd(), 'supabase', p);
const read = (p: string) => readFileSync(p, 'utf8');

let pg: PGlite;

beforeAll(async () => {
  pg = new PGlite();
  await pg.exec(read(`${dir('tests')}/_supabase_shim.sql`));
  for (const f of readdirSync(dir('migrations')).filter((x) => x.endsWith('.sql')).sort()) {
    await pg.exec(read(`${dir('migrations')}/${f}`));
  }
  await pg.exec('begin');
  await pg.exec(read(`${dir('tests')}/_harness.sql`));
}, 120_000);

afterAll(async () => {
  await pg?.exec('rollback').catch(() => {});
  await pg?.close();
});

const one = async <T>(sql: string, params: unknown[] = []): Promise<T> => (await pg.query<T>(sql, params)).rows[0]!;

/** The database's result for a pick-set: a v2 response, or (version 1) a response pinned to v1. */
async function sqlResult(picks: PickSet, version: 1 | 2 = 2): Promise<ResultDTO> {
  const { uid } = await one<{ uid: string }>('select pg_temp.new_user() as uid');
  let rid: string;
  if (version === 1) {
    rid = (await one<{ rid: string }>('select pg_temp.legacy_response($1, 1, $2::jsonb) as rid', [uid, JSON.stringify(picks)])).rid;
  } else {
    await pg.query('select api.start_response($1)', [uid]);
    rid = (await one<{ rid: string }>('select id as rid from public.responses where user_id = $1', [uid])).rid;
    await pg.query('select pg_temp.answer_all($1, $2, $3::jsonb)', [uid, rid, JSON.stringify(picks)]);
  }
  return (await one<{ result: ResultDTO }>('select private.compute_result($1) as result', [rid])).result;
}

function expectSame(sql: ResultDTO, ts: ResultDTO) {
  expect(ts.archetype?.key).toBe(sql.archetype?.key);
  for (const [t, v] of Object.entries(sql.traits)) {
    expect(ts.traits[t as keyof typeof ts.traits], `${t}: sql ${JSON.stringify(sql.traits)} ts ${JSON.stringify(ts.traits)}`).toBeCloseTo(v, 3);
  }
  expect(ts.tags).toEqual(sql.tags);
  expect(ts.favourites).toEqual(sql.favourites);
}

describe('scoring parity: SQL ↔ TypeScript (v2)', () => {
  it.each(Object.entries(PERSONAS))('%s', async (_name, { picks, expected }) => {
    const sql = await sqlResult(picks);
    expect(sql.archetype?.key).toBe(expected);
    expectSame(sql, computeResult(DOC, toPicks(picks)));
  });

  it('60 random answer sets (skips, stand-alone options, own titles)', async () => {
    const random = rng(2026);
    for (let i = 0; i < 60; i++) {
      const picks = randomPicks(random);
      expectSame(await sqlResult(picks), computeResult(DOC, toPicks(picks)));
    }
  }, 90_000);
});

describe('scoring parity: SQL ↔ TypeScript (v1 responses)', () => {
  it.each(Object.entries(PERSONAS_V1))('%s', async (_name, { picks, expected }) => {
    const sql = await sqlResult(picks, 1);
    expect(sql.archetype?.key).toBe(expected);
    expectSame(sql, computeResult(DOC_V1, toPicks(picks, DOC_V1)));
  });

  it('20 random answer sets', async () => {
    const random = rng(1999);
    for (let i = 0; i < 20; i++) {
      const picks = randomPicks(random, DOC_V1);
      expectSame(await sqlResult(picks, 1), computeResult(DOC_V1, toPicks(picks, DOC_V1)));
    }
  }, 60_000);
});
