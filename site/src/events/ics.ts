/**
 * "add to calendar": an .ics file (Apple / Outlook / anything) and a Google Calendar link.
 * RFC 5545: CRLF line ends, text escaping, lines folded at 75 octets (never inside a character).
 */
export interface CalendarEvent {
  uid: string;
  title: string;
  startsAt: string;
  endsAt: string | null;
  location: string;
  description: string;
  url: string;
}

const DEFAULT_LENGTH_MS = 2 * 3_600_000;

/** 20261212T143000Z */
export const icsTime = (t: string | number | Date): string =>
  new Date(t).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');

export const icsEscape = (s: string): string =>
  s.replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');

/** Folds a content line to ≤75 octets per physical line (continuations start with a space). */
export function icsFold(line: string): string {
  const enc = new TextEncoder();
  const out: string[] = [];
  let cur = '';
  let bytes = 0;
  for (const ch of line) {
    const n = enc.encode(ch).length;
    const limit = out.length === 0 ? 75 : 74; // continuation lines lose one octet to the leading space
    if (bytes + n > limit) {
      out.push(cur);
      cur = '';
      bytes = 0;
    }
    cur += ch;
    bytes += n;
  }
  out.push(cur);
  return out.join('\r\n ');
}

const endOf = (e: CalendarEvent): string => e.endsAt ?? new Date(Date.parse(e.startsAt) + DEFAULT_LENGTH_MS).toISOString();

export function toIcs(e: CalendarEvent, now: Date = new Date()): string {
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//whoShowz//events//EN',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    'BEGIN:VEVENT',
    `UID:${e.uid}`,
    `DTSTAMP:${icsTime(now)}`,
    `DTSTART:${icsTime(e.startsAt)}`,
    `DTEND:${icsTime(endOf(e))}`,
    `SUMMARY:${icsEscape(e.title)}`,
    `LOCATION:${icsEscape(e.location)}`,
    `DESCRIPTION:${icsEscape(e.description)}`,
    `URL:${e.url}`,
    'END:VEVENT',
    'END:VCALENDAR',
  ];
  return `${lines.map(icsFold).join('\r\n')}\r\n`;
}

export function googleCalendarUrl(e: CalendarEvent): string {
  const q = new URLSearchParams({
    action: 'TEMPLATE',
    text: e.title,
    dates: `${icsTime(e.startsAt)}/${icsTime(endOf(e))}`,
    details: `${e.description}\n\n${e.url}`,
    location: e.location,
  });
  return `https://calendar.google.com/calendar/render?${q}`;
}

/** Saves the .ics (iOS opens it straight into Calendar). */
export function downloadIcs(e: CalendarEvent, filename: string): void {
  const url = URL.createObjectURL(new Blob([toIcs(e)], { type: 'text/calendar;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
