/** The list's filters: a few promoted chips (when, what) plus a sheet for the rest. Pure. */
import type { EventDTO } from '@shared/contract.ts';
import { isOpen } from './badges.ts';
import { dayKey, daysFrom, isWeekend } from './format.ts';

export type DayFilter = 'all' | 'today' | 'tomorrow' | 'weekend';
export const DAY_FILTERS: readonly DayFilter[] = ['all', 'today', 'tomorrow', 'weekend'];

export interface Filters {
  day: DayFilter;
  /** Format keys (any, including ones hq added). */
  formats: string[];
  womenOnly: boolean;
  hideSoldOut: boolean;
  language: string | null;
}

export const NO_FILTERS: Readonly<Filters> = Object.freeze({ day: 'all', formats: [], womenOnly: false, hideSoldOut: false, language: null });

/** The list shows this many days at first; "show next week" reveals the rest. */
export const FIRST_DAYS = 7;

export const isFiltered = (f: Filters): boolean =>
  f.day !== 'all' || f.formats.length > 0 || f.womenOnly || f.hideSoldOut || f.language !== null;

/** How many of the filters-sheet options are on (the button's badge). */
export const moreCount = (f: Filters): number => Number(f.womenOnly) + Number(f.hideSoldOut) + Number(f.language !== null);

export function matchesDay(startsAt: string, day: DayFilter, now: number): boolean {
  switch (day) {
    case 'all':
      return true;
    case 'today':
      return daysFrom(startsAt, now) === 0;
    case 'tomorrow':
      return daysFrom(startsAt, now) === 1;
    case 'weekend':
      return isWeekend(startsAt, now);
  }
}

export const bookable = (e: EventDTO, now: number): boolean => isOpen(e, now) && e.seatsLeft > 0;

export function applyFilters(events: readonly EventDTO[], f: Filters, now: number): EventDTO[] {
  return events.filter(
    (e) =>
      matchesDay(e.startsAt, f.day, now) &&
      (f.formats.length === 0 || f.formats.includes(e.format)) &&
      (!f.womenOnly || e.womenOnly) &&
      (!f.hideSoldOut || bookable(e, now)) &&
      (f.language === null || e.languages.includes(f.language)),
  );
}

export interface DayGroup {
  key: string;
  events: EventDTO[];
}

/** Soonest first, grouped by India day. */
export function groupByDay(events: readonly EventDTO[]): DayGroup[] {
  const sorted = [...events].sort((a, b) => Date.parse(a.startsAt) - Date.parse(b.startsAt));
  const out: DayGroup[] = [];
  for (const e of sorted) {
    const key = dayKey(e.startsAt);
    const last = out.at(-1);
    if (last?.key === key) last.events.push(e);
    else out.push({ key, events: [e] });
  }
  return out;
}

/**
 * For an empty day filter ("nothing on tomorrow yet"): the soonest other event that matches
 * everything else, so the empty state can offer "try sat?".
 */
export function nearestOtherDay(events: readonly EventDTO[], f: Filters, now: number): EventDTO | null {
  if (f.day === 'all') return null;
  const rest = applyFilters(events, { ...f, day: 'all' }, now).filter((e) => !matchesDay(e.startsAt, f.day, now));
  return rest.sort((a, b) => Date.parse(a.startsAt) - Date.parse(b.startsAt))[0] ?? null;
}

/** Languages the tables in view are run in (for the filters sheet), most common first. */
export function languagesIn(events: readonly EventDTO[]): string[] {
  const n = new Map<string, number>();
  for (const e of events) for (const l of e.languages) n.set(l, (n.get(l) ?? 0) + 1);
  return [...n.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([l]) => l);
}
