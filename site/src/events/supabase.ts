/**
 * The real events backend: the `api` Edge Function (+ Razorpay Checkout for paying). The auth
 * library only loads when this browser has a stored session — a first-time visitor from Instagram
 * gets the public list without it.
 */
import type { GoTrueClient } from '@supabase/auth-js';
import type {
  BookingDTO, CheckoutDTO, EventListDTO, HoldInput, MeDTO, MyBookingDTO, MyBookingsDTO, VerifyInput, VerifyResultDTO,
} from '@shared/contract.ts';
import type { FroggyConfig } from '../froggy/config.ts';
import { Http } from '../froggy/http.ts';
import { viewerFromMe, type EventsBackend, type PayOutcome, type PayRequest, type Viewer } from './backend.ts';
import { openRazorpay, warmRazorpay } from './checkout.ts';

/** Same key as shared/auth.ts (tests/unit/events.test.ts keeps them equal). */
export const AUTH_STORAGE_KEY = 'whoshowz-froggy-auth';

export class SupabaseEventsBackend implements EventsBackend {
  readonly kind = 'supabase' as const;
  private readonly http: Http;
  private auth: Promise<GoTrueClient> | null = null;

  constructor(private readonly cfg: FroggyConfig) {
    this.http = new Http({
      base: cfg.apiBase,
      apiKey: cfg.publishableKey,
      token: () => this.token(),
      refresh: () => this.refresh(),
    });
  }

  private client(): Promise<GoTrueClient> {
    this.auth ??= import('../shared/auth.ts').then((m) => m.authClient(this.cfg));
    return this.auth;
  }

  private hasStoredSession(): boolean {
    try {
      return localStorage.getItem(AUTH_STORAGE_KEY) !== null;
    } catch {
      return false;
    }
  }

  private async token(): Promise<string | null> {
    if (!this.auth && !this.hasStoredSession()) return null;
    const { data } = await (await this.client()).getSession();
    return data.session?.access_token ?? null;
  }

  private async refresh(): Promise<boolean> {
    const { data, error } = await (await this.client()).refreshSession();
    return !error && Boolean(data.session);
  }

  listEvents(): Promise<EventListDTO> {
    return this.http.request('GET', '/v1/events', { auth: false });
  }

  async viewer(): Promise<Viewer | null> {
    if (!(await this.token())) return null;
    return viewerFromMe(await this.http.request<MeDTO>('GET', '/v1/me'));
  }

  async myBookings(): Promise<MyBookingDTO[]> {
    return (await this.http.request<MyBookingsDTO>('GET', '/v1/me/bookings')).bookings;
  }

  hold(eventId: string, source: string): Promise<CheckoutDTO> {
    const body: HoldInput = { eventId, source };
    // safe to retry (the same hold and order come back), but don't keep someone waiting long
    return this.http.request('POST', '/v1/bookings', { body, retries: 1 });
  }

  pay(req: PayRequest): Promise<PayOutcome> {
    return openRazorpay(req, `${this.cfg.apiBase}/v1/payments/razorpay/callback?booking=${encodeURIComponent(req.bookingId)}`);
  }

  verify(bookingId: string, body: VerifyInput): Promise<VerifyResultDTO> {
    return this.http.request('POST', `/v1/bookings/${bookingId}/verify`, { body });
  }

  releaseHold(bookingId: string): Promise<BookingDTO> {
    return this.http.request('POST', `/v1/bookings/${bookingId}/release-hold`);
  }

  releaseSeat(bookingId: string): Promise<BookingDTO> {
    return this.http.request('POST', `/v1/bookings/${bookingId}/release-seat`, { retries: 1 });
  }

  async notify(eventId: string): Promise<void> {
    await this.http.request('POST', `/v1/events/${eventId}/notify`);
  }

  warmPayments(): void {
    warmRazorpay();
  }
}
