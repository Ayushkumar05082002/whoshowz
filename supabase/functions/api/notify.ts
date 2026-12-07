/**
 * The outbox sender (part of the per-minute job): claim due messages for the channels that are
 * configured, render them, send, and record what happened. Plus the signed tokens in unsubscribe
 * and email-preference links (no sign-in needed to use them, and they can't be guessed).
 */
import { footerReason, renderEmail, waParams, type Vars } from '../_shared/email-render.ts';
import { hmacHex, safeEqual } from './razorpay.ts';
import { SendError, type EmailSender } from './resend.ts';
import type { WhatsAppSender } from './whatsapp.ts';

export interface ClaimedMessage {
  id: string;
  channel: 'email' | 'whatsapp';
  template: string;
  kind: 'transactional' | 'announcement';
  consent: 'transactional' | 'waitlist' | 'marketing';
  attempt: number;
  user_id: string;
  to: string;
  vars: Vars;
  subject: string;
  body: string;
  wa_template: string | null;
  wa_language: string;
  wa_params: string[];
}

export interface Links {
  /** https://www.whoshowz.in (no trailing slash) */
  site: string | null;
  /** The public URL of this function, for one-click unsubscribe (…/functions/v1/api). */
  api: string | null;
  /** Signs unsubscribe tokens; without it, links to the preferences page are left out. */
  unsubscribeSecret: string | null;
}

export interface NotifyDeps {
  call<T>(fn: string, args: Record<string, unknown>): Promise<T>;
  email: EmailSender | null;
  whatsapp: WhatsAppSender | null;
  links: Links;
  log(line: Record<string, unknown>): void;
}

export interface NotifyResult {
  claimed: number;
  sent: number;
  failed: number;
  retry: number;
}

/* ---------------------------------------------------------------- unsubscribe tokens */

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const TOKEN_RE = /^([0-9a-f]{32})\.([0-9a-f]{32})$/;

/** "<user id, hex>.<first 128 bits of HMAC-SHA256('unsub:' + id)>": never expires, one per person. */
export async function unsubscribeToken(secret: string, userId: string): Promise<string> {
  if (!UUID_RE.test(userId)) throw new Error('bad user id');
  return `${userId.replace(/-/g, '')}.${(await hmacHex(secret, `unsub:${userId}`)).slice(0, 32)}`;
}

/** The user id in a valid token, else null. */
export async function readUnsubscribeToken(secret: string, token: string | null | undefined): Promise<string | null> {
  const m = TOKEN_RE.exec(token ?? '');
  if (!m) return null;
  const h = m[1]!;
  const userId = `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
  const expected = (await hmacHex(secret, `unsub:${userId}`)).slice(0, 32);
  return (await safeEqual(expected, m[2]!)) ? userId : null;
}

/* ---------------------------------------------------------------- links every message can use */

export async function standardVars(links: Links, userId: string, vars: Vars): Promise<{ vars: Vars; prefsUrl: string | null; unsubscribeUrl: string | null }> {
  const site = links.site;
  const token = links.unsubscribeSecret && UUID_RE.test(userId) ? await unsubscribeToken(links.unsubscribeSecret, userId) : null;
  const prefsUrl = site && token ? `${site}/unsubscribe/?t=${token}` : null;
  const unsubscribeUrl = links.api && token ? `${links.api}/v1/unsubscribe?t=${token}` : null;
  const slug = typeof vars.event_slug === 'string' ? vars.event_slug : null;
  return {
    vars: {
      ...vars,
      site_url: site ? `${site}/` : '',
      events_url: site ? `${site}/events/` : '',
      event_url: site && slug ? `${site}/events/?e=${encodeURIComponent(slug)}` : site ? `${site}/events/` : '',
      hq_url: site ? `${site}/admin/` : '',
      prefs_url: prefsUrl ?? '',
    },
    prefsUrl,
    unsubscribeUrl,
  };
}

/* ---------------------------------------------------------------- the job */

export async function runNotifications(d: NotifyDeps, requestId: string, limit = 25): Promise<NotifyResult | { skipped: true }> {
  const channels = [d.email ? 'email' : null, d.whatsapp ? 'whatsapp' : null].filter(Boolean);
  if (!channels.length) return { skipped: true };
  const items = await d.call<ClaimedMessage[]>('claim_notifications', { p_channels: channels, p_limit: limit, p_lease_seconds: 300 });
  const out: NotifyResult = { claimed: items.length, sent: 0, failed: 0, retry: 0 };

  for (const m of items) {
    try {
      const { vars, prefsUrl, unsubscribeUrl } = await standardVars(d.links, m.user_id, m.vars);
      let providerId: string;
      if (m.channel === 'email') {
        const optional = m.consent !== 'transactional';
        // news and city launches must carry a working unsubscribe link; hold them until there is one
        if (optional && !unsubscribeUrl) {
          throw new SendError(0, 'no_unsubscribe_link', "UNSUBSCRIBE_SECRET isn't set, so this email can't carry an unsubscribe link", false);
        }
        const rendered = renderEmail({
          subject: m.subject,
          body: m.body,
          vars,
          footer: { reason: footerReason(m.consent), unsubscribeUrl: optional ? unsubscribeUrl : null, prefsUrl },
        });
        ({ id: providerId } = await d.email!.send({
          to: m.to,
          ...rendered,
          idempotencyKey: m.id,
          tags: [{ name: 'template', value: m.template }],
          headers: optional && unsubscribeUrl
            ? { 'List-Unsubscribe': `<${unsubscribeUrl}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' }
            : undefined,
        }));
      } else {
        if (!m.wa_template) throw new SendError(0, 'no_template', 'no WhatsApp template', true);
        ({ id: providerId } = await d.whatsapp!.sendTemplate({
          to: m.to,
          template: m.wa_template,
          language: m.wa_language,
          params: waParams(m.wa_params, vars),
        }));
      }
      await d.call('mark_notification', { p_id: m.id, p_result: 'sent', p_provider_id: providerId, p_error: null });
      out.sent++;
    } catch (e) {
      const err = e instanceof SendError ? e : new SendError(0, 'unexpected', e instanceof Error ? e.message : String(e), false);
      const detail = `${err.status ? `${err.status} ` : ''}${err.code}: ${err.message}`.slice(0, 300);
      const result = await d.call<string>('mark_notification', {
        p_id: m.id, p_result: err.permanent ? 'failed' : 'retry', p_provider_id: null, p_error: detail,
      }).catch(() => 'unknown');
      if (result === 'failed') out.failed++;
      else out.retry++;
      // the detail (which can quote an address) stays in the outbox for hq; logs get the code only
      d.log({ level: 'warn', msg: 'message_send', requestId, channel: m.channel, template: m.template, attempt: m.attempt, result, error: `${err.status} ${err.code}` });
    }
  }
  return out;
}
