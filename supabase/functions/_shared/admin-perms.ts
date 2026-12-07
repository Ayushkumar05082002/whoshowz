/**
 * hq roles and permissions. The database is the source of truth (private.role_permissions, seeded
 * in migrations/…_staff_rbac.sql); this copy drives the UI (what to show) and is kept identical by
 * tests/unit/admin-parity.test.ts. Dependency-free: the admin bundle imports it at runtime.
 */

export const ROLES = ['owner', 'admin', 'ops', 'finance', 'support', 'viewer'] as const;
export type Role = (typeof ROLES)[number];

export const PERMISSIONS = [
  'dashboard.read', 'analytics.read',
  'events.read', 'events.write', 'events.publish', 'events.delete',
  'venues.write', 'content.write',
  'users.read', 'users.pii', 'users.write', 'users.suspend', 'users.delete',
  'bookings.read', 'bookings.write', 'payments.read', 'refunds.write', 'pods.write',
  'notifications.read', 'notifications.send', 'templates.write',
  'settings.write', 'staff.manage', 'audit.read', 'data.export',
] as const;
export type Permission = (typeof PERMISSIONS)[number];

export const ROLE_PERMISSIONS: Record<Role, readonly Permission[]> = {
  owner: PERMISSIONS,
  admin: PERMISSIONS,
  ops: [
    'dashboard.read', 'analytics.read',
    'events.read', 'events.write', 'events.publish', 'events.delete',
    'venues.write', 'content.write',
    'users.read', 'users.pii', 'users.write',
    'bookings.read', 'bookings.write', 'payments.read', 'pods.write',
    'notifications.read', 'notifications.send', 'templates.write',
    'data.export',
  ],
  finance: [
    'dashboard.read', 'analytics.read', 'events.read',
    'users.read', 'users.pii',
    'bookings.read', 'payments.read', 'refunds.write',
    'notifications.read', 'audit.read', 'data.export',
  ],
  support: [
    'dashboard.read', 'events.read',
    'users.read', 'users.pii', 'users.write',
    'bookings.read', 'bookings.write', 'payments.read',
    'notifications.read',
  ],
  viewer: [
    'dashboard.read', 'analytics.read', 'events.read',
    'users.read', 'bookings.read', 'payments.read',
    'notifications.read',
  ],
};

export const ROLE_INFO: Record<Role, { label: string; blurb: string }> = {
  owner: { label: 'owner', blurb: 'everything, including other owners' },
  admin: { label: 'admin', blurb: 'everything except managing owners' },
  ops: { label: 'ops', blurb: 'events, venues, pods, bookings, messages, content — no refunds' },
  finance: { label: 'finance', blurb: 'payments and refunds, read-only elsewhere' },
  support: { label: 'support', blurb: 'helps people: profiles, seats (no refunds), messages' },
  viewer: { label: 'viewer', blurb: 'read only, contact details hidden' },
};

export const PERMISSION_INFO: Record<Permission, string> = {
  'dashboard.read': 'see the dashboard',
  'analytics.read': 'see analytics',
  'events.read': 'see events, rosters and pods',
  'events.write': 'create and edit events',
  'events.publish': 'publish, unpublish and cancel events',
  'events.delete': 'delete unbooked events',
  'venues.write': 'manage venues',
  'content.write': 'edit categories, banners and FAQs',
  'users.read': 'see people',
  'users.pii': 'see email addresses and phone numbers',
  'users.write': 'edit profiles, unlock quizzes, add notes',
  'users.suspend': 'suspend accounts',
  'users.delete': 'delete accounts',
  'bookings.read': 'see bookings',
  'bookings.write': 'give, cancel and move seats; take attendance',
  'payments.read': 'see payments',
  'refunds.write': 'refund payments',
  'pods.write': 'arrange and finalise pods',
  'notifications.read': 'see messages sent',
  'notifications.send': 'send announcements',
  'templates.write': 'edit message templates',
  'settings.write': 'change platform settings and cities',
  'staff.manage': 'manage the team',
  'audit.read': 'read the audit log',
  'data.export': 'export data (CSV, personal data requests)',
};

export const can = (perms: readonly string[] | null | undefined, p: Permission): boolean => !!perms?.includes(p);
