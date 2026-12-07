/**
 * "your next table": the person's upcoming seats at the top of the page — a countdown to the
 * venue drop (then the venue and a map link), a held seat's time left, refunds on their way, and
 * a plain "can't make it?" that releases the seat (no refund, as the policy said).
 */
import type { MyBookingDTO } from '@shared/contract.ts';
import { h, must } from '../../shared/dom.ts';
import { COPY, formatInfo } from '../copy.ts';
import { countdown, whenLabel } from '../format.ts';
import { fill } from './card.ts';

export interface SeatsHandlers {
  onRelease: (b: MyBookingDTO) => void;
  onFinish: (b: MyBookingDTO) => void;
}

const H = 3_600_000;
const REFUND_SHOWN_MS = 7 * 24 * H;

/** Which bookings the strip shows, soonest first. */
export function seatsToShow(bookings: readonly MyBookingDTO[], now: number): MyBookingDTO[] {
  return bookings
    .filter((b) => {
      const start = Date.parse(b.event.startsAt);
      if (b.status === 'confirmed') return start > now - 3 * H;
      if (b.status === 'held') return Date.parse(b.holdExpiresAt ?? '') > now;
      if (b.refund) return b.refund.status !== 'refunded' || now - Date.parse(b.refund.refundedAt ?? b.createdAt) < REFUND_SHOWN_MS;
      return false;
    })
    .sort((a, b) => Date.parse(a.event.startsAt) - Date.parse(b.event.startsAt));
}

/** "{text before}<b data-until>11:42:10</b>{text after}" — the page's ticker keeps it live. */
export function ticking(template: string, until: string, now: number): DocumentFragment {
  const frag = document.createDocumentFragment();
  const [before, after = ''] = template.split('{countdown}');
  frag.append(before ?? '', h('b', { data: { until, tpl: '{countdown}' }, text: countdown(Date.parse(until) - now) }), after);
  return frag;
}

let last = '';

export function renderSeats(bookings: readonly MyBookingDTO[], now: number, on: SeatsHandlers): void {
  const root = must('#seats');
  const rows = seatsToShow(bookings, now);
  const sig = JSON.stringify(rows.map((b) => [b.id, b.status, b.refund?.status ?? '', b.event.venue?.name ?? '']));
  if (sig === last) return;
  last = sig;
  root.hidden = rows.length === 0;
  if (!rows.length) {
    root.replaceChildren();
    return;
  }

  const items = rows.map((b) => {
    const e = b.event;
    const fmt = formatInfo(e.format);
    const lines: Array<HTMLElement | null> = [];
    if (b.status === 'confirmed') {
      const venue = b.event.venue;
      if (venue?.name) {
        lines.push(h('p', { class: 'seat-line', text: fill(COPY.seatsVenue, { venue: venue.name }) }));
        if (venue.mapUrl) lines.push(h('a', { class: 'ev-link', attrs: { href: venue.mapUrl, target: '_blank', rel: 'noopener' }, text: `${COPY.sheetMap} ↗` }));
      } else if (e.venueRevealAt) {
        lines.push(h('p', { class: 'seat-line' }, '📍 ', ticking(COPY.seatsVenueIn, e.venueRevealAt, now)));
      }
      if (Date.parse(e.startsAt) > now) {
        lines.push(h('button', { class: 'ev-link seat-release', attrs: { type: 'button' }, text: COPY.seatsCantMake, on: { click: () => on.onRelease(b) } }));
      }
    } else if (b.status === 'held') {
      lines.push(h('p', { class: 'seat-line' }, '⏳ ', ticking(COPY.seatsHeld, b.holdExpiresAt!, now)));
      lines.push(h('button', { class: 'pill pill-neon seat-finish', attrs: { type: 'button' }, text: COPY.holdFinish, on: { click: () => on.onFinish(b) } }));
    } else if (b.refund) {
      lines.push(h('p', { class: 'seat-line', text: b.refund.status === 'refunded' ? '💸 refunded ✓' : `💸 ${COPY.seatsRefund}` }));
    }
    return h(
      'li',
      { class: `seat is-${b.status}` },
      h('span', { class: 'seat-emo', attrs: { 'aria-hidden': 'true' }, text: fmt.emoji }),
      h(
        'div',
        { class: 'seat-body' },
        h('h3', { class: 'seat-title' }, h('a', { class: 'seat-link', attrs: { href: `?e=${encodeURIComponent(e.slug)}` }, text: e.title })),
        h('p', { class: 'seat-when' }, h('time', { attrs: { datetime: e.startsAt }, text: whenLabel(e.startsAt, now) })),
        ...lines,
      ),
    );
  });
  root.replaceChildren(
    h('div', { class: 'wrap' }, h('h2', { class: 'seats-title', text: rows.length > 1 ? 'your tables' : COPY.seatsTitle }), h('ul', { class: 'seats-list' }, ...items)),
  );
}

/** "can't make it?" — resolves true when the person confirms. */
export function confirmRelease(dialog: HTMLDialogElement, b: MyBookingDTO): Promise<boolean> {
  return new Promise((resolve) => {
    const done = (v: boolean) => {
      dialog.removeEventListener('close', onClose);
      if (dialog.open) dialog.close();
      resolve(v);
    };
    const onClose = () => done(false);
    const yes = h('button', { class: 'pill pill-ink', attrs: { type: 'button' }, text: COPY.releaseYes, on: { click: () => done(true) } });
    const no = h('button', { class: 'pill pill-neon', attrs: { type: 'button', autofocus: true }, text: COPY.releaseNo, on: { click: () => done(false) } });
    dialog.replaceChildren(
      h('h2', { class: 'release-title', attrs: { id: 'release-title' }, text: COPY.releaseTitle }),
      h('p', { class: 'release-what', text: `${b.event.title} · ${whenLabel(b.event.startsAt, Date.now())}` }),
      h('p', { class: 'release-body', text: COPY.releaseBody }),
      h('div', { class: 'release-actions' }, no, yes),
    );
    dialog.addEventListener('close', onClose);
    dialog.showModal();
  });
}
