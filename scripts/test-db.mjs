#!/usr/bin/env node
/**
 * Database tests for the Froggy schema, RLS and API functions.
 *
 *   npm run test:db                 → local: PGlite (in-process Postgres) + a Supabase shim,
 *                                     applies every migration, then runs supabase/tests/*.test.sql
 *   npm run test:db -- --remote     → against SUPABASE_DB_URL (the dev project, migrations
 *                                     already pushed). Each file runs in a transaction that is
 *                                     ALWAYS rolled back, so nothing is left behind.
 *   npm run test:db -- 03           → only files whose name contains "03"
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
const MIGRATIONS = join(ROOT, 'supabase/migrations');
const TESTS = join(ROOT, 'supabase/tests');

const args = process.argv.slice(2);
const remote = args.includes('--remote');
const filters = args.filter((a) => !a.startsWith('--'));

const read = (p) => readFileSync(p, 'utf8');
const harness = read(join(TESTS, '_harness.sql'));
const testFiles = readdirSync(TESTS)
  .filter((f) => f.endsWith('.test.sql') && (!filters.length || filters.some((x) => f.includes(x))))
  .sort();

const c = { green: (s) => `\x1b[32m${s}\x1b[0m`, red: (s) => `\x1b[31m${s}\x1b[0m`, dim: (s) => `\x1b[2m${s}\x1b[0m` };

/** @type {{ exec(sql: string): Promise<void>, results(): Promise<any[]>, inTx(fn: () => Promise<void>): Promise<void>, close(): Promise<void> }} */
let db;

if (remote) {
  const url = process.env.SUPABASE_DB_URL;
  if (!url) {
    console.error('SUPABASE_DB_URL is not set (see .env.example).');
    process.exit(1);
  }
  const { default: postgres } = await import('postgres');
  const sql = postgres(url, { max: 1, prepare: false, onnotice: () => {} });
  let tx = null;
  db = {
    exec: (q) => (tx ?? sql).unsafe(q).then(() => {}),
    results: () => (tx ?? sql).unsafe('select * from _t order by n'),
    async inTx(fn) {
      const ROLLBACK = Symbol('rollback');
      try {
        await sql.begin(async (t) => {
          tx = t;
          await fn();
          throw ROLLBACK;
        });
      } catch (e) {
        if (e !== ROLLBACK) throw e;
      } finally {
        tx = null;
      }
    },
    close: () => sql.end(),
  };
  console.log(c.dim(`remote: ${url.replace(/:[^:@/]+@/, ':***@')}`));
} else {
  const { PGlite } = await import('@electric-sql/pglite');
  const pg = new PGlite();
  db = {
    exec: (q) => pg.exec(q).then(() => {}),
    results: () => pg.query('select * from _t order by n').then((r) => r.rows),
    async inTx(fn) {
      await pg.exec('begin');
      try { await fn(); } finally { await pg.exec('rollback'); }
    },
    close: () => pg.close(),
  };
  console.log(c.dim('local: PGlite + Supabase shim'));
  await db.exec(read(join(TESTS, '_supabase_shim.sql')));
  for (const file of readdirSync(MIGRATIONS).filter((f) => f.endsWith('.sql')).sort()) {
    try {
      await db.exec(read(join(MIGRATIONS, file)));
      console.log(c.dim(`  migrated ${file}`));
    } catch (e) {
      console.error(c.red(`✗ migration ${file} failed: ${e.message}`));
      if (e.position) console.error(c.dim(`  at character ${e.position}`));
      process.exit(1);
    }
  }
}

let passed = 0;
let failed = 0;
for (const file of testFiles) {
  console.log(`\n# ${file}`);
  await db.inTx(async () => {
    await db.exec(harness);
    try {
      await db.exec(read(join(TESTS, file)));
    } catch (e) {
      failed += 1;
      console.log(c.red(`not ok - ${file} aborted: ${e.code ?? ''} ${e.message}`));
    }
    let rows = [];
    try { rows = await db.results(); } catch { /* transaction aborted */ }
    for (const r of rows) {
      if (r.ok) { passed += 1; console.log(`${c.green('ok')} ${r.n} - ${r.description}`); }
      else { failed += 1; console.log(`${c.red('not ok')} ${r.n} - ${r.description}${r.detail ? c.dim(`  # ${r.detail}`) : ''}`); }
    }
  });
}

await db.close();
console.log(`\n${failed ? c.red(`✗ ${failed} failed`) : c.green('✓ all passed')}, ${passed} passed`);
process.exit(failed ? 1 : 0);
