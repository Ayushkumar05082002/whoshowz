// @vitest-environment node
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  AGE_BRACKETS, CITY_SLUG_RE, E164_RE, GENDERS, KEY_RE, LANGUAGES, MAX_LANGUAGES, NAME_MAX, RULES_VERSION, TABLE_PREFS,
  isValidEmail, isValidName, showsTablePref, toE164,
} from '@shared/rules.ts';

describe('toE164', () => {
  it.each([
    ['98765 43210', '+919876543210'],
    ['09876543210', '+919876543210'],
    ['919876543210', '+919876543210'],
    ['+91 98765-43210', '+919876543210'],
    ['(+91) 98765 43210', '+919876543210'],
    ['+44 7700 900123', '+447700900123'],
    ['0044 7700 900123', '+447700900123'],
  ])('%s → %s', (input, want) => expect(toE164(input)).toBe(want));

  it.each(['', '12345', '5876543210', '+91 12345 67890', '+0 123 456 789', 'call me maybe'])('rejects %j', (input) => {
    expect(toE164(input)).toBeNull();
  });
});

describe('isValidName', () => {
  it.each(['Riya', 'José', 'Anne-Marie', "D'Souza", 'Dr. Who', 'प्रिया', 'ਹਰਪ੍ਰੀਤ', '  Riya   Sharma  '])('accepts %j', (n) => {
    expect(isValidName(n)).toBe(true);
  });
  it.each(['', '   ', 'R2D2', '🐸', '-Riya', 'x'.repeat(NAME_MAX + 1)])('rejects %j', (n) => {
    expect(isValidName(n)).toBe(false);
  });
});

describe('isValidEmail', () => {
  it('is pragmatic', () => {
    expect(isValidEmail(' riya@example.com ')).toBe(true);
    expect(isValidEmail('riya+froggy@mail.co.in')).toBe(true);
    expect(isValidEmail('riya@example')).toBe(false);
    expect(isValidEmail('riya @example.com')).toBe(false);
    expect(isValidEmail(`${'a'.repeat(250)}@x.co`)).toBe(false);
  });
});

describe('showsTablePref', () => {
  it('everyone except men (and not before we know)', () => {
    expect(GENDERS.filter(showsTablePref)).toEqual(['woman', 'non_binary', 'prefer_not']);
    expect(showsTablePref(null)).toBe(false);
  });
});

/**
 * rules.ts is shared by the browser and the Edge Function; the database enforces the same rules in
 * CHECK constraints and SQL. If one side changes without the other, this fails.
 */
describe('rules.ts ↔ SQL stay in sync', () => {
  const sql = (f: string) => readFileSync(join(process.cwd(), 'supabase/migrations', f), 'utf8');
  const schema = sql('20261206000100_core_schema.sql');
  const api = sql('20261206000400_api_functions.sql');
  const inList = (column: string) => {
    const m = schema.match(new RegExp(`${column}\\s+text\\s+check\\s*\\(${column} in \\(([^)]*)\\)`));
    return m ? [...m[1]!.matchAll(/'([^']+)'/g)].map((x) => x[1]) : null;
  };

  it('enums', () => {
    expect(inList('age_bracket')).toEqual([...AGE_BRACKETS]);
    expect(inList('gender')).toEqual([...GENDERS]);
    expect(inList('table_pref')).toEqual([...TABLE_PREFS]);
    const langs = schema.match(/languages <@ array\[([^\]]*)\]/)?.[1];
    expect([...(langs ?? '').matchAll(/'([^']+)'/g)].map((x) => x[1])).toEqual([...LANGUAGES]);
    expect(schema).toContain(`cardinality(languages) <= ${MAX_LANGUAGES}`);
  });

  it('formats', () => {
    expect(schema).toContain(`whatsapp_e164 ~ '${E164_RE.source}'`);
    expect(schema).toContain(`slug ~ '${CITY_SLUG_RE.source}'`);
    expect(schema).toContain(`key ~ '${KEY_RE.source}'`);
    expect(schema).toContain(`char_length(display_name) between 1 and ${NAME_MAX}`);
  });

  it('house-rules version and the women-only rule', () => {
    expect(api).toContain(`rules_version is distinct from '${RULES_VERSION}'`);
    expect(api).toContain(`then '${RULES_VERSION}' else p.rules_version`);
    expect(api).toMatch(/gender', p\.gender\) = 'man' then null/);
  });
});
