/**
 * An event card: a white "sticker" with a photo, the when, the what, the where, one honest badge
 * and one reason it's for you. The whole card is one link (?e=slug opens the detail sheet); the
 * only other control is "not my vibe" on picks.
 */
import type { EventDTO, MyBookingDTO } from '@shared/contract.ts';
import { h } from '../../shared/dom.ts';
import { badgeFor, isOpen } from '../badges.ts';
import { COPY, formatInfo, INELIGIBLE, archetypeEmoji, badgeText, reasonText } from '../copy.ts';
import { coverFor } from '../covers.ts';
import { rupees, whenLabel } from '../format.ts';
import type { Ineligible, Reason } from '../rank.ts';

export interface CardOptions {
  now: number;
  variant: 'list' | 'pick' | 'hero';
  booking: MyBookingDTO | null;
  reasons: Reason[];
  ineligible: Ineligible | null;
  /** Load this image first (the first pick). */
  eager?: boolean;
  onHide?: () => void;
}

export const fill = (s: string, vars: Record<string, string | number>): string =>
  s.replace(/\{(\w+)\}/g, (_, k: string) => String(vars[k] ?? ''));

const AGE_SHORT: Record<string, string> = { '18_20': '18–20', '21_24': '21–24', '25_29': '25–29', '30_34': '30–34', '35_plus': '35+' };

/** "25+" for drinks tables (contiguous brackets up to 35+), else the list. */
export function agesLabel(brackets: readonly string[]): string {
  const order = ['18_20', '21_24', '25_29', '30_34', '35_plus'];
  const idx = brackets.map((b) => order.indexOf(b)).filter((i) => i >= 0).sort((a, b) => a - b);
  const contiguousToTop = idx.length > 0 && idx.at(-1) === order.length - 1 && idx.every((v, i) => i === 0 || v === idx[i - 1]! + 1);
  if (contiguousToTop) return `${AGE_SHORT[order[idx[0]!]!]!.split('–')[0]!.replace('+', '')}+`;
  return brackets.map((b) => AGE_SHORT[b] ?? b).join(', ');
}

export function priceLabel(e: EventDTO): string {
  return e.pricePaise > 0 ? rupees(e.pricePaise) : rupees(0);
}

export function ctaLabel(e: EventDTO, o: Pick<CardOptions, 'now' | 'booking' | 'ineligible'>): string {
  if (o.booking?.status === 'confirmed') return COPY.cardYoureIn;
  if (o.booking?.status === 'held') return COPY.cardHeld;
  if (!isOpen(e, o.now)) return COPY.cardClosed;
  if (e.seatsLeft <= 0) return COPY.cardSoldOut;
  if (o.ineligible) return COPY.cardDetails;
  return COPY.cardCta;
}

export function proofLine(e: EventDTO): HTMLElement {
  if (e.archetypeMix?.length) {
    const p = h('p', { class: 'card-proof' }, h('span', { class: 'card-proof-k', text: COPY.cardAlreadyIn }));
    for (const m of e.archetypeMix.slice(0, 4)) {
      p.append(' ', h('span', { class: 'card-proof-m', attrs: { title: m.key.replace(/^the_/, '').replace(/_/g, ' ') } }, `${m.emoji || archetypeEmoji(m.key)} ${m.count}`));
    }
    return p;
  }
  return h('p', { class: 'card-proof', text: COPY.cardFirstSix });
}

export function eventCard(e: EventDTO, o: CardOptions): HTMLElement {
  const fmt = formatInfo(e.format);
  const cover = coverFor(e);
  const badge = badgeFor(e, o.now);
  const closed = !isOpen(e, o.now);
  const where = e.kind === 'partner' && e.venue
    ? `${e.venue.name} · ${e.area}`
    : `${e.area} · ${COPY.cardMatchedWhere}`;

  const media = h(
    'div',
    { class: 'card-media' },
    h('img', {
      attrs: {
        src: cover.src,
        srcset: cover.srcset,
        // rendered widths: the list is 2 columns from 680px, 3 from 1100px. Picks: a swipeable row
        // on phones; from 680px the top pick goes wide; from 1100px it's the big one on the left and
        // the other two sit beside it with the photo on their left.
        sizes: o.variant === 'list'
          ? '(min-width: 1100px) 410px, (min-width: 680px) 46vw, 92vw'
          : o.variant === 'hero'
            ? '(min-width: 1100px) 730px, (min-width: 680px) 50vw, 86vw'
            : '(min-width: 1100px) 240px, (min-width: 680px) 46vw, 86vw',
        alt: '',
        width: 480,
        height: 300,
        loading: o.eager ? 'eager' : 'lazy',
        fetchpriority: o.eager ? 'high' : null,
        decoding: 'async',
      },
    }),
    h('span', { class: 'card-format', text: `${fmt.emoji} ${fmt.label}` }),
    o.variant !== 'list' && h('span', { class: 'card-pick', text: o.variant === 'hero' ? COPY.picksKick : '✨ for you' }),
    badge && h('span', { class: `card-badge is-${badge.kind}`, text: badgeText(badge, o.now) }),
  );

  const reason = o.ineligible
    ? h('p', { class: 'card-reason is-blocked', text: INELIGIBLE[o.ineligible] })
    : o.reasons.length
      ? h('ul', { class: 'card-reasons' }, ...o.reasons.slice(0, o.variant === 'list' ? 1 : 2).map((r) => h('li', { text: reasonText(r) })))
      : null;

  const extras: string[] = [];
  if (e.kind === 'partner') extras.push(fill(COPY.cardPods, { n: e.podSize }));
  if (e.womenOnly) extras.push('💛 women-only');
  if (e.ageBrackets?.length) extras.push(fill(COPY.cardAge, { age: agesLabel(e.ageBrackets) }));

  const cta = ctaLabel(e, o);
  const card = h(
    'article',
    {
      class: `card is-${o.variant}${closed ? ' is-closed' : ''}${o.booking ? ` is-${o.booking.status}` : ''}`,
      data: { slug: e.slug, format: e.format },
    },
    media,
    h(
      'div',
      { class: 'card-body' },
      h('p', { class: 'card-when' }, h('time', { attrs: { datetime: e.startsAt }, text: whenLabel(e.startsAt, o.now) })),
      h(o.variant === 'hero' ? 'h2' : 'h3', { class: 'card-title' }, h('a', { class: 'card-link', attrs: { href: `?e=${encodeURIComponent(e.slug)}` }, text: e.title })),
      e.kind === 'partner' && e.host
        ? h('p', { class: 'card-where' }, `📍 ${where}`, h('span', { class: 'card-host', text: ` · ${fill(COPY.cardHostedBy, { host: e.host.name })}` }))
        : h('p', { class: 'card-where', text: `📍 ${where}` }),
      o.variant === 'hero' && e.hook ? h('p', { class: 'card-hook', text: e.hook }) : null,
      reason,
      extras.length ? h('p', { class: 'card-extras', text: extras.join(' · ') }) : null,
      proofLine(e),
      h(
        'div',
        { class: 'card-foot' },
        h('p', { class: 'card-price' }, h('b', { text: priceLabel(e) }), e.pricePaise > 0 ? ` ${COPY.allIn}` : ''),
        h('span', { class: `card-cta${o.booking?.status === 'confirmed' ? ' is-in' : ''}`, attrs: { 'aria-hidden': 'true' } }, cta, ' →'),
      ),
    ),
  );

  if (o.onHide) {
    const hide = o.onHide;
    card.append(
      h('button', {
        class: 'card-hide',
        attrs: { type: 'button', 'aria-label': `${COPY.notMyVibe}: ${e.title}` },
        text: `✕ ${COPY.notMyVibe}`,
        on: { click: (ev) => { ev.preventDefault(); ev.stopPropagation(); hide(); } },
      }),
    );
  }
  return card;
}
