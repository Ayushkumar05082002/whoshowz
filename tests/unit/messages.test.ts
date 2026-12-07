// @vitest-environment node
/**
 * Messages: the renderer every email goes through (escaping, links, empty optional parts), and the
 * places TypeScript mirrors the notifications migration: the seeded templates the demo backend
 * uses, the outbox statuses and skip reasons, and the links the sender adds to every message.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { NOTIFICATION_STATUSES, SENDER_VARS, SKIP_REASONS } from '@shared/admin-contract.ts';
import { bodyHtml, bodyText, fill, renderEmail, subjectText, usedVars, waParams } from '@shared/email-render.ts';
import { SEED_TEMPLATES } from '../../site/src/admin/mock/templates.ts';

const dir = (p: string) => join(process.cwd(), 'supabase', p);
const read = (p: string) => readFileSync(p, 'utf8');

describe('email rendering', () => {
  it('fills variables as text: never markup, never a link', () => {
    const html = bodyHtml('hi {{name}} **{{x}}** [go]({{url}})', {
      name: '<img src=x onerror=alert(1)>', x: '**not bold**', url: 'javascript:alert(1)',
    });
    expect(html).toContain('hi &lt;img src=x onerror=alert(1)&gt;');
    expect(html).toContain('<strong>**not bold**</strong>');
    expect(html).not.toContain('javascript:');
    expect(html).not.toContain('>go<');
  });

  it('keeps only https links and escapes their addresses', () => {
    expect(bodyHtml('[a](https://x.in/?q=1&b=2)', {})).toContain('href="https://x.in/?q=1&amp;b=2"');
    expect(bodyHtml('[a](https://x.in/?q="1")', {})).toBe('');
    expect(bodyHtml('[a](http://x.in/)', {})).toBe('');
    expect(bodyText('[open]({{u}})', { u: 'https://x.in/' })).toBe('open (https://x.in/)');
    expect(bodyText('[https://x.in/](https://x.in/)', {})).toBe('https://x.in/');
  });

  it('drops paragraphs and lines left empty by blank variables', () => {
    const body = 'one\n\n{{note}}\n\nline a\n{{gone}}\nline b\n\n[map]({{map}})';
    expect(bodyText(body, { note: '', gone: null, map: '' })).toBe('one\n\nline a\nline b');
    expect((bodyHtml(body, {}).match(/<p /g) ?? []).length).toBe(2);
  });

  it('subjects: one line, no markup, capped; variables listed in order of use', () => {
    expect(subjectText('a\n  {{b}}\tc', { b: 'B' })).toBe('a B c');
    expect(subjectText('x'.repeat(300), {})).toHaveLength(160);
    expect(usedVars('{{a}} {{ b }} {{a}} {{C}}')).toEqual(['a', 'b']);
    expect(fill('{{a}}{{missing}}', { a: 1 })).toBe('1');
  });

  it('WhatsApp parameters are one line and never empty', () => {
    expect(waParams(['a', 'b'], { a: 'x\n\ny', b: '' })).toEqual(['x y', '-']);
  });

  it('a whole email: the footer says why, and links preferences', () => {
    const out = renderEmail({
      subject: 'hi', body: 'hello', vars: {},
      footer: { reason: 'because you asked.', prefsUrl: 'https://www.whoshowz.in/unsubscribe/?t=1', unsubscribeUrl: null },
    });
    expect(out.html).toContain('because you asked.');
    expect(out.html).toContain('email preferences');
    expect(out.html).not.toContain('>unsubscribe<');
    expect(out.text).toBe('hello\n\n--\nbecause you asked.\nemail preferences: https://www.whoshowz.in/unsubscribe/?t=1\n');
  });
});

describe('the seeded templates', () => {
  it('only use variables they offer (plus the links the sender adds), and render cleanly with their samples', () => {
    for (const t of SEED_TEMPLATES) {
      const used = usedVars(`${t.email_subject} ${t.email_body}`);
      expect(used.filter((v) => !t.vars.includes(v) && !(SENDER_VARS as readonly string[]).includes(v)), t.key).toEqual([]);
      expect(t.wa_params.filter((p) => !t.vars.includes(p)), t.key).toEqual([]);
      expect(Object.keys(t.sample).sort(), `${t.key} sample`).toEqual([...t.vars].sort());
      const out = renderEmail({ subject: t.email_subject, body: t.email_body, vars: t.sample, footer: { reason: 'r' } });
      expect(out.subject, t.key).not.toMatch(/\{\{|\}\}/);
      expect(out.text, t.key).not.toMatch(/\{\{|\}\}/);
    }
  });

  it('WhatsApp starts switched off everywhere (each template needs Meta\'s approval first)', () => {
    expect(SEED_TEMPLATES.filter((t) => t.whatsapp_enabled)).toEqual([]);
  });
});

describe('TypeScript ↔ the notifications migration', () => {
  let pg: PGlite;

  beforeAll(async () => {
    pg = new PGlite();
    await pg.exec(read(`${dir('tests')}/_supabase_shim.sql`));
    for (const f of readdirSync(dir('migrations')).filter((x) => x.endsWith('.sql')).sort()) await pg.exec(read(`${dir('migrations')}/${f}`));
  }, 120_000);

  afterAll(async () => {
    await pg?.close();
  });

  const checkValues = async (table: string, column: string) => {
    const { rows } = await pg.query<{ def: string }>(
      `select pg_get_constraintdef(c.oid) as def from pg_constraint c
       where c.conrelid = $1::regclass and c.contype = 'c' and pg_get_constraintdef(c.oid) like $2`,
      [table, `%(${column} = ANY%`],
    );
    return [...(rows[0]?.def ?? '').matchAll(/'([a-z_]+)'/g)].map((m) => m[1]).sort();
  };

  it('the demo backend\'s templates are the migration\'s seed, word for word (regenerate, don\'t hand-edit)', async () => {
    const { rows } = await pg.query(
      `select key, kind, label, description, vars, sample, email_enabled, email_subject, email_body,
              whatsapp_enabled, wa_template, wa_language, wa_params
       from private.notification_templates order by kind desc, label`,
    );
    expect(SEED_TEMPLATES).toEqual(rows);
  });

  it('outbox statuses and skip reasons', async () => {
    expect(await checkValues('private.notifications', 'status')).toEqual([...NOTIFICATION_STATUSES].sort());
    expect(await checkValues('private.notifications', 'skip_reason')).toEqual([...SKIP_REASONS].sort());
  });

  it('template edits accept exactly the links the sender adds', async () => {
    const { rows } = await pg.query<{ src: string }>(
      `select pg_get_functiondef('api.admin_update_template(uuid,text,jsonb,timestamptz)'::regprocedure) as src`,
    );
    const m = /t\.vars \|\| array\[([^\]]+)\]/.exec(rows[0]!.src);
    expect([...(m?.[1] ?? '').matchAll(/'([a-z_]+)'/g)].map((x) => x[1]).sort()).toEqual([...SENDER_VARS].sort());
  });
});
