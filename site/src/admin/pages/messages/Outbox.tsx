/** Every message: queued, sent, delivered, failed or skipped (and why), with a preview and retry. */
import { CHANNELS, NOTIFICATION_STATUSES, type NotificationDTO, type TemplateDTO } from '@shared/admin-contract.ts';
import { dayTime, num, rel } from '../../format.ts';
import { useMutation, usePaged, useQuery } from '../../query.ts';
import { href, queryOf, route, setQuery } from '../../router.ts';
import { api, can } from '../../session.ts';
import { Button, Copy, EmptyState, ErrorState, Facts, Notice, Pill, Skeleton, StatusPill, toast, toastError } from '../../ui/core.tsx';
import { FilterSelect, SearchInput } from '../../ui/form.tsx';
import { Drawer } from '../../ui/overlay.tsx';
import { DataTable, FilterBar, type Column } from '../../ui/table.tsx';
import { Icon } from '../../ui/icons.tsx';
import { EmailPreview, WhatsAppPreview } from './preview.tsx';

export const SKIP_TEXT: Record<string, string> = {
  no_address: 'no email or WhatsApp number on the account',
  suppressed: 'the address bounced or complained before',
  unsubscribed: 'they unsubscribed from announcements',
  no_consent: 'they didn\'t opt in to news',
  opted_out: 'they replied STOP on WhatsApp',
  channel_off: 'this channel was switched off for the message',
  too_late: 'the event had started (or isn\'t on any more)',
  seat_gone: 'their seat was let go or cancelled',
  expired: 'it waited more than 3 days to send',
  cancelled: 'the announcement was stopped',
  suspended: 'the account is suspended',
};

export const STATUS_HINT: Record<string, string> = {
  queued: 'waiting to send', sending: 'being sent now', sent: 'handed to the provider', delivered: 'reached their inbox / phone',
  read: 'read on WhatsApp', failed: 'didn\'t send', skipped: 'not sent on purpose',
};

export const channelLabel = (c: string) => (c === 'whatsapp' ? 'WhatsApp' : 'email');
export const ChannelIcon = ({ channel }: { channel: string }) => <Icon name={channel === 'whatsapp' ? 'chat' : 'mail'} size={15} label={channelLabel(channel)} />;

function MessageDrawer({ n, templates, onClose }: { n: NotificationDTO; templates: TemplateDTO[] | undefined; onClose: () => void }) {
  const t = templates?.find((x) => x.key === n.template);
  const camp = useQuery(n.campaign ? `campaigns/${n.campaign.id}` : null, () => api().campaigns.get(n.campaign!.id));
  const retry = useMutation(() => api().messages.retry(n.id), {
    invalidates: ['notifications', 'messages', 'dashboard'],
    onSuccess: () => { toast('queued again: it goes out within a minute'); onClose(); },
    onError: toastError,
  });
  const subject = camp.data?.channels.includes('email') ? camp.data.subject : t?.email_subject ?? '';
  const body = camp.data?.channels.includes('email') ? camp.data.body : t?.email_body ?? '';
  return (
    <Drawer
      open
      wide
      onClose={onClose}
      title={n.template_label ?? n.template}
      sub={<><StatusPill status={n.status} /> · {channelLabel(n.channel)} · {dayTime(n.created_at)}</>}
      footer={can('notifications.send') && (n.status === 'failed' || n.status === 'skipped') ? (
        <>
          <span class="grow" />
          <Button variant="primary" icon="refresh" busy={retry.pending} onClick={() => void retry.run(undefined)}>send again</Button>
        </>
      ) : null}
    >
      {n.status === 'failed' ? <Notice tone="bad" title="didn't send">{n.error ?? 'no reason given'}</Notice> : null}
      {n.status === 'skipped' ? <Notice tone="info" title="skipped on purpose">{SKIP_TEXT[n.skip_reason ?? ''] ?? n.skip_reason}</Notice> : null}
      <Facts
        items={[
          ['to', <>{can('users.read') ? <a href={href(`/people/${n.user.id}`)}>{n.user.name ?? 'no name'}</a> : n.user.name ?? 'someone'} <span class="muted">{n.user.to ?? 'no address'}</span></>],
          ['status', <>{STATUS_HINT[n.status] ?? n.status}{n.attempts > 1 ? ` · ${n.attempts} tries` : ''}</>],
          n.event ? ['event', <a href={href(`/events/${n.event.id}`)}>{n.event.title}</a>] : null,
          n.campaign ? ['announcement', <a href={href('/messages', { tab: 'announcements', campaign: n.campaign.id })}>{n.campaign.title}</a>] : null,
          ['why they got it', n.consent === 'marketing' ? 'opted in to news' : n.consent === 'waitlist' ? 'on a city waitlist' : 'about their own account or seat'],
          n.status === 'queued' ? ['goes out', rel(n.scheduled_for)] : null,
          n.sent_at ? ['sent', dayTime(n.sent_at)] : null,
          n.delivered_at ? [n.status === 'read' ? 'read' : 'delivered', dayTime(n.delivered_at)] : null,
          n.provider_id ? ['provider id', <Copy value={n.provider_id} />] : null,
        ]}
      />
      <h3 class="drawer-h3">what it says</h3>
      {!t ? <Skeleton rows={4} /> : n.channel === 'email' ? (
        <EmailPreview subject={subject} body={body} vars={n.vars} consent={n.consent} />
      ) : (
        <WhatsAppPreview template={t.wa_template} language={t.wa_language} params={t.wa_params} vars={n.vars} />
      )}
      <p class="hint">shown with today's wording; links and the footer are filled in when it's sent.</p>
    </Drawer>
  );
}

export function Outbox() {
  const qp = queryOf(route.value);
  const params = {
    status: qp.status, channel: qp.channel, template: qp.template, q: qp.q, campaign: qp.campaign, event: qp.event, user: qp.user, limit: 50,
  };
  const page = usePaged<NotificationDTO>(`notifications?${JSON.stringify(params)}`, (cursor) => api().messages.list({ ...params, cursor }));
  const templates = useQuery('templates', () => api().templates.list());
  const open = qp.id ? page.items?.find((n) => n.id === qp.id) : undefined;
  const filtered = Object.entries(params).some(([k, v]) => k !== 'limit' && v);

  const cols: Column<NotificationDTO>[] = [
    { key: 'when', label: 'when', fixed: true, sort: (n) => n.created_at, csv: (n) => n.created_at, render: (n) => <span class="cell-main"><span>{rel(n.created_at)}</span><span class="cell-sub">{dayTime(n.created_at)}</span></span> },
    { key: 'to', label: 'to', sort: (n) => n.user.name ?? '', csv: (n) => n.user.to, render: (n) => <span class="cell-main"><span class="cell-title">{n.user.name ?? 'no name'}</span><span class="cell-sub">{n.user.to ?? 'no address'}</span></span> },
    { key: 'message', label: 'message', sort: (n) => n.template, csv: (n) => n.template, render: (n) => <span class="cell-main"><span>{n.template_label ?? n.template}</span><span class="cell-sub">{n.campaign?.title ?? n.event?.title ?? ''}</span></span> },
    { key: 'channel', label: 'channel', sort: (n) => n.channel, render: (n) => <span class="chan"><ChannelIcon channel={n.channel} /> {channelLabel(n.channel)}</span> },
    {
      key: 'status', label: 'status', sort: (n) => n.status, csv: (n) => n.skip_reason ? `${n.status}: ${n.skip_reason}` : n.status,
      render: (n) => (
        <span class="cell-main">
          <span><StatusPill status={n.status} /></span>
          {n.status === 'skipped' ? <span class="cell-sub">{(n.skip_reason ?? '').replace(/_/g, ' ')}</span> : null}
          {n.status === 'failed' ? <span class="cell-sub clip" title={n.error ?? ''}>{n.error}</span> : null}
          {n.status === 'queued' && Date.parse(n.scheduled_for) > Date.now() ? <span class="cell-sub">{rel(n.scheduled_for)}</span> : null}
        </span>
      ),
    },
    { key: 'attempts', label: 'tries', align: 'right', hidden: true, sort: (n) => n.attempts, render: (n) => num(n.attempts) },
  ];

  return (
    <>
      <FilterBar>
        <SearchInput value={qp.q ?? ''} onValue={(v) => setQuery({ q: v || null })} placeholder="name, email or provider id" label="search messages" />
        <FilterSelect
          label="status"
          value={(qp.status ?? '') as string}
          onValue={(v) => setQuery({ status: v || null })}
          options={[{ value: 'pending', label: 'waiting to send' }, ...NOTIFICATION_STATUSES.map((s) => ({ value: s, label: s }))]}
        />
        <FilterSelect label="channel" value={(qp.channel ?? '') as string} onValue={(v) => setQuery({ channel: v || null })} options={CHANNELS.map((c) => ({ value: c, label: channelLabel(c) }))} />
        <FilterSelect
          label="message"
          value={(qp.template ?? '') as string}
          onValue={(v) => setQuery({ template: v || null })}
          options={(templates.data ?? []).map((t) => ({ value: t.key, label: t.label }))}
        />
        {qp.campaign || qp.event || qp.user ? (
          <Pill tone="info" icon="filter">
            {qp.campaign ? 'one announcement' : qp.event ? 'one event' : 'one person'}{' '}
            <button type="button" class="pill-x" aria-label="clear" onClick={() => setQuery({ campaign: null, event: null, user: null })}>×</button>
          </Pill>
        ) : null}
      </FilterBar>
      <DataTable
        label="messages"
        columns={cols}
        rows={page.items}
        rowKey={(n) => n.id}
        onRowClick={(n) => setQuery({ id: n.id })}
        loading={page.loading}
        refreshing={page.refreshing}
        error={page.error}
        onRetry={() => void page.refetch()}
        hasMore={page.hasMore}
        loadingMore={page.loadingMore}
        onLoadMore={() => void page.loadMore()}
        csvName="messages.csv"
        rowClass={(n) => (n.status === 'failed' ? 'is-flagged' : undefined)}
        empty={<EmptyState title={filtered ? 'no messages match' : 'nothing sent yet'} froggy={!filtered}>{filtered ? null : 'bookings, venue drops and announcements show up here as they go out.'}</EmptyState>}
      />
      {qp.id ? (open ? (
        <MessageDrawer key={open.id} n={open} templates={templates.data} onClose={() => setQuery({ id: null })} />
      ) : page.error ? <ErrorState error={page.error} /> : null) : null}
    </>
  );
}
