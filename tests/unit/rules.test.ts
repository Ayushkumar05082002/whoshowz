// @vitest-environment node
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  AGE_BRACKETS, BOOKING_STATUSES, CITY_SLUG_RE, E164_RE, BUILTIN_FORMATS, EVENT_KINDS, EVENT_SLUG_RE, EVENT_STATUSES,
  EVENT_TAGS, GENDERS, HOLD_MINUTES, K_ANON, KEY_RE, LANGUAGES, MAX_LANGUAGES, MIN_SEATS, NAME_MAX, PAYMENT_STATUSES,
  POD_SIZE, REFUND_REASONS, RULES_VERSION, TABLE_PREFS, VOID_REASONS,
  isValidEmail, isValidName, showsTablePref, toE164,
} from '@shared/rules.ts';
import contentV1 from '@content/questionnaire.vibe.v1.json';
import content from '@content/questionnaire.vibe.v2.json';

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

describe('events: rules.ts ↔ SQL stay in sync', () => {
  const sql = (f: string) => readFileSync(join(process.cwd(), 'supabase/migrations', f), 'utf8');
  const schema = sql('20261208000100_events.sql');
  const api = sql('20261208000200_events_api.sql');
  const catalog = sql('20261209000200_catalog.sql');
  const ops = sql('20261209000300_ops.sql');
  const table = (name: string) => {
    const m = schema.match(new RegExp(`create table public\\.${name} \\(([\\s\\S]*?)\\n\\);`));
    if (!m) throw new Error(`table ${name} not found`);
    return m[1]!;
  };
  const quoted = (s: string | undefined) => [...(s ?? '').matchAll(/'([^']+)'/g)].map((x) => x[1]);
  const inList = (sqlText: string, column: string) =>
    quoted(sqlText.match(new RegExp(`\\b${column}\\b[^\\n]*?check \\(${column} in \\(([^)]*)\\)`))?.[1]);

  it('enums', () => {
    expect(inList(table('events'), 'kind')).toEqual([...EVENT_KINDS]);
    // the original CHECK (since replaced by a foreign key to event_formats) and the seeded built-ins
    expect(inList(table('events'), 'format')).toEqual([...BUILTIN_FORMATS]);
    expect([...catalog.matchAll(/^\s+\('([a-z_]+)', '[^']+', '[^']+', '[^']+', \d+\)[,;]$/gm)].map((m) => m[1])).toEqual([...BUILTIN_FORMATS]);
    expect(inList(table('events'), 'status')).toEqual([...EVENT_STATUSES]);
    expect(inList(table('bookings'), 'status')).toEqual([...BOOKING_STATUSES]);
    expect(quoted(table('payments').match(/status in \(('captured'[^)]*)\)/)?.[1])).toEqual([...PAYMENT_STATUSES]);
    // refund reasons were widened (goodwill) in …_ops.sql
    expect(quoted(ops.match(/check \(refund_reason in \(([^)]*)\)/)?.[1])).toEqual([...REFUND_REASONS]);
    expect(quoted(ops.match(/void_reason\s+text check \(void_reason in \(([^)]*)\)/)?.[1])).toEqual([...VOID_REASONS]);
    expect(quoted(table('events').match(/tags <@ array\[([^\]]*)\]/)?.[1])).toEqual([...EVENT_TAGS]);
    expect(quoted(table('events').match(/languages <@ array\[([^\]]*)\]/)?.[1])).toEqual([...LANGUAGES]);
    expect(quoted(table('events').match(/age_brackets <@ array\[([^\]]*)\]/)?.[1])).toEqual([...AGE_BRACKETS]);
  });

  it('numbers and formats', () => {
    expect(api).toContain(`now() + interval '${HOLD_MINUTES} minutes'`);
    expect(api).toContain(`>= ${K_ANON} -- K_ANON`);
    expect(table('events')).toMatch(new RegExp(`min_seats\\s+smallint not null default ${MIN_SEATS}\\b`));
    expect(table('events')).toMatch(new RegExp(`pod_size\\s+smallint not null default ${POD_SIZE}\\b`));
    expect(table('events')).toContain(`slug ~ '${EVENT_SLUG_RE.source}'`);
  });

  type Doc = { questions: Array<{ options?: Array<{ tags?: Record<string, string | string[]> }> }> };
  const vocabOf = (doc: Doc) => {
    const vocab = new Set<string>();
    for (const q of doc.questions) {
      for (const o of q.options ?? []) {
        for (const [dim, v] of Object.entries(o.tags ?? {})) {
          if (['interests', 'scenes', 'intent', 'group'].includes(dim)) for (const t of [v].flat()) vocab.add(t);
        }
      }
    }
    return vocab;
  };

  it("event tags are the quiz's own tag vocabulary (interests, scenes, intent, group)", () => {
    expect([...EVENT_TAGS].sort()).toEqual([...vocabOf(contentV1 as unknown as Doc)].sort());
  });

  it('the v2 questions tag people only with words events use (so matching keeps working)', () => {
    const v2 = vocabOf(content as unknown as Doc);
    expect([...v2].filter((t) => !(EVENT_TAGS as readonly string[]).includes(t))).toEqual([]);
    // v2 asks nothing about art, wanting "people like me", or what they hope to find (crew, romance, new city)
    expect(EVENT_TAGS.filter((t) => !v2.has(t)).sort()).toEqual(["art", "crew", "new_city", "romance", "similar"]);
  });
});
