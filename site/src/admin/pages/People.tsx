/** Everyone who's signed up (and, on request, anonymous quiz takers). */
import type { PersonDTO } from '@shared/admin-contract.ts';
import { AGE_LABEL, GENDER_LABEL, rel } from '../format.ts';
import { usePaged } from '../query.ts';
import { href, queryOf, route, setQuery } from '../router.ts';
import { api, city } from '../session.ts';
import { Avatar, EmptyState, PageHeader, Pill, StatusPill } from '../ui/core.tsx';
import { FilterSelect, SearchInput } from '../ui/form.tsx';
import { DataTable, FilterBar, type Column } from '../ui/table.tsx';
import { cityName, useCities } from './common.tsx';

export function People() {
  const qp = queryOf(route.value);
  const cities = useCities();
  const params = {
    q: qp.q, city: city.value ?? qp.city, quiz: qp.quiz, account: qp.account ?? 'permanent', status: qp.status,
    has_bookings: qp.booked, limit: 50,
  };
  const page = usePaged<PersonDTO>(`users?${JSON.stringify(params)}`, (cursor) => api().users.list({ ...params, cursor }));

  const cols: Column<PersonDTO>[] = [
    {
      key: 'name', label: 'person', fixed: true, sort: (p) => (p.display_name ?? '').toLowerCase(), csv: (p) => p.display_name,
      render: (p) => (
        <span class="cell-person">
          <Avatar name={p.display_name ?? p.email} />
          <span class="cell-main">
            <span class="cell-title">{p.display_name ?? (p.is_anonymous ? 'anonymous' : 'no name yet')}</span>
            <span class="cell-sub">{p.email ?? ''}</span>
          </span>
        </span>
      ),
    },
    { key: 'city', label: 'city', sort: (p) => p.city_slug ?? p.city_other, render: (p) => (p.city_slug ? cityName(p.city_slug, cities.data) : p.city_other ? `other: ${p.city_other}` : '—'), hidden: Boolean(city.value) },
    { key: 'quiz', label: 'quiz', sort: (p) => p.quiz_status, render: (p) => (p.archetype ? <span title={p.archetype.name}>{p.archetype.emoji} {p.archetype.name}</span> : p.quiz_status ? <StatusPill status={p.quiz_status} /> : <span class="muted">not started</span>) },
    { key: 'age', label: 'age', sort: (p) => p.age_bracket, render: (p) => AGE_LABEL[p.age_bracket ?? ''] ?? '—' },
    { key: 'gender', label: 'gender', sort: (p) => p.gender, render: (p) => GENDER_LABEL[p.gender ?? ''] ?? '—', hidden: true },
    { key: 'whatsapp', label: 'WhatsApp', render: (p) => p.whatsapp ?? '—', csv: (p) => p.whatsapp, hidden: true },
    { key: 'bookings', label: 'bookings', align: 'right', sort: (p) => p.bookings, render: (p) => p.bookings || '—' },
    {
      key: 'status', label: 'account', sort: (p) => (p.suspended_at ? 1 : 0),
      render: (p) => (p.suspended_at ? <StatusPill status="suspended" /> : p.staff_role ? <Pill tone="brand" icon="shield">{p.staff_role}</Pill> : p.is_anonymous ? <Pill icon={false}>anonymous</Pill> : <span class="muted">active</span>),
    },
    { key: 'joined', label: 'joined', sort: (p) => p.created_at, csv: (p) => p.created_at, render: (p) => rel(p.created_at) },
  ];

  return (
    <>
      <PageHeader title="people" sub="profiles, quiz results, bookings and account status." />
      <FilterBar>
        <SearchInput value={qp.q ?? ''} onValue={(v) => setQuery({ q: v || null })} placeholder="name, email or phone" label="search people" />
        {!city.value ? (
          <FilterSelect label="city" value={qp.city ?? ''} onValue={(v) => setQuery({ city: v || null })} options={[...(cities.data ?? []).map((c) => ({ value: c.slug, label: c.name })), { value: 'other', label: 'somewhere else' }]} />
        ) : null}
        <FilterSelect label="quiz" value={(qp.quiz ?? '') as 'none' | 'in_progress' | 'submitted' | ''} onValue={(v) => setQuery({ quiz: v || null })} options={[{ value: 'submitted', label: 'finished' }, { value: 'in_progress', label: 'in progress' }, { value: 'none', label: 'not started' }]} />
        <FilterSelect label="booked" value={(qp.booked ?? '') as 'true' | 'false' | ''} onValue={(v) => setQuery({ booked: v || null })} options={[{ value: 'true', label: 'has booked' }, { value: 'false', label: 'never booked' }]} />
        <FilterSelect label="account" value={(qp.account ?? '') as 'anonymous' | 'all' | ''} all="with an email" onValue={(v) => setQuery({ account: v || null })} options={[{ value: 'anonymous', label: 'anonymous only' }, { value: 'all', label: 'everyone' }]} />
        <FilterSelect label="status" value={(qp.status ?? '') as 'active' | 'suspended' | ''} onValue={(v) => setQuery({ status: v || null })} options={[{ value: 'active', label: 'active' }, { value: 'suspended', label: 'suspended' }]} />
      </FilterBar>
      <DataTable
        label="people"
        columns={cols}
        rows={page.items}
        rowKey={(p) => p.user_id}
        rowHref={(p) => href(`/people/${p.user_id}`)}
        loading={page.loading}
        refreshing={page.refreshing}
        error={page.error}
        onRetry={() => void page.refetch()}
        hasMore={page.hasMore}
        loadingMore={page.loadingMore}
        onLoadMore={() => void page.loadMore()}
        csvName="people.csv"
        empty={<EmptyState title="nobody matches">try other filters.</EmptyState>}
      />
    </>
  );
}
