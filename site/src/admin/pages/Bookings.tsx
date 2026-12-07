/** Every seat: filter, open one for its timeline, cancel (with or without a refund) or move it. */
import { useState } from 'preact/hooks';
import type { AdminBookingDetailDTO, AdminBookingDTO, AdminEventDTO } from '@shared/admin-contract.ts';
import { BOOKING_STATUSES, VOID_REASONS } from '@shared/rules.ts';
import { REASON_LABEL, SOURCE_LABEL, dayTime, errorText, inr, rel, words } from '../format.ts';
import { useMutation, usePaged, useQuery } from '../query.ts';
import { href, queryOf, route, setQuery } from '../router.ts';
import { api, can } from '../session.ts';
import { Button, Copy, EmptyState, ErrorState, Facts, Notice, PageHeader, Pill, Skeleton, StatusPill, toast, toastError } from '../ui/core.tsx';
import { Checkbox, FilterSelect, SearchInput, SelectField, TextArea } from '../ui/form.tsx';
import { ConfirmDialog, Drawer, Modal } from '../ui/overlay.tsx';
import { DataTable, FilterBar, type Column } from '../ui/table.tsx';

function Timeline({ b }: { b: AdminBookingDetailDTO }) {
  const steps: Array<{ at: string | null; text: string; tone?: 'ok' | 'bad' }> = [
    { at: b.created_at, text: b.source === 'hq' ? `free seat given${b.comp_reason ? `: ${b.comp_reason}` : ''}` : b.source === 'transfer' ? 'moved here from another event' : 'seat held while paying' },
    ...b.payments.map((p) => ({ at: p.created_at, text: `paid ${inr(p.amount_paise)} (${p.rzp_payment_id})`, tone: 'ok' as const })),
    { at: b.confirmed_at, text: 'confirmed', tone: 'ok' },
    ...(b.pod_label ? [{ at: null, text: `at ${b.pod_label}` }] : []),
    ...b.activity.map((a) => ({ at: a.at, text: `${a.summary ?? words(a.action)}${a.actor_email ? ` — ${a.actor_email}` : ''}` })),
    ...b.payments.filter((p) => p.refunded_at).map((p) => ({ at: p.refunded_at, text: `refunded ${inr(p.amount_paise)}`, tone: 'bad' as const })),
    ...(b.ended_at ? [{ at: b.ended_at, text: `${b.status}${b.void_reason ? ` (${REASON_LABEL[b.void_reason] ?? b.void_reason})` : ''}`, tone: 'bad' as const }] : []),
  ];
  const sorted = steps.filter((s) => s.at !== undefined).sort((x, y) => (x.at ?? '9').localeCompare(y.at ?? '9'));
  return (
    <ol class="timeline">
      {sorted.map((s, i) => (
        <li key={i} class={`tl-item${s.tone ? ` t-${s.tone}` : ''}`}>
          <span class="tl-dot" aria-hidden="true" />
          <span class="tl-text">{s.text}</span>
          {s.at ? <time class="tl-time" dateTime={s.at}>{dayTime(s.at)}</time> : null}
        </li>
      ))}
    </ol>
  );
}

function BookingDrawer({ id, onClose }: { id: string; onClose: () => void }) {
  const q = useQuery(`bookings/${id}`, () => api().bookings.get(id));
  const [dialog, setDialog] = useState<null | 'cancel' | 'transfer'>(null);
  const [refund, setRefund] = useState(true);
  const [reason, setReason] = useState<(typeof VOID_REASONS)[number]>('goodwill');
  const [note, setNote] = useState('');
  const [notify, setNotify] = useState(true);
  const [toEvent, setToEvent] = useState('');
  const [override, setOverride] = useState(false);
  const [noteText, setNoteText] = useState('');
  const b = q.data;
  const after = (msg: string) => (r: AdminBookingDTO) => {
    setDialog(null);
    toast(msg);
    void q.refetch();
    return r;
  };
  const opts = { invalidates: ['bookings', 'events', 'payments', 'dashboard'] };
  const cancel = useMutation(() => api().bookings.cancel(id, { refund, reason, note: note.trim() || null, notify }), { ...opts, onSuccess: after(refund ? 'cancelled — refund on its way' : 'seat released') });
  const transfer = useMutation(() => api().bookings.transfer(id, toEvent, override), { ...opts, onSuccess: after('moved') });
  const addNote = useMutation(() => api().bookings.note(id, noteText.trim()), { invalidates: [`bookings/${id}`], onSuccess: () => { setNoteText(''); toast('note added'); }, onError: toastError });
  const targets = useQuery(dialog === 'transfer' ? 'events?transfer' : null, () =>
    api().events.list({ status: 'published', from: new Date().toISOString(), order: 'asc', limit: 100 }));
  const live = b && (b.status === 'confirmed' || b.status === 'held');
  const paid = b?.payment && b.payment.status === 'captured';

  return (
    <Drawer
      open
      onClose={onClose}
      title={b ? b.event.title : 'booking'}
      sub={b ? <>{b.person?.display_name ?? 'deleted account'} · <StatusPill status={b.live_status === 'expired' ? 'expired' : b.status} /></> : null}
      footer={b && live && can('bookings.write') ? (
        <>
          {b.status === 'confirmed' ? <Button onClick={() => { setToEvent(''); setOverride(false); setDialog('transfer'); }} icon="arrowRight">move</Button> : null}
          <Button variant="danger" onClick={() => { setRefund(Boolean(paid) && can('refunds.write')); setReason('goodwill'); setNote(''); setNotify(true); setDialog('cancel'); }}>cancel seat</Button>
        </>
      ) : null}
    >
      {!b ? (q.error ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> : <Skeleton rows={8} />) : (
        <>
          <Facts
            items={[
              ['person', b.person ? (can('users.read') ? <a href={href(`/people/${b.person.user_id}`)}>{b.person.display_name ?? b.person.email ?? 'someone'}</a> : b.person.display_name) : 'deleted account'],
              ['email', b.person?.email],
              ['WhatsApp', b.person?.whatsapp],
              ['event', <a href={href(`/events/${b.event.id}`)}>{b.event.title}</a>],
              ['when', dayTime(b.event.starts_at)],
              ['paid', b.amount_paise ? inr(b.amount_paise) : 'free'],
              ['via', SOURCE_LABEL(b.source)],
              ['pod', b.pod_label],
              ['showed up', b.attendance ? <StatusPill status={b.attendance} /> : '—'],
              ['booking id', <Copy value={b.id} label={b.id.slice(0, 8)} />],
              b.rzp_order_id ? ['order', <Copy value={b.rzp_order_id} />] : null,
            ]}
          />
          <h3 class="drawer-h3">timeline</h3>
          <Timeline b={b} />
          {b.payments.length && can('payments.read') ? (
            <>
              <h3 class="drawer-h3">payments</h3>
              <ul class="mini-list">
                {b.payments.map((p) => (
                  <li key={p.id}>
                    <a href={href('/payments', { id: p.id })}>{p.rzp_payment_id}</a> · {inr(p.amount_paise)} · <StatusPill status={p.status} />
                  </li>
                ))}
              </ul>
            </>
          ) : null}
          <h3 class="drawer-h3">notes</h3>
          {b.notes.map((n) => <p key={n.id} class="note"><span class="note-body">{n.body}</span><span class="note-meta">{n.author_email} · {rel(n.created_at)}</span></p>)}
          {can('bookings.write') ? (
            <form class="note-form" onSubmit={(e) => { e.preventDefault(); if (noteText.trim()) void addNote.run(undefined); }}>
              <TextArea label="add a note" value={noteText} onValue={setNoteText} maxLength={2000} rows={2} />
              <Button size="sm" type="submit" busy={addNote.pending} disabled={!noteText.trim()}>add</Button>
            </form>
          ) : null}
        </>
      )}

      {b ? (
        <ConfirmDialog
          open={dialog === 'cancel'}
          onClose={() => setDialog(null)}
          onConfirm={() => void cancel.run(undefined)}
          busy={cancel.pending}
          danger
          typed={refund ? 'refund' : undefined}
          title="cancel this seat?"
          confirmLabel={refund ? `cancel and refund ${inr(b.amount_paise)}` : 'cancel without refund'}
        >
          <p>{b.person?.display_name ?? 'they'} lose{b.person ? 's' : ''} the seat at <b>{b.event.title}</b>.</p>
          {paid ? (
            can('refunds.write') ? (
              <Checkbox label={`refund ${inr(b.amount_paise)} in full`} checked={refund} onChange={setRefund} hint="our policy: no refund when someone cancels themselves; a full refund when it's on us" />
            ) : <Notice tone="info">your role can't refund. the seat is released without a refund; ask finance if it needs one.</Notice>
          ) : null}
          {refund ? (
            <SelectField label="why" value={reason} onValue={setReason} options={VOID_REASONS.map((r) => ({ value: r, label: REASON_LABEL[r] ?? r }))} />
          ) : null}
          <TextArea label="note (hq only)" optional value={note} onValue={setNote} maxLength={300} rows={2} />
          <Checkbox label="email and WhatsApp them" checked={notify} onChange={setNotify} />
          {cancel.error ? <p class="field-error">{errorText(cancel.error)}</p> : null}
        </ConfirmDialog>
      ) : null}
      {b ? (
        <Modal
          open={dialog === 'transfer'}
          onClose={() => setDialog(null)}
          title="move to another event"
          footer={<><Button variant="ghost" onClick={() => setDialog(null)}>cancel</Button><Button variant="primary" busy={transfer.pending} disabled={!toEvent} onClick={() => void transfer.run(undefined)}>move</Button></>}
        >
          <p class="muted">the payment moves with them; the old seat is freed. only to an event at the same price.</p>
          <SelectField
            label="to"
            value={toEvent}
            onValue={setToEvent}
            placeholder="pick an event"
            options={(targets.data?.items ?? []).filter((e: AdminEventDTO) => e.id !== b.event.id).map((e) => ({
              value: e.id,
              label: `${e.title} · ${dayTime(e.starts_at)} · ${inr(e.price_paise)} · ${e.stats.seats_left} left`,
              disabled: e.price_paise !== b.event.price_paise,
            }))}
          />
          <Checkbox label="ignore the rules (full, closed, not eligible)" checked={override} onChange={setOverride} />
          {transfer.error ? <p class="field-error">{errorText(transfer.error)}</p> : null}
        </Modal>
      ) : null}
    </Drawer>
  );
}

export function Bookings() {
  const qp = queryOf(route.value);
  const params = { event: qp.event, status: qp.status, source: qp.source, attendance: qp.attendance, q: qp.q, limit: 50 };
  const page = usePaged<AdminBookingDTO>(`bookings?${JSON.stringify(params)}`, (cursor) => api().bookings.list({ ...params, cursor }));
  const ev = useQuery(qp.event ? `events/${qp.event}` : null, () => api().events.get(qp.event!));

  const cols: Column<AdminBookingDTO>[] = [
    {
      key: 'person', label: 'person', fixed: true, sort: (b) => (b.person?.display_name ?? '').toLowerCase(), csv: (b) => b.person?.display_name ?? '',
      render: (b) => <span class="cell-main"><span class="cell-title">{b.person?.display_name ?? 'deleted account'}</span><span class="cell-sub">{b.person?.email ?? ''}</span></span>,
    },
    { key: 'event', label: 'event', sort: (b) => b.event.title, render: (b) => <span class="cell-main"><span>{b.event.title}</span><span class="cell-sub">{dayTime(b.event.starts_at)}</span></span> },
    { key: 'status', label: 'status', sort: (b) => b.status, render: (b) => <StatusPill status={b.live_status === 'expired' ? 'expired' : b.status} /> },
    { key: 'amount', label: 'paid', align: 'right', sort: (b) => b.amount_paise, render: (b) => (b.amount_paise ? inr(b.amount_paise) : <Pill tone="info" icon={false}>free</Pill>) },
    { key: 'source', label: 'via', sort: (b) => b.source, render: (b) => SOURCE_LABEL(b.source) },
    { key: 'pod', label: 'pod', render: (b) => b.pod_label ?? '—', hidden: true },
    { key: 'attendance', label: 'showed up', sort: (b) => b.attendance, render: (b) => (b.attendance ? <StatusPill status={b.attendance} /> : '—'), hidden: true },
    { key: 'payment', label: 'payment', render: (b) => (b.payment ? <StatusPill status={b.payment.status} /> : '—') },
    { key: 'at', label: 'booked', sort: (b) => b.confirmed_at ?? b.created_at, render: (b) => rel(b.confirmed_at ?? b.created_at) },
  ];

  return (
    <>
      <PageHeader title="bookings" sub={ev.data ? <>for <a href={href(`/events/${ev.data.id}`)}>{ev.data.title}</a> · <button type="button" class="link-btn" onClick={() => setQuery({ event: null })}>show all</button></> : 'every seat, paid or free.'} />
      <FilterBar>
        <SearchInput value={qp.q ?? ''} onValue={(v) => setQuery({ q: v || null })} placeholder="name, email, booking or order id" label="search bookings" />
        <FilterSelect label="status" value={(qp.status ?? '') as (typeof BOOKING_STATUSES)[number] | ''} onValue={(v) => setQuery({ status: v || null })} options={BOOKING_STATUSES.map((s) => ({ value: s, label: s }))} />
        <FilterSelect label="via" value={qp.source ?? ''} onValue={(v) => setQuery({ source: v || null })} options={[{ value: 'hq', label: 'free seats (hq)' }, { value: 'transfer', label: 'moved from another event' }]} />
        <FilterSelect label="showed up" value={qp.attendance ?? ''} onValue={(v) => setQuery({ attendance: v || null })} options={[{ value: 'attended', label: 'yes' }, { value: 'no_show', label: 'no-show' }, { value: 'unmarked', label: 'not marked' }]} />
      </FilterBar>
      <DataTable
        label="bookings"
        columns={cols}
        rows={page.items}
        rowKey={(b) => b.id}
        onRowClick={(b) => setQuery({ id: b.id })}
        loading={page.loading}
        refreshing={page.refreshing}
        error={page.error}
        onRetry={() => void page.refetch()}
        hasMore={page.hasMore}
        loadingMore={page.loadingMore}
        onLoadMore={() => void page.loadMore()}
        csvName="bookings.csv"
        empty={<EmptyState title="no bookings match">try other filters.</EmptyState>}
      />
      {qp.id ? <BookingDrawer key={qp.id} id={qp.id} onClose={() => setQuery({ id: null })} /> : null}
    </>
  );
}

