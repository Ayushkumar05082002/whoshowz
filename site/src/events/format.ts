/**
 * Dates, times and money for the events page — always in India time, whatever the device's
 * timezone (someone abroad planning a delhi weekend still sees "fri 8 pm"). India has no daylight
 * saving, so a fixed +05:30 offset is exact and needs no Intl timezone data.
 */
const IST_OFFSET_MS = 330 * 60_000;
const DAY_MS = 86_400_000;
const WD = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'] as const;
const WD_LONG = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'] as const;
const MON = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'] as const;

type When = number | string;
const ms = (t: When): number => (typeof t === 'string' ? Date.parse(t) : t);
const pad = (n: number): string => String(n).padStart(2, '0');

/** A Date whose UTC fields read as India time. */
export const ist = (t: When): Date => new Date(ms(t) + IST_OFFSET_MS);

/** The India calendar day, `YYYY-MM-DD`. */
export function dayKey(t: When): string {
  const d = ist(t);
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
}

/** Calendar days from `now` to `t` in India (0 = same day, 1 = tomorrow, −1 = yesterday). */
export function daysFrom(t: When, now: When): number {
  return Math.round((Date.parse(dayKey(t)) - Date.parse(dayKey(now))) / DAY_MS);
}

export function weekday(t: When): number {
  return ist(t).getUTCDay();
}

/** "8 pm", "8:30 pm", "12 am". */
export function timeLabel(t: When): string {
  const d = ist(t);
  const h = d.getUTCHours();
  const m = d.getUTCMinutes();
  return `${h % 12 || 12}${m ? `:${pad(m)}` : ''} ${h < 12 ? 'am' : 'pm'}`;
}

/** "fri 12 dec". */
export function dateLabel(t: When): string {
  const d = ist(t);
  return `${WD[d.getUTCDay()]} ${d.getUTCDate()} ${MON[d.getUTCMonth()]}`;
}

/** "tonight" (same day, from 5 pm), "today", "tomorrow", else "fri 12 dec". */
export function dayLabel(t: When, now: When): string {
  const n = daysFrom(t, now);
  if (n === 0) return ist(t).getUTCHours() >= 17 ? 'tonight' : 'today';
  if (n === 1) return 'tomorrow';
  return dateLabel(t);
}

/** "tonight · 8 pm", "fri 12 dec · 8:30 pm". */
export const whenLabel = (t: When, now: When): string => `${dayLabel(t, now)} · ${timeLabel(t)}`;

/** A day group's heading: { title: "friday", sub: "12 dec" } (or "today" / "tomorrow"). */
export function dayHeading(key: string, now: When): { title: string; sub: string } {
  const t = Date.parse(`${key}T12:00:00+05:30`);
  const n = daysFrom(t, now);
  const d = ist(t);
  const sub = `${d.getUTCDate()} ${MON[d.getUTCMonth()]}`;
  if (n === 0) return { title: 'today', sub };
  if (n === 1) return { title: 'tomorrow', sub };
  return { title: WD_LONG[d.getUTCDay()]!, sub };
}

/** Friday from 5 pm through Sunday, within the next 7 days. */
export function isWeekend(t: When, now: When): boolean {
  const n = daysFrom(t, now);
  if (n < 0 || n > 6) return false;
  const d = ist(t);
  const wd = d.getUTCDay();
  return wd === 6 || wd === 0 || (wd === 5 && d.getUTCHours() >= 17);
}

/** "₹299", "₹1,499", "free". */
export function rupees(paise: number): string {
  if (paise <= 0) return 'free';
  const r = paise / 100;
  return `₹${Number.isInteger(r) ? r.toLocaleString('en-IN') : r.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

/** "2d 4h", "4h 07m", "11:42" (m:ss under an hour). */
export function countdown(msLeft: number): string {
  const s = Math.max(0, Math.floor(msLeft / 1000));
  const d = Math.floor(s / 86_400);
  const h = Math.floor((s % 86_400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (d > 0) return `${d}d ${h}h`;
  if (h > 0) return `${h}h ${pad(m)}m`;
  return `${m}:${pad(s % 60)}`;
}
