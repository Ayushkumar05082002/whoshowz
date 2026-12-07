/** Numbers, money and dates for hq. Every date is shown in IST, whatever the browser's zone. */
import type { ApiError } from '../shared/http.ts';

const TZ = 'Asia/Kolkata';
const IST_OFFSET_MIN = 330;

const inrWhole = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 0 });
const inrExact = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', minimumFractionDigits: 2, maximumFractionDigits: 2 });
const int = new Intl.NumberFormat('en-IN');
const compactFmt = new Intl.NumberFormat('en-IN', { notation: 'compact', maximumFractionDigits: 1 });

/** ₹299 · ₹1,299.50 */
export const inr = (paise: number | null | undefined): string =>
  paise === null || paise === undefined ? '—' : (paise % 100 === 0 ? inrWhole : inrExact).format(paise / 100);

/** ₹1.2L-style compact rupees for tiles and axes. */
export const inrCompact = (paise: number): string => `₹${compactFmt.format(paise / 100)}`;

export const num = (n: number | null | undefined): string => (n === null || n === undefined ? '—' : int.format(n));
export const compact = (n: number): string => (Math.abs(n) < 10_000 ? int.format(n) : compactFmt.format(n));
export const pct = (x: number | null | undefined, digits = 0): string =>
  x === null || x === undefined || !Number.isFinite(x) ? '—' : `${(x * 100).toFixed(digits)}%`;

const dtf = (o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat('en-IN', { timeZone: TZ, ...o });
const fDay = dtf({ weekday: 'short', day: 'numeric', month: 'short' });
const fDayYear = dtf({ weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
const fTime = dtf({ hour: 'numeric', minute: '2-digit', hour12: true });
const fShort = dtf({ day: 'numeric', month: 'short' });

const sameYear = (d: Date) => d.getUTCFullYear() === new Date().getUTCFullYear();
const lowerAmPm = (s: string) => s.replace(/\s?(AM|PM|am|pm)/, (_, x: string) => ` ${x.toLowerCase()}`);

/** Sat, 14 Dec */
export const day = (iso: string | null | undefined): string => {
  if (!iso) return '—';
  const d = new Date(iso);
  return (sameYear(d) ? fDay : fDayYear).format(d);
};
/** 8:00 pm */
export const time = (iso: string | null | undefined): string => (iso ? lowerAmPm(fTime.format(new Date(iso))) : '—');
/** Sat, 14 Dec · 8:00 pm */
export const dayTime = (iso: string | null | undefined): string => (iso ? `${day(iso)} · ${time(iso)}` : '—');
/** 14 Dec */
export const shortDay = (iso: string | null | undefined): string => (iso ? fShort.format(new Date(iso)) : '—');

/** in 3 h · 2 d ago · just now */
export function rel(iso: string | null | undefined, now = Date.now()): string {
  if (!iso) return '—';
  const diff = Date.parse(iso) - now;
  const abs = Math.abs(diff);
  const m = Math.round(abs / 60_000);
  let s: string;
  if (m < 1) return 'just now';
  if (m < 60) s = `${m} min`;
  else if (m < 48 * 60) s = `${Math.round(m / 60)} h`;
  else if (m < 60 * 24 * 60) s = `${Math.round(m / 1440)} d`;
  else s = `${Math.round(m / 43_200)} mo`;
  return diff > 0 ? `in ${s}` : `${s} ago`;
}

/** ISO → the value of an <input type="datetime-local"> in IST ('2026-12-14T20:00'). */
export function toIstInput(iso: string | null | undefined): string {
  if (!iso) return '';
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return '';
  return new Date(t + IST_OFFSET_MIN * 60_000).toISOString().slice(0, 16);
}

/** '2026-12-14T20:00' (IST) → '2026-12-14T20:00:00+05:30'; '' → null. */
export function fromIstInput(v: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(v)) return null;
  return `${v}:00+05:30`;
}

/** The IST calendar day (YYYY-MM-DD) of an instant. */
export const istDate = (iso: string | number | Date): string =>
  new Date(new Date(iso).getTime() + IST_OFFSET_MIN * 60_000).toISOString().slice(0, 10);

/** Start of an IST day as ISO (YYYY-MM-DD → ...T00:00:00+05:30). */
export const istStart = (ymd: string): string => `${ymd}T00:00:00+05:30`;

export const plural = (n: number, one: string, many = `${one}s`): string => `${num(n)} ${n === 1 ? one : many}`;

/* ------------------------------------------------------------------ labels */

export const AGE_LABEL: Record<string, string> = {
  '18_20': '18–20', '21_24': '21–24', '25_29': '25–29', '30_34': '30–34', '35_plus': '35+',
};
export const GENDER_LABEL: Record<string, string> = {
  woman: 'woman', man: 'man', non_binary: 'non-binary', prefer_not: 'prefer not to say',
};
export const TABLE_PREF_LABEL: Record<string, string> = { women_only: 'women-only tables', mixed: 'mixed tables', either: 'either' };
export const REASON_LABEL: Record<string, string> = {
  event_cancelled: 'event cancelled', table_not_formed: 'table didn\'t form', unseatable: 'no seat left',
  duplicate: 'paid twice', mismatch: 'amount mismatch', goodwill: 'goodwill',
};
export const SOURCE_LABEL = (s: string | null | undefined): string =>
  !s ? 'direct' : s === 'hq' ? 'comp (hq)' : s === 'transfer' ? 'moved' : s.replace(/[_-]/g, ' ');

export const cap = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);
export const words = (s: string | null | undefined): string => (s ?? '').replace(/_/g, ' ');

/* ------------------------------------------------------------------ errors */

const ERROR_TEXT: Record<string, string> = {
  network: 'can\'t reach the server. check your connection and try again.',
  timeout: 'the server took too long. try again.',
  forbidden: 'your role can\'t do that.',
  mfa_required: 'confirm with your authenticator first.',
  stale: 'someone else changed this while you were editing. reload to see their changes.',
  in_use: 'it\'s still in use.',
  conflict: 'that already exists.',
  not_found: 'not found. it may have been deleted.',
  payments_unavailable: 'payments aren\'t set up on this server.',
  account_suspended: 'that account is suspended.',
  rate_limited: 'too many requests. wait a moment.',
  internal: 'something went wrong on our side.',
};

const DETAIL_TEXT: Record<string, string> = {
  has_bookings: 'it has bookings',
  has_live_seats: 'people hold seats on it — cancel the event instead',
  venue_in_use: 'events use this venue — archive it instead',
  format_in_use: 'events use this category — hide it instead',
  builtin_format: 'built-in categories can\'t be deleted — hide it instead',
  city_in_use: 'people or events use this city',
  capacity_below_booked: 'more seats are already taken than that',
  not_a_draft: 'only drafts can be published',
  starts_in_past: 'the start time has passed',
  format_inactive: 'its category is hidden',
  event_cancelled: 'the event is cancelled',
  pods_final: 'pods are final — unlock them first',
  unseated_guests: 'some guests aren\'t at a table',
  guest_in_two_pods: 'someone is at two tables',
  not_confirmed: 'a guest\'s seat is no longer confirmed',
  price_differs: 'the price is different',
  same_event: 'that\'s the same event',
  cannot_change_self: 'you can\'t change your own access',
  owners_only: 'only an owner can do that',
  last_owner: 'there must always be an owner',
  is_staff: 'staff accounts can\'t be suspended here — change their hq access instead',
  event_full: 'the event is full',
  not_bookable: "the event isn't open for booking",
  news_is_email_only: 'news goes by email only',
  whatsapp_template_off: "its WhatsApp template isn't switched on yet (messages → templates)",
  already_sent: 'it has already been sent',
  too_far_ahead: 'schedule it at most 60 days ahead',
  not_retryable: 'only failed or skipped messages can be sent again',
  unknown_variable: "that uses a variable this message doesn't have",
  email_not_configured: "email isn't set up on this server (RESEND_API_KEY)",
  no_email_on_account: 'your account has no email address',
  no_email_in_campaign: "this announcement isn't sent by email",
  messages_not_configured: "messages aren't set up on this server",
};

/** One readable line for any API error. */
export function errorText(err: unknown): string {
  const e = err as (Partial<ApiError> & { details?: unknown }) | null;
  if (!e || typeof e !== 'object') return 'something went wrong.';
  const key = typeof e.message === 'string' ? e.message : '';
  const known = DETAIL_TEXT[key];
  if (key === 'unknown_variable' && typeof e.details === 'string') return `{{${e.details}}} isn't a variable this message has.`;
  if (known) return `can't do that: ${known}.`;
  if (e.code === 'conflict') {
    const c = (e.details as { constraint?: string } | undefined)?.constraint ?? '';
    if (c.includes('slug')) return 'that slug is taken. pick another.';
    if (c.includes('email')) return 'that email is already in use.';
  }
  if (e.code === 'validation_failed') {
    const problems = Array.isArray(e.details) ? (e.details as Array<{ path?: string; message?: string }>) : [];
    if (problems[0]?.message) return `${problems[0].path ? `${problems[0].path.replace(/^patch\./, '').replace(/_/g, ' ')}: ` : ''}${problems[0].message}`;
    if (key === 'unknown_field' && typeof e.details === 'string') return `unknown field: ${e.details}`;
    return 'some values aren\'t valid. check the form.';
  }
  const generic = ERROR_TEXT[e.code ?? ''];
  if (generic) return generic;
  return key && key.length < 120 ? key.replace(/_/g, ' ') : 'something went wrong.';
}

/** Field errors from a 422 (validation_failed details) keyed by path. */
export function fieldErrors(err: unknown): Record<string, string> {
  const e = err as { code?: string; details?: unknown } | null;
  const out: Record<string, string> = {};
  if (!e || (e.code !== 'validation_failed' && e.code !== 'invalid_value')) return out;
  if (Array.isArray(e.details)) {
    for (const p of e.details as Array<{ path?: string; message?: string }>) {
      if (p.path && p.message) out[p.path.replace(/^patch\./, '')] ??= p.message;
    }
  }
  return out;
}

/** Saves text as a file. */
export function download(filename: string, text: string, type = 'text/csv;charset=utf-8'): void {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
