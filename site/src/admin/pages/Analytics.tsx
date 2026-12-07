/**
 * How the platform is doing over a period: acquisition, the booking funnel, events, attendance,
 * revenue and audience. One filter row (range, then city) scopes everything below it.
 */
import { useState } from 'preact/hooks';
import type { AnalyticsDTO } from '@shared/admin-contract.ts';
import { AGE_LABEL, GENDER_LABEL, REASON_LABEL, SOURCE_LABEL, TABLE_PREF_LABEL, inr, inrCompact, istDate, istStart, num, pct, shortDay } from '../format.ts';
import { useQuery } from '../query.ts';
import { href, queryOf, route, setQuery } from '../router.ts';
import { api, city } from '../session.ts';
import { BarList, ColumnChart, LineChart, SegmentedBar, StatTile } from '../ui/charts.tsx';
import { Card, ErrorState, PageHeader, Skeleton } from '../ui/core.tsx';
import { formatName, useFormats } from './common.tsx';

const DAY = 86_400_000;
const PRESETS = [
  { key: '7d', label: 'last 7 days', days: 7 },
  { key: '30d', label: 'last 30 days', days: 30 },
  { key: '90d', label: 'last 90 days', days: 90 },
  { key: 'mtd', label: 'this month', days: 0 },
] as const;
const WEEKDAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];

function rangeOf(q: Record<string, string>): { from: string; to: string; label: string } {
  const today = istDate(Date.now());
  const tomorrow = istDate(Date.now() + DAY);
  if (q.from && q.to && /^\d{4}-\d{2}-\d{2}$/.test(q.from) && /^\d{4}-\d{2}-\d{2}$/.test(q.to)) {
    return { from: istStart(q.from), to: istStart(istDate(Date.parse(istStart(q.to)) + DAY)), label: `${shortDay(istStart(q.from))} – ${shortDay(istStart(q.to))}` };
  }
  const p = PRESETS.find((x) => x.key === (q.range ?? '30d')) ?? PRESETS[1];
  if (p.key === 'mtd') return { from: istStart(`${today.slice(0, 8)}01`), to: istStart(tomorrow), label: p.label };
  return { from: istStart(istDate(Date.now() - (p.days - 1) * DAY)), to: istStart(tomorrow), label: p.label };
}

const dayLabel = (x: string) => shortDay(`${x}T12:00:00+05:30`);

function Sections({ a }: { a: AnalyticsDTO }) {
  const formats = useFormats();
  const f = a.funnel;
  const acq = a.acquisition;
  const ev = a.events;
  return (
    <>
      <h2 class="section-h">acquisition</h2>
      <div class="tiles">
        <StatTile label="started the quiz" value={num(acq.totals.quiz_started)} />
        <StatTile label="finished it" value={num(acq.totals.quiz_submitted)} hint={`${pct(acq.totals.quiz_started ? acq.totals.quiz_submitted / acq.totals.quiz_started : null)} of starters`} />
        <StatTile label="made an account" value={num(acq.totals.with_account)} hint="added their email" />
      </div>
      <div class="chart-pair">
        <LineChart title="quizzes finished per day" data={acq.daily.map((d) => ({ x: d.day, y: d.quiz_submitted }))} fmt={num} xFmt={dayLabel} />
        <LineChart title="new accounts per day" data={acq.daily.map((d) => ({ x: d.day, y: d.members }))} fmt={num} xFmt={dayLabel} />
        <BarList title="where people are" sub="by city on their profile" items={acq.cities.map((c) => ({ key: c.city, label: c.city === 'other' ? 'somewhere else' : c.city, text: c.city, value: c.people }))} fmt={num} />
      </div>

      <h2 class="section-h">booking funnel</h2>
      <div class="chart-pair">
        <BarList
          title="from quiz to table"
          sub="each step as a count in this range (people can book after finishing the quiz earlier)"
          total={Math.max(1, f.quiz_submitted)}
          items={[
            { key: 'quiz', label: 'finished the quiz', text: 'finished the quiz', value: f.quiz_submitted },
            { key: 'held', label: 'started paying', text: 'started paying', value: f.held },
            { key: 'confirmed', label: 'booked', text: 'booked', value: f.confirmed },
            { key: 'attended', label: 'showed up', text: 'showed up', value: f.attended },
          ]}
          fmt={num}
        />
        <BarList
          title="bookings by source"
          sub="confirmed seats; started-paying in the tooltip"
          items={f.by_source.map((s) => ({ key: s.source, label: SOURCE_LABEL(s.source), text: SOURCE_LABEL(s.source), value: s.confirmed, note: `${s.holds} started paying, ${pct(s.holds ? s.confirmed / s.holds : null)} finished` }))}
          fmt={num}
        />
      </div>

      <h2 class="section-h">events</h2>
      <div class="tiles">
        <StatTile label="events held" value={num(ev.count)} hint={`${num(ev.sold_out)} sold out · ${num(ev.below_min)} under the minimum`} />
        <StatTile label="seats filled" value={`${num(ev.seated)} / ${num(ev.capacity)}`} hint={`${pct(ev.fill)} full`} />
      </div>
      <div class="chart-pair">
        <BarList title="fill by category" sub="share of seats taken" items={ev.by_format.map((x) => ({ key: x.format, label: formatName(x.format, formats.data), text: x.format, value: Math.round((x.fill ?? 0) * 100), note: `${x.seated}/${x.capacity} seats, ${x.events} events` }))} fmt={(n) => `${n}%`} max={100} />
        <BarList title="fill by weekday" items={ev.by_weekday.map((x) => ({ key: String(x.dow), label: WEEKDAYS[x.dow] ?? String(x.dow), text: WEEKDAYS[x.dow], value: Math.round((x.fill ?? 0) * 100), note: `${x.events} events` }))} fmt={(n) => `${n}%`} max={100} />
        <BarList title="fill by time of day" items={ev.by_slot.map((x) => ({ key: x.slot, label: x.slot, text: x.slot, value: Math.round((x.fill ?? 0) * 100), note: `${x.events} events` }))} fmt={(n) => `${n}%`} max={100} />
        <Card title="fullest events">
          <ol class="mini-list ranked">
            {ev.top.map((t) => <li key={t.id}><a href={href(`/events/${t.id}`)}>{t.title}</a> <span class="muted">· {shortDay(t.starts_at)} · {t.seated}/{t.capacity}</span></li>)}
            {!ev.top.length ? <li class="muted">no events in this range</li> : null}
          </ol>
        </Card>
      </div>

      <h2 class="section-h">attendance</h2>
      <Card>
        <SegmentedBar
          title="did booked guests show up"
          fmt={num}
          segments={[
            { key: 'attended', label: 'showed up', value: a.attendance.attended, tone: 'ok' },
            { key: 'no_show', label: 'no-show', value: a.attendance.no_show, tone: 'bad' },
            { key: 'unmarked', label: 'not marked', value: a.attendance.unmarked, tone: 'neutral' },
          ]}
        />
      </Card>

      {a.revenue ? (
        <>
          <h2 class="section-h">revenue</h2>
          <div class="tiles">
            <StatTile label="taken" value={inr(a.revenue.gross_paise)} />
            <StatTile label="refunded" value={inr(a.revenue.refunded_paise)} />
            <StatTile label="net" value={inr(a.revenue.net_paise)} />
          </div>
          <div class="chart-pair">
            <ColumnChart title="taken per day" data={a.revenue.daily.map((d) => ({ x: d.day, y: d.gross_paise }))} fmt={inrCompact} xFmt={dayLabel} />
            <ColumnChart title="refunded per day" data={a.revenue.daily.map((d) => ({ x: d.day, y: d.refunded_paise }))} fmt={inrCompact} xFmt={dayLabel} color={2} />
            <BarList title="why money went back" items={a.revenue.reasons.map((r) => ({ key: r.reason, label: REASON_LABEL[r.reason] ?? r.reason, text: r.reason, value: r.paise, note: `${r.count} refunds` }))} fmt={inr} empty="no refunds in this range" />
          </div>
        </>
      ) : null}

      <h2 class="section-h">audience</h2>
      <p class="hint">people who finished the quiz in this range.</p>
      <div class="chart-pair">
        <BarList title="archetypes" items={a.audience.archetypes.map((x) => ({ key: x.key, label: `${x.emoji ?? ''} ${x.name ?? x.key}`, text: x.name ?? x.key, value: x.count }))} fmt={num} />
        <BarList title="ages" items={a.audience.age.map((x) => ({ key: x.key, label: AGE_LABEL[x.key] ?? x.key, text: x.key, value: x.count }))} fmt={num} />
        <BarList title="gender" items={a.audience.gender.map((x) => ({ key: x.key, label: GENDER_LABEL[x.key] ?? x.key, text: x.key, value: x.count }))} fmt={num} />
        <BarList title="languages" items={a.audience.languages.map((x) => ({ key: x.key, label: x.key, value: x.count }))} fmt={num} />
        <BarList title="table preference" items={a.audience.table_pref.map((x) => ({ key: x.key, label: TABLE_PREF_LABEL[x.key] ?? x.key, text: x.key, value: x.count }))} fmt={num} />
      </div>
    </>
  );
}

export function Analytics() {
  const q = queryOf(route.value);
  const range = rangeOf(q);
  const [from, setFrom] = useState(q.from ?? '');
  const [to, setTo] = useState(q.to ?? '');
  const c = city.value;
  const data = useQuery(`analytics?${range.from}|${range.to}|${c ?? ''}`, () => api().analytics({ from: range.from, to: range.to, city: c }));
  const active = q.from && q.to ? 'custom' : (q.range ?? '30d');
  return (
    <>
      <PageHeader title="analytics" sub={`${range.label} · ${c ? 'one city' : 'all cities'} · IST days`} />
      <div class="filterbar" role="search">
        <div class="filterbar-main">
          <span class="seg" role="group" aria-label="date range">
            {PRESETS.map((p) => (
              <button key={p.key} type="button" class="seg-btn" aria-pressed={active === p.key} onClick={() => setQuery({ range: p.key === '30d' ? null : p.key, from: null, to: null })}>{p.label}</button>
            ))}
          </span>
          <form class="custom-range" onSubmit={(e) => { e.preventDefault(); if (from && to && from <= to) setQuery({ from, to, range: null }); }}>
            <label><span class="sr-only">from</span><input type="date" class="input input-sm" value={from} max={to || undefined} onInput={(e) => setFrom(e.currentTarget.value)} /></label>
            <span aria-hidden="true">–</span>
            <label><span class="sr-only">to</span><input type="date" class="input input-sm" value={to} min={from || undefined} onInput={(e) => setTo(e.currentTarget.value)} /></label>
            <button type="submit" class="btn btn-default btn-sm" aria-pressed={active === 'custom'}>apply</button>
          </form>
        </div>
      </div>
      {data.error && !data.data ? <ErrorState error={data.error} onRetry={() => void data.refetch()} /> : null}
      {!data.data && !data.error ? <Skeleton rows={10} height={24} /> : null}
      {data.data ? <div class={data.refreshing ? 'is-refreshing' : undefined}><Sections a={data.data} /></div> : null}
    </>
  );
}
