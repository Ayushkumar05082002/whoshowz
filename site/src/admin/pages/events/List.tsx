/** Every event, filterable; filters live in the URL. */
import type { AdminEventDTO } from '@shared/admin-contract.ts';
import { EVENT_STATUSES } from '@shared/rules.ts';
import { day, inr, time } from '../../format.ts';
import { usePaged } from '../../query.ts';
import { href, queryOf, route, setQuery } from '../../router.ts';
import { api, can, city } from '../../session.ts';
import { EmptyState, LinkButton, PageHeader, Pill, SeatBar, StatusPill } from '../../ui/core.tsx';
import { FilterSelect, SearchInput } from '../../ui/form.tsx';
import { DataTable, FilterBar, type Column } from '../../ui/table.tsx';
import { cityName, formatName, useCities, useFormats } from '../common.tsx';

export function EventsList() {
  const q = queryOf(route.value);
  const when = (q.when ?? 'upcoming') as 'upcoming' | 'past' | 'all';
  const now = new Date();
  now.setMinutes(0, 0, 0);
  const params = {
    q: q.q,
    status: q.status,
    format: q.format,
    city: city.value ?? undefined,
    from: when === 'upcoming' ? now.toISOString() : undefined,
    to: when === 'past' ? now.toISOString() : undefined,
    order: when === 'upcoming' ? 'asc' : 'desc',
    limit: 50,
  };
  const key = `events?${JSON.stringify(params)}`;
  const page = usePaged<AdminEventDTO>(key, (cursor) => api().events.list({ ...params, cursor }));
  const formats = useFormats();
  const cities = useCities();
  const money = can('payments.read');

  const columns: Column<AdminEventDTO>[] = [
    {
      key: 'title', label: 'event', fixed: true, sort: (e) => e.title.toLowerCase(),
      render: (e) => (
        <span class="cell-main">
          <span class="cell-title">{e.title}</span>
          <span class="cell-sub">{e.slug}</span>
        </span>
      ),
    },
    { key: 'when', label: 'when (IST)', sort: (e) => e.starts_at, csv: (e) => e.starts_at, render: (e) => <span class="cell-main"><span>{day(e.starts_at)}</span><span class="cell-sub">{time(e.starts_at)}</span></span> },
    { key: 'format', label: 'category', sort: (e) => e.format, render: (e) => formatName(e.format, formats.data) },
    { key: 'kind', label: 'kind', sort: (e) => e.kind, render: (e) => e.kind },
    { key: 'city', label: 'city', sort: (e) => e.city_slug, render: (e) => cityName(e.city_slug, cities.data), hidden: Boolean(city.value) },
    { key: 'status', label: 'status', sort: (e) => e.status, render: (e) => <StatusPill status={e.status} /> },
    {
      key: 'seats', label: 'seats', sort: (e) => e.stats.confirmed / Math.max(1, e.capacity), csv: (e) => `${e.stats.confirmed}/${e.capacity}`,
      render: (e) => <SeatBar confirmed={e.stats.confirmed} held={e.stats.held} capacity={e.capacity} min={e.min_seats} />,
    },
    {
      key: 'pods', label: 'pods', hidden: true, csv: (e) => e.pods?.status ?? '',
      render: (e) => (e.kind !== 'matched' ? '—' : e.pods ? <Pill tone={e.pods.status === 'final' ? 'ok' : 'warn'}>{e.pods.status} · {e.pods.count}</Pill> : <span class="muted">none</span>),
    },
    { key: 'price', label: 'price', align: 'right', sort: (e) => e.price_paise, render: (e) => inr(e.price_paise), hidden: true },
    ...(money ? [{
      key: 'revenue', label: 'net', align: 'right' as const, sort: (e: AdminEventDTO) => e.stats.gross_paise - e.stats.refunded_paise,
      render: (e: AdminEventDTO) => inr(e.stats.gross_paise - e.stats.refunded_paise),
    }] : []),
  ];

  return (
    <>
      <PageHeader
        title="events"
        sub="create, publish and run tables."
        actions={can('events.write') ? <LinkButton href="#/events/new" variant="primary" icon="plus">new event</LinkButton> : null}
      />
      <FilterBar>
        <span class="seg" role="group" aria-label="when">
          {(['upcoming', 'past', 'all'] as const).map((w) => (
            <button key={w} type="button" class="seg-btn" aria-pressed={when === w} onClick={() => setQuery({ when: w === 'upcoming' ? null : w })}>{w}</button>
          ))}
        </span>
        <SearchInput value={q.q ?? ''} onValue={(v) => setQuery({ q: v || null })} placeholder="title or slug" label="search events" />
        <FilterSelect label="status" value={(q.status ?? '') as (typeof EVENT_STATUSES)[number] | ''} onValue={(v) => setQuery({ status: v || null })} options={EVENT_STATUSES.map((s) => ({ value: s, label: s }))} />
        <FilterSelect label="category" value={q.format ?? ''} onValue={(v) => setQuery({ format: v || null })} options={(formats.data ?? []).map((f) => ({ value: f.key, label: `${f.emoji ?? ''} ${f.label}`.trim() }))} />
      </FilterBar>
      <DataTable
        label="events"
        columns={columns}
        rows={page.items}
        rowKey={(e) => e.id}
        rowHref={(e) => href(`/events/${e.id}`)}
        loading={page.loading}
        refreshing={page.refreshing}
        error={page.error}
        onRetry={() => void page.refetch()}
        hasMore={page.hasMore}
        loadingMore={page.loadingMore}
        onLoadMore={() => void page.loadMore()}
        csvName="events.csv"
        rowClass={(e) => (e.status === 'cancelled' ? 'is-muted' : undefined)}
        empty={
          <EmptyState title={q.q || q.status || q.format ? 'no events match' : when === 'upcoming' ? 'nothing coming up' : 'no events yet'}>
            {can('events.write') && !q.q ? <LinkButton href="#/events/new" variant="primary" icon="plus">create one</LinkButton> : 'try other filters.'}
          </EmptyState>
        }
      />
    </>
  );
}
