import type { Permission } from '@shared/admin-perms.ts';
import type { IconName } from '../ui/icons.tsx';

export interface NavItem {
  path: string;
  /** The first path segment that marks it active ('' for the dashboard). */
  match: string;
  label: string;
  icon: IconName;
  perm: Permission;
  section: string;
  keywords?: string[];
}

export const NAV: NavItem[] = [
  { path: '/', match: '', label: 'dashboard', icon: 'dashboard', perm: 'dashboard.read', section: 'overview', keywords: ['home', 'today'] },
  { path: '/analytics', match: 'analytics', label: 'analytics', icon: 'analytics', perm: 'analytics.read', section: 'overview', keywords: ['funnel', 'revenue', 'stats'] },
  { path: '/events', match: 'events', label: 'events', icon: 'calendar', perm: 'events.read', section: 'run', keywords: ['tables', 'publish'] },
  { path: '/pods', match: 'pods', label: 'pods', icon: 'pods', perm: 'events.read', section: 'run', keywords: ['groups', 'tables', 'matching'] },
  { path: '/bookings', match: 'bookings', label: 'bookings', icon: 'ticket', perm: 'bookings.read', section: 'run', keywords: ['seats', 'registrations', 'attendance'] },
  { path: '/venues', match: 'venues', label: 'venues', icon: 'pin', perm: 'events.read', section: 'run', keywords: ['places', 'restaurants'] },
  { path: '/people', match: 'people', label: 'people', icon: 'users', perm: 'users.read', section: 'people', keywords: ['users', 'members', 'quiz'] },
  { path: '/payments', match: 'payments', label: 'payments', icon: 'wallet', perm: 'payments.read', section: 'money', keywords: ['refunds', 'razorpay', 'revenue'] },
  { path: '/messages', match: 'messages', label: 'messages', icon: 'megaphone', perm: 'notifications.read', section: 'talk', keywords: ['notifications', 'email', 'whatsapp', 'announcements'] },
  { path: '/content', match: 'content', label: 'content', icon: 'content', perm: 'events.read', section: 'talk', keywords: ['categories', 'banners', 'faqs', 'formats'] },
  { path: '/settings', match: 'settings', label: 'settings', icon: 'settings', perm: 'dashboard.read', section: 'admin', keywords: ['staff', 'roles', 'audit', 'cities', 'integrations'] },
];
