/**
 * At most one urgency badge per card, from the server's real numbers only. Everything here is
 * true at the moment it's shown — no viewer counts, no timers that reset, no fake scarcity
 * (India's dark-patterns rules, and it's just better manners).
 *
 *   1  sold out        seatsLeft = 0
 *   2  closes soon     booking closes within 24 h
 *   3  {n} seats left  seatsLeft ≤ max(2, ⌈20% of capacity⌉) and it starts within 72 h
 *   4  filling fast    3+ seats confirmed in the last 24 h
 *   5  new             published within the last 48 h
 */
import type { EventDTO } from '@shared/contract.ts';

export type Badge =
  | { kind: 'sold_out' }
  | { kind: 'closing'; at: string }
  | { kind: 'seats_left'; n: number }
  | { kind: 'filling' }
  | { kind: 'new' };

const H = 3_600_000;

/** Bookable right now (published and before booking closes). Seats aside. */
export function isOpen(e: Pick<EventDTO, 'status' | 'bookingClosesAt'>, now: number): boolean {
  return e.status === 'published' && now < Date.parse(e.bookingClosesAt);
}

export const lowSeats = (capacity: number): number => Math.max(2, Math.ceil(0.2 * capacity));

export function badgeFor(e: EventDTO, now: number): Badge | null {
  if (!isOpen(e, now)) return null;
  if (e.seatsLeft <= 0) return { kind: 'sold_out' };
  if (Date.parse(e.bookingClosesAt) - now <= 24 * H) return { kind: 'closing', at: e.bookingClosesAt };
  if (e.seatsLeft <= lowSeats(e.capacity) && Date.parse(e.startsAt) - now <= 72 * H) return { kind: 'seats_left', n: e.seatsLeft };
  if (e.booked24h >= 3) return { kind: 'filling' };
  if (e.publishedAt && now - Date.parse(e.publishedAt) <= 48 * H) return { kind: 'new' };
  return null;
}
