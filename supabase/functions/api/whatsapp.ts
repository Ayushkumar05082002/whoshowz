/**
 * WhatsApp Business Cloud API over plain fetch. Only approved *template* messages are sent (no
 * free-form chat), which is what Meta allows outside a 24-hour customer window anyway.
 *
 *   send      POST https://graph.facebook.com/<version>/<phone-number-id>/messages
 *   webhooks  GET  hub.challenge handshake (WHATSAPP_VERIFY_TOKEN)
 *             POST X-Hub-Signature-256: sha256=HMAC(app secret, raw body) → statuses + STOP replies
 */
import { hmacHex, safeEqual } from './razorpay.ts';
import { SendError } from './resend.ts';

export const GRAPH_API = 'https://graph.facebook.com';

export interface WhatsAppMessage {
  /** E.164, e.g. +919876543210 */
  to: string;
  template: string;
  language: string;
  params: string[];
}

export interface WhatsAppSender {
  sendTemplate(m: WhatsAppMessage): Promise<{ id: string }>;
}

export interface WhatsAppOptions {
  token: string;
  phoneNumberId: string;
  apiVersion?: string;
  fetch?: typeof fetch;
  timeoutMs?: number;
}

/**
 * Meta error codes that mean "this message will never go": not on WhatsApp, a template that
 * doesn't exist or doesn't match its parameters, a number outside the test list. Everything else
 * (rate limits 130429/131056, outages 131000, an expired token 190) is retried.
 */
const PERMANENT = new Set([100, 131008, 131009, 131021, 131026, 131030, 131051, 132000, 132001, 132005, 132007, 132012, 132015, 132016]);

export function createWhatsApp(opts: WhatsAppOptions): WhatsAppSender {
  const doFetch = opts.fetch ?? fetch;
  const timeoutMs = opts.timeoutMs ?? 10_000;
  const url = `${GRAPH_API}/${opts.apiVersion ?? 'v21.0'}/${encodeURIComponent(opts.phoneNumberId)}/messages`;
  return {
    async sendTemplate(m) {
      let res: Response;
      try {
        res = await doFetch(url, {
          method: 'POST',
          headers: { authorization: `Bearer ${opts.token}`, 'content-type': 'application/json' },
          body: JSON.stringify({
            messaging_product: 'whatsapp',
            recipient_type: 'individual',
            to: m.to.replace(/^\+/, ''),
            type: 'template',
            template: {
              name: m.template,
              language: { code: m.language },
              components: m.params.length ? [{ type: 'body', parameters: m.params.map((text) => ({ type: 'text', text })) }] : [],
            },
          }),
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch (e) {
        throw new SendError(0, 'network', e instanceof Error ? e.message : String(e), false);
      }
      const json = await res.json().catch(() => null) as
        | { messages?: Array<{ id?: unknown }>; error?: { code?: unknown; message?: unknown } }
        | null;
      if (!res.ok || json?.error) {
        const code = typeof json?.error?.code === 'number' ? json.error.code : 0;
        const message = typeof json?.error?.message === 'string' ? json.error.message.slice(0, 240) : `HTTP ${res.status}`;
        throw new SendError(res.status, String(code || 'http_error'), message, PERMANENT.has(code));
      }
      const id = json?.messages?.[0]?.id;
      if (typeof id !== 'string') throw new SendError(res.status, 'bad_response', 'no message id', false);
      return { id };
    },
  };
}

/** X-Hub-Signature-256: "sha256=<hex HMAC of the raw body with the app secret>". */
export async function verifyMetaSignature(appSecret: string, rawBody: Uint8Array, header: string | null | undefined): Promise<boolean> {
  const m = /^sha256=([a-f0-9]{64})$/i.exec(header ?? '');
  if (!m) return false;
  return safeEqual(await hmacHex(appSecret, rawBody), m[1]!.toLowerCase());
}

export interface WhatsAppWebhookUpdate {
  statuses: Array<{ id: string; status: 'delivered' | 'read' | 'failed'; error: string | null }>;
  /** E.164 numbers that replied STOP (or similar). */
  optOuts: string[];
}

const STOP_WORDS = /^\s*(stop|unsubscribe|stop all|cancel|opt ?out)\s*[.!]*\s*$/i;

/** Pulls delivery statuses and STOP replies out of a webhook body (anything else is ignored). */
export function parseWhatsAppWebhook(body: unknown): WhatsAppWebhookUpdate {
  const out: WhatsAppWebhookUpdate = { statuses: [], optOuts: [] };
  const entries = (body as { entry?: unknown })?.entry;
  if (!Array.isArray(entries)) return out;
  for (const entry of entries.slice(0, 50)) {
    const changes = (entry as { changes?: unknown })?.changes;
    if (!Array.isArray(changes)) continue;
    for (const change of changes.slice(0, 50)) {
      const value = (change as { value?: Record<string, unknown> })?.value ?? {};
      for (const s of Array.isArray(value.statuses) ? value.statuses.slice(0, 200) : []) {
        const st = s as { id?: unknown; status?: unknown; errors?: Array<{ code?: unknown; title?: unknown }> };
        if (typeof st.id !== 'string' || !['delivered', 'read', 'failed'].includes(String(st.status))) continue;
        const e = st.errors?.[0];
        out.statuses.push({
          id: st.id.slice(0, 200),
          status: st.status as 'delivered' | 'read' | 'failed',
          error: e ? `${String(e.code ?? '')} ${String(e.title ?? '')}`.trim().slice(0, 300) : null,
        });
      }
      for (const msg of Array.isArray(value.messages) ? value.messages.slice(0, 200) : []) {
        const mm = msg as { from?: unknown; type?: unknown; text?: { body?: unknown }; button?: { text?: unknown } };
        const text = mm.type === 'text' ? mm.text?.body : mm.type === 'button' ? mm.button?.text : null;
        if (typeof mm.from === 'string' && /^[1-9]\d{7,14}$/.test(mm.from) && typeof text === 'string' && STOP_WORDS.test(text)) {
          out.optOuts.push(`+${mm.from}`);
        }
      }
    }
  }
  return out;
}
