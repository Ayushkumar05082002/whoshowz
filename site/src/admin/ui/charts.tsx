/**
 * hq charts (hand-rolled SVG/HTML; see the dataviz notes in admin.css):
 *   one axis per chart, thin marks (2px lines, ≤24px bars with a 4px rounded data end), a 10%
 *   area wash, recessive hairline grid, text in text colours (never the series colour), a
 *   crosshair / per-mark tooltip that also works from the keyboard, and a table view of every
 *   chart. Series colours come from the validated palette in admin.css (--series-*).
 */
import type { ComponentChildren } from 'preact';
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { Icon } from './icons.tsx';

function useWidth<T extends HTMLElement>(): [ { current: T | null }, number] {
  const ref = useRef<T>(null);
  const [w, setW] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    setW(el.clientWidth);
    const ro = new ResizeObserver(() => setW(el.clientWidth));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, w];
}

/** Clean steps (1, 2, 2.5, 5 × 10ⁿ) for an axis that reaches at least `max`. */
export function niceTicks(max: number, count = 3, integer = true): number[] {
  if (!(max > 0)) return [0, 1];
  const raw = max / count;
  const e = 10 ** Math.floor(Math.log10(raw));
  const m = raw / e;
  let step = (m <= 1 ? 1 : m <= 2 ? 2 : m <= 2.5 ? 2.5 : m <= 5 ? 5 : 10) * e;
  if (integer) step = Math.max(1, Math.ceil(step));
  const top = Math.ceil(max / step) * step;
  const out: number[] = [];
  for (let v = 0; v <= top + step / 1e6; v += step) out.push(Math.round(v * 1e6) / 1e6);
  return out;
}

function ChartFrame({ title, sub, children, table, legend }: { title: string; sub?: ComponentChildren; children: ComponentChildren; table: ComponentChildren; legend?: ComponentChildren }) {
  const [asTable, setAsTable] = useState(false);
  const id = useId();
  return (
    <figure class="chart" aria-labelledby={id}>
      <figcaption class="chart-h">
        <div>
          <span class="chart-title" id={id}>{title}</span>
          {sub ? <span class="chart-sub">{sub}</span> : null}
        </div>
        <button type="button" class="chart-toggle" aria-pressed={asTable} onClick={() => setAsTable(!asTable)}>
          <Icon name={asTable ? 'chart' : 'table'} size={14} /> {asTable ? 'chart' : 'table'}
        </button>
      </figcaption>
      {legend && !asTable ? <div class="chart-legend">{legend}</div> : null}
      {asTable ? <div class="chart-table">{table}</div> : children}
    </figure>
  );
}

export interface Point { x: string; y: number }

/** One series over time: 2px line, 10% wash, crosshair + tooltip, end value labelled. */
export function LineChart({ title, sub, data, fmt, xFmt, height = 200, color = 1 }: {
  title: string; sub?: ComponentChildren; data: Point[]; fmt: (n: number) => string; xFmt: (x: string) => string; height?: number; color?: number;
}) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);
  const pad = { l: 48, r: 56, t: 14, b: 26 };
  const w = Math.max(0, width - pad.l - pad.r);
  const h = height - pad.t - pad.b;
  const max = Math.max(0, ...data.map((d) => d.y));
  const ticks = niceTicks(max, 3, Number.isInteger(max) && data.every((d) => Number.isInteger(d.y)));
  const top = ticks[ticks.length - 1]!;
  const X = (i: number) => pad.l + (data.length <= 1 ? w / 2 : (i / (data.length - 1)) * w);
  const Y = (v: number) => pad.t + h - (v / top) * h;
  const line = data.map((d, i) => `${i ? 'L' : 'M'}${X(i).toFixed(1)},${Y(d.y).toFixed(1)}`).join('');
  const area = data.length ? `${line}L${X(data.length - 1).toFixed(1)},${Y(0)}L${X(0).toFixed(1)},${Y(0)}Z` : '';
  const last = data.length - 1;
  const xLabels = data.length > 2 ? [0, Math.floor(last / 2), last] : data.map((_, i) => i);
  const hv = hover === null ? null : data[hover];

  const pick = (clientX: number, svg: SVGSVGElement) => {
    const r = svg.getBoundingClientRect();
    const rel = clientX - r.left - pad.l;
    const i = Math.round((rel / Math.max(1, w)) * (data.length - 1));
    setHover(Math.max(0, Math.min(last, i)));
  };

  return (
    <ChartFrame
      title={title}
      sub={sub}
      table={<SimpleTable head={['day', title]} rows={data.map((d) => [xFmt(d.x), fmt(d.y)])} />}
    >
      <div class="chart-plot" ref={ref} style={{ height: `${height}px` }}>
        {width > 0 && data.length ? (
          <svg
            width={width}
            height={height}
            role="img"
            tabIndex={0}
            aria-label={`${title}: ${data.length} days, latest ${fmt(data[last]!.y)}. Use left and right arrows to read each day.`}
            onPointerMove={(e) => pick(e.clientX, e.currentTarget)}
            onPointerLeave={() => setHover(null)}
            onBlur={() => setHover(null)}
            onKeyDown={(e) => {
              if (e.key === 'ArrowRight') { e.preventDefault(); setHover(hover === null ? last : Math.min(last, hover + 1)); }
              if (e.key === 'ArrowLeft') { e.preventDefault(); setHover(hover === null ? last : Math.max(0, hover - 1)); }
              if (e.key === 'Escape') setHover(null);
            }}
          >
            {ticks.map((t) => (
              <g key={t}>
                <line x1={pad.l} x2={pad.l + w} y1={Y(t)} y2={Y(t)} class={t === 0 ? 'axis' : 'grid'} />
                <text x={pad.l - 8} y={Y(t)} class="tick" text-anchor="end" dominant-baseline="middle">{fmt(t)}</text>
              </g>
            ))}
            {xLabels.map((i) => (
              <text key={i} x={X(i)} y={height - 6} class="tick" text-anchor={i === 0 ? 'start' : i === last ? 'end' : 'middle'}>{xFmt(data[i]!.x)}</text>
            ))}
            <path d={area} class={`wash s${color}`} />
            <path d={line} class={`line s${color}`} />
            <circle cx={X(last)} cy={Y(data[last]!.y)} r={4} class={`dot s${color}`} />
            <text x={X(last) + 10} y={Y(data[last]!.y)} class="end-label" dominant-baseline="middle">{fmt(data[last]!.y)}</text>
            {hover !== null && hv ? (
              <g>
                <line x1={X(hover)} x2={X(hover)} y1={pad.t} y2={pad.t + h} class="crosshair" />
                <circle cx={X(hover)} cy={Y(hv.y)} r={5} class={`dot s${color}`} />
              </g>
            ) : null}
          </svg>
        ) : null}
        {hover !== null && hv ? (
          <div class="tip" style={{ left: `${Math.min(Math.max(X(hover), 70), width - 70)}px`, top: '4px' }} role="status">
            <span class="tip-value">{fmt(hv.y)}</span>
            <span class="tip-label">{xFmt(hv.x)}</span>
          </div>
        ) : null}
      </div>
    </ChartFrame>
  );
}

/** Columns per day (or per bucket): ≤24px, 4px rounded tops, 2px gaps, per-column tooltip. */
export function ColumnChart({ title, sub, data, fmt, xFmt, height = 200, color = 1 }: {
  title: string; sub?: ComponentChildren; data: Point[]; fmt: (n: number) => string; xFmt: (x: string) => string; height?: number; color?: number;
}) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);
  const pad = { l: 48, r: 12, t: 14, b: 26 };
  const w = Math.max(0, width - pad.l - pad.r);
  const h = height - pad.t - pad.b;
  const max = Math.max(0, ...data.map((d) => d.y));
  const ticks = niceTicks(max, 3, data.every((d) => Number.isInteger(d.y)));
  const top = ticks[ticks.length - 1]!;
  const band = data.length ? w / data.length : 0;
  const bw = Math.max(2, Math.min(24, band - 2));
  const Y = (v: number) => pad.t + h - (v / top) * h;
  const last = data.length - 1;
  const xLabels = data.length > 2 ? [0, Math.floor(last / 2), last] : data.map((_, i) => i);
  const r = Math.min(4, bw / 2);
  const col = (i: number, v: number) => {
    const x = pad.l + i * band + (band - bw) / 2;
    const y = Y(v);
    const hh = Math.max(0, Y(0) - y);
    if (hh <= 0) return '';
    const rr = Math.min(r, hh);
    return `M${x},${Y(0)}V${y + rr}Q${x},${y} ${x + rr},${y}H${x + bw - rr}Q${x + bw},${y} ${x + bw},${y + rr}V${Y(0)}Z`;
  };
  const hv = hover === null ? null : data[hover];
  return (
    <ChartFrame title={title} sub={sub} table={<SimpleTable head={['day', title]} rows={data.map((d) => [xFmt(d.x), fmt(d.y)])} />}>
      <div class="chart-plot" ref={ref} style={{ height: `${height}px` }}>
        {width > 0 && data.length ? (
          <svg
            width={width}
            height={height}
            role="img"
            tabIndex={0}
            aria-label={`${title}: ${data.length} bars. Use left and right arrows to read each one.`}
            onPointerLeave={() => setHover(null)}
            onBlur={() => setHover(null)}
            onKeyDown={(e) => {
              if (e.key === 'ArrowRight') { e.preventDefault(); setHover(hover === null ? 0 : Math.min(last, hover + 1)); }
              if (e.key === 'ArrowLeft') { e.preventDefault(); setHover(hover === null ? last : Math.max(0, hover - 1)); }
            }}
          >
            {ticks.map((t) => (
              <g key={t}>
                <line x1={pad.l} x2={pad.l + w} y1={Y(t)} y2={Y(t)} class={t === 0 ? 'axis' : 'grid'} />
                <text x={pad.l - 8} y={Y(t)} class="tick" text-anchor="end" dominant-baseline="middle">{fmt(t)}</text>
              </g>
            ))}
            {xLabels.map((i) => (
              <text key={i} x={pad.l + i * band + band / 2} y={height - 6} class="tick" text-anchor={i === 0 ? 'start' : i === last ? 'end' : 'middle'}>{xFmt(data[i]!.x)}</text>
            ))}
            {data.map((d, i) => (
              <g key={d.x} onPointerEnter={() => setHover(i)}>
                <rect x={pad.l + i * band} y={pad.t} width={band} height={h} fill="transparent" />
                <path d={col(i, d.y)} class={`bar s${color}${hover === i ? ' is-hover' : ''}`} />
              </g>
            ))}
          </svg>
        ) : null}
        {hover !== null && hv ? (
          <div class="tip" style={{ left: `${Math.min(Math.max(pad.l + hover * band + band / 2, 70), width - 70)}px`, top: '4px' }} role="status">
            <span class="tip-value">{fmt(hv.y)}</span>
            <span class="tip-label">{xFmt(hv.x)}</span>
          </div>
        ) : null}
      </div>
    </ChartFrame>
  );
}

export interface BarItem { key: string; label: ComponentChildren; text?: string; value: number; note?: string }

/** Ranked horizontal bars, each labelled with its value (so no tooltip is needed to read it). */
export function BarList({ title, sub, items, fmt, max, total, empty = 'no data in this range' }: {
  title: string; sub?: ComponentChildren; items: BarItem[]; fmt: (n: number) => string; max?: number; total?: number; empty?: string;
}) {
  const top = max ?? Math.max(1, ...items.map((i) => i.value));
  const sum = total ?? items.reduce((s, i) => s + i.value, 0);
  return (
    <ChartFrame
      title={title}
      sub={sub}
      table={<SimpleTable head={['', 'value', 'share']} rows={items.map((i) => [i.text ?? i.key, fmt(i.value), sum ? `${Math.round((i.value / sum) * 100)}%` : '—'])} />}
    >
      {items.length ? (
        <ul class="barlist">
          {items.map((i) => (
            <li key={i.key} class="barlist-row" title={`${i.text ?? i.key}: ${fmt(i.value)}${sum ? ` (${Math.round((i.value / sum) * 100)}%)` : ''}${i.note ? ` · ${i.note}` : ''}`}>
              <span class="barlist-label">{i.label}</span>
              <span class="barlist-track" aria-hidden="true">
                <span class="barlist-bar" style={{ width: `${Math.min(100, Math.max(i.value > 0 ? 1.5 : 0, (i.value / top) * 100))}%` }} />
              </span>
              <span class="barlist-value">{fmt(i.value)}</span>
            </li>
          ))}
        </ul>
      ) : (
        <p class="chart-empty">{empty}</p>
      )}
    </ChartFrame>
  );
}

export interface Segment { key: string; label: string; value: number; tone: 'ok' | 'bad' | 'neutral' | 's1' | 's2' | 's3' }

/** One whole split into parts (thin, 8px), with a legend that carries names and numbers. */
export function SegmentedBar({ title, segments, fmt }: { title: string; segments: Segment[]; fmt: (n: number) => string }) {
  const total = segments.reduce((s, x) => s + x.value, 0);
  return (
    <div class="segbar" role="img" aria-label={`${title}: ${segments.map((s) => `${s.label} ${fmt(s.value)}`).join(', ')}`}>
      <div class="segbar-track">
        {total > 0
          ? segments.filter((s) => s.value > 0).map((s) => <span key={s.key} class={`segbar-part t-${s.tone}`} style={{ flexGrow: s.value }} title={`${s.label}: ${fmt(s.value)} (${Math.round((s.value / total) * 100)}%)`} />)
          : <span class="segbar-part t-empty" style={{ flexGrow: 1 }} />}
      </div>
      <ul class="legend">
        {segments.map((s) => (
          <li key={s.key}>
            <span class={`swatch t-${s.tone}`} aria-hidden="true" />
            {s.label} <strong>{fmt(s.value)}</strong>
            {total ? <span class="muted"> {Math.round((s.value / total) * 100)}%</span> : null}
          </li>
        ))}
      </ul>
    </div>
  );
}

/** A small trend line for stat tiles: de-emphasised, with the latest point in the accent. */
export function Sparkline({ values, label }: { values: number[]; label: string }) {
  const w = 120;
  const h = 32;
  if (values.length < 2) return null;
  const max = Math.max(1, ...values);
  const X = (i: number) => (i / (values.length - 1)) * (w - 6) + 3;
  const Y = (v: number) => h - 3 - (v / max) * (h - 6);
  const d = values.map((v, i) => `${i ? 'L' : 'M'}${X(i).toFixed(1)},${Y(v).toFixed(1)}`).join('');
  const li = values.length - 1;
  // stretches to the tile's width: the stroke doesn't scale, and the end dot is HTML so it stays round
  return (
    <span class="spark" role="img" aria-label={label}>
      <svg width="100%" height={h} viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" aria-hidden="true">
        <path d={d} class="spark-line" vector-effect="non-scaling-stroke" />
      </svg>
      <span class="spark-dot" style={{ left: `${(X(li) / w) * 100}%`, top: `${(Y(values[li]!) / h) * 100}%` }} aria-hidden="true" />
    </span>
  );
}

export function StatTile({ label, value, delta, trend, hint, href }: {
  label: string; value: string; delta?: { current: number; previous: number; period: string; upIsGood?: boolean } | null;
  trend?: number[]; hint?: ComponentChildren; href?: string;
}) {
  let deltaEl: ComponentChildren = null;
  if (delta) {
    const { current, previous, period, upIsGood = true } = delta;
    if (previous === 0 && current === 0) deltaEl = <span class="delta is-flat">no change vs {period}</span>;
    else if (previous === 0) deltaEl = <span class="delta is-flat">new vs {period}</span>;
    else {
      const ch = (current - previous) / previous;
      const up = ch > 0;
      const good = ch === 0 ? null : up === upIsGood;
      deltaEl = (
        <span class={`delta ${good === null ? 'is-flat' : good ? 'is-good' : 'is-bad'}`}>
          <span aria-hidden="true">{ch === 0 ? '→' : up ? '↑' : '↓'}</span> {Math.abs(Math.round(ch * 100))}%
          <span class="delta-period"> vs {period}</span>
        </span>
      );
    }
  }
  const body = (
    <>
      <span class="stat-label">{label}</span>
      <span class="stat-value">{value}</span>
      {trend ? <Sparkline values={trend} label={`${label}, last ${trend.length} days`} /> : null}
      {deltaEl ? <span class="stat-foot">{deltaEl}</span> : null}
      {hint ? <span class="stat-hint">{hint}</span> : null}
    </>
  );
  return href ? <a class="stat is-link" href={href}>{body}</a> : <div class="stat">{body}</div>;
}

/** Fill against a total (seats, quotas): fill colour carries the state. */
export function Meter({ value, max, label, tone = 'brand' }: { value: number; max: number; label: string; tone?: 'brand' | 'warn' | 'bad' | 'ok' }) {
  const p = Math.max(0, Math.min(1, value / Math.max(1, max)));
  return (
    <span class={`meter m-${tone}`} role="meter" aria-valuemin={0} aria-valuemax={max} aria-valuenow={value} aria-label={label}>
      <span class="meter-fill" style={{ width: `${p * 100}%` }} />
    </span>
  );
}

export function SimpleTable({ head, rows }: { head: string[]; rows: ComponentChildren[][] }) {
  return (
    <table class="dt dt-mini">
      <thead><tr>{head.map((h, i) => <th key={i} scope="col" class={i ? 'is-right' : undefined}>{h}</th>)}</tr></thead>
      <tbody>{rows.map((r, i) => <tr key={i}>{r.map((c, j) => <td key={j} class={j ? 'is-right' : undefined}>{c}</td>)}</tr>)}</tbody>
    </table>
  );
}

/** Re-renders every minute (countdowns, "2 min ago"). */
export function useMinuteTick(): number {
  const [n, setN] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setN(Date.now()), 60_000);
    return () => clearInterval(t);
  }, []);
  return n;
}
