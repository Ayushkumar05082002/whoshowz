/** Places we run tables: contacts, map, cover; archive instead of delete once used. */
import { useState } from 'preact/hooks';
import { VENUE_TYPES, VenueCreateBody, VenuePatchBody, type VenueDTO } from '@shared/admin-contract.ts';
import { dayTime, errorText, fieldErrors } from '../format.ts';
import { setQueryData, useMutation, useQuery } from '../query.ts';
import { href, queryOf, route, setQuery } from '../router.ts';
import { api, can, city } from '../session.ts';
import { Button, EmptyState, ErrorState, PageHeader, Skeleton, StatusPill, toast, toastError } from '../ui/core.tsx';
import { FilterSelect, FormGrid, SearchInput, SelectField, TextArea, TextField, useForm, zodErrors } from '../ui/form.tsx';
import { ConfirmDialog, Drawer } from '../ui/overlay.tsx';
import { DataTable } from '../ui/table.tsx';
import { ImageUpload } from '../ui/upload.tsx';
import { cityName, useCities } from './common.tsx';

const EMPTY = {
  city_slug: '', name: '', type: 'restaurant' as (typeof VENUE_TYPES)[number], area: '', address: '', map_url: '', contact_name: '',
  contact_phone: '', contact_email: '', capacity_note: '', notes: '', cover_url: null as string | null, status: 'active' as 'active' | 'archived',
};
type Values = typeof EMPTY;

const fromVenue = (v: VenueDTO): Values => ({
  city_slug: v.city_slug, name: v.name, type: v.type, area: v.area ?? '', address: v.address ?? '', map_url: v.map_url ?? '',
  contact_name: v.contact_name ?? '', contact_phone: v.contact_phone ?? '', contact_email: v.contact_email ?? '',
  capacity_note: v.capacity_note ?? '', notes: v.notes ?? '', cover_url: v.cover_url, status: v.status,
});

function toData(v: Values): Record<string, unknown> {
  const t = (x: string) => x.trim() || null;
  return {
    city_slug: v.city_slug, name: v.name.trim(), type: v.type, area: t(v.area), address: t(v.address), map_url: t(v.map_url),
    contact_name: t(v.contact_name), contact_phone: t(v.contact_phone), contact_email: t(v.contact_email),
    capacity_note: t(v.capacity_note), notes: t(v.notes), cover_url: v.cover_url, status: v.status,
  };
}

function VenueDrawer({ id, onClose }: { id: string | null; onClose: () => void }) {
  const q = useQuery(id ? `venues/${id}` : null, () => api().venues.get(id!));
  if (id && !q.data) {
    return <Drawer open onClose={onClose} title="venue">{q.error ? <ErrorState error={q.error} /> : <Skeleton rows={8} />}</Drawer>;
  }
  return <VenueForm key={id ?? 'new'} venue={q.data ?? null} onClose={onClose} />;
}

function VenueForm({ venue, onClose }: { venue: VenueDTO | null; onClose: () => void }) {
  const cities = useCities();
  const f = useForm<Values>(venue ? fromVenue(venue) : { ...EMPTY, city_slug: city.value ?? cities.data?.find((c) => c.status === 'live')?.slug ?? '' });
  const v = f.values;
  const [confirmDelete, setConfirmDelete] = useState(false);
  const editable = can('venues.write');
  const save = useMutation(
    async () => {
      const data = toData(v);
      if (!venue) {
        const parsed = VenueCreateBody.safeParse(data);
        if (!parsed.success) { f.setErrors(zodErrors(parsed.error)); throw Object.assign(new Error('invalid'), { local: true }); }
        return api().venues.create(data);
      }
      const patch = Object.fromEntries(f.changed.map((k) => [k, data[k]]));
      const parsed = VenuePatchBody.safeParse({ patch, expected_updated_at: venue.updated_at });
      if (!parsed.success) { f.setErrors(zodErrors(parsed.error)); throw Object.assign(new Error('invalid'), { local: true }); }
      return api().venues.update(venue.id, patch, venue.updated_at);
    },
    {
      invalidates: ['venues', 'events'],
      onSuccess: (r) => { setQueryData(`venues/${r.id}`, r); toast(venue ? 'saved' : 'venue added'); if (!venue) setQuery({ new: null, id: r.id }); else f.reset(fromVenue(r)); },
      onError: (err) => f.setErrors(fieldErrors(err)),
    },
  );
  const del = useMutation(() => api().venues.remove(venue!.id), {
    invalidates: ['venues'],
    onSuccess: () => { toast('deleted'); onClose(); },
    onError: toastError,
  });

  return (
    <Drawer
      open
      wide
      onClose={onClose}
      title={venue ? venue.name : 'new venue'}
      sub={venue ? <><StatusPill status={venue.status} /> · {venue.upcoming} upcoming, {venue.past} past events</> : 'somewhere we host tables'}
      footer={editable ? (
        <>
          {venue && venue.upcoming + venue.past === 0 ? <Button variant="quiet-danger" icon="trash" onClick={() => setConfirmDelete(true)}>delete</Button> : null}
          <span class="grow" />
          <Button variant="ghost" onClick={onClose}>close</Button>
          <Button variant="primary" busy={save.pending} disabled={Boolean(venue) && !f.dirty} onClick={() => void save.run(undefined)}>{venue ? 'save' : 'add venue'}</Button>
        </>
      ) : null}
    >
      <form onSubmit={(e) => { e.preventDefault(); void save.run(undefined); }}>
        <fieldset disabled={!editable}>
          {save.error && !(save.error as { local?: boolean }).local ? <p class="field-error">{errorText(save.error)}</p> : null}
          <FormGrid>
            <TextField label="name" required value={v.name} onValue={(x) => f.set('name', x)} error={f.errors.name} maxLength={80} />
            <SelectField label="type" value={v.type} onValue={(x) => f.set('type', x)} options={VENUE_TYPES.map((t) => ({ value: t, label: t }))} />
            <SelectField label="city" required value={v.city_slug} onValue={(x) => f.set('city_slug', x)} error={f.errors.city_slug} placeholder="pick a city" options={(cities.data ?? []).map((c) => ({ value: c.slug, label: c.name }))} />
            <TextField label="area" optional value={v.area} onValue={(x) => f.set('area', x)} error={f.errors.area} maxLength={60} placeholder="hauz khas" />
          </FormGrid>
          <TextField label="address" optional value={v.address} onValue={(x) => f.set('address', x)} error={f.errors.address} maxLength={240} />
          <TextField label="map link" optional value={v.map_url} onValue={(x) => f.set('map_url', x)} error={f.errors.map_url} placeholder="https://maps.app.goo.gl/…" />
          <FormGrid cols={3}>
            <TextField label="contact" optional value={v.contact_name} onValue={(x) => f.set('contact_name', x)} error={f.errors.contact_name} maxLength={80} />
            <TextField label="phone" optional value={v.contact_phone} onValue={(x) => f.set('contact_phone', x)} error={f.errors.contact_phone} placeholder="+91…" />
            <TextField label="email" optional type="email" value={v.contact_email} onValue={(x) => f.set('contact_email', x)} error={f.errors.contact_email} />
          </FormGrid>
          <TextField label="how many fit" optional value={v.capacity_note} onValue={(x) => f.set('capacity_note', x)} error={f.errors.capacity_note} maxLength={120} placeholder="2 tables of 6 upstairs, weekdays only" />
          <TextArea label="notes (hq only)" optional value={v.notes} onValue={(x) => f.set('notes', x)} error={f.errors.notes} maxLength={1000} rows={3} />
          <ImageUpload label="photo" folder="venues" value={v.cover_url} onValue={(x) => f.set('cover_url', x)} />
          {venue ? (
            <SelectField label="status" value={v.status} onValue={(x) => f.set('status', x)} hint="archived venues stay on past events but can't be picked for new ones" options={[{ value: 'active', label: 'active' }, { value: 'archived', label: 'archived' }]} />
          ) : null}
        </fieldset>
      </form>
      {venue?.events?.length ? (
        <>
          <h3 class="drawer-h3">events here</h3>
          <ul class="mini-list">
            {venue.events.map((e) => <li key={e.id}><a href={href(`/events/${e.id}`)}>{e.title}</a> · {dayTime(e.starts_at)} · <StatusPill status={e.status} /></li>)}
          </ul>
        </>
      ) : null}
      <ConfirmDialog open={confirmDelete} onClose={() => setConfirmDelete(false)} onConfirm={() => void del.run(undefined)} busy={del.pending} danger title="delete this venue?" confirmLabel="delete">
        <p>it's never been used, so nothing else changes.</p>
      </ConfirmDialog>
    </Drawer>
  );
}

export function Venues() {
  const qp = queryOf(route.value);
  const cities = useCities();
  const params = { q: qp.q, city: city.value ?? undefined, status: qp.status ?? 'active' };
  const q = useQuery(`venues?${JSON.stringify(params)}`, () => api().venues.list(params));
  return (
    <>
      <PageHeader
        title="venues"
        sub="places we host. matched events reveal the venue 12 hrs before."
        actions={can('venues.write') ? <Button variant="primary" icon="plus" onClick={() => setQuery({ new: 1, id: null })}>new venue</Button> : null}
      />
      <FilterBar_ q={qp.q} status={qp.status} />
      <DataTable
        label="venues"
        rows={q.data}
        rowKey={(v) => v.id}
        onRowClick={(v) => setQuery({ id: v.id, new: null })}
        loading={q.loading}
        refreshing={q.refreshing}
        error={q.error}
        onRetry={() => void q.refetch()}
        csvName="venues.csv"
        columns={[
          { key: 'name', label: 'venue', fixed: true, sort: (v) => v.name.toLowerCase(), render: (v) => <span class="cell-main"><span class="cell-title">{v.name}</span><span class="cell-sub">{v.area ?? ''}</span></span> },
          { key: 'type', label: 'type', sort: (v) => v.type, render: (v) => v.type },
          { key: 'city', label: 'city', sort: (v) => v.city_slug, render: (v) => cityName(v.city_slug, cities.data), hidden: Boolean(city.value) },
          { key: 'contact', label: 'contact', render: (v) => v.contact_name ?? '—', csv: (v) => [v.contact_name, v.contact_phone, v.contact_email].filter(Boolean).join(' · ') },
          { key: 'upcoming', label: 'upcoming', align: 'right', sort: (v) => v.upcoming, render: (v) => v.upcoming || '—' },
          { key: 'past', label: 'past', align: 'right', sort: (v) => v.past, render: (v) => v.past || '—' },
          { key: 'status', label: 'status', render: (v) => <StatusPill status={v.status} />, hidden: (qp.status ?? 'active') === 'active' },
        ]}
        empty={<EmptyState title="no venues yet">{can('venues.write') ? <Button variant="primary" icon="plus" onClick={() => setQuery({ new: 1 })}>add the first one</Button> : null}</EmptyState>}
      />
      {qp.id || qp.new ? <VenueDrawer key={qp.id ?? 'new'} id={qp.id ?? null} onClose={() => setQuery({ id: null, new: null })} /> : null}
    </>
  );
}

function FilterBar_({ q, status }: { q?: string; status?: string }) {
  return (
    <div class="filterbar" role="search">
      <div class="filterbar-main">
        <SearchInput value={q ?? ''} onValue={(v) => setQuery({ q: v || null })} placeholder="name or area" label="search venues" />
        <FilterSelect label="status" all="active" value={(status === 'archived' ? 'archived' : status === 'all' ? 'all' : '') as 'archived' | 'all' | ''} onValue={(v) => setQuery({ status: v || null })} options={[{ value: 'archived', label: 'archived' }, { value: 'all', label: 'all' }]} />
      </div>
    </div>
  );
}
