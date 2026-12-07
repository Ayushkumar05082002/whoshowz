/**
 * Resend (email) over plain fetch: POST /emails with an Idempotency-Key (the outbox row id), so a
 * retry after a lost response can't send twice. Delivery receipts arrive as Svix-signed webhooks.
 */
import { safeEqual } from './razorpay.ts';

export const RESEND_API = 'https://api.resend.com';

/**
 * A send that failed. `permanent`: it will never work as it is (a bad address, a rejected
 * message), so don't retry. Everything else (rate limits, outages, a bad key) is retried.
 */
export class SendError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly permanent: boolean,
  ) {
    super(message);
    this.name = 'SendError';
  }
}

export interface EmailMessage {
  to: string;
  subject: string;
  html: string;
  text: string;
  headers?: Record<string, string>;
  idempotencyKey?: string;
  tags?: Array<{ name: string; value: string }>;
}

export interface EmailSender {
  send(m: EmailMessage): Promise<{ id: string }>;
}

export interface ResendOptions {
  apiKey: string;
  /** "Froggy from whoShowz <hello@whoshowz.in>" */
  from: string;
  replyTo?: string | null;
  fetch?: typeof fetch;
  timeoutMs?: number;
}

export function createResend(opts: ResendOptions): EmailSender {
  const doFetch = opts.fetch ?? fetch;
  const timeoutMs = opts.timeoutMs ?? 10_000;
  return {
    async send(m) {
      let res: Response;
      try {
        res = await doFetch(`${RESEND_API}/emails`, {
          method: 'POST',
          headers: {
            authorization: `Bearer ${opts.apiKey}`,
            'content-type': 'application/json',
            ...(m.idempotencyKey ? { 'idempotency-key': m.idempotencyKey } : {}),
          },
          body: JSON.stringify({
            from: opts.from,
            to: [m.to],
            subject: m.subject,
            html: m.html,
            text: m.text,
            ...(opts.replyTo ? { reply_to: opts.replyTo } : {}),
            ...(m.headers ? { headers: m.headers } : {}),
            ...(m.tags ? { tags: m.tags } : {}),
          }),
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch (e) {
        throw new SendError(0, 'network', e instanceof Error ? e.message : String(e), false);
      }
      const json = await res.json().catch(() => null) as { id?: unknown; name?: unknown; message?: unknown } | null;
      if (!res.ok) {
        const code = typeof json?.name === 'string' ? json.name : 'http_error';
        const message = typeof json?.message === 'string' ? json.message.slice(0, 240) : `HTTP ${res.status}`;
        // 400/422: this message can't be sent (bad address, invalid content). 401/403: our key or
        // domain — fixable, so keep retrying. 409: idempotency clash (a different body, same key).
        throw new SendError(res.status, code, message, [400, 409, 422].includes(res.status));
      }
      if (typeof json?.id !== 'string') throw new SendError(res.status, 'bad_response', 'no message id', false);
      return { id: json.id };
    },
  };
}

/** Resend webhook events we act on, mapped to outbox statuses. */
export const RESEND_EVENTS: Record<string, 'delivered' | 'bounced' | 'complained' | 'failed'> = {
  'email.delivered': 'delivered',
  'email.bounced': 'bounced',
  'email.complained': 'complained',
  'email.failed': 'failed',
};

/**
 * Svix signatures (what Resend signs webhooks with): base64 HMAC-SHA256 over
 * "<svix-id>.<svix-timestamp>.<raw body>" with the secret after "whsec_" (base64), in
 * `svix-signature` as space-separated "v1,<sig>". Timestamps more than 5 minutes off are refused.
 */
export async function verifySvix(
  secret: string,
  headers: { id: string | null | undefined; timestamp: string | null | undefined; signature: string | null | undefined },
  rawBody: Uint8Array,
  nowMs: number,
): Promise<boolean> {
  const { id, timestamp, signature } = headers;
  if (!id || !timestamp || !signature || !/^\d{1,12}$/.test(timestamp)) return false;
  if (Math.abs(nowMs / 1000 - Number(timestamp)) > 300) return false;
  let keyBytes: Uint8Array;
  try {
    keyBytes = Uint8Array.from(atob(secret.replace(/^whsec_/, '')), (c) => c.charCodeAt(0));
  } catch {
    return false;
  }
  const key = await crypto.subtle.importKey('raw', keyBytes as Uint8Array<ArrayBuffer>, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const prefix = new TextEncoder().encode(`${id}.${timestamp}.`);
  const signed = new Uint8Array(prefix.length + rawBody.length);
  signed.set(prefix);
  signed.set(rawBody, prefix.length);
  const mac = new Uint8Array(await crypto.subtle.sign('HMAC', key, signed));
  const expected = btoa(String.fromCharCode(...mac));
  for (const part of signature.split(' ')) {
    const [version, sig] = part.split(',');
    if (version === 'v1' && sig && (await safeEqual(sig, expected))) return true;
  }
  return false;
}
