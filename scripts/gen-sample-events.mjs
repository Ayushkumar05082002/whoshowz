#!/usr/bin/env node
/**
 * Prints SQL that inserts the sample events (supabase/content/events.sample.json) as DRAFTS,
 * with dates relative to today (IST). For a dev project: paste the output into the Supabase SQL
 * editor, then publish the ones you want in Studio (status → published). Existing slugs are left
 * alone, so it's safe to run twice.
 *
 *   npm run events:sample-sql > sample-events.sql
 *   npm run events:sample-sql -- --city new-delhi-ncr
 */
import { readFileSync } from 'node:fs';

const doc = JSON.parse(readFileSync(new URL('../supabase/content/events.sample.json', import.meta.url), 'utf8'));
const cityArg = process.argv.indexOf('--city');
const city = cityArg > 0 ? process.argv[cityArg + 1] : 'new-delhi-ncr';
if (!/^[a-z0-9-]{2,40}$/.test(city ?? '')) {
  console.error('usage: gen-sample-events.mjs [--city <slug>]');
  process.exit(1);
}

const IST_OFFSET_MIN = 330;
const pad = (n) => String(n).padStart(2, '0');

/** Today's date in India (YYYY, M, D). */
function istToday(now = new Date()) {
  const ist = new Date(now.getTime() + IST_OFFSET_MIN * 60_000);
  return [ist.getUTCFullYear(), ist.getUTCMonth() + 1, ist.getUTCDate()];
}

/** Same rules as site/src/events/sample.ts. */
function startsAt(e, now = new Date()) {
  if (typeof e.startsInHours === 'number') {
    const t = new Date(now.getTime() + e.startsInHours * 3_600_000);
    t.setUTCMinutes(t.getUTCMinutes() < 30 ? 30 : 60, 0, 0); // round up to :00 / :30 IST (IST is +5:30)
    return t;
  }
  const [y, m, d] = istToday(now);
  const [hh, mm] = e.time.split(':').map(Number);
  return new Date(Date.UTC(y, m - 1, d + e.dayOffset, hh, mm) - IST_OFFSET_MIN * 60_000);
}

const q = (v) => (v == null ? 'null' : `'${String(v).replaceAll("'", "''")}'`);
const arr = (a) => (a == null ? 'null' : `array[${a.map(q).join(', ')}]::text[]`);
const ts = (d) => q(d.toISOString());

const rows = doc.events.map((e) => {
  const start = startsAt(e);
  const end = e.durationMin ? new Date(start.getTime() + e.durationMin * 60_000) : null;
  const cols = {
    slug: q(e.slug),
    city_slug: q(city),
    kind: q(e.kind),
    format: q(e.format),
    title: q(e.title),
    hook: q(e.hook),
    description: q(e.description),
    area: q(e.area),
    venue_name: q(e.venueName),
    venue_address: q(e.venueAddress),
    venue_map_url: q(e.venueMapUrl),
    host_name: q(e.hostName),
    host_blurb: q(e.hostBlurb),
    starts_at: ts(start),
    ends_at: end ? ts(end) : 'null',
    price_paise: String(e.pricePaise ?? 29900),
    price_note: q(e.priceNote),
    spend_note: q(e.spendNote),
    capacity: String(e.capacity ?? 12),
    women_only: e.womenOnly ? 'true' : 'false',
    languages: arr(e.languages ?? ['english', 'hindi']),
    age_brackets: arr(e.ageBrackets ?? null),
    energy: String(e.energy ?? 0),
    depth: String(e.depth ?? 0),
    tags: arr(e.tags ?? []),
    for_archetypes: arr(e.forArchetypes ?? []),
    status: q('draft'),
  };
  return `insert into public.events (${Object.keys(cols).join(', ')})\nvalues (${Object.values(cols).join(', ')})\non conflict (slug) do nothing;`;
});

console.log(`-- whoShowz sample events (drafts) for ${city}, generated ${new Date().toISOString()}`);
console.log('-- publish in Studio: Table editor → events → status = published\n');
console.log(`begin;\n${rows.join('\n\n')}\ncommit;`);
for (const e of doc.events) {
  const s = startsAt(e);
  console.error(`  ${e.slug.padEnd(26)} ${new Date(s.getTime() + IST_OFFSET_MIN * 60_000).toISOString().slice(0, 16).replace('T', ' ')} IST`);
}
console.error(`${pad(rows.length)} events → stdout`);
