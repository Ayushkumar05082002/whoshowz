/**
 * The event detail sheet (a <dialog>: bottom sheet on phones, right-hand drawer from 900 px).
 * Everything someone needs before paying is here — the all-in price, what's on them at the venue,
 * when the venue drops, and the cancellation policy in plain words — with one sticky action.
 */
import type { EventDTO, MyBookingDTO, VenueDTO } from '@shared/contract.ts';
import { h, rich } from '../../shared/dom.ts';
import { isOpen } from '../badges.ts';
import { COPY, formatInfo, INELIGIBLE, reasonText } from '../copy.ts';
import { coverFor } from '../covers.ts';
import { countdown, dayLabel, rupees, timeLabel, whenLabel } from '../format.ts';
import type { Ineligible, Reason } from '../rank.ts';
import { agesLabel, fill, proofLine } from './card.ts';

export type CtaKind = 'book' | 'notify' | 'notified' | 'closed' | 'in' | 'held' | 'ineligible' | 'busy';

export interface CtaState {
  kind: CtaKind;
  label: string;
  disabled: boolean;
  /** Re-rendered every second while set: `template` with {countdown} until `until`. */
  until?: string;
  template?: string;
}

export function ctaState(
  e: EventDTO,
  o: {
    now: number; booking: MyBookingDTO | null; ineligible: Ineligible | null; notified: boolean; busy: boolean;
    /** The API said payments aren't switched on yet (503 payments_unavailable). */
    paymentsOff?: boolean;
  },
): CtaState {
  if (o.busy) return { kind: 'busy', label: COPY.ctaBusy, disabled: true };
  const b = o.booking;
  if (b?.status === 'confirmed') {
    if (e.kind === 'matched' && e.venueRevealAt && Date.parse(e.venueRevealAt) > o.now && !b.event.venue) {
      return { kind: 'in', label: fill(COPY.ctaInVenue, { countdown: countdown(Date.parse(e.venueRevealAt) - o.now) }), disabled: false, until: e.venueRevealAt, template: COPY.ctaInVenue };
    }
    return { kind: 'in', label: COPY.ctaIn, disabled: false };
  }
  if (b?.status === 'held' && b.holdExpiresAt && Date.parse(b.holdExpiresAt) > o.now) {
    return { kind: 'held', label: fill(COPY.ctaHeld, { countdown: countdown(Date.parse(b.holdExpiresAt) - o.now) }), disabled: false, until: b.holdExpiresAt, template: COPY.ctaHeld };
  }
  if (!isOpen(e, o.now)) return { kind: 'closed', label: COPY.ctaClosed, disabled: false };
  if (o.ineligible) return { kind: 'ineligible', label: INELIGIBLE[o.ineligible], disabled: true };
  if (e.seatsLeft <= 0) {
    return o.notified ? { kind: 'notified', label: COPY.ctaNotified, disabled: true } : { kind: 'notify', label: COPY.ctaNotify, disabled: false };
  }
  // paid booking isn't open yet: offer a ping for when it is (free tables don't need payments)
  if (o.paymentsOff && e.pricePaise > 0) {
    return o.notified ? { kind: 'notified', label: COPY.ctaNotified, disabled: true } : { kind: 'notify', label: COPY.ctaNotifyOpen, disabled: false };
  }
  return { kind: 'book', label: e.pricePaise > 0 ? fill(COPY.ctaSave, { price: rupees(e.pricePaise) }) : COPY.ctaFree, disabled: false };
}

export interface SheetContext {
  now: number;
  booking: MyBookingDTO | null;
  reasons: Reason[];
  personal: boolean;
  ineligible: Ineligible | null;
  cta: CtaState;
  onCta: () => void;
  onLetGo: () => void;
  onClose: () => void;
  onShare: () => void;
  onCalendar: () => void;
  googleCalendarUrl: string;
}

const section = (title: string, ...children: Array<Node | string | null | false>) =>
  h('section', { class: 'sheet-sec' }, h('h3', { class: 'sheet-h', text: title }), ...children);

function venueBlock(e: EventDTO, venue: VenueDTO | null, now: number): HTMLElement {
  if (venue) {
    return h(
      'div',
      { class: 'sheet-venue' },
      h('p', { class: 'sheet-venue-name', text: `📍 ${venue.name}` }),
      venue.address ? h('p', { class: 'sheet-venue-addr', text: venue.address }) : null,
      venue.mapUrl ? h('a', { class: 'sheet-link', attrs: { href: venue.mapUrl, target: '_blank', rel: 'noopener' }, text: `${COPY.sheetMap} ↗` }) : null,
    );
  }
  const when = e.venueRevealAt ? `${dayLabel(e.venueRevealAt, now)} ${timeLabel(e.venueRevealAt)}` : '12 h before';
  return h('p', { class: 'sheet-p', text: fill(COPY.sheetWhereMatched, { area: e.area, when }) });
}

function timeline(e: EventDTO, venue: VenueDTO | null, now: number): HTMLElement {
  const at = (t: string | null) => (t ? `${dayLabel(t, now)} · ${timeLabel(t)}` : '');
  const steps: Array<[string, string]> = [[COPY.stepLock, 'now']];
  if (e.kind === 'matched') {
    steps.push([COPY.stepCloses, at(e.bookingClosesAt)], [COPY.stepReveal, at(e.venueRevealAt)], [COPY.stepArrive, at(e.startsAt)]);
  } else {
    steps.push([COPY.stepClosesPartner, at(e.bookingClosesAt)], [fill(COPY.stepArrivePartner, { venue: venue?.name ?? e.area }), at(e.startsAt)]);
  }
  return h(
    'ol',
    { class: 'sheet-steps' },
    ...steps.map(([what, when], i) => h('li', { class: 'sheet-step' }, h('span', { class: 'sheet-step-n', text: String(i + 1), attrs: { 'aria-hidden': 'true' } }), h('span', { class: 'sheet-step-what', text: what }), h('span', { class: 'sheet-step-when', text: when }))),
  );
}

export function renderSheet(dialog: HTMLDialogElement, e: EventDTO, c: SheetContext): void {
  const fmt = formatInfo(e.format);
  const cover = coverFor(e);
  const venue = c.booking?.event.venue ?? e.venue;
  const languages = e.languages.join(' + ');

  const allIn = e.pricePaise > 0 ? fill(COPY.sheetAllIn, { price: rupees(e.pricePaise) }) : rupees(0);
  const includes = [
    e.kind === 'partner' ? fill(COPY.sheetAllInPartner, { n: e.podSize }) : fill(COPY.sheetAllInSeat, { n: e.podSize }),
    COPY.sheetAllInDeck,
    e.priceNote,
  ].filter((x): x is string => Boolean(x));

  const body = h(
    'div',
    { class: 'sheet-body' },
    h('p', { class: 'sheet-when' }, h('time', { attrs: { datetime: e.startsAt }, text: whenLabel(e.startsAt, c.now) })),
    h('h2', { class: 'sheet-title', attrs: { id: 'sheet-title' }, text: e.title }),
    e.hook ? h('p', { class: 'sheet-hook', text: e.hook }) : null,
    e.description ? h('p', { class: 'sheet-p', text: e.description }) : null,
    e.host ? h('p', { class: 'sheet-host' }, h('b', { text: fill(COPY.cardHostedBy, { host: e.host.name }) }), e.host.blurb ? ` — ${e.host.blurb}` : '') : null,

    c.personal && c.reasons.length > 0 &&
      section(
        COPY.sheetWhy,
        h('ul', { class: 'sheet-reasons' }, ...c.reasons.map((r) => h('li', { text: reasonText(r) }))),
        h('details', { class: 'sheet-how' }, h('summary', { text: COPY.howFroggyMatches }), h('p', { text: COPY.howFroggyMatchesBody })),
      ),
    c.ineligible && h('p', { class: 'sheet-blocked', text: INELIGIBLE[c.ineligible] }),

    section(
      allIn,
      h('ul', { class: 'sheet-ticks' }, ...includes.map((x) => h('li', { text: x }))),
      e.spendNote ? h('p', { class: 'sheet-spend', text: `+ ${e.spendNote}` }) : null,
    ),
    section(COPY.sheetWhere, venueBlock(e, venue, c.now)),
    section(
      COPY.sheetWho,
      h('p', { class: 'sheet-p' }, h('b', { text: fill(COPY.sheetSeats, { booked: e.booked, capacity: e.capacity }) })),
      proofLine(e),
      h('p', { class: 'sheet-p', text: fill(COPY.sheetLanguages, { languages }) }),
      e.ageBrackets?.length ? h('p', { class: 'sheet-p', text: fill(COPY.sheetAges, { ages: agesLabel(e.ageBrackets) }) }) : null,
      e.womenOnly ? h('p', { class: 'sheet-p', text: `💛 ${COPY.sheetWomenOnly}` }) : null,
    ),
    section(COPY.sheetUnfolds, timeline(e, venue, c.now)),
    section(
      COPY.sheetGood,
      h('p', { class: 'sheet-p sheet-policy' }, rich(fill(COPY.sheetPolicy, { min: e.minSeats }))),
      h('p', { class: 'sheet-p', text: `🏙 ${COPY.sheetPublic}` }),
      h('p', { class: 'sheet-p sheet-small' }, `🚩 ${COPY.sheetReport} `, h('a', { class: 'sheet-link', attrs: { href: '/legal/refunds/' }, text: 'refund policy' })),
    ),
    h(
      'div',
      { class: 'sheet-actions' },
      h('button', { class: 'sheet-act', attrs: { type: 'button' }, text: `💬 ${COPY.sheetShare}`, on: { click: c.onShare } }),
      h('button', { class: 'sheet-act', attrs: { type: 'button' }, text: `🗓 ${COPY.sheetCalendar}`, on: { click: c.onCalendar } }),
      h('a', { class: 'sheet-act', attrs: { href: c.googleCalendarUrl, target: '_blank', rel: 'noopener' }, text: 'google calendar ↗' }),
    ),
  );

  const media = h(
    'figure',
    { class: 'sheet-cover' },
    h('img', { attrs: { src: cover.src, srcset: cover.srcset, sizes: '(min-width: 900px) 480px, 100vw', alt: '', width: 480, height: 300, decoding: 'async' } }),
    h('span', { class: 'card-format', text: `${fmt.emoji} ${fmt.label}` }),
  );

  const close = h('button', { class: 'sheet-x', attrs: { type: 'button', 'aria-label': COPY.sheetClose }, text: '✕', on: { click: c.onClose } });

  const price = e.pricePaise > 0 ? `${rupees(e.pricePaise)} ${COPY.allIn}` : rupees(0);
  const cta = h('button', { class: 'pill sheet-cta', attrs: { type: 'button' }, on: { click: c.onCta } });
  const barContent = [
    h(
      'div',
      { class: 'sheet-bar-meta' },
      h('b', { text: `${dayLabel(e.startsAt, c.now)} ${timeLabel(e.startsAt)} · ${price}` }),
      h('small', { text: COPY.sheetBarPolicy }),
    ),
    h(
      'div',
      { class: 'sheet-bar-actions' },
      h('button', { class: 'sheet-letgo', attrs: { type: 'button', hidden: true }, text: COPY.holdLetGo, on: { click: c.onLetGo } }),
      cta,
    ),
  ];

  // a stable frame (scroller · bar · toast), so re-renders keep the scroll position, focus and
  // any toast that's showing
  let scroll = dialog.querySelector<HTMLElement>(':scope > .sheet-scroll');
  let bar = dialog.querySelector<HTMLElement>(':scope > .sheet-bar');
  if (!scroll || !bar) {
    scroll = h('div', { class: 'sheet-scroll' });
    bar = h('div', { class: 'sheet-bar' });
    dialog.replaceChildren(scroll, bar, h('div', { class: 'toast', attrs: { role: 'status', 'aria-live': 'polite' } }));
  }
  const top = dialog.dataset.slug === e.slug ? scroll.scrollTop : 0;
  const focusWasInBar = bar.contains(document.activeElement);
  scroll.replaceChildren(close, media, body);
  bar.replaceChildren(...barContent);
  scroll.scrollTop = top;
  dialog.dataset.slug = e.slug;
  updateSheetCta(dialog, c.cta, c.now);
  if (focusWasInBar) (cta.disabled ? close : cta).focus({ preventScroll: true });
}

/**
 * Updates the sticky action without rebuilding the sheet. A busy button stays focusable
 * (aria-disabled), so keyboard and screen-reader users don't lose their place mid-booking.
 */
export function updateSheetCta(dialog: HTMLDialogElement, cta: CtaState, now: number): void {
  const btn = dialog.querySelector<HTMLButtonElement>('.sheet-cta');
  if (!btn) return;
  const ticking = Boolean(cta.until && cta.template);
  const label = ticking ? fill(cta.template!, { countdown: countdown(Date.parse(cta.until!) - now) }) : cta.label;
  if (btn.textContent !== label) btn.textContent = label;
  if (ticking) {
    btn.dataset.until = cta.until!;
    btn.dataset.tpl = cta.template!;
  } else {
    delete btn.dataset.until;
    delete btn.dataset.tpl;
  }
  btn.disabled = cta.disabled && cta.kind !== 'busy';
  btn.setAttribute('aria-disabled', String(cta.disabled));
  btn.setAttribute('aria-busy', String(cta.kind === 'busy'));
  btn.dataset.kind = cta.kind;
  const letGo = dialog.querySelector<HTMLButtonElement>('.sheet-letgo');
  if (letGo) letGo.hidden = cta.kind !== 'held';
}
