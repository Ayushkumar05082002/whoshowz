/** Who's signed in to hq, what they may do, and the city they're looking at. */
import { computed, signal } from '@preact/signals';
import type { AdminMeDTO } from '@shared/admin-contract.ts';
import type { Permission } from '@shared/admin-perms.ts';
import type { Api } from './api.ts';
import type { AdminBackend } from './backend.ts';

export const me = signal<AdminMeDTO | null>(null);

export const can = (p: Permission): boolean => {
  const s = me.value?.staff;
  return Boolean(s && s.status === 'active' && s.permissions.includes(p));
};

const CITY_KEY = 'whoshowz-admin-city';
const read = (): string | null => {
  try {
    return sessionStorage.getItem(CITY_KEY);
  } catch {
    return null;
  }
};

/** null = all cities. */
export const city = signal<string | null>(typeof window === 'undefined' ? null : read());
export function setCity(slug: string | null): void {
  city.value = slug;
  try {
    if (slug) sessionStorage.setItem(CITY_KEY, slug);
    else sessionStorage.removeItem(CITY_KEY);
  } catch {
    /* private mode */
  }
}

export const testMode = computed(() => me.value?.test_mode === true);

/** Set once at boot (main.tsx). */
let current: { api: Api; backend: AdminBackend } | null = null;
export function setServices(s: { api: Api; backend: AdminBackend }): void {
  current = s;
}
export function services(): { api: Api; backend: AdminBackend } {
  if (!current) throw new Error('hq services not ready');
  return current;
}
export const api = (): Api => services().api;
