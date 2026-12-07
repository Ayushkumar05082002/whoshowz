// @vitest-environment node
/**
 * hq's registries live in TypeScript (_shared/admin-perms.ts, _shared/settings.ts) and are mirrored
 * in SQL, which is what actually enforces them. Runs every migration in PGlite and checks the two
 * agree: the role → permission matrix, and every default SQL falls back to for a setting.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PERMISSIONS, PERMISSION_INFO, ROLES, ROLE_PERMISSIONS } from '@shared/admin-perms.ts';
import { SETTINGS, SETTING_KEYS, checkSetting } from '@shared/settings.ts';

const dir = (p: string) => join(process.cwd(), 'supabase', p);
const read = (p: string) => readFileSync(p, 'utf8');
const migrations = readdirSync(dir('migrations')).filter((x) => x.endsWith('.sql')).sort();

let pg: PGlite;

beforeAll(async () => {
  pg = new PGlite();
  await pg.exec(read(`${dir('tests')}/_supabase_shim.sql`));
  for (const f of migrations) await pg.exec(read(`${dir('migrations')}/${f}`));
}, 120_000);

afterAll(async () => {
  await pg?.close();
});

describe('roles and permissions: admin-perms.ts ↔ private.role_permissions', () => {
  it('every role has exactly the permissions the TS matrix gives it', async () => {
    const { rows } = await pg.query<{ role: string; perms: string[] }>(
      'select role, array_agg(perm order by perm) as perms from private.role_permissions group by role order by role',
    );
    const sql = Object.fromEntries(rows.map((r) => [r.role, r.perms]));
    const ts = Object.fromEntries(ROLES.map((r) => [r, [...ROLE_PERMISSIONS[r]].sort()]));
    expect(Object.keys(sql).sort()).toEqual([...ROLES].sort());
    expect(sql).toEqual(ts);
  });

  it('the role CHECK lists the same roles', async () => {
    const { rows } = await pg.query<{ def: string }>(
      `select pg_get_constraintdef(c.oid) as def from pg_constraint c
       where c.conrelid = 'private.staff'::regclass and c.contype = 'c' and pg_get_constraintdef(c.oid) like '%role%'`,
    );
    const roles = [...(rows[0]?.def ?? '').matchAll(/'([a-z]+)'/g)].map((m) => m[1]);
    expect(roles.sort()).toEqual([...ROLES].sort());
  });

  it('owner and admin hold every permission; every permission is described', () => {
    expect([...ROLE_PERMISSIONS.owner].sort()).toEqual([...PERMISSIONS].sort());
    expect([...ROLE_PERMISSIONS.admin].sort()).toEqual([...PERMISSIONS].sort());
    expect(Object.keys(PERMISSION_INFO).sort()).toEqual([...PERMISSIONS].sort());
    for (const r of ROLES) for (const p of ROLE_PERMISSIONS[r]) expect(PERMISSIONS).toContain(p);
  });

  it('a viewer can read but never see PII or change anything', () => {
    const v = ROLE_PERMISSIONS.viewer;
    expect(v).not.toContain('users.pii');
    expect(v.every((p) => p.endsWith('.read'))).toBe(true);
  });
});

describe('settings: settings.ts ↔ SQL', () => {
  // every place SQL reads a setting, with the default it falls back to
  const reads = migrations.flatMap((f) =>
    [...read(`${dir('migrations')}/${f}`).matchAll(/private\.setting\('([a-z_.]+)', '([^']*)'::jsonb\)/g)].map((m) => ({ file: f, key: m[1]!, fallback: m[2]! })),
  );

  it('SQL only reads keys that exist, with the same default', () => {
    expect(reads.length).toBeGreaterThan(0);
    for (const r of reads) {
      expect(SETTING_KEYS, `${r.file}: ${r.key}`).toContain(r.key);
      expect(JSON.parse(r.fallback), `${r.file}: ${r.key}`).toEqual(SETTINGS[r.key as keyof typeof SETTINGS].default);
    }
  });

  it('every key fits the SQL key CHECK and every default passes its own validation', async () => {
    for (const k of SETTING_KEYS) {
      const { rows } = await pg.query<{ ok: boolean }>(`select $1 ~ '^[a-z_]+\\.[a-z_]+$' as ok`, [k]);
      expect(rows[0]!.ok, k).toBe(true);
      const d = SETTINGS[k].default;
      if (d !== null) expect(checkSetting(k, d), k).toBeNull();
    }
  });

  it('private.setting falls back to the default until someone saves a value', async () => {
    const { rows } = await pg.query<{ v: unknown }>(`select private.setting('events.default_capacity', '12'::jsonb) as v`);
    expect(rows[0]!.v).toBe(SETTINGS['events.default_capacity'].default);
  });
});
