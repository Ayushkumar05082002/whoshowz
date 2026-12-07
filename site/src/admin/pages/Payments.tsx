/** Money in and out: totals, every payment, what needs a person, and full refunds. */
import { useState } from 'preact/hooks';
import type { AdminPaymentDTO } from '@shared/admin-contract.ts';
import { PAYMENT_STATUSES, REFUND_REASONS } from '@shared/rules.ts';
import { REASON_LABEL, dayTime, download, errorText, inr, num, rel } from '../format.ts';
import { useMutation, usePaged, useQuery } from '../query.ts';
import { href, queryOf, route, setQuery } from '../router.ts';
import { api, can, testMode } from '../session.ts';
import { StatTile } from '../ui/charts.tsx';
import { Button, Copy, EmptyState, ErrorState, Facts, Notice, PageHeader, Pill, Skeleton, StatusPill, toast, toastError } from '../ui/core.tsx';
import { Checkbox, FilterSelect, SearchInput, TextArea, TextField } from '../ui/form.tsx';
import { ConfirmDialog, Drawer, Modal, Tabs } from '../ui/overlay.tsx';
import { DataTable, FilterBar, type Column } from '../ui/table.tsx';

const rzpUrl = (id: string) => `https://dashboard.razorpay.com/app/payments/${encodeURIComponent(id)}`;

function PaymentDrawer({ id, loaded, onClose }: { id: string; loaded: AdminPaymentDTO | undefined; onClose: () => void }) {
  const q = useQuery(`payments?one=${id}`, () => api().payments.list({ q: id, limit: 1 }));
  const p = q.data?.items[0] ?? loaded;
  const [dialog, setDialog] = useState<null | 'refund' | 'mark' | 'attach' | 'retry'>(null);
  const [keepSeat, setKeepSeat] = useState(false);
  const [note, setNote] = useState('');
  const [refundId, setRefundId] = useState('');
  const [bookingId, setBookingId] = useState('');
  const opts = {
    invalidates: ['payments', 'bookings', 'events', 'dashboard'],
    onSuccess: () => { setDialog(null); void q.refetch(); },
  };
  const refund = useMutation(() => api().payments.refund(id, keepSeat, note.trim()), { ...opts, onSuccess: () => { opts.onSuccess(); toast('refund requested — Razorpay usually takes 5–7 days'); } });
  const retry = useMutation(() => api().payments.retry(id), { ...opts, onSuccess: () => { opts.onSuccess(); toast('retrying the refund'); }, onError: toastError });
  const mark = useMutation(() => api().payments.markRefunded(id, refundId.trim() || null, note.trim()), { ...opts, onSuccess: () => { opts.onSuccess(); toast('marked as refunded'); } });
  const attach = useMutation(() => api().payments.attach(id, bookingId.trim()), { ...opts, onSuccess: () => { opts.onSuccess(); toast('attached to the booking'); } });
  const canRefund = can('refunds.write');

  return (
    <Drawer
      open
      onClose={onClose}
      title={p ? inr(p.amount_paise) : 'payment'}
      sub={p ? <><StatusPill status={p.status} /> · {dayTime(p.created_at)}</> : null}
      footer={p && canRefund ? (
        <>
          {p.status === 'captured' ? <Button variant="danger" onClick={() => { setKeepSeat(false); setNote(''); setDialog('refund'); }}>refund…</Button> : null}
          {p.status === 'refund_failed' ? <Button onClick={() => setDialog('retry')} icon="refresh">retry refund</Button> : null}
          {p.status === 'refund_failed' || p.status === 'refund_pending' ? <Button onClick={() => { setNote(''); setRefundId(''); setDialog('mark'); }}>mark refunded…</Button> : null}
          {!p.booking_id && p.status === 'captured' ? <Button onClick={() => { setBookingId(''); setDialog('attach'); }}>attach to booking…</Button> : null}
        </>
      ) : null}
    >
      {!p ? (q.error ? <ErrorState error={q.error} /> : <Skeleton rows={8} />) : (
        <>
          {p.needs_attention ? <Notice tone="bad" title="needs a look">{p.status === 'refund_failed' ? `the refund failed: ${p.refund_error ?? 'no reason given'}` : !p.booking_id ? 'this payment isn\'t linked to a booking' : 'stuck refunding'}</Notice> : null}
          <Facts
            items={[
              ['payment', <><Copy value={p.rzp_payment_id} /> <a class="ext" href={rzpUrl(p.rzp_payment_id)} target="_blank" rel="noopener noreferrer">Razorpay ↗</a></>],
              p.rzp_order_id ? ['order', <Copy value={p.rzp_order_id} />] : null,
              ['amount', inr(p.amount_paise)],
              ['person', p.person ? (can('users.read') ? <a href={href(`/people/${p.person.user_id}`)}>{p.person.display_name ?? p.person.email}</a> : p.person.display_name) : '—'],
              ['email', p.person?.email],
              ['event', p.event ? <a href={href(`/events/${p.event.id}`)}>{p.event.title}</a> : '—'],
              ['booking', p.booking ? <a href={href('/bookings', { id: p.booking.id })}>{p.booking.status}</a> : 'not linked'],
              p.refund_reason ? ['refund reason', REASON_LABEL[p.refund_reason] ?? p.refund_reason] : null,
              p.refund_id ? ['refund', <Copy value={p.refund_id} />] : null,
              p.refunded_at ? ['refunded', dayTime(p.refunded_at)] : null,
              p.refund_attempt ? ['attempts', num(p.refund_attempt)] : null,
              p.requested_by_email ? ['requested by', p.requested_by_email] : null,
              p.refund_note ? ['note', p.refund_note] : null,
            ]}
          />
        </>
      )}
      {p ? (
        <>
          <ConfirmDialog
            open={dialog === 'refund'}
            onClose={() => setDialog(null)}
            onConfirm={() => { if (note.trim().length >= 3) void refund.run(undefined); }}
            busy={refund.pending}
            danger
            typed="refund"
            title={`refund ${inr(p.amount_paise)}?`}
            confirmLabel="refund in full"
          >
            <p>a full refund through Razorpay{testMode.value ? ' (test mode: no real money)' : ''}. partial refunds: do them in the Razorpay dashboard.</p>
            {p.booking?.status === 'confirmed' ? <Checkbox label="let them keep the seat" checked={keepSeat} onChange={setKeepSeat} hint="a goodwill refund; otherwise the seat is cancelled and goes back on sale" /> : null}
            <TextArea label="why (hq only)" required value={note} onValue={setNote} maxLength={300} rows={2} />
            {refund.error ? <p class="field-error">{errorText(refund.error)}</p> : null}
          </ConfirmDialog>
          <ConfirmDialog open={dialog === 'retry'} onClose={() => setDialog(null)} onConfirm={() => void retry.run(undefined)} busy={retry.pending} title="retry the refund?" confirmLabel="retry">
            <p>Razorpay gets a fresh request (a new attempt number, so it can't refund twice).</p>
          </ConfirmDialog>
          <Modal
            open={dialog === 'mark'}
            onClose={() => setDialog(null)}
            title="mark as refunded"
            size="sm"
            footer={<><Button variant="ghost" onClick={() => setDialog(null)}>cancel</Button><Button variant="primary" busy={mark.pending} disabled={note.trim().length < 3} onClick={() => void mark.run(undefined)}>mark refunded</Button></>}
          >
            <p class="muted">only when the money really went back (you refunded in the Razorpay dashboard, or by bank transfer).</p>
            <TextField label="Razorpay refund id" optional value={refundId} onValue={setRefundId} placeholder="rfnd_…" />
            <TextArea label="what happened" required value={note} onValue={setNote} maxLength={300} rows={2} />
            {mark.error ? <p class="field-error">{errorText(mark.error)}</p> : null}
          </Modal>
          <Modal
            open={dialog === 'attach'}
            onClose={() => setDialog(null)}
            title="attach to a booking"
            size="sm"
            footer={<><Button variant="ghost" onClick={() => setDialog(null)}>cancel</Button><Button variant="primary" busy={attach.pending} disabled={!/^[0-9a-f-]{36}$/i.test(bookingId.trim())} onClick={() => void attach.run(undefined)}>attach</Button></>}
          >
            <p class="muted">a payment Razorpay sent us that we couldn't match. paste the booking id (from bookings); the seat is confirmed if it's still free, otherwise the payment is refunded.</p>
            <TextField label="booking id" value={bookingId} onValue={setBookingId} placeholder="xxxxxxxx-xxxx-…" />
            {attach.error ? <p class="field-error">{errorText(attach.error)}</p> : null}
          </Modal>
        </>
      ) : null}
    </Drawer>
  );
}

export function Payments() {
  const qp = queryOf(route.value);
  const tab = qp.tab ?? 'all';
  const statusFilter = tab === 'refunds' ? undefined : qp.status;
  const params = {
    status: statusFilter, reason: qp.reason, q: qp.q, attention: tab === 'attention' ? 'true' : undefined, limit: 50,
  };
  const page = usePaged<AdminPaymentDTO>(`payments?${JSON.stringify(params)}&tab=${tab}`, (cursor) => api().payments.list({ ...params, cursor }));
  const summary = useQuery('payments/summary', () => api().payments.summary());
  const s = summary.data;
  const rows = tab === 'refunds' ? page.items?.filter((p) => p.status === 'refund_due' || p.status === 'refund_pending' || p.status === 'refund_failed') : page.items;

  const exportCsv = async () => {
    try {
      download('payments.csv', await api().payments.csv({ status: params.status, reason: params.reason, q: params.q, attention: params.attention }));
    } catch (err) {
      toastError(err);
    }
  };

  const cols: Column<AdminPaymentDTO>[] = [
    { key: 'when', label: 'when', fixed: true, sort: (p) => p.created_at, csv: (p) => p.created_at, render: (p) => <span class="cell-main"><span>{dayTime(p.created_at)}</span><span class="cell-sub">{p.rzp_payment_id}</span></span> },
    { key: 'amount', label: 'amount', align: 'right', sort: (p) => p.amount_paise, render: (p) => inr(p.amount_paise) },
    { key: 'status', label: 'status', sort: (p) => p.status, render: (p) => <>{p.needs_attention ? <Pill tone="bad" icon="alert">look</Pill> : null} <StatusPill status={p.status} /></> },
    { key: 'person', label: 'person', sort: (p) => p.person?.display_name ?? '', render: (p) => p.person?.display_name ?? p.person?.email ?? '—' },
    { key: 'event', label: 'event', sort: (p) => p.event?.title ?? '', render: (p) => p.event?.title ?? <span class="muted">not linked</span> },
    { key: 'reason', label: 'refund reason', render: (p) => (p.refund_reason ? REASON_LABEL[p.refund_reason] ?? p.refund_reason : '—'), hidden: tab === 'all' },
    { key: 'refunded', label: 'refunded', render: (p) => (p.refunded_at ? rel(p.refunded_at) : '—'), hidden: true },
  ];

  return (
    <>
      <PageHeader
        title="payments"
        sub={testMode.value ? 'Razorpay is in test mode: no real money moves.' : 'Razorpay payments and refunds.'}
        actions={can('data.export') ? <Button icon="download" onClick={() => void exportCsv()}>export csv</Button> : null}
      />
      <div class="tiles">
        {s ? (
          <>
            <StatTile label="taken" value={inr(s.gross_paise)} hint={`${num(s.payments)} payments`} />
            <StatTile label="refunded" value={inr(s.refunded_paise)} hint={`${num(s.refunds)} refunds`} />
            <StatTile label="net" value={inr(s.net_paise)} />
            <StatTile label="refunding now" value={inr(s.refunding_paise)} hint={s.failed_paise ? `${inr(s.failed_paise)} failed` : 'none failed'} />
          </>
        ) : summary.error ? <ErrorState error={summary.error} compact /> : <Skeleton rows={2} />}
      </div>
      <Tabs
        label="payment views"
        active={tab}
        onChange={(t) => setQuery({ tab: t === 'all' ? null : t, status: null })}
        tabs={[
          { key: 'all', label: 'all payments' },
          { key: 'attention', label: 'needs a look', count: s?.attention ?? null },
          { key: 'refunds', label: 'refund queue' },
        ]}
      />
      <FilterBar>
        <SearchInput value={qp.q ?? ''} onValue={(v) => setQuery({ q: v || null })} placeholder="pay_…, order_…, rfnd_… or email" label="search payments" />
        {tab === 'all' ? <FilterSelect label="status" value={(qp.status ?? '') as (typeof PAYMENT_STATUSES)[number] | ''} onValue={(v) => setQuery({ status: v || null })} options={PAYMENT_STATUSES.map((x) => ({ value: x, label: x.replace(/_/g, ' ') }))} /> : null}
        <FilterSelect label="refund reason" value={(qp.reason ?? '') as (typeof REFUND_REASONS)[number] | ''} onValue={(v) => setQuery({ reason: v || null })} options={REFUND_REASONS.map((r) => ({ value: r, label: REASON_LABEL[r] ?? r }))} />
      </FilterBar>
      <DataTable
        label="payments"
        columns={cols}
        rows={rows}
        rowKey={(p) => p.id}
        onRowClick={(p) => setQuery({ id: p.id })}
        loading={page.loading}
        refreshing={page.refreshing}
        error={page.error}
        onRetry={() => void page.refetch()}
        hasMore={page.hasMore}
        loadingMore={page.loadingMore}
        onLoadMore={() => void page.loadMore()}
        rowClass={(p) => (p.needs_attention ? 'is-flagged' : undefined)}
        empty={<EmptyState title={tab === 'attention' ? 'nothing needs a look' : 'no payments match'} froggy={tab === 'attention'} />}
      />
      {qp.id ? <PaymentDrawer key={qp.id} id={qp.id} loaded={page.items?.find((p) => p.id === qp.id)} onClose={() => setQuery({ id: null })} /> : null}
    </>
  );
}
