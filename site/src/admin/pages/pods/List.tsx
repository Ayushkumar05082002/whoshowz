/** Matched events coming up, with where their pods stand and how long until the venue drops. */
import type { AdminEventDTO } from '@shared/admin-contract.ts';
import { day, rel, time } from '../../format.ts';
import { usePaged } from '../../query.ts';
import { href } from '../../router.ts';
import { api, city } from '../../session.ts';
import { useMinuteTick } from '../../ui/charts.tsx';
import { EmptyState, PageHeader, Pill } from '../../ui/core.tsx';
import { DataTable } from '../../ui/table.tsx';

export function PodsList() {
  const now = useMinuteTick();
  const from = new Date(now - 6 * 3_600_000);
  from.setMinutes(0, 0, 0);
  const params = { status: 'published', from: from.toISOString(), order: 'asc', city: city.value ?? undefined, limit: 100 };
  const page = usePaged<AdminEventDTO>(`events?pods=${JSON.stringify(params)}`, (cursor) => api().events.list({ ...params, cursor }));
  const rows = page.items?.filter((e) => e.kind === 'matched');

  return (
    <>
      <PageHeader title="pods" sub="split each matched event's guests into tables. the venue drop waits until pods are final." />
      <DataTable
        label="pods by event"
        rows={rows}
        rowKey={(e) => e.id}
        rowHref={(e) => href(`/pods/${e.id}`)}
        loading={page.loading}
        error={page.error}
        onRetry={() => void page.refetch()}
        hasMore={page.hasMore}
        loadingMore={page.loadingMore}
        onLoadMore={() => void page.loadMore()}
        columns={[
          { key: 'title', label: 'event', fixed: true, render: (e) => <span class="cell-main"><span class="cell-title">{e.title}</span><span class="cell-sub">{day(e.starts_at)} · {time(e.starts_at)}</span></span> },
          { key: 'guests', label: 'guests', align: 'right', sort: (e) => e.stats.confirmed, render: (e) => e.stats.confirmed },
          { key: 'tables', label: 'tables', align: 'right', render: (e) => (e.pods ? e.pods.count : '—') },
          {
            key: 'status', label: 'pods', sort: (e) => e.pods?.status ?? 'none',
            render: (e) => (e.pods?.status === 'final' ? <Pill tone="ok">final</Pill> : e.pods ? <Pill tone="warn">draft</Pill> : e.stats.confirmed ? <Pill tone="neutral" icon="alert">not started</Pill> : <span class="muted">no guests yet</span>),
          },
          {
            key: 'reveal', label: 'venue drops', sort: (e) => e.venue_reveal_at,
            render: (e) => {
              const left = e.venue_reveal_at ? Date.parse(e.venue_reveal_at) - now : null;
              const urgent = left !== null && left < 24 * 3_600_000 && left > 0 && e.pods?.status !== 'final' && e.stats.confirmed > 0;
              return <span class={urgent ? 'text-bad' : undefined}>{rel(e.venue_reveal_at, now)}</span>;
            },
          },
        ]}
        empty={<EmptyState title="no matched events coming up">publish a matched event and its pods are arranged here.</EmptyState>}
      />
    </>
  );
}
