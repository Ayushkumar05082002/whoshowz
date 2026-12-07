/** Lookups shared by pages: categories (formats), cities, venues. */
import type { CityRowDTO, FormatRowDTO } from '@shared/admin-contract.ts';
import { useQuery } from '../query.ts';
import { api } from '../session.ts';

export const useFormats = () => useQuery<FormatRowDTO[]>('formats', () => api().formats.list());
export const useCities = () => useQuery<CityRowDTO[]>('cities', () => api().cities.list());
export const useVenues = (citySlug?: string | null) =>
  useQuery(`venues?city=${citySlug ?? ''}&status=active`, () => api().venues.list({ city: citySlug ?? undefined, status: 'active' }));

export function formatName(key: string, formats: FormatRowDTO[] | undefined): string {
  const f = formats?.find((x) => x.key === key);
  return f ? `${f.emoji ?? ''} ${f.label}`.trim() : key.replace(/_/g, ' ');
}

export function cityName(slug: string | null | undefined, cities: CityRowDTO[] | undefined): string {
  if (!slug) return '—';
  return cities?.find((c) => c.slug === slug)?.name ?? slug;
}

export const KIND_LABEL: Record<string, string> = { matched: 'matched', partner: 'partner' };
