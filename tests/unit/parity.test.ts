// @vitest-environment node
/**
 * The TS scoring port must agree with the database exactly — the mock (and anything else that
 * previews results) depends on it. Runs the real migrations in PGlite and compares both
 * implementations on the six personas plus a batch of random answer sets.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ResultDTO } from '@shared/contract.ts';
import { computeResult } from '../../site/src/froggy/scoring.ts';
import { DOC, PERSONAS, randomPicks, rng, toPicks } from './fixtures.ts';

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

async function sqlResult(picks: Record<string, unknown>): Promise<ResultDTO> {
  const { uid } = await one<{ uid: string }>('select pg_temp.new_user() as uid');
  await pg.query('select api.start_response($1)', [uid]);
  const { rid } = await one<{ rid: string }>('select id as rid from public.responses where user_id = $1', [uid]);
  await pg.query('select pg_temp.answer_all($1, $2, $3::jsonb)', [uid, rid, JSON.stringify(picks)]);
  return (await one<{ result: ResultDTO }>('select private.compute_result($1) as result', [rid])).result;
}

function expectSame(sql: ResultDTO, ts: ResultDTO) {
  expect(ts.archetype?.key).toBe(sql.archetype?.key);
  for (const [t, v] of Object.entries(sql.traits)) {
    expect(ts.traits[t as keyof typeof ts.traits], `${t}: sql ${JSON.stringify(sql.traits)} ts ${JSON.stringify(ts.traits)}`).toBeCloseTo(v, 3);
  }
  expect(ts.tags).toEqual(sql.tags);
}

describe('scoring parity: SQL ↔ TypeScript', () => {
  it.each(Object.entries(PERSONAS))('%s', async (_name, { picks }) => {
    expectSame(await sqlResult(picks), computeResult(DOC, toPicks(picks)));
  });

  it('40 random answer sets', async () => {
    const random = rng(2026);
    for (let i = 0; i < 40; i++) {
      const picks = randomPicks(random);
      expectSame(await sqlResult(picks), computeResult(DOC, toPicks(picks)));
    }
  }, 60_000);
});
