/**
 * Razorpay over plain fetch + Web Crypto (no SDK, so nothing to audit or bundle). The app gets a
 * `Gateway` through Deps, which lets tests swap in a fake.
 *
 *   orders    POST /v1/orders                       (receipt = booking id, notes = {booking, event})
 *   payments  GET  /v1/payments/:id                 (is it captured? for how much?)
 *             GET  /v1/orders/:id/payments           (reconciliation: a webhook we missed)
 *   refunds   POST /v1/payments/:id/refund           (X-Refund-Idempotency = our payment row id)
 *   signatures  Checkout:  HMAC-SHA256(`${order_id}|${payment_id}`, key secret)
 *               webhooks:  HMAC-SHA256(raw body, webhook secret) in X-Razorpay-Signature
 */

export const RAZORPAY_API = 'https://api.razorpay.com/v1';

/** A Razorpay call that failed. `status` 0 = it never got an HTTP answer (network, timeout). */
export class GatewayError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'GatewayError';
  }
}

export interface RzpOrder {
  id: string;
  amount: number;
  currency: string;
  receipt: string | null;
  status: string;
}

export type RzpPaymentStatus = 'created' | 'authorized' | 'captured' | 'refunded' | 'failed';

export interface RzpPayment {
  id: string;
  order_id: string | null;
  amount: number;
  currency: string;
  status: RzpPaymentStatus;
}

export interface RzpRefund {
  id: string;
  payment_id: string;
  amount: number;
  status: 'pending' | 'processed' | 'failed';
}

export interface Gateway {
  /** The public key id Checkout needs. */
  readonly keyId: string;
  createOrder(input: { amountPaise: number; receipt: string; notes: Record<string, string> }): Promise<RzpOrder>;
  fetchPayment(paymentId: string): Promise<RzpPayment>;
  orderPayments(orderId: string): Promise<RzpPayment[]>;
  /** Asking twice with the same key returns the same refund (never two). */
  refund(input: { paymentId: string; amountPaise: number; idempotencyKey: string; notes: Record<string, string> }): Promise<RzpRefund>;
  /** Checks the signature Checkout hands back after a payment. */
  verifyPaymentSignature(orderId: string, paymentId: string, signature: string): Promise<boolean>;
}

export interface RazorpayOptions {
  keyId: string;
  keySecret: string;
  fetch?: typeof fetch;
  timeoutMs?: number;
}

export function createRazorpay(opts: RazorpayOptions): Gateway {
  const doFetch = opts.fetch ?? fetch;
  const timeoutMs = opts.timeoutMs ?? 10_000;
  const auth = `Basic ${btoa(`${opts.keyId}:${opts.keySecret}`)}`;

  async function call<T>(method: 'GET' | 'POST', path: string, body?: unknown, headers: Record<string, string> = {}): Promise<T> {
    let res: Response;
    try {
      res = await doFetch(`${RAZORPAY_API}${path}`, {
        method,
        headers: {
          authorization: auth,
          accept: 'application/json',
          ...(body === undefined ? {} : { 'content-type': 'application/json' }),
          ...headers,
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (e) {
      throw new GatewayError(0, 'network', e instanceof Error ? e.message : String(e));
    }
    const text = await res.text();
    let json: unknown = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      // not JSON: handled below
    }
    if (!res.ok) {
      const err = (json as { error?: { code?: unknown; description?: unknown } } | null)?.error;
      throw new GatewayError(
        res.status,
        typeof err?.code === 'string' ? err.code : 'http_error',
        typeof err?.description === 'string' ? err.description.slice(0, 240) : `HTTP ${res.status}`,
      );
    }
    if (json === null || typeof json !== 'object') throw new GatewayError(res.status, 'bad_response', 'not_json');
    return json as T;
  }

  const enc = encodeURIComponent;

  return {
    keyId: opts.keyId,
    createOrder: ({ amountPaise, receipt, notes }) =>
      call<RzpOrder>('POST', '/orders', { amount: amountPaise, currency: 'INR', receipt, notes }),
    fetchPayment: (paymentId) => call<RzpPayment>('GET', `/payments/${enc(paymentId)}`),
    orderPayments: async (orderId) =>
      (await call<{ items?: RzpPayment[] }>('GET', `/orders/${enc(orderId)}/payments`)).items ?? [],
    refund: ({ paymentId, amountPaise, idempotencyKey, notes }) =>
      call<RzpRefund>('POST', `/payments/${enc(paymentId)}/refund`, { amount: amountPaise, speed: 'normal', notes }, {
        'x-refund-idempotency': idempotencyKey,
      }),
    verifyPaymentSignature: async (orderId, paymentId, signature) =>
      safeEqual(await hmacHex(opts.keySecret, `${orderId}|${paymentId}`), signature.toLowerCase()),
  };
}

/** Checks X-Razorpay-Signature against the raw request body (bytes, exactly as received). */
export async function verifyWebhookSignature(secret: string, rawBody: Uint8Array | string, signature: string | null | undefined): Promise<boolean> {
  if (!signature || !/^[a-f0-9]{64}$/i.test(signature)) return false;
  return safeEqual(await hmacHex(secret, rawBody), signature.toLowerCase());
}

export async function hmacHex(secret: string, message: Uint8Array | string): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const data = typeof message === 'string' ? enc.encode(message) : message;
  const sig = await crypto.subtle.sign('HMAC', key, data as Uint8Array<ArrayBuffer>);
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** Constant-time string comparison (hashes first, so even the length doesn't leak). */
export async function safeEqual(a: string, b: string): Promise<boolean> {
  const enc = new TextEncoder();
  const [x, y] = await Promise.all([
    crypto.subtle.digest('SHA-256', enc.encode(a)),
    crypto.subtle.digest('SHA-256', enc.encode(b)),
  ]);
  const p = new Uint8Array(x);
  const q = new Uint8Array(y);
  let diff = 0;
  for (let i = 0; i < p.length; i++) diff |= p[i]! ^ q[i]!;
  return diff === 0;
}
