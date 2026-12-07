/**
 * Sample events (supabase/content/events.sample.json) as API objects, with dates relative to
 * `now` — for the mock backend and tests. Same date rules as scripts/gen-sample-events.mjs and the
 * same derived times as the database trigger (matched: close 24 h before, venue 12 h before;
 * partner: close 2 h before, venue up front).
 */
import doc from '@content/events.sample.json';
import type { ArchetypeCountDTO, EventInfoDTO, VenueDTO } from '@shared/contract.ts';
import type { EventFormat, EventKind } from '@shared/rules.ts';

export interface SampleJson {
  slug: string;
  kind: EventKind;
  format: EventFormat;
  title: string;
  hook?: string;
  description?: string;
  area: string;
  venueName?: string;
  venueAddress?: string;
  venueMapUrl?: string;
  hostName?: string;
  hostBlurb?: string;
  dayOffset?: number;
  time?: string;
  startsInHours?: number;
  durationMin?: number;
  pricePaise?: number;
  priceNote?: string;
  spendNote?: string;
  capacity?: number;
  womenOnly?: boolean;
  languages?: string[];
  ageBrackets?: string[] | null;
  energy?: number;
  depth?: number;
  tags?: string[];
  forArchetypes?: string[];
  mock?: { booked?: number; booked24h?: number; publishedHoursAgo?: number; mix?: Array<[string, string, number]> };
}

export interface SampleEvent {
  /** As published (venue included — callers decide when to show it). */
  info: EventInfoDTO;
  venue: VenueDTO;
  booked: number;
  booked24h: number;
  mix: ArchetypeCountDTO[];
}

export const SAMPLE: readonly SampleJson[] = (doc as unknown as { events: SampleJson[] }).events;

const IST_OFFSET_MS = 330 * 60_000;
const H = 3_600_000;

export function sampleStart(e: SampleJson, now: number): number {
  if (typeof e.startsInHours === 'number') {
    const t = new Date(now + e.startsInHours * H);
    t.setUTCMinutes(t.getUTCMinutes() < 30 ? 30 : 60, 0, 0); // :00 / :30 India time
    return t.getTime();
  }
  const ist = new Date(now + IST_OFFSET_MS);
  const [hh, mm] = (e.time ?? '20:00').split(':').map(Number);
  return Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate() + (e.dayOffset ?? 0), hh!, mm!) - IST_OFFSET_MS;
}

/** A stable, uuid-shaped id from the slug (so mock bookings survive reloads). */
export function sampleId(slug: string): string {
  let hex = '';
  for (let round = 0; hex.length < 32; round++) {
    let h = 0x811c9dc5 ^ round;
    for (let i = 0; i < slug.length; i++) h = Math.imul(h ^ slug.charCodeAt(i), 0x01000193);
    hex += (h >>> 0).toString(16).padStart(8, '0');
  }
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

export function sampleEvents(now: number, citySlug = 'new-delhi-ncr'): SampleEvent[] {
  return SAMPLE.map((e) => {
    const start = sampleStart(e, now);
    const partner = e.kind === 'partner';
    const venue: VenueDTO = {
      name: e.venueName ?? `a spot in ${e.area}`,
      address: e.venueAddress ?? `${e.area}, new delhi`,
      mapUrl: e.venueMapUrl ?? `https://maps.google.com/?q=${encodeURIComponent(`${e.area} new delhi`)}`,
    };
    const info: EventInfoDTO = {
      id: sampleId(e.slug),
      slug: e.slug,
      citySlug,
      kind: e.kind,
      format: e.format,
      title: e.title,
      hook: e.hook ?? null,
      description: e.description ?? null,
      area: e.area,
      venue: partner ? venue : null,
      host: e.hostName ? { name: e.hostName, blurb: e.hostBlurb ?? null } : null,
      startsAt: new Date(start).toISOString(),
      endsAt: e.durationMin ? new Date(start + e.durationMin * 60_000).toISOString() : null,
      bookingClosesAt: new Date(start - (partner ? 2 : 24) * H).toISOString(),
      venueRevealAt: partner ? null : new Date(start - 12 * H).toISOString(),
      pricePaise: e.pricePaise ?? 29900,
      priceNote: e.priceNote ?? null,
      spendNote: e.spendNote ?? null,
      capacity: e.capacity ?? 12,
      minSeats: 4,
      podSize: 6,
      womenOnly: e.womenOnly ?? false,
      languages: e.languages ?? ['english', 'hindi'],
      ageBrackets: e.ageBrackets ?? null,
      energy: e.energy ?? 0,
      depth: e.depth ?? 0,
      tags: e.tags ?? [],
      forArchetypes: e.forArchetypes ?? [],
      coverUrl: null,
      status: 'published',
      publishedAt: new Date(now - (e.mock?.publishedHoursAgo ?? 72) * H).toISOString(),
    };
    return {
      info,
      venue,
      booked: e.mock?.booked ?? 0,
      booked24h: e.mock?.booked24h ?? 0,
      mix: (e.mock?.mix ?? []).map(([key, emoji, count]) => ({ key, emoji, count })),
    };
  });
}
