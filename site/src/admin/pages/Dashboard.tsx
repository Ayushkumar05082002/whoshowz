/** Today at a glance: headline numbers, what needs a person, what's coming up, what just happened. */
import type { DashboardDTO } from '@shared/admin-contract.ts';
import { compact, day, dayTime, inr, inrCompact, num, pct, rel, shortDay } from '../format.ts';
import { useQuery } from '../query.ts';
import { href } from '../router.ts';
import { api, can, city, me } from '../session.ts';
import { ColumnChart, LineChart, StatTile, useMinuteTick } from '../ui/charts.tsx';
import { Card, EmptyState, ErrorState, LinkButton, PageHeader, Pill, SeatBar, Skeleton } from '../ui/core.tsx';
import { Icon } from '../ui/icons.tsx';
import { formatName, useFormats } from './common.tsx';

function greeting(): string {
  const h = Number(new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', hour: 'numeric', hour12: false }).format(new Date()));
  return h < 5 ? 'up late' : h < 12 ? 'good morning' : h < 17 ? 'good afternoon' : 'good evening';
}

function Attention({ d }: { d: DashboardDTO }) {
  const now = useMinuteTick();
  const a = d.attention;
  const items: preact.JSX.Element[] = [];
  for (const p of a.pods_pending) {
    items.push(
      <li key={`pod-${p.id}`} class={`att${p.urgent ? ' is-urgent' : ''}`}>
        <Pill tone={p.urgent ? 'bad' : 'warn'} icon="pods">{p.pods === 'none' ? 'no pods' : 'pods in draft'}</Pill>
        <a href={href(`/pods/${p.id}`)} class="att-title">{p.title}</a>
        <span class="att-meta">venue drops {rel(p.venue_reveal_at, now)}</span>
      </li>,
    );
  }
  for (const e of a.below_min) {
    items.push(
      <li key={`min-${e.id}`} class="att">
        <Pill tone="warn" icon="alert">below minimum</Pill>
        <a href={href(`/events/${e.id}`)} class="att-title">{e.title}</a>
        <span class="att-meta">{e.confirmed}/{e.min_seats} seats · booking closes {rel(e.booking_closes_at, now)}</span>
      </li>,
    );
  }
  if (a.payments) {
    items.push(
      <li key="pay" class="att">
        <Pill tone="bad" icon="wallet">payments</Pill>
        <a href={href('/payments', { tab: 'attention' })} class="att-title">{a.payments} payment{a.payments === 1 ? '' : 's'} need a look</a>
        <span class="att-meta">failed refunds, unmatched payments</span>
      </li>,
    );
  }
  for (const e of a.attendance) {
    items.push(
      <li key={`att-${e.id}`} class="att">
        <Pill tone="info" icon="check">attendance</Pill>
        <a href={href(`/events/${e.id}`, { tab: 'guests' })} class="att-title">{e.title}</a>
        <span class="att-meta">{dayTime(e.starts_at)} · not taken yet</span>
      </li>,
    );
  }
  if (a.notifications) {
    items.push(
      <li key="msg" class="att">
        <Pill tone="bad" icon="megaphone">messages</Pill>
        <a href={href('/messages', { status: 'failed' })} class="att-title">{a.notifications} message{a.notifications === 1 ? '' : 's'} failed</a>
        <span class="att-meta">last 24 hours</span>
      </li>,
    );
  }
  if (a.messages_stuck) {
    items.push(
      <li key="msg-stuck" class="att">
        <Pill tone="bad" icon="clock">sender</Pill>
        <a href={href('/messages', { status: 'pending' })} class="att-title">{a.messages_stuck} message{a.messages_stuck === 1 ? '' : 's'} stuck</a>
        <span class="att-meta">due over 30 min ago: is the sender running?</span>
      </li>,
    );
  }
  return (
    <Card title="needs attention" class="span-2">
      {items.length ? <ul class="att-list">{items}</ul> : <EmptyState title="all clear" froggy>nothing needs a person right now.</EmptyState>}
    </Card>
  );
}

export function Dashboard() {
  const c = city.value;
  const q = useQuery(`dashboard?city=${c ?? ''}`, () => api().dashboard(c));
  const formats = useFormats();
  const d = q.data;
  const name = me.value?.staff.email?.split('@')[0] ?? '';

  return (
    <>
      <PageHeader
        title="dashboard"
        sub={`${greeting()}${name ? `, ${name}` : ''}. ${c ? 'one city' : 'all cities'} · ${day(new Date().toISOString())}`}
        actions={can('events.write') ? <LinkButton href="#/events/new" variant="primary" icon="plus">new event</LinkButton> : null}
      />
      {q.error && !d ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> : null}
      {!d && !q.error ? <Skeleton rows={6} height={22} /> : null}
      {d ? (
        <div class={`dash${q.refreshing ? ' is-refreshing' : ''}`}>
          <div class="tiles">
            <StatTile
              label="people with accounts"
              value={compact(d.kpis.members.value ?? 0)}
              delta={{ current: d.kpis.members.current, previous: d.kpis.members.previous, period: 'last week' }}
              hint={`${num(d.kpis.members.current)} new in 7 days`}
              trend={d.series.map((s) => s.members)}
              href={can('users.read') ? '#/people' : undefined}
            />
            <StatTile
              label="quizzes finished · 7 days"
              value={num(d.kpis.quiz_completions.current)}
              delta={{ ...d.kpis.quiz_completions, period: 'last week' }}
              trend={d.series.map((s) => s.quiz)}
            />
            <StatTile
              label="seats booked · 7 days"
              value={num(d.kpis.seats_booked.current)}
              delta={{ ...d.kpis.seats_booked, period: 'last week' }}
              trend={d.series.map((s) => s.seats)}
              href={can('bookings.read') ? '#/bookings' : undefined}
            />
            {d.kpis.net_revenue_paise ? (
              <StatTile
                label="net revenue · 30 days"
                value={inr(d.kpis.net_revenue_paise.current)}
                delta={{ ...d.kpis.net_revenue_paise, period: 'previous 30 days' }}
                trend={d.series.map((s) => s.net_paise ?? 0)}
                href="#/payments"
              />
            ) : null}
            <StatTile
              label="upcoming events"
              value={num(d.kpis.upcoming.events)}
              hint={`${num(d.kpis.upcoming.seats)} of ${num(d.kpis.upcoming.capacity)} seats taken · ${pct(d.kpis.upcoming.avg_fill)} full`}
              href="#/events?when=upcoming"
            />
          </div>

          <div class="dash-grid">
            <Attention d={d} />

            <div class="span-2 chart-pair">
              <ColumnChart title="seats booked per day" sub="last 14 days, IST" data={d.series.map((s) => ({ x: s.day, y: s.seats }))} fmt={(n) => num(n)} xFmt={(x) => shortDay(`${x}T12:00:00+05:30`)} height={180} />
              <LineChart title="quizzes finished per day" sub="last 14 days, IST" data={d.series.map((s) => ({ x: s.day, y: s.quiz }))} fmt={(n) => num(n)} xFmt={(x) => shortDay(`${x}T12:00:00+05:30`)} height={180} />
              {d.kpis.net_revenue_paise ? (
                <ColumnChart title="net revenue per day" sub="payments minus refunds, last 14 days" data={d.series.map((s) => ({ x: s.day, y: s.net_paise ?? 0 }))} fmt={inrCompact} xFmt={(x) => shortDay(`${x}T12:00:00+05:30`)} height={180} color={1} />
              ) : null}
            </div>

            <Card title="coming up" actions={<a class="card-link" href="#/events?when=upcoming">all events <Icon name="arrowRight" size={14} /></a>} pad={false}>
              {d.upcoming.length ? (
                <ul class="upcoming">
                  {d.upcoming.map((e) => (
                    <li key={e.id}>
                      <a href={href(`/events/${e.id}`)} class="upcoming-row">
                        <span class="upcoming-when">
                          <b>{shortDay(e.starts_at)}</b>
                          <span>{dayTime(e.starts_at).split(' · ')[1]}</span>
                        </span>
                        <span class="upcoming-main">
                          <span class="upcoming-title">{e.title}</span>
                          <span class="upcoming-meta">
                            {formatName(e.format, formats.data)} · {e.kind}
                            {e.kind === 'matched' ? (e.pods === 'final' ? ' · pods final' : e.pods === 'draft' ? ' · pods in draft' : ' · no pods yet') : ''}
                          </span>
                        </span>
                        <SeatBar confirmed={e.confirmed} held={e.held} capacity={e.capacity} min={e.min_seats} />
                      </a>
                    </li>
                  ))}
                </ul>
              ) : (
                <EmptyState title="nothing scheduled">publish an event and it shows up here.</EmptyState>
              )}
            </Card>

            <Card title="activity" pad={false}>
              {d.activity.length ? (
                <ul class="feed">
                  {d.activity.map((a) => (
                    <li key={`${a.kind}-${a.id}`} class="feed-item">
                      <span class={`feed-dot k-${a.kind}`} aria-hidden="true">
                        <Icon name={a.kind === 'booking' ? 'ticket' : a.kind === 'quiz' ? 'sparkle' : 'shield'} size={14} />
                      </span>
                      <span class="feed-text">
                        {a.kind === 'staff' ? (
                          <>
                            <b>{a.who ?? 'staff'}</b> {a.summary ?? a.what}
                          </>
                        ) : a.kind === 'booking' ? (
                          <>
                            {a.user_id && can('users.read') ? <a href={href(`/people/${a.user_id}`)}>{a.who ?? 'someone'}</a> : <b>{a.who ?? 'someone'}</b>} booked <b>{a.what}</b>
                          </>
                        ) : (
                          <>
                            {a.user_id && can('users.read') ? <a href={href(`/people/${a.user_id}`)}>{a.who ?? 'someone'}</a> : <b>{a.who ?? 'someone'}</b>} finished the quiz{a.what ? <> · {a.what}</> : null}
                          </>
                        )}
                      </span>
                      <time class="feed-time" dateTime={a.at} title={dayTime(a.at)}>{rel(a.at)}</time>
                    </li>
                  ))}
                </ul>
              ) : (
                <EmptyState title="quiet so far" froggy={false} />
              )}
            </Card>
          </div>
        </div>
      ) : null}
    </>
  );
}
