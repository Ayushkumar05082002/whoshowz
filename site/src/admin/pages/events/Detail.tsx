/** One event: numbers, lifecycle actions, guests (attendance, comp seats, roster CSV), waitlist, notes. */
import { useState } from 'preact/hooks';
import type { AdminEventDetailDTO, PersonDTO, RosterGuestDTO } from '@shared/admin-contract.ts';
import { AGE_LABEL, GENDER_LABEL, SOURCE_LABEL, dayTime, download, errorText, inr, num, rel } from '../../format.ts';
import { setQueryData, useMutation, useQuery } from '../../query.ts';
import { href, navigate, queryOf, route, setQuery } from '../../router.ts';
import { api, can } from '../../session.ts';
import { BarList, StatTile } from '../../ui/charts.tsx';
import {
  Button, Card, EmptyState, ErrorState, Facts, LinkButton, Notice, PageHeader, Pill, Skeleton, StatusPill, toast, toastError,
} from '../../ui/core.tsx';
import { Checkbox, DateTimeIST, Field, SearchInput, TextArea } from '../../ui/form.tsx';
import { ConfirmDialog, Menu, Modal, Tabs } from '../../ui/overlay.tsx';
import { DataTable, type Column } from '../../ui/table.tsx';
import { cityName, formatName, useCities, useFormats } from '../common.tsx';

const HOUR = 3_600_000;

function Lifecycle({ e }: { e: AdminEventDetailDTO }) {
  const [dialog, setDialog] = useState<null | 'publish' | 'unpublish' | 'cancel' | 'duplicate' | 'delete'>(null);
  const [reason, setReason] = useState('');
  const [notify, setNotify] = useState(true);
  const [dupAt, setDupAt] = useState<string | null>(null);
  const live = e.stats.confirmed + e.stats.held;
  const done = (msg: string) => (r: AdminEventDetailDTO | void) => {
    if (r) setQueryData(`events/${e.id}`, r);
    setDialog(null);
    toast(msg);
  };
  const opts = { invalidates: ['events', 'dashboard', 'bookings', 'payments'], onError: toastError };
  const publish = useMutation(() => api().events.publish(e.id), { ...opts, onSuccess: done('published — it\'s on the site now') });
  const unpublish = useMutation(() => api().events.unpublish(e.id), { ...opts, onSuccess: done('back to draft — hidden from the site') });
  const cancel = useMutation(() => api().events.cancel(e.id, reason.trim(), notify), { ...opts, onSuccess: done('cancelled. paid guests are being refunded.') });
  const dup = useMutation(() => api().events.duplicate(e.id, dupAt!), {
    ...opts,
    onSuccess: (r) => { setDialog(null); toast('copied as a draft'); navigate(`/events/${r.id}/edit`); },
  });
  const del = useMutation(() => api().events.remove(e.id), {
    ...opts,
    onSuccess: () => { setDialog(null); toast('deleted'); navigate('/events'); },
  });

  return (
    <>
      {can('events.write') && e.status !== 'cancelled' ? <LinkButton href={`#/events/${e.id}/edit`} icon="edit">edit</LinkButton> : null}
      {can('events.publish') && e.status === 'draft' ? <Button variant="primary" onClick={() => setDialog('publish')}>publish</Button> : null}
      <Menu
        items={[
          can('events.write') && { label: 'duplicate…', icon: 'copy', onSelect: () => { setDupAt(new Date(Date.parse(e.starts_at) + 7 * 24 * HOUR).toISOString()); setDialog('duplicate'); } },
          { label: 'open on the site', icon: 'external', onSelect: () => window.open(`/events/?e=${encodeURIComponent(e.slug)}`, '_blank', 'noopener') },
          can('events.publish') && e.status === 'published' && { label: 'unpublish', icon: 'eye', onSelect: () => setDialog('unpublish'), disabled: live > 0, hint: live ? 'people hold seats — cancel instead' : undefined },
          can('events.publish') && e.status !== 'cancelled' && { label: 'cancel event…', icon: 'x', danger: true, onSelect: () => { setReason(''); setNotify(true); setDialog('cancel'); } },
          can('events.delete') && { label: 'delete…', icon: 'trash', danger: true, onSelect: () => setDialog('delete'), disabled: !e.can_delete, hint: e.can_delete ? undefined : 'it has bookings' },
        ]}
      />

      <ConfirmDialog open={dialog === 'publish'} onClose={() => setDialog(null)} onConfirm={() => void publish.run(undefined)} busy={publish.pending} title="publish this event?" confirmLabel="publish">
        <p><b>{e.title}</b> goes on the site for {cityName(e.city_slug, undefined)} straight away and people can book it.</p>
      </ConfirmDialog>
      <ConfirmDialog open={dialog === 'unpublish'} onClose={() => setDialog(null)} onConfirm={() => void unpublish.run(undefined)} busy={unpublish.pending} title="unpublish?" confirmLabel="unpublish">
        <p>it goes back to draft and disappears from the site. nobody holds a seat, so nobody is affected.</p>
      </ConfirmDialog>
      <ConfirmDialog
        open={dialog === 'cancel'}
        onClose={() => setDialog(null)}
        onConfirm={() => {
          if (reason.trim().length < 3) return toast('say why (people see it)', 'bad');
          void cancel.run(undefined);
        }}
        busy={cancel.pending}
        danger
        typed={live ? e.slug : undefined}
        title="cancel this event?"
        confirmLabel="cancel event"
      >
        <p>
          {live
            ? <>{num(e.stats.confirmed)} confirmed and {num(e.stats.held)} paying guests lose their seats. everyone who paid gets a <b>full refund</b> automatically.</>
            : 'nobody has booked, so nobody is affected.'}
        </p>
        <TextArea label="reason (shown to guests)" required value={reason} onValue={setReason} maxLength={300} rows={2} />
        <Checkbox label="email and WhatsApp guests" checked={notify} onChange={setNotify} />
      </ConfirmDialog>
      <Modal
        open={dialog === 'duplicate'}
        onClose={() => setDialog(null)}
        title="duplicate"
        size="sm"
        footer={<><Button variant="ghost" onClick={() => setDialog(null)}>cancel</Button><Button variant="primary" busy={dup.pending} disabled={!dupAt} onClick={() => void dup.run(undefined)}>make a copy</Button></>}
      >
        <p class="muted">a draft copy with everything except bookings. pick when the copy starts; the other times move with it.</p>
        <DateTimeIST label="starts" value={dupAt} onValue={setDupAt} />
        {dup.error ? <p class="field-error">{errorText(dup.error)}</p> : null}
      </Modal>
      <ConfirmDialog open={dialog === 'delete'} onClose={() => setDialog(null)} onConfirm={() => void del.run(undefined)} busy={del.pending} danger typed={e.slug} title="delete for good?" confirmLabel="delete">
        <p>this can't be undone. events that ever had a booking can only be cancelled.</p>
      </ConfirmDialog>
    </>
  );
}

function Overview({ e }: { e: AdminEventDetailDTO }) {
  const formats = useFormats();
  const cities = useCities();
  const now = Date.now();
  const money = can('payments.read');
  const s = e.stats;
  return (
    <div class="detail-grid">
      <div class="detail-main">
        {e.status === 'cancelled' ? <Notice tone="bad" title="cancelled">{e.cancel_reason ?? 'no reason given'} · {dayTime(e.cancelled_at)}</Notice> : null}
        {e.flags.below_min && e.status === 'published' ? <Notice tone="warn" title="below the minimum">{s.confirmed} of {e.min_seats} seats. if it doesn't reach {e.min_seats} by {dayTime(e.booking_closes_at)}, cancel it (everyone is refunded).</Notice> : null}
        {e.flags.pods_pending ? <Notice tone="warn" title="pods not final">the venue drops {rel(e.venue_reveal_at, now)}. <a href={href(`/pods/${e.id}`)}>arrange pods</a></Notice> : null}
        <div class="tiles tiles-sm">
          <StatTile label="confirmed" value={`${num(s.confirmed)} / ${num(e.capacity)}`} hint={`min ${e.min_seats} · ${num(s.seats_left)} left`} />
          <StatTile label="paying now" value={num(s.held)} hint="held while they pay" />
          <StatTile label="waitlist" value={num(s.interest)} hint={`${num(s.interest_waiting)} not told yet`} />
          {money ? <StatTile label="net" value={inr(s.gross_paise - s.refunded_paise)} hint={s.refunded_paise ? `${inr(s.refunded_paise)} refunded` : undefined} /> : null}
          {e.starts_at < new Date().toISOString() ? <StatTile label="showed up" value={num(s.attended)} hint={`${num(s.no_show)} no-shows`} /> : null}
        </div>
        {e.funnel.length ? (
          <BarList
            title="where bookings came from"
            sub="confirmed seats by source"
            items={e.funnel.map((f) => ({ key: f.source, label: SOURCE_LABEL(f.source), text: SOURCE_LABEL(f.source), value: f.confirmed, note: `${f.holds} started paying` }))}
            fmt={num}
          />
        ) : null}
      </div>
      <Card title="details" class="detail-side">
        <Facts
          items={[
            ['status', <StatusPill status={e.status} />],
            ['when', dayTime(e.starts_at)],
            e.ends_at ? ['ends', dayTime(e.ends_at)] : null,
            ['booking closes', dayTime(e.booking_closes_at)],
            e.kind === 'matched' ? ['venue drops', dayTime(e.venue_reveal_at)] : null,
            ['category', formatName(e.format, formats.data)],
            ['kind', e.kind],
            ['city', cityName(e.city_slug, cities.data)],
            ['area', e.area],
            ['venue', e.venue ? <a href={href('/venues', { id: e.venue.id })}>{e.venue.name}</a> : e.venue_name],
            ['price', `${inr(e.price_paise)}${e.price_note ? ` · ${e.price_note}` : ''}`],
            ['who', `${e.women_only ? 'women only' : 'everyone'} · ${e.age_brackets?.map((a) => AGE_LABEL[a]).join(', ') ?? 'all ages'}`],
            ['languages', e.languages.join(', ')],
            e.kind === 'matched' ? ['pods', e.pods ? `${e.pods.status} · ${e.pods.count} tables` : 'none yet'] : null,
            ['published', e.published_at ? dayTime(e.published_at) : '—'],
          ]}
        />
      </Card>
    </div>
  );
}

function CompSeat({ e, open, onClose }: { e: AdminEventDetailDTO; open: boolean; onClose: () => void }) {
  const [q, setQ] = useState('');
  const [pick, setPick] = useState<PersonDTO | null>(null);
  const [reason, setReason] = useState('');
  const [override, setOverride] = useState(false);
  const found = useQuery(q.length >= 2 ? `users?comp=${q}` : null, () => api().users.list({ q, limit: 8 }));
  const comp = useMutation(() => api().bookings.comp({ event_id: e.id, user_id: pick!.user_id, reason: reason.trim(), override }), {
    invalidates: [`events/${e.id}`, 'events', 'bookings', 'dashboard'],
    onSuccess: () => { toast('seat given'); onClose(); setPick(null); setReason(''); },
  });
  return (
    <Modal
      open={open}
      onClose={onClose}
      title="give a free seat"
      footer={<><Button variant="ghost" onClick={onClose}>cancel</Button><Button variant="primary" busy={comp.pending} disabled={!pick || reason.trim().length < 3} onClick={() => void comp.run(undefined)}>give seat</Button></>}
    >
      <p class="muted">a confirmed seat at no charge (a host's friend, a make-good). it counts towards the seats.</p>
      {pick ? (
        <div class="picked">
          <span><b>{pick.display_name ?? 'no name'}</b> {pick.email ?? ''}</span>
          <Button size="sm" variant="ghost" onClick={() => setPick(null)}>change</Button>
        </div>
      ) : (
        <Field label="person">
          {() => (
            <div>
              <SearchInput value={q} onValue={setQ} placeholder="name or email" label="find a person" />
              <ul class="pick-list">
                {(found.data?.items ?? []).map((p) => (
                  <li key={p.user_id}>
                    <button type="button" class="pick-item" onClick={() => setPick(p)}>
                      <b>{p.display_name ?? 'no name'}</b> <span class="muted">{p.email}</span>
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </Field>
      )}
      <TextArea label="why" required value={reason} onValue={setReason} maxLength={200} rows={2} />
      <Checkbox label="ignore the rules (full, closed, not eligible)" checked={override} onChange={setOverride} hint="use sparingly; it's logged" />
      {comp.error ? <p class="field-error">{errorText(comp.error)}</p> : null}
    </Modal>
  );
}

function Guests({ e }: { e: AdminEventDetailDTO }) {
  const roster = useQuery(`events/${e.id}/roster`, () => api().events.roster(e.id));
  const [comp, setComp] = useState(false);
  const attendanceOpen = Date.now() >= Date.parse(e.starts_at) - 3 * HOUR && e.status !== 'cancelled';
  const canMark = can('bookings.write') && attendanceOpen;
  const mark = useMutation(
    (items: Array<{ booking_id: string; attendance: 'attended' | 'no_show' | null }>) => api().events.attendance(e.id, items),
    {
      invalidates: [`events/${e.id}`, 'dashboard'],
      onSuccess: (r) => { void roster.refetch(); toast(`${r.marked} marked`); },
      onError: toastError,
    },
  );
  const exportCsv = async () => {
    try {
      download(`roster-${e.slug}.csv`, await api().events.rosterCsv(e.id));
    } catch (err) {
      toastError(err);
    }
  };

  const cols: Column<RosterGuestDTO>[] = [
    {
      key: 'name', label: 'guest', fixed: true, sort: (g) => (g.display_name ?? '').toLowerCase(),
      render: (g) => (
        <span class="cell-main">
          {g.user_id && can('users.read') ? <a href={href(`/people/${g.user_id}`)} class="cell-title">{g.display_name ?? 'no name'}</a> : <span class="cell-title">{g.display_name ?? 'deleted account'}</span>}
          <span class="cell-sub">{g.email ?? ''}</span>
        </span>
      ),
    },
    { key: 'whatsapp', label: 'WhatsApp', render: (g) => g.whatsapp ?? '—', csv: (g) => g.whatsapp },
    { key: 'archetype', label: 'archetype', sort: (g) => g.archetype?.name ?? '', render: (g) => (g.archetype ? `${g.archetype.emoji} ${g.archetype.name}` : '—') },
    { key: 'age', label: 'age', sort: (g) => g.age_bracket, render: (g) => AGE_LABEL[g.age_bracket ?? ''] ?? '—' },
    { key: 'gender', label: 'gender', sort: (g) => g.gender, render: (g) => GENDER_LABEL[g.gender ?? ''] ?? '—', hidden: true },
    { key: 'langs', label: 'languages', render: (g) => g.languages.join(', '), csv: (g) => g.languages.join(' '), hidden: true },
    { key: 'pod', label: 'pod', sort: (g) => g.pod_label, render: (g) => g.pod_label ?? '—' },
    { key: 'source', label: 'via', sort: (g) => g.source, render: (g) => <>{SOURCE_LABEL(g.source)}{g.comp ? <> <Pill tone="info" icon={false}>free</Pill></> : null}</> },
    {
      key: 'attendance', label: 'showed up', sort: (g) => g.attendance, csv: (g) => g.attendance,
      render: (g) => canMark ? (
        <span class="seg seg-sm" role="group" aria-label={`attendance for ${g.display_name ?? 'guest'}`}>
          <button type="button" class="seg-btn" aria-pressed={g.attendance === 'attended'} onClick={() => void mark.run([{ booking_id: g.booking_id, attendance: g.attendance === 'attended' ? null : 'attended' }])}>yes</button>
          <button type="button" class="seg-btn" aria-pressed={g.attendance === 'no_show'} onClick={() => void mark.run([{ booking_id: g.booking_id, attendance: g.attendance === 'no_show' ? null : 'no_show' }])}>no</button>
        </span>
      ) : g.attendance ? <StatusPill status={g.attendance} /> : <span class="muted">—</span>,
    },
  ];

  return (
    <>
      {!attendanceOpen && e.status !== 'cancelled' ? <p class="hint">attendance opens 3 hrs before the start.</p> : null}
      <DataTable
        label="guests"
        columns={cols}
        rows={roster.data}
        rowKey={(g) => g.booking_id}
        loading={roster.loading}
        error={roster.error}
        onRetry={() => void roster.refetch()}
        selectable={canMark}
        bulk={(sel, clear) => (
          <>
            <Button size="sm" onClick={() => void mark.run(sel.map((g) => ({ booking_id: g.booking_id, attendance: 'attended' }))).then(clear)}>showed up</Button>
            <Button size="sm" onClick={() => void mark.run(sel.map((g) => ({ booking_id: g.booking_id, attendance: 'no_show' }))).then(clear)}>no-show</Button>
          </>
        )}
        toolbar={
          <>
            {can('bookings.write') && e.status !== 'cancelled' ? <Button size="sm" icon="plus" onClick={() => setComp(true)}>free seat</Button> : null}
            {can('data.export') ? <Button size="sm" icon="download" variant="ghost" onClick={() => void exportCsv()}>roster csv</Button> : null}
            <a class="btn btn-ghost btn-sm" href={href('/bookings', { event: e.id })}>all bookings</a>
          </>
        }
        empty={<EmptyState title="no guests yet">confirmed seats show up here.</EmptyState>}
      />
      <CompSeat e={e} open={comp} onClose={() => setComp(false)} />
    </>
  );
}

function Waitlist({ e }: { e: AdminEventDetailDTO }) {
  const q = useQuery(`events/${e.id}/interest`, () => api().events.interest(e.id));
  const [ask, setAsk] = useState(false);
  const waiting = (q.data ?? []).filter((i) => !i.notified_at && !i.booked).length;
  const tell = useMutation(() => api().events.notifyInterest(e.id), {
    invalidates: [`events/${e.id}`, 'notifications', 'messages'],
    onSuccess: (r) => {
      setAsk(false);
      void q.refetch();
      toast(r.notified ? `told ${num(r.notified)} ${r.notified === 1 ? 'person' : 'people'} · ${num(r.free)} seats free` : 'everyone waiting has been told already');
    },
    onError: (err) => { setAsk(false); toastError(err); },
  });
  return (
    <>
    <DataTable
      toolbar={can('notifications.send') && e.status === 'published' ? (
        <Button size="sm" variant="primary" icon="send" disabled={!waiting} onClick={() => setAsk(true)}>
          tell {waiting ? num(waiting) : 'them'} seats are open
        </Button>
      ) : null}
      label="waitlist"
      columns={[
        { key: 'name', label: 'person', fixed: true, render: (i) => (can('users.read') ? <a href={href(`/people/${i.user_id}`)}>{i.display_name ?? 'no name'}</a> : i.display_name ?? 'no name') },
        { key: 'email', label: 'email', render: (i) => i.email ?? '—' },
        { key: 'at', label: 'asked', sort: (i) => i.created_at, render: (i) => rel(i.created_at) },
        { key: 'told', label: 'told', render: (i) => (i.notified_at ? `yes, ${rel(i.notified_at)}` : 'not yet') },
        { key: 'booked', label: 'booked', render: (i) => (i.booked ? <Pill tone="ok">booked</Pill> : '—') },
      ]}
      rows={q.data}
      rowKey={(i) => i.user_id}
      loading={q.loading}
      error={q.error}
      onRetry={() => void q.refetch()}
      csvName={`waitlist-${e.slug}.csv`}
      empty={<EmptyState title="no one on the waitlist">people who tap “notify me” on a full or closed event land here.</EmptyState>}
    />
    <ConfirmDialog
      open={ask}
      onClose={() => setAsk(false)}
      onConfirm={() => void tell.run(undefined)}
      busy={tell.pending}
      title={`tell ${num(waiting)} ${waiting === 1 ? 'person' : 'people'} seats are open?`}
      confirmLabel="send"
    >
      <p>each gets the “seats open” message once, by email (and on WhatsApp when that template is switched on). first to book gets the seat.</p>
    </ConfirmDialog>
    </>
  );
}

function Notes({ e }: { e: AdminEventDetailDTO }) {
  const [body, setBody] = useState('');
  const add = useMutation(() => api().events.note(e.id, body.trim()), {
    invalidates: [`events/${e.id}`],
    onSuccess: () => { setBody(''); toast('note added'); },
    onError: toastError,
  });
  return (
    <div class="notes">
      {can('events.write') ? (
        <form class="note-form" onSubmit={(ev) => { ev.preventDefault(); if (body.trim()) void add.run(undefined); }}>
          <TextArea label="add a note (only hq sees it)" value={body} onValue={setBody} maxLength={2000} rows={2} />
          <Button type="submit" size="sm" busy={add.pending} disabled={!body.trim()}>add note</Button>
        </form>
      ) : null}
      {e.notes.length ? (
        <ul class="note-list">
          {e.notes.map((n) => (
            <li key={n.id} class="note">
              <p class="note-body">{n.body}</p>
              <p class="note-meta">{n.author_email ?? 'someone'} · {dayTime(n.created_at)}</p>
            </li>
          ))}
        </ul>
      ) : <p class="muted">no notes yet.</p>}
      <p class="hint"><a href={href('/settings', { tab: 'audit', entity_type: 'event', entity_id: e.id })}>see every change to this event</a></p>
    </div>
  );
}

export function EventDetail({ id }: { id: string }) {
  const q = useQuery(`events/${id}`, () => api().events.get(id));
  const tab = queryOf(route.value).tab ?? 'overview';
  const e = q.data;
  if (!e) return q.error ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> : <Skeleton rows={8} />;
  return (
    <>
      <PageHeader
        back={{ href: '#/events', label: 'events' }}
        title={e.title}
        sub={<>{dayTime(e.starts_at)} · {e.area} · <StatusPill status={e.status} /></>}
        actions={<Lifecycle e={e} />}
      />
      <Tabs
        label="event sections"
        active={tab}
        onChange={(t) => setQuery({ tab: t === 'overview' ? null : t })}
        tabs={[
          { key: 'overview', label: 'overview' },
          { key: 'guests', label: 'guests', count: e.stats.confirmed },
          ...(e.kind === 'matched' ? [{ key: 'pods', label: 'pods', count: e.pods?.count ?? null }] : []),
          { key: 'waitlist', label: 'waitlist', count: e.stats.interest },
          { key: 'notes', label: 'notes', count: e.notes.length || null },
        ]}
      />
      <div role="tabpanel" aria-labelledby={`tab-${tab}`} class="tabpanel">
        {tab === 'overview' ? <Overview e={e} /> : null}
        {tab === 'guests' ? <Guests e={e} /> : null}
        {tab === 'pods' ? (
          <Card>
            <p>{e.pods ? `${e.pods.count} tables, ${e.pods.status}${e.pods.finalized_at ? ` since ${dayTime(e.pods.finalized_at)}` : ''}.` : 'no pods yet.'}</p>
            <LinkButton href={`#/pods/${e.id}`} variant="primary" icon="pods">open the pod board</LinkButton>
          </Card>
        ) : null}
        {tab === 'waitlist' ? <Waitlist e={e} /> : null}
        {tab === 'notes' ? <Notes e={e} /> : null}
      </div>
    </>
  );
}
