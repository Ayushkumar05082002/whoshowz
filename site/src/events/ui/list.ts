/**
 * Every table, grouped by day: a sticky chip row (when · what · filters), removable chips for the
 * filters-sheet options, an announced result count, day sections with sticky headers, and empty
 * states that always offer a way forward.
 */
import type { EventDTO, MyBookingDTO } from '@shared/contract.ts';
import frogHead from '../../../assets/img/froggy/froggy-head-128.webp';
import { h, must, rich } from '../../shared/dom.ts';
import { COPY, formatInfo } from '../copy.ts';
import {
  DAY_FILTERS, FIRST_DAYS, applyFilters, groupByDay, isFiltered, languagesIn, moreCount, nearestOtherDay,
  type DayFilter, type Filters,
} from '../filters.ts';
import { dayHeading, dayKey, daysFrom, dayLabel, isWeekend } from '../format.ts';
import type { Ineligible, Reason } from '../rank.ts';
import { eventCard, fill } from './card.ts';

const DAY_LABEL: Record<DayFilter, string> = {
  all: COPY.filterAll,
  today: COPY.filterToday,
  tomorrow: COPY.filterTomorrow,
  weekend: COPY.filterWeekend,
};

export interface CardInfo {
  reasons: Reason[];
  ineligible: Ineligible | null;
  booking: MyBookingDTO | null;
}

export interface ListModel {
  now: number;
  /** The city's upcoming events; null while loading; 'network' (no answer came back) or 'error' (the API failed). */
  events: EventDTO[] | null | 'network' | 'error';
  filters: Filters;
  showLater: boolean;
  cardInfo: (e: EventDTO) => CardInfo;
}

export interface ListHandlers {
  onFilters: (f: Filters) => void;
  onShowLater: () => void;
  onRetry: () => void;
  onOpenFilters: () => void;
}

const tables = (n: number): string => (n === 1 ? COPY.resultsOne : fill(COPY.results, { n }));

/* ------------------------------------------------------------------ chip row */

const chip = (label: string, data: Record<string, string>, click: () => void) =>
  h('button', { class: 'chip', attrs: { type: 'button', 'aria-pressed': 'false' }, data, text: label, on: { click } });

function formatChips(root: HTMLElement, formats: readonly string[], on: ListHandlers): HTMLElement[] {
  return formats.map((fmt) => {
    const info = formatInfo(fmt);
    return chip(`${info.emoji} ${info.plural}`, { format: fmt }, () => {
      const c = current(root);
      const next = c.formats.includes(fmt) ? c.formats.filter((x) => x !== fmt) : [...c.formats, fmt];
      on.onFilters({ ...c, formats: next });
    });
  });
}

/**
 * Builds the filter dock once; later calls only sync pressed states (so focus never jumps). The
 * dock holds "when" (a segmented control), "what" (category chips, which scroll sideways when
 * there's no room) and "filters" — one row on wide screens, two below (see events.css). The
 * "what" chips are rebuilt only when the set of formats changes (hq added or retired one).
 */
export function renderChips(f: Filters, on: ListHandlers, formats: readonly string[]): void {
  const root = must('#chips');
  if (!root.childElementCount) {
    const when = h(
      'div',
      { class: 'chip-group chip-when', attrs: { role: 'group', 'aria-label': 'when' } },
      ...DAY_FILTERS.map((d) => chip(DAY_LABEL[d], { day: d }, () => on.onFilters({ ...current(root), day: d }))),
    );
    const what = h(
      'div',
      { class: 'chip-group chip-what', attrs: { role: 'group', 'aria-label': 'what' } },
      ...formatChips(root, formats, on),
    );
    const more = h(
      'button',
      { class: 'chip chip-more', attrs: { type: 'button', 'aria-haspopup': 'dialog' }, on: { click: on.onOpenFilters } },
      h('span', { text: `⚙ ${COPY.filtersMore}` }),
      h('span', { class: 'chip-n', attrs: { hidden: true } }),
    );
    what.dataset.group = 'what';
    root.append(h('div', { class: 'wrap chip-dock' }, when, h('span', { class: 'chip-sep', attrs: { 'aria-hidden': 'true' } }), what, more));
    root.dataset.formats = formats.join(',');
  } else if (root.dataset.formats !== formats.join(',')) {
    const what = root.querySelector<HTMLElement>('[data-group="what"]')!;
    const focused = (document.activeElement as HTMLElement | null)?.dataset.format;
    what.replaceChildren(...formatChips(root, formats, on));
    root.dataset.formats = formats.join(',');
    if (focused) what.querySelector<HTMLElement>(`[data-format="${CSS.escape(focused)}"]`)?.focus({ preventScroll: true });
  }
  root.dataset.filters = JSON.stringify(f);
  for (const b of root.querySelectorAll<HTMLButtonElement>('[data-day]')) b.setAttribute('aria-pressed', String(b.dataset.day === f.day));
  for (const b of root.querySelectorAll<HTMLButtonElement>('[data-format]')) {
    b.setAttribute('aria-pressed', String(f.formats.includes(b.dataset.format ?? '')));
  }
  const n = moreCount(f);
  const badge = root.querySelector<HTMLElement>('.chip-n')!;
  badge.hidden = n === 0;
  badge.textContent = String(n);
  root.querySelector('.chip-more')!.setAttribute('aria-label', n ? `${COPY.filtersMore} (${n} on)` : COPY.filtersMore);
}

const current = (root: HTMLElement): Filters => JSON.parse(root.dataset.filters ?? 'null') as Filters;

/** Removable chips for what's on in the filters sheet, plus "clear all". */
export function renderApplied(f: Filters, on: ListHandlers): void {
  const root = must('#applied');
  const key = JSON.stringify(f);
  if (root.dataset.key === key) return;
  root.dataset.key = key;
  const chips: HTMLElement[] = [];
  const x = (label: string, next: Filters) =>
    h('button', {
      class: 'chip chip-on',
      attrs: { type: 'button', 'aria-label': `remove filter: ${label}` },
      text: `${label} ✕`,
      on: {
        click: () => {
          on.onFilters(next);
          document.querySelector<HTMLElement>('#chips .chip-more')?.focus();
        },
      },
    });
  if (f.womenOnly) chips.push(x(`💛 ${COPY.filtersWomenOnly}`, { ...f, womenOnly: false }));
  if (f.hideSoldOut) chips.push(x(COPY.filtersHideSoldOut, { ...f, hideSoldOut: false }));
  if (f.language) chips.push(x(`🗣 ${f.language}`, { ...f, language: null }));
  if (isFiltered(f)) {
    chips.push(
      h('button', {
        class: 'ev-link',
        attrs: { type: 'button' },
        text: COPY.filtersClear,
        on: {
          click: () => {
            on.onFilters({ day: 'all', formats: [], womenOnly: false, hideSoldOut: false, language: null });
            document.querySelector<HTMLElement>('#chips [data-day="all"]')?.focus();
          },
        },
      }),
    );
  }
  root.replaceChildren(...chips);
  root.hidden = chips.length === 0;
}

/* -------------------------------------------------------------- filters sheet */

/** The filters sheet: changes apply together on "show N tables"; closing discards them. */
export function openFiltersSheet(dialog: HTMLDialogElement, events: readonly EventDTO[], f: Filters, now: number, apply: (f: Filters) => void): void {
  let draft: Filters = { ...f, formats: [...f.formats] };
  const count = h('button', { class: 'pill pill-ink filters-apply', attrs: { type: 'button' } });
  const sync = () => {
    const n = applyFilters(events, draft, now).length;
    count.textContent = n === 0 ? COPY.filtersApplyNone : n === 1 ? COPY.filtersApplyOne : fill(COPY.filtersApply, { n });
  };
  const toggle = (label: string, get: () => boolean, set: (v: boolean) => void) => {
    const input = h('input', { attrs: { type: 'checkbox' }, on: { change: () => { set(input.checked); sync(); } } });
    input.checked = get();
    return h('label', { class: 'filters-row' }, h('span', { text: label }), input);
  };
  const langs = languagesIn(events);
  const radios = h(
    'fieldset',
    { class: 'filters-langs' },
    h('legend', { text: COPY.filtersLanguage }),
    ...[null, ...langs].map((l) => {
      const input = h('input', { attrs: { type: 'radio', name: 'flang', value: l ?? '' }, on: { change: () => { draft.language = l; sync(); } } });
      input.checked = draft.language === l;
      return h('label', { class: 'filters-radio' }, input, h('span', { text: l ?? COPY.filtersAnyLanguage }));
    }),
  );
  count.addEventListener('click', () => {
    apply(draft);
    dialog.close();
  });
  const clear = h('button', {
    class: 'ev-link',
    attrs: { type: 'button' },
    text: COPY.filtersClear,
    on: {
      click: () => {
        draft = { day: 'all', formats: [], womenOnly: false, hideSoldOut: false, language: null };
        for (const i of dialog.querySelectorAll<HTMLInputElement>('input')) i.checked = i.type === 'radio' ? i.value === '' : false;
        sync();
      },
    },
  });
  dialog.replaceChildren(
    h(
      'div',
      { class: 'filters-head' },
      h('h2', { class: 'filters-title', attrs: { id: 'filters-title' }, text: COPY.filtersTitle }),
      h('button', { class: 'sheet-x', attrs: { type: 'button', 'aria-label': COPY.sheetClose }, text: '✕', on: { click: () => dialog.close() } }),
    ),
    h(
      'div',
      { class: 'filters-body' },
      toggle(`💛 ${COPY.filtersWomenOnly}`, () => draft.womenOnly, (v) => (draft.womenOnly = v)),
      toggle(COPY.filtersHideSoldOut, () => draft.hideSoldOut, (v) => (draft.hideSoldOut = v)),
      langs.length > 1 ? radios : null,
    ),
    h('div', { class: 'filters-foot' }, clear, count),
  );
  sync();
  dialog.showModal();
}

/* -------------------------------------------------------------------- list */

let dealt = false;
let lastList = '';

function frogNote(text: string, ...actions: HTMLElement[]): HTMLElement {
  return h(
    'div',
    { class: 'ev-empty' },
    h('img', { attrs: { src: frogHead, width: 72, height: 72, alt: '', decoding: 'async', loading: 'lazy' } }),
    h('p', { class: 'ev-empty-text' }, rich(text)),
    actions.length ? h('div', { class: 'ev-empty-actions' }, ...actions) : null,
  );
}

/** Where a "try sat?" goes: the closest chip that shows that day, else everything. */
function dayFilterFor(startsAt: string, now: number): DayFilter {
  const d = daysFrom(startsAt, now);
  if (d === 0) return 'today';
  if (d === 1) return 'tomorrow';
  if (isWeekend(startsAt, now)) return 'weekend';
  return 'all';
}

/** The page's static loading skeleton (index.html), kept so "try again" can show it again. */
let skeleton: Node[] | null = null;

export function renderList(m: ListModel, on: ListHandlers): void {
  const root = must('#list');
  const count = must('#count');
  const events = m.events;
  skeleton ??= [...root.querySelectorAll(':scope > .day')].map((n) => n.cloneNode(true));

  const sig = Array.isArray(events)
    ? JSON.stringify([
        m.filters, m.showLater, Math.floor(m.now / 60_000),
        events.map((e) => {
          const i = m.cardInfo(e);
          return [e.id, e.seatsLeft, e.booked, e.booked24h, e.status, i.booking?.status ?? '', i.ineligible ?? '', i.reasons[0] ?? ''];
        }),
      ])
    : String(events);
  if (sig === lastList) return;
  lastList = sig;

  if (events === null) {
    root.setAttribute('aria-busy', 'true');
    // first load: the static skeleton is still there; after an error ("try again"), bring it back
    if (!root.querySelector('.card-skel')) {
      count.textContent = '';
      root.replaceChildren(...skeleton.map((n) => n.cloneNode(true)));
    }
    return;
  }
  root.removeAttribute('aria-busy');
  if (events === 'error' || events === 'network') {
    count.textContent = '';
    root.replaceChildren(frogNote(events === 'network' ? COPY.loadNetwork : COPY.loadFailed, h('button', { class: 'pill pill-ink', attrs: { type: 'button' }, text: COPY.retry, on: { click: on.onRetry } })));
    return;
  }

  const shown = applyFilters(events, m.filters, m.now);
  count.textContent = events.length ? tables(shown.length) : '';

  if (!shown.length) {
    if (!events.length) {
      root.replaceChildren(frogNote(COPY.emptyAll));
      return;
    }
    const next = nearestOtherDay(events, m.filters, m.now);
    if (next) {
      const target = dayFilterFor(next.startsAt, m.now);
      const label = dayLabel(next.startsAt, m.now);
      root.replaceChildren(
        frogNote(
          fill(COPY.emptyDay, { day: DAY_LABEL[m.filters.day], next: label }),
          h('button', {
            class: 'pill pill-ink',
            attrs: { type: 'button' },
            text: `${label} →`,
            on: {
              click: () => {
                on.onFilters({ ...m.filters, day: target === m.filters.day ? 'all' : target });
                requestAnimationFrame(() => document.getElementById(`day-${dayKey(next.startsAt)}`)?.scrollIntoView({ block: 'start' }));
              },
            },
          }),
        ),
      );
      return;
    }
    root.replaceChildren(
      frogNote(
        COPY.emptyFilters,
        h('button', {
          class: 'pill pill-ink',
          attrs: { type: 'button' },
          text: COPY.clearFilters,
          on: { click: () => on.onFilters({ day: 'all', formats: [], womenOnly: false, hideSoldOut: false, language: null }) },
        }),
      ),
    );
    return;
  }

  const groups = groupByDay(shown);
  const soon = groups.filter((g) => daysFrom(g.events[0]!.startsAt, m.now) < FIRST_DAYS);
  const visible = m.showLater || soon.length === 0 ? groups : soon;
  const hiddenLater = groups.length - visible.length;

  let i = 0;
  const sections = visible.map((g) => {
    const head = dayHeading(g.key, m.now);
    return h(
      'section',
      { class: `day n${Math.min(g.events.length, 3)}`, attrs: { 'aria-labelledby': `day-${g.key}` } },
      h('h2', { class: 'day-h', attrs: { id: `day-${g.key}` } }, h('span', { class: 'day-t', text: head.title }), ' ', h('span', { class: 'day-s', text: head.sub })),
      h(
        'div',
        { class: 'day-grid' },
        ...g.events.map((e) => {
          const info = m.cardInfo(e);
          const card = eventCard(e, { now: m.now, variant: 'list', booking: info.booking, reasons: info.reasons, ineligible: info.ineligible });
          card.style.setProperty('--i', String(Math.min(i++, 6)));
          return card;
        }),
      ),
    );
  });
  const later = hiddenLater
    ? h('button', { class: 'pill pill-ink ev-later', attrs: { type: 'button' }, text: COPY.showNextWeek, on: { click: on.onShowLater } })
    : null;
  root.classList.toggle('deal', !dealt);
  dealt = true;
  root.replaceChildren(...sections, later ?? '');
}
