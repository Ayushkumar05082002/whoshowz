/**
 * Platform settings hq can change (private.settings). Unknown keys are refused; values are
 * checked here (Edge Function and form) before they reach the database. Dependency-free.
 *
 * The booking close and venue reveal windows are deliberately *not* settings: the public copy and
 * the legal pages promise them ("closes 24 hrs before", "venue 12 hrs before").
 */

export type SettingKind = 'boolean' | 'paise' | 'int' | 'hours' | 'text' | 'email' | 'phone' | 'time';

export interface SettingDef {
  kind: SettingKind;
  default: boolean | number | string | null;
  label: string;
  help: string;
  group: 'booking' | 'new events' | 'messages' | 'support';
  min?: number;
  max?: number;
}

export const SETTINGS = {
  'booking.enabled': {
    kind: 'boolean', default: true, group: 'booking', label: 'booking open',
    help: 'switch off to pause every new seat across the site (people see "booking is paused"). paid seats are untouched.',
  },
  'events.default_price_paise': {
    kind: 'paise', default: 29900, group: 'new events', label: 'default price', min: 0, max: 10_000_000,
    help: 'what a new event costs unless you change it.',
  },
  'events.default_capacity': {
    kind: 'int', default: 12, group: 'new events', label: 'default seats', min: 1, max: 500,
    help: 'seats on a new event.',
  },
  'events.default_min_seats': {
    kind: 'int', default: 4, group: 'new events', label: 'default minimum', min: 1, max: 500,
    help: 'below this many confirmed seats the table doesn\'t run and everyone is refunded.',
  },
  'events.default_pod_size': {
    kind: 'int', default: 6, group: 'new events', label: 'default pod size', min: 2, max: 12,
    help: 'people per table when pods are drafted.',
  },
  'notify.reminder_hours': {
    kind: 'hours', default: 24, group: 'messages', label: 'reminder', min: 1, max: 72,
    help: 'hours before the start that guests get a reminder.',
  },
  'notify.whatsapp_quiet_start': {
    kind: 'time', default: '22:00', group: 'messages', label: 'WhatsApp quiet from',
    help: 'no WhatsApp messages after this time (IST); they wait until the morning.',
  },
  'notify.whatsapp_quiet_end': {
    kind: 'time', default: '08:00', group: 'messages', label: 'WhatsApp quiet until', help: 'quiet hours end (IST).',
  },
  'support.email': {
    kind: 'email', default: 'contact@whoshowz.in', group: 'support', label: 'support email',
    help: 'shown in emails and on the site.',
  },
  'support.whatsapp': {
    kind: 'phone', default: null, group: 'support', label: 'support WhatsApp', help: 'optional; shown in emails.',
  },
} as const satisfies Record<string, SettingDef>;

export type SettingKey = keyof typeof SETTINGS;
export const SETTING_KEYS = Object.keys(SETTINGS) as SettingKey[];

/** Returns the error ("must be a number between 1 and 500") or null when the value is fine. */
export function checkSetting(key: string, value: unknown): string | null {
  const def = (SETTINGS as Record<string, SettingDef>)[key];
  if (!def) return 'unknown setting';
  switch (def.kind) {
    case 'boolean':
      return typeof value === 'boolean' ? null : 'must be on or off';
    case 'paise':
    case 'int':
    case 'hours': {
      const ok = typeof value === 'number' && Number.isInteger(value)
        && (def.min === undefined || value >= def.min) && (def.max === undefined || value <= def.max);
      return ok ? null : `must be a whole number between ${def.min ?? '−∞'} and ${def.max ?? '∞'}`;
    }
    case 'time':
      return typeof value === 'string' && /^([01][0-9]|2[0-3]):[0-5][0-9]$/.test(value) ? null : 'must be a time like 22:00';
    case 'email':
      return typeof value === 'string' && value.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(value) ? null : 'must be an email address';
    case 'phone':
      return value === null || (typeof value === 'string' && /^\+[1-9][0-9]{7,14}$/.test(value)) ? null : 'must be a phone number like +919876543210';
    case 'text':
      return typeof value === 'string' && value.length <= 500 ? null : 'must be text (up to 500 characters)';
  }
}

/** The stored value, or the default. */
export function settingValue<K extends SettingKey>(
  stored: Partial<Record<string, { value: unknown }>>,
  key: K,
): (typeof SETTINGS)[K]['default'] | boolean | number | string | null {
  const v = stored[key];
  return v === undefined ? SETTINGS[key].default : (v.value as never);
}
