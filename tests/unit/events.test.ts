import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import content from '@content/questionnaire.vibe.v2.json';
import type { EventDTO, MyBookingDTO, ProfileDTO, ResultDTO } from '@shared/contract.ts';
import {
  AGE_BRACKETS, BUILTIN_FORMATS, EVENT_KINDS, EVENT_SLUG_RE, EVENT_TAGS, LANGUAGES,
} from '@shared/rules.ts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { badgeFor, isOpen, lowSeats } from '../../site/src/events/badges.ts';
import { COPY, INELIGIBLE, archetypePlural, badgeText, cityLabel, reasonText } from '../../site/src/events/copy.ts';
import {
  applyFilters, groupByDay, isFiltered, languagesIn, moreCount, nearestOtherDay, NO_FILTERS, type Filters,
} from '../../site/src/events/filters.ts';
import {
  countdown, dateLabel, dayHeading, dayKey, dayLabel, daysFrom, isWeekend, rupees, timeLabel, whenLabel,
} from '../../site/src/events/format.ts';
import { googleCalendarUrl, icsEscape, icsFold, icsTime, toIcs } from '../../site/src/events/ics.ts';
import { MockEventsBackend } from '../../site/src/events/mock.ts';
import { fitOf, ineligible, tasteOf, topPicks, type Person } from '../../site/src/events/rank.ts';
import { SAMPLE, sampleEvents, sampleId, sampleStart } from '../../site/src/events/sample.ts';
import { AUTH_STORAGE_KEY as EVENTS_AUTH_KEY } from '../../site/src/events/supabase.ts';
import { agesLabel } from '../../site/src/events/ui/card.ts';
import { seatsToShow } from '../../site/src/events/ui/seats.ts';
import { ctaState } from '../../site/src/events/ui/sheet.ts';
import { AUTH_STORAGE_KEY } from '../../site/src/shared/auth.ts';
import { plain } from '../../site/src/shared/dom.ts';
import { HANDOFF_KEY, HANDOFF_TTL_MS } from '../../site/src/shared/handoff.ts';

const H = 3_600_000;
/** Monday 7 Dec 2026, 12:00 in India. */
const NOW = Date.parse('2026-12-07T06:30:00Z');
const iso = (t: number) => new Date(t).toISOString();

let seq = 0;
function ev(over: Partial<EventDTO> = {}): EventDTO {
  const startsAt = over.startsAt ?? iso(NOW + 48 * H);
  const start = Date.parse(startsAt);
  seq += 1;
  return {
    id: `00000000-0000-4000-8000-${String(seq).padStart(12, '0')}`,
    slug: `event-${seq}`,
    citySlug: 'new-delhi-ncr',
    kind: 'matched',
    format: 'dinner',
    title: `event ${seq}`,
    hook: null,
    description: null,
    area: 'hauz khas',
    venue: null,
    host: null,
    startsAt,
    endsAt: null,
    bookingClosesAt: iso(start - 24 * H),
    venueRevealAt: iso(start - 12 * H),
    pricePaise: 29900,
    priceNote: null,
    spendNote: null,
    capacity: 12,
    minSeats: 4,
    podSize: 6,
    womenOnly: false,
    languages: ['english', 'hindi'],
    ageBrackets: null,
    energy: 0,
    depth: 0,
    tags: [],
    forArchetypes: [],
    coverUrl: null,
    status: 'published',
    publishedAt: iso(NOW - 120 * H),
    seatsLeft: 6,
    booked: 6,
    booked24h: 0,
    archetypeMix: null,
    ...over,
  };
}

const person = (o: Partial<Person> = {}): Person => ({ gender: 'woman', ageBracket: '21_24', languages: ['english'], tablePref: 'mixed', ...o });

function result(o: { energy?: number; depth?: number; archetype?: string | null; tags?: Record<string, string[]> } = {}): ResultDTO {
  const key = o.archetype === undefined ? 'the_spark' : o.archetype;
  return {
    traits: { energy: o.energy ?? 0, depth: o.depth ?? 0, spontaneity: 0, novelty: 0, directness: 0, pace: 0 },
    tags: o.tags ?? {},
    archetype: key ? { key, name: key.replace(/_/g, ' '), emoji: '✨', blurb: '' } : null,
  };
}

/* ======================================================================= format */

describe('events: dates and money are always India time', () => {
  it('days roll over at India midnight, not UTC', () => {
    expect(dayKey('2026-12-11T18:29:00Z')).toBe('2026-12-11'); // 23:59 IST
    expect(dayKey('2026-12-11T19:00:00Z')).toBe('2026-12-12'); // 00:30 IST
    expect(daysFrom('2026-12-07T18:29:00Z', NOW)).toBe(0);
    expect(daysFrom('2026-12-07T18:31:00Z', NOW)).toBe(1);
    expect(daysFrom('2026-12-06T10:00:00Z', NOW)).toBe(-1);
  });

  it('times read like people say them', () => {
    expect(timeLabel('2026-12-12T14:30:00Z')).toBe('8 pm');
    expect(timeLabel('2026-12-12T15:00:00Z')).toBe('8:30 pm');
    expect(timeLabel('2026-12-11T18:30:00Z')).toBe('12 am');
    expect(timeLabel('2026-12-12T06:30:00Z')).toBe('12 pm');
    expect(timeLabel('2026-12-12T01:00:00Z')).toBe('6:30 am');
    expect(dateLabel('2026-12-11T14:30:00Z')).toBe('fri 11 dec');
  });

  it('tonight / today / tomorrow / a date', () => {
    expect(dayLabel('2026-12-07T14:30:00Z', NOW)).toBe('tonight');
    expect(dayLabel('2026-12-07T08:30:00Z', NOW)).toBe('today');
    expect(dayLabel('2026-12-08T04:30:00Z', NOW)).toBe('tomorrow');
    expect(dayLabel('2026-12-11T14:30:00Z', NOW)).toBe('fri 11 dec');
    expect(whenLabel('2026-12-07T14:30:00Z', NOW)).toBe('tonight · 8 pm');
    expect(dayHeading('2026-12-07', NOW)).toEqual({ title: 'today', sub: '7 dec' });
    expect(dayHeading('2026-12-08', NOW)).toEqual({ title: 'tomorrow', sub: '8 dec' });
    expect(dayHeading('2026-12-11', NOW)).toEqual({ title: 'friday', sub: '11 dec' });
  });

  it('"this weekend" is friday evening to sunday, this week only', () => {
    expect(isWeekend('2026-12-11T14:30:00Z', NOW)).toBe(true); // fri 8 pm
    expect(isWeekend('2026-12-11T10:30:00Z', NOW)).toBe(false); // fri 4 pm
    expect(isWeekend('2026-12-12T05:30:00Z', NOW)).toBe(true); // sat
    expect(isWeekend('2026-12-13T14:30:00Z', NOW)).toBe(true); // sun
    expect(isWeekend('2026-12-10T14:30:00Z', NOW)).toBe(false); // thu
    expect(isWeekend('2026-12-19T05:30:00Z', NOW)).toBe(false); // next sat
  });

  it('rupees in the Indian style; zero is "free"', () => {
    expect(rupees(0)).toBe('free');
    expect(rupees(29900)).toBe('₹299');
    expect(rupees(149900)).toBe('₹1,499');
    expect(rupees(15000000)).toBe('₹1,50,000');
    expect(rupees(29950)).toBe('₹299.50');
  });

  it('countdowns', () => {
    expect(countdown((2 * 86_400 + 4 * 3600 + 59) * 1000)).toBe('2d 4h');
    expect(countdown((4 * 3600 + 7 * 60 + 30) * 1000)).toBe('4h 07m');
    expect(countdown((11 * 60 + 42) * 1000)).toBe('11:42');
    expect(countdown(999)).toBe('0:00');
    expect(countdown(-5000)).toBe('0:00');
  });
});

/* ======================================================================= badges */

describe('events: one honest badge per card', () => {
  it('low-seat threshold', () => {
    expect(lowSeats(6)).toBe(2);
    expect(lowSeats(12)).toBe(3);
    expect(lowSeats(24)).toBe(5);
  });

  it('sold out beats everything', () => {
    expect(badgeFor(ev({ seatsLeft: 0, startsAt: iso(NOW + 30 * H) }), NOW)).toEqual({ kind: 'sold_out' });
  });

  it('booking closes within 24 h', () => {
    const e = ev({ startsAt: iso(NOW + 30 * H), seatsLeft: 1 });
    expect(badgeFor(e, NOW)).toEqual({ kind: 'closing', at: e.bookingClosesAt });
  });

  it('seats left only when low and the night is near', () => {
    expect(badgeFor(ev({ startsAt: iso(NOW + 60 * H), seatsLeft: 3 }), NOW)).toEqual({ kind: 'seats_left', n: 3 });
    expect(badgeFor(ev({ startsAt: iso(NOW + 60 * H), seatsLeft: 4 }), NOW)).toBeNull();
    expect(badgeFor(ev({ startsAt: iso(NOW + 100 * H), seatsLeft: 2 }), NOW)).toBeNull();
  });

  it('filling fast and new', () => {
    expect(badgeFor(ev({ startsAt: iso(NOW + 100 * H), booked24h: 3 }), NOW)).toEqual({ kind: 'filling' });
    expect(badgeFor(ev({ startsAt: iso(NOW + 100 * H), booked24h: 2 }), NOW)).toBeNull();
    expect(badgeFor(ev({ startsAt: iso(NOW + 100 * H), publishedAt: iso(NOW - 10 * H) }), NOW)).toEqual({ kind: 'new' });
  });

  it('nothing on closed or cancelled tables', () => {
    const closed = ev({ startsAt: iso(NOW + 10 * H), seatsLeft: 0 });
    expect(isOpen(closed, NOW)).toBe(false);
    expect(badgeFor(closed, NOW)).toBeNull();
    expect(badgeFor(ev({ status: 'cancelled', seatsLeft: 0 }), NOW)).toBeNull();
  });

  it('badge text', () => {
    expect(badgeText({ kind: 'seats_left', n: 1 }, NOW)).toBe('last seat');
    expect(badgeText({ kind: 'seats_left', n: 3 }, NOW)).toBe('3 seats left');
    expect(badgeText({ kind: 'closing', at: '2026-12-07T15:30:00Z' }, NOW)).toBe('booking closes 9 pm');
    expect(badgeText({ kind: 'closing', at: '2026-12-08T03:30:00Z' }, NOW)).toBe('booking closes tomorrow 9 am');
  });
});

/* ======================================================================= rank */

describe('events: eligibility mirrors api.hold_seat', () => {
  const t = { womenOnly: false, ageBrackets: null, languages: ['english', 'hindi'] };
  it('women-only tables', () => {
    expect(ineligible({ ...t, womenOnly: true }, person({ gender: 'man' }))).toBe('women_only');
    expect(ineligible({ ...t, womenOnly: true }, person({ gender: null }))).toBe('women_only');
    expect(ineligible({ ...t, womenOnly: true }, person({ gender: 'woman' }))).toBeNull();
    expect(ineligible({ ...t, womenOnly: true }, person({ gender: 'non_binary' }))).toBeNull();
  });
  it('age brackets', () => {
    const drinks = { ...t, ageBrackets: ['25_29', '30_34', '35_plus'] };
    expect(ineligible(drinks, person({ ageBracket: '21_24' }))).toBe('age');
    expect(ineligible(drinks, person({ ageBracket: null }))).toBe('age');
    expect(ineligible(drinks, person({ ageBracket: '30_34' }))).toBeNull();
  });
  it("language never blocks a seat (it only ranks picks)", () => {
    const punjabi = { ...t, languages: ['punjabi'] };
    expect(ineligible(punjabi, person())).toBeNull();
    expect(ineligible(t, person({ languages: ['hindi', 'urdu'] }))).toBeNull();
  });
  it("nobody signed in: everyone's welcome to look", () => {
    expect(ineligible({ ...t, womenOnly: true }, null)).toBeNull();
  });
});

describe("events: froggy's picks", () => {
  const spark = tasteOf(result({ energy: 0.8, depth: -0.2, tags: { interests: ['music', 'dance'], scenes: ['nightlife'], intent: ['fun'], dealbreaker: ['silence'] } }));

  it('taste comes from the quiz (tag dimensions the events use)', () => {
    expect(spark.archetype).toBe('the_spark');
    expect([...spark.tags].sort()).toEqual(['dance', 'fun', 'music', 'nightlife']);
    expect(spark.energy).toBe(0.8);
  });

  it('a table built for you outranks one that is not, with reasons that actually fired', () => {
    const forMe = ev({ forArchetypes: ['the_spark'], tags: ['music', 'nightlife'], energy: 2, depth: 0 });
    const notMe = ev({ forArchetypes: ['the_2am_philosopher'], tags: ['books'], energy: -2, depth: 2 });
    const a = fitOf(forMe, spark, person());
    const b = fitOf(notMe, spark, person());
    expect(a.score).toBeGreaterThan(b.score);
    expect(a.reasons[0]).toEqual({ kind: 'archetype', key: 'the_spark' });
    expect(a.reasons.length).toBeLessThanOrEqual(2);
    expect(b.reasons.find((r) => r.kind === 'archetype')).toBeUndefined();
  });

  it('interests are the preferred tag reason', () => {
    const f = fitOf(ev({ tags: ['nightlife', 'music'] }), spark, person());
    expect(f.reasons).toContainEqual({ kind: 'tag', tag: 'music' });
  });

  it('asked for women-only: +0.1 and says so', () => {
    const p = person({ tablePref: 'women_only' });
    const on = fitOf(ev({ womenOnly: true }), spark, p);
    const off = fitOf(ev({ womenOnly: false }), spark, p);
    expect(on.score - off.score).toBeCloseTo(0.1, 5);
    expect(on.reasons).toContainEqual({ kind: 'women_only' });
  });

  it('picks: bookable, eligible, within 14 days, not hidden, at most 3', () => {
    const good = ev({ forArchetypes: ['the_spark'], startsAt: iso(NOW + 50 * H) });
    const soldOut = ev({ forArchetypes: ['the_spark'], seatsLeft: 0 });
    const closed = ev({ forArchetypes: ['the_spark'], startsAt: iso(NOW + 10 * H) });
    const far = ev({ forArchetypes: ['the_spark'], startsAt: iso(NOW + 20 * 24 * H) });
    const ageGated = ev({ forArchetypes: ['the_spark'], ageBrackets: ['35_plus'] });
    const hidden = ev({ forArchetypes: ['the_spark'] });
    const extra = [ev({ format: 'drinks' }), ev({ format: 'cafe' }), ev({ format: 'activity' })];
    const picks = topPicks([good, soldOut, closed, far, ageGated, hidden, ...extra], spark, person(), NOW, new Set([hidden.id]));
    const ids = picks.map((p) => p.event.id);
    expect(picks).toHaveLength(3);
    expect(ids[0]).toBe(good.id);
    for (const out of [soldOut, closed, far, ageGated, hidden]) expect(ids).not.toContain(out.id);
  });

  it('picks spread across formats and days; ties go to the sooner night', () => {
    const base = { forArchetypes: ['the_spark'], tags: ['music'], energy: 2, depth: 0 };
    const a = ev({ ...base, format: 'dinner', startsAt: iso(NOW + 50 * H) });
    const c = ev({ ...base, format: 'drinks', startsAt: iso(NOW + 51 * H) }); // same day as a
    const b = ev({ ...base, format: 'dinner', startsAt: iso(NOW + 74 * H) }); // next day, same format as a
    const order = topPicks([b, c, a], spark, person(), NOW).map((p) => p.event.id);
    expect(order).toEqual([a.id, c.id, b.id]);
  });

  it('"not my vibe" demotes that format', () => {
    const base = { forArchetypes: ['the_spark'], tags: ['music'], energy: 2, depth: 0 };
    const dinner = ev({ ...base, format: 'dinner', startsAt: iso(NOW + 50 * H) });
    const drinks = ev({ ...base, format: 'drinks', startsAt: iso(NOW + 74 * H) });
    const wavedOff = ev({ ...base, format: 'dinner', startsAt: iso(NOW + 98 * H) });
    expect(topPicks([dinner, drinks, wavedOff], spark, person(), NOW, new Set([wavedOff.id]), 1)[0]!.event.id).toBe(drinks.id);
  });
});

/* ======================================================================= filters */

describe('events: filters', () => {
  const tonight = ev({ startsAt: '2026-12-07T14:30:00Z', format: 'drinks', languages: ['english', 'punjabi'] });
  const tomorrow = ev({ startsAt: '2026-12-08T14:30:00Z', format: 'cafe' });
  const friday = ev({ startsAt: '2026-12-11T14:30:00Z', womenOnly: true });
  const saturday = ev({ startsAt: '2026-12-12T05:30:00Z', seatsLeft: 0 });
  const nextWeek = ev({ startsAt: '2026-12-15T14:30:00Z', format: 'activity' });
  const all = [nextWeek, saturday, friday, tomorrow, tonight];
  const f = (o: Partial<Filters>): Filters => ({ ...NO_FILTERS, formats: [], ...o });

  it('by day', () => {
    expect(applyFilters(all, f({ day: 'today' }), NOW)).toEqual([tonight]);
    expect(applyFilters(all, f({ day: 'tomorrow' }), NOW)).toEqual([tomorrow]);
    expect(applyFilters(all, f({ day: 'weekend' }), NOW).map((e) => e.id).sort()).toEqual([friday.id, saturday.id].sort());
    expect(applyFilters(all, f({}), NOW)).toHaveLength(5);
  });

  it('by format, women-only, availability, language', () => {
    expect(applyFilters(all, f({ formats: ['cafe', 'activity'] }), NOW).map((e) => e.id).sort()).toEqual([tomorrow.id, nextWeek.id].sort());
    expect(applyFilters(all, f({ womenOnly: true }), NOW)).toEqual([friday]);
    expect(applyFilters(all, f({ hideSoldOut: true }), NOW)).not.toContain(saturday);
    expect(applyFilters(all, f({ language: 'punjabi' }), NOW)).toEqual([tonight]);
  });

  it('groups by India day, soonest first', () => {
    const groups = groupByDay(all);
    expect(groups.map((g) => g.key)).toEqual(['2026-12-07', '2026-12-08', '2026-12-11', '2026-12-12', '2026-12-15']);
  });

  it('an empty day offers the nearest other day that matches everything else', () => {
    expect(nearestOtherDay(all, f({ day: 'today', formats: ['cafe'] }), NOW)).toBe(tomorrow);
    expect(nearestOtherDay(all, f({ day: 'all' }), NOW)).toBeNull();
  });

  it('counts and languages', () => {
    expect(isFiltered(f({}))).toBe(false);
    expect(isFiltered(f({ formats: ['dinner'] }))).toBe(true);
    expect(moreCount(f({ womenOnly: true, language: 'hindi' }))).toBe(2);
    expect(languagesIn(all)).toEqual(['english', 'hindi', 'punjabi']);
  });
});

/* ======================================================================= calendar */

describe('events: add to calendar', () => {
  const cal = {
    uid: 'abc@whoshowz.in',
    title: "the overthinkers' dinner, part 2; bring snacks",
    startsAt: '2026-12-12T14:30:00.000Z',
    endsAt: null,
    location: 'hauz khas, new delhi',
    description: 'line one\nline two',
    url: 'https://www.whoshowz.in/events/?e=overthinkers-dinner',
  };

  it('RFC 5545 basics', () => {
    expect(icsTime('2026-12-12T14:30:00.000Z')).toBe('20261212T143000Z');
    expect(icsEscape('a, b; c\\d\ne')).toBe('a\\, b\\; c\\\\d\\ne');
    const ics = toIcs(cal, new Date('2026-12-07T06:30:00Z'));
    expect(ics.startsWith('BEGIN:VCALENDAR\r\n')).toBe(true);
    expect(ics.endsWith('END:VCALENDAR\r\n')).toBe(true);
    expect(ics).toContain('\r\nUID:abc@whoshowz.in\r\n');
    expect(ics).toContain('\r\nDTSTART:20261212T143000Z\r\n');
    expect(ics).toContain('\r\nDTEND:20261212T163000Z\r\n'); // two hours when no end is set
    expect(ics).toContain("SUMMARY:the overthinkers' dinner\\, part 2\\; bring snacks");
  });

  it('folds long lines at 75 octets without splitting a character', () => {
    const line = `DESCRIPTION:${'🐸 froggy says hi '.repeat(12)}`;
    const folded = icsFold(line);
    const enc = new TextEncoder();
    for (const physical of folded.split('\r\n')) expect(enc.encode(physical).length).toBeLessThanOrEqual(75);
    expect(folded.split('\r\n').slice(1).every((l) => l.startsWith(' '))).toBe(true);
    expect(folded.replace(/\r\n /g, '')).toBe(line);
  });

  it('google calendar link', () => {
    const u = new URL(googleCalendarUrl(cal));
    expect(u.searchParams.get('dates')).toBe('20261212T143000Z/20261212T163000Z');
    expect(u.searchParams.get('text')).toBe(cal.title);
  });
});

/* ======================================================================= sample data */

describe('events: the sample events are valid events', () => {
  const archetypes = new Set((content as { archetypes: Array<{ key: string }> }).archetypes.map((a) => a.key));

  it.each(SAMPLE.map((e) => [e.slug, e] as const))('%s', (_slug, e) => {
    expect(e.slug).toMatch(EVENT_SLUG_RE);
    expect(EVENT_KINDS).toContain(e.kind);
    expect(BUILTIN_FORMATS).toContain(e.format);
    for (const t of e.tags ?? []) expect(EVENT_TAGS).toContain(t);
    for (const l of e.languages ?? []) expect(LANGUAGES).toContain(l);
    for (const a of e.ageBrackets ?? []) expect(AGE_BRACKETS).toContain(a);
    for (const k of e.forArchetypes ?? []) expect(archetypes.has(k)).toBe(true);
    expect(Math.abs(e.energy ?? 0)).toBeLessThanOrEqual(2);
    expect(Math.abs(e.depth ?? 0)).toBeLessThanOrEqual(2);
    expect((e.dayOffset !== undefined) !== (e.startsInHours !== undefined)).toBe(true);
    expect(e.capacity ?? 12).toBeGreaterThanOrEqual(4);
    expect(e.mock?.booked ?? 0).toBeLessThanOrEqual(e.capacity ?? 12);
    if (e.kind === 'partner') {
      expect(e.venueName).toBeTruthy();
      expect(e.venueAddress).toBeTruthy();
    }
  });

  it('slugs are unique', () => {
    expect(new Set(SAMPLE.map((e) => e.slug)).size).toBe(SAMPLE.length);
  });

  it('dates: India time, relative to today; derived times match the database trigger', () => {
    const dinner = SAMPLE.find((e) => e.slug === 'overthinkers-dinner')!;
    expect(iso(sampleStart(dinner, NOW))).toBe('2026-12-08T14:30:00.000Z'); // tomorrow, 8 pm IST
    const soon = SAMPLE.find((e) => e.startsInHours !== undefined)!;
    const start = sampleStart(soon, NOW);
    expect(start).toBeGreaterThanOrEqual(NOW + soon.startsInHours! * H);
    expect([0, 30]).toContain(new Date(start + 330 * 60_000).getUTCMinutes());

    for (const s of sampleEvents(NOW)) {
      const begin = Date.parse(s.info.startsAt);
      if (s.info.kind === 'matched') {
        expect(Date.parse(s.info.bookingClosesAt)).toBe(begin - 24 * H);
        expect(Date.parse(s.info.venueRevealAt!)).toBe(begin - 12 * H);
        expect(s.info.venue).toBeNull();
      } else {
        expect(Date.parse(s.info.bookingClosesAt)).toBe(begin - 2 * H);
        expect(s.info.venueRevealAt).toBeNull();
        expect(s.info.venue?.name).toBeTruthy();
      }
    }
  });

  it('ids are stable and uuid-shaped', () => {
    expect(sampleId('overthinkers-dinner')).toBe(sampleId('overthinkers-dinner'));
    expect(sampleId('overthinkers-dinner')).not.toBe(sampleId('pottery-and-chai'));
    expect(sampleId('overthinkers-dinner')).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-8[0-9a-f]{3}-[0-9a-f]{12}$/);
  });
});

/* ======================================================================= the mock backend (dev + E2E) */

describe('events: mock booking flow', () => {
  const FROGGY_KEY = 'whoshowz-froggy-mock';
  const profile: ProfileDTO = {
    displayName: 'Riya', citySlug: 'new-delhi-ncr', cityOther: null, ageBracket: '21_24', gender: 'woman',
    tablePref: 'mixed', languages: ['english'], whatsapp: '+919876543210', rulesVersion: 'v1', rulesAcceptedAt: '2026-12-01T00:00:00Z',
  };
  const seed = (o: { anonymous?: boolean; status?: 'submitted' | 'in_progress'; profile?: Partial<ProfileDTO> } = {}) =>
    localStorage.setItem(FROGGY_KEY, JSON.stringify({
      users: {
        u1: {
          id: 'u1', email: o.anonymous ? null : 'riya@example.com', isAnonymous: Boolean(o.anonymous),
          profile: { ...profile, ...o.profile },
          response: { status: o.status ?? 'submitted', progress: { answered: 14, total: 14 }, result: result({ archetype: 'the_comfort_blanket' }) },
        },
      },
      session: 'u1',
      pending: null,
    }));
  const backend = () => new MockEventsBackend(localStorage, () => 0);
  const bySlug = async (b: MockEventsBackend, slug: string) => (await b.listEvents()).events.find((e) => e.slug === slug)!;

  // Sample events are dated from "now" (tomorrow 20:00 IST closes 24 h before), so the wall clock
  // decides what's still bookable: run at 10:00 IST, whatever the real time is.
  beforeEach(() => {
    localStorage.clear();
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-07T04:30:00Z'));
  });
  afterEach(() => vi.useRealTimers());

  it('lists the sample events with live seat numbers', async () => {
    const b = backend();
    const { events } = await b.listEvents();
    expect(events).toHaveLength(SAMPLE.length);
    expect(events.find((e) => e.slug === 'board-games-and-beer')!.seatsLeft).toBe(0);
    expect(events.find((e) => e.slug === 'overthinkers-dinner')!.archetypeMix?.length).toBeGreaterThan(0);
  });

  it('hold → pay → verify → confirmed (and holds are retry-safe)', async () => {
    seed();
    const b = backend();
    const e = await bySlug(b, 'overthinkers-dinner');
    expect((await b.viewer())?.quiz).toBe('submitted');

    const first = await b.hold(e.id, 'list');
    expect(first.booking.status).toBe('held');
    expect(first.checkout?.orderId).toMatch(/^order_MOCK/);
    expect((await b.hold(e.id, 'list')).booking.id).toBe(first.booking.id);
    expect((await bySlug(b, 'overthinkers-dinner')).seatsLeft).toBe(e.seatsLeft - 1);

    const v = await b.verify(first.booking.id, { orderId: first.checkout!.orderId, paymentId: 'pay_MOCK1234567', signature: '0'.repeat(64) });
    expect(v.status).toBe('confirmed');
    const mine = await b.myBookings();
    expect(mine.map((x) => [x.event.slug, x.status])).toEqual([['overthinkers-dinner', 'confirmed']]);
    await expect(b.hold(e.id, 'list')).rejects.toMatchObject({ code: 'already_booked', status: 409 });
  });

  it('one hold per person: holding another table lets the first go', async () => {
    seed();
    const b = backend();
    const one = await b.hold((await bySlug(b, 'overthinkers-dinner')).id, 'list');
    await b.hold((await bySlug(b, 'slow-sunday-coffee')).id, 'list');
    expect((await b.myBookings()).find((x) => x.id === one.booking.id)?.status).toBe('expired');
  });

  it('says no the way the API does', async () => {
    seed();
    const b = backend();
    await expect(b.hold((await bySlug(b, 'board-games-and-beer')).id, 'list')).rejects.toMatchObject({ code: 'sold_out' });
    await expect(b.hold((await bySlug(b, 'chaos-happy-hour')).id, 'list')).rejects.toMatchObject({ code: 'not_eligible', details: { reason: 'age' } });

    seed({ profile: { gender: 'man' } });
    await expect(b.hold((await bySlug(b, 'womens-supper-club')).id, 'list')).rejects.toMatchObject({ code: 'not_eligible', details: { reason: 'women_only' } });

    seed({ status: 'in_progress' });
    await expect(b.hold((await bySlug(b, 'overthinkers-dinner')).id, 'list')).rejects.toMatchObject({ code: 'quiz_required' });

    seed({ anonymous: true });
    await expect(b.hold((await bySlug(b, 'overthinkers-dinner')).id, 'list')).rejects.toMatchObject({ code: 'account_required' });

    localStorage.removeItem(FROGGY_KEY);
    await expect(b.hold((await bySlug(b, 'overthinkers-dinner')).id, 'list')).rejects.toMatchObject({ status: 401 });
    expect(await b.viewer()).toBeNull();
  });

  it("let it go, can't make it, notify me", async () => {
    seed();
    const b = backend();
    const coffee = await bySlug(b, 'slow-sunday-coffee');
    const held = await b.hold(coffee.id, 'list');
    expect((await b.releaseHold(held.booking.id)).status).toBe('expired');
    expect((await bySlug(b, 'slow-sunday-coffee')).seatsLeft).toBe(coffee.seatsLeft);

    const again = await b.hold(coffee.id, 'list');
    await b.verify(again.booking.id, { orderId: again.checkout!.orderId, paymentId: 'pay_MOCK1234567', signature: '0'.repeat(64) });
    expect((await b.releaseSeat(again.booking.id)).status).toBe('released');
    await expect(b.releaseSeat(again.booking.id)).rejects.toMatchObject({ status: 422 });

    await expect(b.notify((await bySlug(b, 'board-games-and-beer')).id)).resolves.toBeUndefined();
  });
});

/* ======================================================================= the booking button */

describe("events: the sheet's one action", () => {
  const base = { now: NOW, booking: null, ineligible: null, notified: false, busy: false };
  const booking = (o: Partial<MyBookingDTO>, e: EventDTO): MyBookingDTO => ({
    id: 'b1', eventId: e.id, status: 'confirmed', amountPaise: e.pricePaise, holdExpiresAt: null, orderId: 'order_TEST000001',
    confirmedAt: iso(NOW), createdAt: iso(NOW), refund: null, event: e, ...o,
  });

  it('book / free / held / in / closed / not for you / notify', () => {
    const e = ev();
    expect(ctaState(e, base)).toMatchObject({ kind: 'book', label: 'save my seat · ₹299', disabled: false });
    expect(ctaState(ev({ pricePaise: 0 }), base).label).toBe('save my seat · free');

    const held = ctaState(e, { ...base, booking: booking({ status: 'held', holdExpiresAt: iso(NOW + 10 * 60_000) }, e) });
    expect(held).toMatchObject({ kind: 'held', label: 'finish paying · 10:00 left', template: COPY.ctaHeld });

    const before = ctaState(e, { ...base, booking: booking({}, e) });
    expect(before).toMatchObject({ kind: 'in', until: e.venueRevealAt });
    const after = ctaState(e, { ...base, now: Date.parse(e.venueRevealAt!) + 1000, booking: booking({ event: { ...e, venue: { name: 'x', address: null, mapUrl: null } } }, e) });
    expect(after).toMatchObject({ kind: 'in', label: COPY.ctaIn });

    expect(ctaState(ev({ startsAt: iso(NOW + 10 * H) }), base).kind).toBe('closed');
    expect(ctaState(e, { ...base, ineligible: 'age' })).toMatchObject({ kind: 'ineligible', label: INELIGIBLE.age, disabled: true });
    expect(ctaState(ev({ seatsLeft: 0 }), base).kind).toBe('notify');
    expect(ctaState(ev({ seatsLeft: 0 }), { ...base, notified: true })).toMatchObject({ kind: 'notified', disabled: true });
    expect(ctaState(e, { ...base, busy: true })).toMatchObject({ kind: 'busy', disabled: true });
  });

  it('before payments are switched on, paid tables offer a ping instead of a dead end', () => {
    const off = { ...base, paymentsOff: true };
    expect(ctaState(ev(), off)).toMatchObject({ kind: 'notify', label: COPY.ctaNotifyOpen, disabled: false });
    expect(ctaState(ev(), { ...off, notified: true })).toMatchObject({ kind: 'notified', disabled: true });
    expect(ctaState(ev({ pricePaise: 0 }), off).kind).toBe('book'); // free tables never touch payments
    expect(ctaState(ev({ seatsLeft: 0 }), off).label).toBe(COPY.ctaNotify);
    expect(ctaState(ev(), { ...off, ineligible: 'age' }).kind).toBe('ineligible');
  });

  it('"your seats" shows what still matters', () => {
    const soon = ev({ startsAt: iso(NOW + 30 * H) });
    const past = ev({ startsAt: iso(NOW - 5 * H) });
    const rows = seatsToShow([
      booking({ id: 'confirmed' }, soon),
      booking({ id: 'old' }, past),
      booking({ id: 'held', status: 'held', holdExpiresAt: iso(NOW + 5 * 60_000) }, soon),
      booking({ id: 'held-gone', status: 'held', holdExpiresAt: iso(NOW - 60_000) }, soon),
      booking({ id: 'released', status: 'released' }, soon),
      booking({ id: 'refund', status: 'expired', refund: { status: 'refund_pending', reason: 'unseatable', refundedAt: null } }, soon),
    ], NOW).map((b) => b.id);
    expect(rows.sort()).toEqual(['confirmed', 'held', 'refund']);
  });

  it('age labels', () => {
    expect(agesLabel(['25_29', '30_34', '35_plus'])).toBe('25+');
    expect(agesLabel(['35_plus'])).toBe('35+');
    expect(agesLabel(['21_24', '25_29'])).toBe('21–24, 25–29');
  });
});

/* ======================================================================= copy + parity */

describe('events: copy', () => {
  it('every event tag and archetype has its own words', () => {
    for (const tag of EVENT_TAGS) expect(reasonText({ kind: 'tag', tag })).not.toMatch(/^✨ into /);
    expect(archetypePlural('the_2am_philosopher')).toBe('2am philosophers');
    expect(archetypePlural('the_group_chat_ceo')).toBe('group chat ceos');
    expect(reasonText({ kind: 'archetype', key: 'the_chaos_goblin' })).toBe('🌶️ built for chaos goblins');
    expect(cityLabel('new-delhi-ncr')).toBe('new delhi ncr');
  });

  it('the refund policy is stated before paying, in plain words', () => {
    expect(COPY.sheetPolicy).toContain('non-refundable if you cancel');
    expect(COPY.sheetPolicy).toContain('100% back');
    expect(COPY.sheetBarPolicy).toBe('non-refundable if you cancel · 100% back if we do');
  });
});

describe('events: the first-paint script in site/events/index.html stays in step', () => {
  const html = readFileSync(join(process.cwd(), 'site/events/index.html'), 'utf8');

  it('storage keys and the handoff window', () => {
    expect(EVENTS_AUTH_KEY).toBe(AUTH_STORAGE_KEY);
    expect(html).toContain(`'${AUTH_STORAGE_KEY}'`);
    expect(html).toContain(`'${HANDOFF_KEY}'`);
    expect(html).toContain(String(HANDOFF_TTL_MS));
  });

  it('paints the same lines the app renders', () => {
    const [before, after] = plain(COPY.heroPersonalTitle).split('out there');
    expect(html).toContain(`'${before}'`);
    expect(html).toContain(`'${after}'`);
    expect(html).toContain(COPY.heroPersonalSub);
    expect(html).toContain(`"froggy's picks · ${cityLabel('new-delhi-ncr')}"`);
    expect(html).toContain(COPY.heroPublicTitle.replace(/\*(.+?)\*/, '<em class="serif">$1</em>'));
    expect(html).toContain(COPY.heroPublicSub.replace('&', '&amp;'));
    for (const s of [COPY.heroQuizTitle, COPY.heroQuizBody, COPY.heroQuizCta]) expect(html).toContain(s);
  });

  it('the mock storage key only lives in the mock', () => {
    const root = join(process.cwd(), 'site/src');
    const files = (readdirSync(root, { recursive: true }) as string[]).filter((f) => f.endsWith('.ts'));
    const hits = files.filter((f) => readFileSync(join(root, f), 'utf8').includes('whoshowz-events-mock'));
    expect(hits.map((f) => f.replace(/\\/g, '/'))).toEqual(['events/mock.ts']);
  });
});
