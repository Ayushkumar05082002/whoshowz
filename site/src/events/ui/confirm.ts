/**
 * "seat locked ✓": full-screen on sky. Froggy (loaded on demand) does his party move, then the
 * practical bits — when the venue drops (or where to go), the guarantee, add to calendar, send to
 * the group chat.
 */
import type { EventInfoDTO, VenueDTO } from '@shared/contract.ts';
import { confetti } from '../../shared/confetti.ts';
import { h, rich } from '../../shared/dom.ts';
import { COPY } from '../copy.ts';
import { whenLabel } from '../format.ts';
import { fill } from './card.ts';
import { ticking } from './seats.ts';

export interface ConfirmModel {
  event: EventInfoDTO;
  venue: VenueDTO | null;
  name: string | null;
  now: number;
  /** Confetti and Froggy's party move (just booked) — not when reopened from "you're in ✓". */
  party: boolean;
}

export interface ConfirmHandlers {
  onCalendar: () => void;
  onShare: () => void;
  googleCalendarUrl: string;
  /** "back to the tables" (also closes the sheet underneath). */
  onBack: () => void;
}

interface Mascot {
  el: HTMLElement;
  start(): void;
  stop(): void;
  enter(): Promise<void>;
  play(id: string): Promise<void>;
}

let frog: Mascot | null = null;

async function mountFroggy(slot: HTMLElement, party: boolean): Promise<void> {
  try {
    const [{ Froggy }] = await Promise.all([import('../../froggy/mascot/froggy.ts'), import('../../froggy/mascot/mascot.css')]);
    if (!slot.isConnected) return;
    frog?.stop();
    frog = new Froggy({ pokeLabel: 'poke froggy' });
    slot.replaceChildren(frog.el);
    frog.start();
    await frog.enter();
    void frog.play(party ? 'party' : 'love');
  } catch {
    /* he's decoration: the page works without him */
  }
}

export function showConfirm(dialog: HTMLDialogElement, m: ConfirmModel, on: ConfirmHandlers): void {
  const e = m.event;
  const when = whenLabel(e.startsAt, m.now);
  const where: Array<Node | string> = [];
  if (m.venue?.name) {
    where.push(h('p', { class: 'cf-where' }, rich(fill(COPY.confirmWhenPartner, { venue: m.venue.name }))));
    if (m.venue.mapUrl) where.push(h('a', { class: 'ev-link', attrs: { href: m.venue.mapUrl, target: '_blank', rel: 'noopener' }, text: `${COPY.sheetMap} ↗` }));
  } else if (e.venueRevealAt) {
    where.push(h('p', { class: 'cf-where' }, ticking(COPY.confirmWhenMatched, e.venueRevealAt, m.now)));
  }

  const slot = h('div', { class: 'cf-frog', attrs: { 'aria-hidden': 'true' } });
  const back = h('button', { class: 'pill pill-neon pill-xl cf-back', attrs: { type: 'button' }, text: COPY.confirmBack, on: { click: on.onBack } });
  dialog.replaceChildren(
    h('div', { class: 'clouds', attrs: { 'aria-hidden': 'true' } }),
    h(
      'div',
      { class: 'cf-inner' },
      slot,
      h(
        'div',
        { class: 'cf-card' },
        h('p', { class: 'cf-kick', text: COPY.confirmKick }),
        h('h2', { class: 'cf-title', attrs: { id: 'confirm-title' }, text: fill(COPY.confirmTitle, { name: m.name ?? 'friend' }) }),
        h('p', { class: 'cf-event' }, h('b', { text: e.title }), ` · ${when}`),
        ...where,
        h('p', { class: 'cf-guarantee', text: `🛟 ${COPY.confirmGuarantee}` }),
        h(
          'div',
          { class: 'cf-actions' },
          h('button', { class: 'sheet-act', attrs: { type: 'button' }, text: `🗓 ${COPY.sheetCalendar}`, on: { click: on.onCalendar } }),
          h('a', { class: 'sheet-act', attrs: { href: on.googleCalendarUrl, target: '_blank', rel: 'noopener' }, text: 'google calendar ↗' }),
          h('button', { class: 'sheet-act', attrs: { type: 'button' }, text: `💬 ${COPY.sheetShare}`, on: { click: on.onShare } }),
        ),
      ),
      back,
    ),
    h('div', { class: 'toast', attrs: { role: 'status', 'aria-live': 'polite' } }),
  );
  dialog.addEventListener(
    'close',
    () => {
      frog?.stop();
      frog = null;
    },
    { once: true },
  );
  dialog.showModal();
  back.focus();
  if (m.party) confetti(innerWidth / 2, innerHeight * 0.3, 90, dialog);
  void mountFroggy(slot, m.party);
}
