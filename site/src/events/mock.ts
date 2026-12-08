/**
 * In-browser events backend — the same contract as the Edge Function, for `vite dev` without
 * Supabase and for E2E tests (VITE_FROGGY_MOCK=1). Never in production builds (CI checks the
 * bundle for the storage key below).
 *
 *   · events: supabase/content/events.sample.json, dated relative to page load
 *   · the signed-in person: Froggy's mock session (same browser storage)
 *   · Checkout: a small "test mode" dialog — pay / fail / close
 */
import type {
  ArchetypeCountDTO, BookingDTO, CheckoutDTO, EventDTO, EventListDTO, MyBookingDTO, ProfileDTO, RefundDTO,
  ResponseDTO, VerifyInput, VerifyResultDTO,
} from '@shared/contract.ts';
import { HOLD_MINUTES, K_ANON } from '@shared/rules.ts';
import { ApiError } from '../froggy/backend.ts';
import { h } from '../shared/dom.ts';
import { viewerFromMe, type EventsBackend, type PayOutcome, type PayRequest, type Viewer } from './backend.ts';
import { rupees } from './format.ts';
import { ineligible } from './rank.ts';
import { sampleEvents, type SampleEvent } from './sample.ts';

const FROGGY_KEY = 'whoshowz-froggy-mock';
const KEY = 'whoshowz-events-mock';

interface FroggyUser {
  id: string;
  email: string | null;
  isAnonymous: boolean;
  profile: ProfileDTO | null;
  response: ResponseDTO | null;
  /** A submitted response to an older quiz version (it still counts). */
  previous?: ResponseDTO | null;
}

/** Has a quiz that counts: this version's, or an older one's. */
const quizDone = (u: FroggyUser): boolean => u.response?.status === 'submitted' || u.previous?.status === 'submitted';

interface MockBooking extends BookingDTO {
  userId: string;
}

interface MockState {
  bookings: MockBooking[];
  /** `${userId}:${eventId}` */
  interest: string[];
  /** E2E: make the list fail like an API error (`server`, the 404 of an undeployed function) or a dead connection. */
  failList?: 'server' | 'network';
}

export class MockEventsBackend implements EventsBackend {
  readonly kind = 'mock' as const;
  private readonly now0 = Date.now();
  private readonly samples: SampleEvent[];

  constructor(
    private readonly storage: Storage = localStorage,
    private readonly latency: () => number = () => 80 + Math.random() * 180,
    private readonly clock: () => number = () => Date.now(),
  ) {
    this.samples = sampleEvents(this.now0);
  }

  /* ---------------------------------------------------------------- storage */

  private state(): MockState {
    try {
      const raw = this.storage.getItem(KEY);
      if (raw) return JSON.parse(raw) as MockState;
    } catch {
      /* fresh */
    }
    return { bookings: [], interest: [] };
  }
  private save(s: MockState): void {
    this.storage.setItem(KEY, JSON.stringify(s));
  }
  private async tick(): Promise<void> {
    await new Promise((r) => setTimeout(r, this.latency()));
  }
  private user(): FroggyUser | null {
    try {
      const db = JSON.parse(this.storage.getItem(FROGGY_KEY) ?? 'null') as { users: Record<string, FroggyUser>; session: string | null } | null;
      return (db?.session && db.users[db.session]) || null;
    } catch {
      return null;
    }
  }
  private me(): FroggyUser {
    const u = this.user();
    if (!u) throw new ApiError(401, 'unauthorized', 'invalid_or_missing_token');
    return u;
  }

  /* ---------------------------------------------------------------- views */

  private live(b: BookingDTO): boolean {
    return b.status === 'confirmed' || (b.status === 'held' && Date.parse(b.holdExpiresAt ?? '') > this.clock());
  }
  private effective(b: MockBooking): BookingDTO {
    const { userId: _u, ...dto } = b;
    return b.status === 'held' && Date.parse(b.holdExpiresAt ?? '') <= this.clock() ? { ...dto, status: 'expired' } : dto;
  }
  private sample(eventId: string): SampleEvent {
    const s = this.samples.find((x) => x.info.id === eventId);
    if (!s) throw new ApiError(404, 'not_found', 'event_not_found');
    return s;
  }
  private toEvent(s: SampleEvent, st: MockState): EventDTO {
    const mine = st.bookings.filter((b) => b.eventId === s.info.id);
    const confirmed = s.booked + mine.filter((b) => b.status === 'confirmed').length;
    const taken = s.booked + mine.filter((b) => this.live(b)).length;
    const mix: ArchetypeCountDTO[] | null = confirmed >= K_ANON ? s.mix : null;
    return {
      ...s.info,
      seatsLeft: Math.max(0, s.info.capacity - taken),
      booked: confirmed,
      booked24h: s.booked24h + mine.filter((b) => b.status === 'confirmed').length,
      archetypeMix: mix,
    };
  }

  /* ---------------------------------------------------------------- reads */

  async listEvents(): Promise<EventListDTO> {
    await this.tick();
    const st = this.state();
    if (st.failList === 'server') throw new ApiError(404, 'not_found', 'route_not_found');
    if (st.failList === 'network') throw new ApiError(0, 'network', 'network_error');
    const now = this.clock();
    return {
      generatedAt: new Date(now).toISOString(),
      events: this.samples.filter((s) => Date.parse(s.info.startsAt) > now).map((s) => this.toEvent(s, st)),
    };
  }

  async viewer(): Promise<Viewer | null> {
    await this.tick();
    const u = this.user();
    if (!u) return null;
    const p = u.previous?.status === 'submitted' ? u.previous : null;
    return viewerFromMe({
      user: { id: u.id, isAnonymous: u.isAnonymous, email: u.email }, profile: u.profile, response: u.response,
      previous: p && { id: p.id, version: p.version, submittedAt: p.submittedAt ?? p.startedAt, result: p.result },
    });
  }

  async myBookings(): Promise<MyBookingDTO[]> {
    await this.tick();
    const u = this.me();
    const now = this.clock();
    return this.state()
      .bookings.filter((b) => b.userId === u.id && (b.status !== 'expired' || now - Date.parse(b.createdAt) < 86_400_000))
      .map((b) => {
        const s = this.sample(b.eventId);
        const revealed = s.info.kind === 'partner' || (b.status === 'confirmed' && now >= Date.parse(s.info.venueRevealAt ?? ''));
        return { ...this.effective(b), event: { ...s.info, venue: revealed ? s.venue : null } };
      })
      .sort((a, b) => Date.parse(a.event.startsAt) - Date.parse(b.event.startsAt));
  }

  /* ---------------------------------------------------------------- booking */

  async hold(eventId: string, source: string): Promise<CheckoutDTO> {
    await this.tick();
    void source;
    const u = this.me();
    if (u.isAnonymous) throw new ApiError(403, 'account_required', 'verified_email_required');
    if (!quizDone(u)) throw new ApiError(403, 'quiz_required', 'quiz_required');
    const s = this.sample(eventId);
    const now = this.clock();
    if (now >= Date.parse(s.info.bookingClosesAt)) throw new ApiError(409, 'booking_closed', 'booking_closed');
    const p = u.profile;
    const why = ineligible(s.info, p && { gender: p.gender, ageBracket: p.ageBracket, languages: p.languages, tablePref: p.tablePref });
    if (why) throw new ApiError(403, 'not_eligible', 'not_eligible', { reason: why });

    const st = this.state();
    for (const b of st.bookings) {
      if (b.userId === u.id && b.status === 'held' && (Date.parse(b.holdExpiresAt ?? '') <= now || b.eventId !== eventId)) b.status = 'expired';
    }
    const existing = st.bookings.find((b) => b.userId === u.id && b.eventId === eventId && this.live(b));
    if (existing?.status === 'confirmed') throw new ApiError(409, 'already_booked', 'already_booked');
    let booking = existing;
    if (!booking) {
      if (this.toEvent(s, st).seatsLeft <= 0) throw new ApiError(409, 'sold_out', 'sold_out');
      const free = s.info.pricePaise === 0;
      booking = {
        id: crypto.randomUUID(),
        userId: u.id,
        eventId,
        status: free ? 'confirmed' : 'held',
        amountPaise: s.info.pricePaise,
        holdExpiresAt: free ? null : new Date(now + HOLD_MINUTES * 60_000).toISOString(),
        orderId: free ? null : `order_MOCK${Math.random().toString(36).slice(2, 12).toUpperCase()}`,
        confirmedAt: free ? new Date(now).toISOString() : null,
        createdAt: new Date(now).toISOString(),
        refund: null,
      };
      st.bookings.push(booking);
    }
    this.save(st);
    const dto = this.effective(booking);
    return {
      booking: dto,
      checkout: dto.status === 'held' ? { keyId: 'rzp_test_mock', orderId: dto.orderId!, amountPaise: dto.amountPaise, currency: 'INR' } : null,
    };
  }

  pay(req: PayRequest): Promise<PayOutcome> {
    return new Promise((resolve) => {
      const finish = (o: PayOutcome) => {
        dialog.close();
        dialog.remove();
        resolve(o);
      };
      const btn = (label: string, cls: string, o: () => PayOutcome) =>
        h('button', { class: `mock-pay-btn ${cls}`, text: label, attrs: { type: 'button' }, on: { click: () => finish(o()) } });
      const dialog = h(
        'dialog',
        { class: 'mock-pay', attrs: { 'aria-labelledby': 'mock-pay-title' } },
        h('p', { class: 'mock-pay-tag', text: 'test mode · no real money' }),
        h('h2', { class: 'mock-pay-title', attrs: { id: 'mock-pay-title' }, text: `whoShowz · ${rupees(req.amountPaise)}` }),
        h('p', { class: 'mock-pay-what', text: req.title }),
        btn('pay with UPI', 'is-pay', () => ({
          kind: 'paid', orderId: req.orderId, paymentId: `pay_MOCK${Math.random().toString(36).slice(2, 12).toUpperCase()}`, signature: '0'.repeat(64),
        })),
        btn('make it fail', 'is-fail', () => ({ kind: 'failed', reason: 'mock failure' })),
        btn('close', 'is-close', () => ({ kind: 'dismissed' })),
      );
      dialog.addEventListener('cancel', (e) => {
        e.preventDefault();
        finish({ kind: 'dismissed' });
      });
      document.body.append(dialog);
      dialog.showModal();
    });
  }

  async verify(bookingId: string, body: VerifyInput): Promise<VerifyResultDTO> {
    await this.tick();
    const u = this.me();
    const st = this.state();
    const b = st.bookings.find((x) => x.id === bookingId && x.userId === u.id);
    if (!b || b.orderId !== body.orderId) throw new ApiError(404, 'not_found', 'booking_not_found');
    const now = this.clock();
    if (b.status !== 'confirmed') {
      const s = this.sample(b.eventId);
      const stale = !(b.status === 'held' && Date.parse(b.holdExpiresAt ?? '') > now);
      if (stale && (this.toEvent(s, st).seatsLeft <= 0 || now >= Date.parse(s.info.bookingClosesAt))) {
        b.refund = { status: 'refund_due', reason: 'unseatable', refundedAt: null } satisfies RefundDTO;
      } else {
        b.status = 'confirmed';
        b.confirmedAt = new Date(now).toISOString();
      }
    }
    this.save(st);
    const dto = this.effective(b);
    return { status: dto.status === 'confirmed' ? 'confirmed' : 'refund', booking: dto };
  }

  async releaseHold(bookingId: string): Promise<BookingDTO> {
    await this.tick();
    return this.update(bookingId, (b) => {
      if (b.status === 'held') b.status = 'expired';
    });
  }

  async releaseSeat(bookingId: string): Promise<BookingDTO> {
    await this.tick();
    return this.update(bookingId, (b) => {
      if (b.status !== 'confirmed') throw new ApiError(422, 'validation_failed', 'not_confirmed');
      b.status = 'released';
    });
  }

  async notify(eventId: string): Promise<void> {
    await this.tick();
    const u = this.me();
    if (u.isAnonymous) throw new ApiError(403, 'account_required', 'verified_email_required');
    if (!quizDone(u)) throw new ApiError(403, 'quiz_required', 'quiz_required');
    this.sample(eventId);
    const st = this.state();
    const k = `${u.id}:${eventId}`;
    if (!st.interest.includes(k)) st.interest.push(k);
    this.save(st);
  }

  warmPayments(): void {}

  private update(bookingId: string, fn: (b: MockBooking) => void): BookingDTO {
    const u = this.me();
    const st = this.state();
    const b = st.bookings.find((x) => x.id === bookingId && x.userId === u.id);
    if (!b) throw new ApiError(404, 'not_found', 'booking_not_found');
    fn(b);
    this.save(st);
    return this.effective(b);
  }
}
