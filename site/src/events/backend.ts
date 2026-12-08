/**
 * What the events page needs from a backend. Two implementations:
 *   · SupabaseEventsBackend (supabase.ts) — the `api` Edge Function + Razorpay Checkout
 *   · MockEventsBackend (mock.ts) — in-browser, for `vite dev` and E2E (never in production builds)
 */
import type {
  BookingDTO, CheckoutDTO, EventListDTO, MeDTO, MyBookingDTO, ProfileDTO, ResultDTO, VerifyInput, VerifyResultDTO,
} from '@shared/contract.ts';
import { readConfig } from '../froggy/config.ts';

export interface Viewer {
  userId: string;
  isAnonymous: boolean;
  email: string | null;
  profile: ProfileDTO | null;
  quiz: 'none' | 'in_progress' | 'submitted';
  progress: { answered: number; total: number } | null;
  result: ResultDTO | null;
}

export function viewerFromMe(me: MeDTO): Viewer {
  const r = me.response;
  // took an older version of the quiz: that result counts (booking, matching) until this one's submitted
  const prev = r?.status === 'submitted' ? null : (me.previous ?? null);
  return {
    userId: me.user.id,
    isAnonymous: me.user.isAnonymous,
    email: me.user.email,
    profile: me.profile,
    quiz: r?.status === 'submitted' || prev ? 'submitted' : r ? 'in_progress' : 'none',
    progress: r ? r.progress : null,
    result: r?.status === 'submitted' ? r.result : (prev?.result ?? null),
  };
}

export interface PayRequest {
  keyId: string;
  orderId: string;
  amountPaise: number;
  bookingId: string;
  holdExpiresAt: string | null;
  title: string;
  name: string | null;
  email: string | null;
  /** E.164 (Checkout prefills it for UPI). */
  contact: string | null;
}

export type PayOutcome =
  | { kind: 'paid'; orderId: string; paymentId: string; signature: string }
  | { kind: 'dismissed' }
  | { kind: 'failed'; reason: string | null }
  /** In-app browsers: Checkout takes over the page and Razorpay posts back to our callback. */
  | { kind: 'redirect' };

export interface EventsBackend {
  readonly kind: 'supabase' | 'mock';
  listEvents(): Promise<EventListDTO>;
  /** The signed-in person (null = nobody in this browser). Never creates a session. */
  viewer(): Promise<Viewer | null>;
  myBookings(): Promise<MyBookingDTO[]>;
  /** Holds a seat for 15 minutes and returns what Checkout needs (null when nothing's left to pay). */
  hold(eventId: string, source: string): Promise<CheckoutDTO>;
  pay(req: PayRequest): Promise<PayOutcome>;
  verify(bookingId: string, body: VerifyInput): Promise<VerifyResultDTO>;
  releaseHold(bookingId: string): Promise<BookingDTO>;
  releaseSeat(bookingId: string): Promise<BookingDTO>;
  notify(eventId: string): Promise<void>;
  /** Fetches Checkout's script ahead of a likely tap. */
  warmPayments(): void;
}

export async function createEventsBackend(): Promise<EventsBackend> {
  const cfg = readConfig();
  // Statically false in production builds (unless VITE_FROGGY_MOCK=1), so the mock is dropped.
  if (import.meta.env.VITE_FROGGY_MOCK === '1' || (import.meta.env.DEV && cfg.mock)) {
    const { MockEventsBackend } = await import('./mock.ts');
    return new MockEventsBackend();
  }
  const { SupabaseEventsBackend } = await import('./supabase.ts');
  return new SupabaseEventsBackend(cfg);
}
