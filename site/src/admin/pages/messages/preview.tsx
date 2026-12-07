/**
 * Message previews: the same renderer the Edge Function sends with (_shared/email-render.ts), shown
 * in a sandboxed iframe (no scripts, no navigation), so what you see is what goes out.
 */
import type { ComponentChildren } from 'preact';
import { useMemo } from 'preact/hooks';
import type { Consent } from '@shared/admin-contract.ts';
import { footerReason, renderEmail, waParams, type Vars } from '@shared/email-render.ts';

const SITE = (import.meta.env.VITE_SITE_URL?.trim() || 'https://www.whoshowz.in').replace(/\/+$/, '');

/** The links the sender adds to every message, with example values. */
export function previewVars(vars: Vars): Vars {
  const slug = typeof vars.event_slug === 'string' ? vars.event_slug : null;
  return {
    ...vars,
    site_url: `${SITE}/`,
    events_url: `${SITE}/events/`,
    event_url: slug ? `${SITE}/events/?e=${encodeURIComponent(slug)}` : `${SITE}/events/`,
    hq_url: `${SITE}/admin/`,
    prefs_url: `${SITE}/unsubscribe/`,
  };
}

export function EmailPreview({ subject, body, vars, consent, label = 'email preview' }: {
  subject: string; body: string; vars: Vars; consent: Consent; label?: string;
}) {
  const out = useMemo(() => renderEmail({
    subject,
    body,
    vars: previewVars(vars),
    footer: {
      reason: footerReason(consent),
      prefsUrl: `${SITE}/unsubscribe/`,
      unsubscribeUrl: consent === 'transactional' ? null : `${SITE}/unsubscribe/`,
    },
  }), [subject, body, vars, consent]);
  return (
    <figure class="mail-preview">
      <figcaption class="mail-subject">
        <span class="muted">subject</span> <b>{out.subject || '(no subject)'}</b>
      </figcaption>
      <iframe class="mail-frame" title={label} sandbox="" srcdoc={out.html} loading="lazy" />
    </figure>
  );
}

export function WhatsAppPreview({ template, language, params, vars, off }: {
  template: string | null; language: string; params: string[]; vars: Vars; off?: ComponentChildren;
}) {
  const values = waParams(params, previewVars(vars));
  return (
    <div class="wa-preview">
      <p class="wa-head">
        <span class="muted">approved template</span> <code>{template || 'not set'}</code> <span class="muted">· {language}</span>
      </p>
      {params.length ? (
        <ol class="wa-params">
          {params.map((p, i) => (
            <li key={p}>
              <code>{`{{${i + 1}}}`}</code> = <span class="muted">{p}</span> → {values[i]}
            </li>
          ))}
        </ol>
      ) : <p class="muted">no parameters</p>}
      {off ? <p class="hint">{off}</p> : null}
    </div>
  );
}
