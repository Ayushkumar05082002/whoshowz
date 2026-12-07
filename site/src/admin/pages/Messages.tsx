/**
 * Messages: everything whoShowz sends by email and WhatsApp. The outbox (what went out, what
 * didn't and why), announcements (one message to many), and templates (the words each automatic
 * message uses). Channel health on top: is it sending, and are receipts coming back?
 */
import type { MessageStatsDTO } from '@shared/admin-contract.ts';
import { num, rel } from '../format.ts';
import { useQuery, type QueryResult } from '../query.ts';
import { href, queryOf, route, setQuery } from '../router.ts';
import { api } from '../session.ts';
import { StatTile } from '../ui/charts.tsx';
import { ErrorState, Notice, PageHeader, Skeleton } from '../ui/core.tsx';
import { Tabs } from '../ui/overlay.tsx';
import { Announcements } from './messages/Announcements.tsx';
import { Outbox } from './messages/Outbox.tsx';
import { Templates } from './messages/Templates.tsx';

const H = 3_600_000;

function sum(counts: Partial<Record<string, number>> | undefined, ...keys: string[]): number {
  return keys.reduce((n, k) => n + (counts?.[k] ?? 0), 0);
}

function Health({ q }: { q: QueryResult<MessageStatsDTO> }) {
  const s = q.data;
  if (!s) return <div class="tiles">{q.error ? <ErrorState error={q.error} compact onRetry={() => void q.refetch()} /> : <Skeleton rows={2} />}</div>;
  const email = s.week.email;
  const wa = s.week.whatsapp;
  const emailSent = sum(email, 'sent', 'delivered', 'read');
  const emailDelivered = sum(email, 'delivered', 'read');
  const waSent = sum(wa, 'sent', 'delivered', 'read');
  const now = Date.now();
  const receipt = s.receipts.resend?.at ? Date.parse(s.receipts.resend.at) : null;
  const silent = s.channels.email && emailSent > 0 && (!receipt || now - receipt > 48 * H);
  const backlog = s.oldest_pending_at && now - Date.parse(s.oldest_pending_at) > 30 * 60_000;
  return (
    <>
      {!s.channels.email ? (
        <Notice tone="warn" title="email isn't set up on this server">
          messages wait in the outbox until the email key is set (settings → system shows what's missing). nothing is lost.
        </Notice>
      ) : null}
      {silent ? (
        <Notice tone="warn" title="no delivery receipts lately">
          emails are going out but Resend hasn't reported back in 2 days: check the webhook to /v1/webhooks/resend. without it, bounces aren't caught.
        </Notice>
      ) : null}
      {backlog ? (
        <Notice tone="bad" title="messages are stuck">
          {num(s.pending)} waiting, the oldest since {rel(s.oldest_pending_at)}. the sender runs every minute: check settings → system for the job.
        </Notice>
      ) : null}
      <div class="tiles">
        <StatTile
          label="email · 7 days"
          value={num(emailSent)}
          hint={emailSent ? `${Math.round((emailDelivered / emailSent) * 100)}% delivered${email?.failed ? ` · ${num(email.failed)} failed` : ''}` : 'none sent'}
          href={href('/messages', { channel: 'email' })}
        />
        <StatTile
          label="WhatsApp · 7 days"
          value={s.channels.whatsapp ? num(waSent) : '—'}
          hint={!s.channels.whatsapp ? 'not set up yet' : s.quiet_now ? 'quiet hours now: messages wait till morning' : wa?.read ? `${num(wa.read)} read` : 'sending'}
          href={s.channels.whatsapp ? href('/messages', { channel: 'whatsapp' }) : undefined}
        />
        <StatTile
          label="waiting to send"
          value={num(s.pending)}
          hint={s.oldest_pending_at ? `oldest ${rel(s.oldest_pending_at)}` : 'nothing due'}
          href={href('/messages', { status: 'pending' })}
        />
        <StatTile
          label="failed · 24 h"
          value={num(s.failed_24h)}
          hint={s.suppressed ? `${num(s.suppressed)} addresses blocked after bounces` : 'no bounces on file'}
          href={href('/messages', { status: 'failed' })}
        />
      </div>
    </>
  );
}

export function Messages() {
  const qp = queryOf(route.value);
  const tab = qp.tab ?? 'outbox';
  const stats = useQuery('messages/stats', () => api().messages.stats());
  return (
    <>
      <PageHeader title="messages" sub="email and WhatsApp: what's going out, announcements, and the words each message uses." />
      <Health q={stats} />
      <Tabs
        label="messages"
        active={tab}
        onChange={(t) => setQuery({
          tab: t === 'outbox' ? null : t, id: null, status: null, channel: null, template: null, q: null, campaign: null, event: null, user: null, template_key: null,
        })}
        tabs={[
          { key: 'outbox', label: 'outbox', count: stats.data?.failed_24h || null },
          { key: 'announcements', label: 'announcements' },
          { key: 'templates', label: 'templates' },
        ]}
      />
      <div class="tabpanel" role="tabpanel" aria-labelledby={`tab-${tab}`}>
        {tab === 'outbox' ? <Outbox /> : null}
        {tab === 'announcements' ? <Announcements stats={stats.data} /> : null}
        {tab === 'templates' ? <Templates stats={stats.data} /> : null}
      </div>
    </>
  );
}
