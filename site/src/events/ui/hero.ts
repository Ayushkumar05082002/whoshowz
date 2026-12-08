/**
 * The top of the page: who it's for and what to do next.
 *   public    "upcoming tables in new delhi ncr" + froggy's "get your picks in ~4 min"
 *   resume    the same, with "you're 9/14 in"
 *   personal  the vibe card from the quiz + froggy's picks (one big, two beside it)
 * site/events/index.html is the public hero, and its inline script paints the personal one from
 * the quiz handoff before first paint (so the vibe card can morph in); this keeps both in step.
 */
import type { ArchetypeDTO, EventDTO, MyBookingDTO, ProgressDTO } from '@shared/contract.ts';
import frogHead from '../../../assets/img/froggy/froggy-head-128.webp';
import { h, must, rich } from '../../shared/dom.ts';
import { COPY } from '../copy.ts';
import type { Picked } from '../rank.ts';
import { eventCard, fill } from './card.ts';

export type HeroState = 'public' | 'resume' | 'personal';

export interface HeroModel {
  state: HeroState;
  now: number;
  cityLabel: string;
  name: string | null;
  archetype: Pick<ArchetypeDTO, 'emoji' | 'name'> | null;
  progress: ProgressDTO | null;
  /** The person's city, when it isn't the one on show (not live yet). */
  waitCity: string | null;
  /** null while the events are loading; 'error' when they couldn't load (the list shows why). */
  picks: Picked[] | null | 'error';
  hiddenCount: number;
  bookingFor: (eventId: string) => MyBookingDTO | null;
}

export interface HeroHandlers {
  onHide: (e: EventDTO) => void;
  onShowHidden: () => void;
}

let lastPicks = '';

function froggyBanner(title: string, body: string, cta: string, source: string): HTMLElement {
  return h(
    'div',
    { class: 'ev-banner-card' },
    h('img', { class: 'ev-banner-frog', attrs: { src: frogHead, width: 64, height: 64, alt: '', decoding: 'async' } }),
    h('div', { class: 'ev-banner-copy' }, h('p', { class: 'ev-banner-title' }, rich(title)), h('p', { class: 'ev-banner-body', text: body })),
    h('button', { class: 'pill pill-ink ev-banner-cta', attrs: { type: 'button' }, data: { froggy: source }, text: cta }),
  );
}

function skeleton(n: number): HTMLElement[] {
  return Array.from({ length: n }, (_, i) =>
    h('div', { class: `card card-skel${i === 0 ? ' is-hero' : ' is-pick'}`, attrs: { 'aria-hidden': 'true' } }, h('div', { class: 'card-media' }), h('div', { class: 'card-body' }, h('i'), h('i'), h('i'))),
  );
}

export function renderHero(m: HeroModel, on: HeroHandlers): void {
  const root = must('#top');
  root.dataset.state = m.state;
  const personal = m.state === 'personal';

  must('#hero-kick').textContent = fill(personal ? COPY.heroPersonalKicker : COPY.heroPublicKicker, { city: m.cityLabel });
  const title = must('#hero-title');
  const titleText = personal ? `${m.name ? `${m.name}, ` : ''}${COPY.heroPersonalTitle}` : COPY.heroPublicTitle;
  if (title.dataset.text !== titleText) {
    title.dataset.text = titleText;
    // the name is the person's own text: never parsed for markup
    if (personal && m.name) title.replaceChildren(`${m.name}, `, rich(COPY.heroPersonalTitle));
    else title.replaceChildren(rich(titleText));
  }
  must('#hero-sub').textContent = personal ? COPY.heroPersonalSub : COPY.heroPublicSub;

  const vibe = must('#vibe');
  if (personal && m.archetype) {
    must('#vibe-emo', vibe).textContent = m.archetype.emoji;
    must('#vibe-name', vibe).textContent = m.archetype.name;
    vibe.hidden = false;
  } else vibe.hidden = true;

  const banner = must('#hero-banner');
  const bannerKey = `${m.state}|${m.progress?.answered ?? ''}/${m.progress?.total ?? ''}|${m.waitCity ?? ''}`;
  if (banner.dataset.key !== bannerKey) {
    banner.dataset.key = bannerKey;
    if (m.state === 'public') {
      banner.replaceChildren(froggyBanner(COPY.heroQuizTitle, COPY.heroQuizBody, COPY.heroQuizCta, 'events-hero'));
    } else if (m.state === 'resume') {
      const p = m.progress ?? { answered: 0, total: 0 };
      banner.replaceChildren(froggyBanner(fill(COPY.heroResumeTitle, { n: p.answered, total: p.total }), COPY.heroResumeBody, COPY.heroResumeCta, 'events-resume'));
    } else if (m.waitCity) {
      banner.replaceChildren(h('p', { class: 'ev-note' }, rich(fill(COPY.heroWaitCity, { city: m.waitCity }))));
    } else banner.replaceChildren();
    banner.hidden = banner.childElementCount === 0;
  }

  const picks = must('#picks');
  // no skeleton cards forever when the list failed: the error (and "try again") is in the list
  if (!personal || m.picks === 'error') {
    picks.hidden = true;
    lastPicks = '';
    return;
  }
  picks.hidden = false;
  const key = m.picks === null
    ? 'loading'
    : JSON.stringify([m.hiddenCount, m.picks.map((p) => [p.event.id, p.event.seatsLeft, p.event.booked, m.bookingFor(p.event.id)?.status ?? '', p.fit.reasons])]);
  if (key === lastPicks) return;
  lastPicks = key;

  const heading = h('h2', { class: 'sr-only', attrs: { id: 'picks-title' }, text: COPY.picksTitle });
  picks.setAttribute('aria-labelledby', 'picks-title');
  if (m.picks === null) {
    picks.setAttribute('aria-busy', 'true');
    picks.replaceChildren(heading, h('p', { class: 'sr-only', text: COPY.picksLoading }), h('div', { class: 'picks-grid n3' }, ...skeleton(3)));
    return;
  }
  picks.removeAttribute('aria-busy');
  const more = m.hiddenCount
    ? h('button', { class: 'ev-link picks-unhide', attrs: { type: 'button' }, text: fill(COPY.showAll, { n: m.hiddenCount }), on: { click: on.onShowHidden } })
    : null;
  if (m.picks.length === 0) {
    picks.replaceChildren(heading, h('p', { class: 'ev-note' }, rich(COPY.heroNoPicks)), more ?? '');
    return;
  }
  const cards = m.picks.map((p, i) =>
    eventCard(p.event, {
      now: m.now,
      variant: i === 0 ? 'hero' : 'pick',
      booking: m.bookingFor(p.event.id),
      reasons: p.fit.reasons,
      ineligible: null,
      eager: i === 0,
      onHide: () => on.onHide(p.event),
    }),
  );
  picks.replaceChildren(heading, h('div', { class: `picks-grid n${Math.min(cards.length, 3)}` }, ...cards), more ?? '');
}
