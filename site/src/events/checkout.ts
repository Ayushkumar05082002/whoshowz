/**
 * Razorpay Standard Checkout: UPI shown first (India's default), cards/wallets/netbanking after.
 * The script loads on intent (sheet open) and only once. In-app browsers (Instagram, Facebook,
 * Android WebViews) can't hand off to UPI apps from a popup reliably, so there Checkout takes over
 * the page and Razorpay posts the result to our callback, which redirects back to /events/.
 * The webhook confirms the seat either way; this is just the fastest path to "you're in".
 */
import type { PayOutcome, PayRequest } from './backend.ts';

const SRC = 'https://checkout.razorpay.com/v1/checkout.js';
export const IN_APP_RE = /Instagram|FBAN|FBAV|FB_IAB|Line\/|Snapchat|; wv\)|LinkedInApp|Twitter/i;
export const isInAppBrowser = (ua: string = navigator.userAgent): boolean => IN_APP_RE.test(ua);

interface RazorpayResponse {
  razorpay_payment_id: string;
  razorpay_order_id: string;
  razorpay_signature: string;
}
interface RazorpayInstance {
  open(): void;
  on(event: 'payment.failed', cb: (r: { error?: { description?: string; reason?: string } }) => void): void;
}
type RazorpayCtor = new (options: Record<string, unknown>) => RazorpayInstance;

declare global {
  interface Window {
    Razorpay?: RazorpayCtor;
  }
}

let loading: Promise<void> | null = null;

export function loadRazorpay(): Promise<void> {
  if (window.Razorpay) return Promise.resolve();
  loading ??= new Promise<void>((resolve, reject) => {
    const s = document.createElement('script');
    s.src = SRC;
    s.async = true;
    s.onload = () => (window.Razorpay ? resolve() : reject(new Error('razorpay_missing')));
    s.onerror = () => {
      loading = null;
      s.remove();
      reject(new Error('razorpay_load_failed'));
    };
    document.head.append(s);
  });
  return loading;
}

let warmed = false;
export function warmRazorpay(): void {
  if (warmed) return;
  warmed = true;
  for (const href of ['https://checkout.razorpay.com', 'https://api.razorpay.com']) {
    const link = document.createElement('link');
    link.rel = 'preconnect';
    link.href = href;
    document.head.append(link);
  }
  void loadRazorpay().catch(() => {
    warmed = false;
  });
}

export async function openRazorpay(req: PayRequest, callbackUrl: string): Promise<PayOutcome> {
  await loadRazorpay();
  const Razorpay = window.Razorpay!;
  const inApp = isInAppBrowser();
  // close Checkout a minute before the hold runs out, so nobody pays for a seat that's gone
  const left = req.holdExpiresAt ? Math.floor((Date.parse(req.holdExpiresAt) - Date.now()) / 1000) - 60 : 14 * 60;
  const timeout = Math.max(60, left);

  return new Promise<PayOutcome>((resolve) => {
    let settled = false;
    let failure: string | null = null;
    const done = (o: PayOutcome) => {
      if (settled) return;
      settled = true;
      resolve(o);
    };
    const rzp = new Razorpay({
      key: req.keyId,
      amount: req.amountPaise,
      currency: 'INR',
      order_id: req.orderId,
      name: 'whoShowz',
      description: req.title.slice(0, 250),
      prefill: {
        ...(req.name ? { name: req.name } : {}),
        ...(req.email ? { email: req.email } : {}),
        ...(req.contact ? { contact: req.contact } : {}),
      },
      notes: { booking: req.bookingId },
      theme: { color: '#0B0B0C' },
      timeout,
      retry: { enabled: true, max_count: 3 },
      remember_customer: false,
      config: {
        display: {
          blocks: { upi: { name: 'pay with any UPI app', instruments: [{ method: 'upi' }] } },
          sequence: ['block.upi'],
          preferences: { show_default_blocks: true },
        },
      },
      ...(inApp ? { redirect: true, callback_url: callbackUrl } : {}),
      handler: (r: RazorpayResponse) =>
        done({ kind: 'paid', orderId: r.razorpay_order_id, paymentId: r.razorpay_payment_id, signature: r.razorpay_signature }),
      modal: {
        escape: true,
        confirm_close: true,
        ondismiss: () => done(failure ? { kind: 'failed', reason: failure } : { kind: 'dismissed' }),
      },
    });
    // Checkout keeps its modal open after a failure so people can retry; remember it for the dismiss
    rzp.on('payment.failed', (r) => {
      failure = r.error?.description ?? r.error?.reason ?? 'payment_failed';
    });
    rzp.open();
    if (inApp) done({ kind: 'redirect' });
  });
}
