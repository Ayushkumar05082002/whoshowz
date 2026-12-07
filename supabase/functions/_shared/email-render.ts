/**
 * Message rendering, shared by the Edge Function (sending) and hq (previews), so a preview is
 * exactly what goes out. Templates are plain text with a little markup:
 *
 *   blank line → new paragraph · newline → line break · **bold** · [label](https://…)
 *
 * {{var}} values are always escaped and never read as markup: a name like "[win](https://evil)"
 * stays text, and a variable can't open a link. A link whose address (after filling in) isn't
 * https:// is dropped, and so is a paragraph that ends up empty, so optional variables (a meet note,
 * a map link) simply disappear when they're blank.
 */

export type Vars = Record<string, string | number | null | undefined>;

const VAR_RE = /\{\{\s*([a-z_]+)\s*\}\}/g;
const INLINE_RE = /\*\*(.+?)\*\*|\[([^\]\n]+)\]\(([^)\s]+)\)/g;
const SAFE_HREF = /^https:\/\/[^\s"'<>\\]+$/;

const BRAND = {
  ink: '#0B0B0C',
  neon: '#F4F83A',
  canvas: '#F5F6F8',
  link: '#0A74D6',
  muted: '#5B5F6B',
};

export function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

/** Fills {{vars}} as plain text (unknown or empty → ""). */
export function fill(text: string, vars: Vars): string {
  return text.replace(VAR_RE, (_m, k: string) => {
    const v = vars[k];
    return v === null || v === undefined ? '' : String(v);
  });
}

/** The {{variables}} a piece of text uses, in order of first use. */
export function usedVars(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(VAR_RE)) if (!out.includes(m[1]!)) out.push(m[1]!);
  return out;
}

type Piece = { kind: 'text'; s: string } | { kind: 'bold'; s: string } | { kind: 'link'; label: string; href: string };

function pieces(line: string): Piece[] {
  const out: Piece[] = [];
  let at = 0;
  for (const m of line.matchAll(INLINE_RE)) {
    if (m.index! > at) out.push({ kind: 'text', s: line.slice(at, m.index) });
    if (m[1] !== undefined) out.push({ kind: 'bold', s: m[1] });
    else out.push({ kind: 'link', label: m[2]!, href: m[3]! });
    at = m.index! + m[0].length;
  }
  if (at < line.length) out.push({ kind: 'text', s: line.slice(at) });
  return out;
}

const hrefOf = (raw: string, vars: Vars): string | null => {
  const href = fill(raw, vars).trim();
  return SAFE_HREF.test(href) ? href : null;
};

const paragraphs = (body: string) => body.replace(/\r\n?/g, '\n').split(/\n[ \t]*\n/);

function lineHtml(line: string, vars: Vars): string {
  return pieces(line).map((p) => {
    if (p.kind === 'text') return escapeHtml(fill(p.s, vars));
    if (p.kind === 'bold') {
      const s = fill(p.s, vars);
      return s.trim() ? `<strong>${escapeHtml(s)}</strong>` : '';
    }
    const href = hrefOf(p.href, vars);
    const label = fill(p.label, vars);
    if (!href || !label.trim()) return '';
    return `<a href="${escapeHtml(href)}" style="color:${BRAND.link};font-weight:700;text-decoration:underline;">${escapeHtml(label)}</a>`;
  }).join('');
}

function lineText(line: string, vars: Vars): string {
  return pieces(line).map((p) => {
    if (p.kind !== 'link') return fill(p.s, vars);
    const href = hrefOf(p.href, vars);
    const label = fill(p.label, vars).trim();
    if (!href || !label) return '';
    return label === href ? href : `${label} (${href})`;
  }).join('');
}

const visible = (html: string) => html.replace(/<[^>]*>/g, '').replace(/&nbsp;/g, ' ').trim() !== '';

/** The body as HTML paragraphs (no layout). */
export function bodyHtml(body: string, vars: Vars): string {
  return paragraphs(body)
    .map((para) => para.split('\n').map((l) => lineHtml(l, vars)).filter(visible).join('<br>'))
    .filter(visible)
    .map((p) => `<p style="margin:0 0 16px;">${p}</p>`)
    .join('\n');
}

/** The body as plain text (the text/plain part of the email). */
export function bodyText(body: string, vars: Vars): string {
  return paragraphs(body)
    .map((para) => para.split('\n').map((l) => lineText(l, vars).trimEnd()).filter((l) => l.trim()).join('\n'))
    .filter((p) => p.trim())
    .join('\n\n');
}

/** One line, no markup, for subjects: newlines folded, capped at 160 characters. */
export function subjectText(subject: string, vars: Vars): string {
  const s = fill(subject, vars).replace(/\s+/g, ' ').trim();
  return s.length > 160 ? `${s.slice(0, 159)}…` : s;
}

export interface EmailFooter {
  /** Why they're getting it ("you have a seat at a whoShowz table."). */
  reason: string;
  /** One-click unsubscribe (announcements and news). */
  unsubscribeUrl?: string | null;
  /** The email preferences page. */
  prefsUrl?: string | null;
}

export interface RenderedEmail {
  subject: string;
  html: string;
  text: string;
}

export function renderEmail(input: { subject: string; body: string; vars: Vars; footer: EmailFooter }): RenderedEmail {
  const subject = subjectText(input.subject, input.vars);
  const content = bodyHtml(input.body, input.vars);
  const text = bodyText(input.body, input.vars);
  const f = input.footer;
  const safe = (u: string | null | undefined) => (u && SAFE_HREF.test(u) ? u : null);
  const unsub = safe(f.unsubscribeUrl);
  const prefs = safe(f.prefsUrl);
  const footLinks = [
    unsub ? `<a href="${escapeHtml(unsub)}" style="color:${BRAND.muted};">unsubscribe</a>` : null,
    prefs ? `<a href="${escapeHtml(prefs)}" style="color:${BRAND.muted};">email preferences</a>` : null,
  ].filter(Boolean).join(' · ');
  const preheader = escapeHtml(text.split('\n').find((l) => l.trim() && !/^hey\b/i.test(l))?.slice(0, 140) ?? '');

  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light">
<meta name="supported-color-schemes" content="light">
<title>${escapeHtml(subject)}</title>
</head>
<body style="margin:0;padding:0;background:${BRAND.canvas};">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;">${preheader}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:${BRAND.canvas};">
<tr><td align="center" style="padding:28px 12px;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:560px;background:#ffffff;border:2px solid ${BRAND.ink};border-radius:18px;">
<tr><td style="padding:22px 28px 4px;font-family:'Inter Tight',Arial,Helvetica,sans-serif;font-size:22px;font-weight:900;font-style:italic;letter-spacing:-0.02em;color:${BRAND.ink};">
<span style="background:${BRAND.neon};padding:2px 8px;border-radius:6px;">whoShowz</span>
</td></tr>
<tr><td style="padding:18px 28px 12px;font-family:Arial,Helvetica,sans-serif;font-size:16px;line-height:1.55;color:${BRAND.ink};">
${content}
</td></tr>
</table>
<p style="max-width:560px;margin:16px auto 0;font-family:Arial,Helvetica,sans-serif;font-size:12px;line-height:1.5;color:${BRAND.muted};">
${escapeHtml(f.reason)}${footLinks ? `<br>${footLinks}` : ''}
</p>
</td></tr>
</table>
</body>
</html>`;

  const textFoot = [
    f.reason,
    unsub ? `unsubscribe: ${unsub}` : null,
    prefs ? `email preferences: ${prefs}` : null,
  ].filter(Boolean).join('\n');
  return { subject, html, text: `${text}\n\n--\n${textFoot}\n` };
}

/** WhatsApp template parameters: one line each, never empty, within Meta's limits. */
export function waParams(names: readonly string[], vars: Vars): string[] {
  return names.map((n) => {
    const v = String(vars[n] ?? '').replace(/[\r\n\t]+/g, ' ').replace(/ {4,}/g, '   ').trim();
    return (v || '-').slice(0, 1000);
  });
}

/** Why someone gets a message, by consent. */
export function footerReason(consent: 'transactional' | 'waitlist' | 'marketing'): string {
  if (consent === 'marketing') return 'you\'re getting this because you asked for news from whoShowz.';
  if (consent === 'waitlist') return 'you\'re getting this because you joined a whoShowz city waitlist.';
  return 'you\'re getting this because of your whoShowz account.';
}
