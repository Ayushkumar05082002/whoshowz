/** hq's building blocks: buttons, pills, cards, page headers, empty/error/loading states, toasts. */
import { signal } from '@preact/signals';
import { type ButtonHTMLAttributes, type ComponentChildren, render } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import froggyHead from '../../../assets/img/froggy/froggy-head-128.webp';
import { errorText } from '../format.ts';
import { Icon, type IconName } from './icons.tsx';
import { onLayerChange, topHost } from './layer.ts';

/* ------------------------------------------------------------------ buttons */

type ButtonProps = Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'icon' | 'type'> & {
  variant?: 'primary' | 'default' | 'ghost' | 'danger' | 'quiet-danger';
  size?: 'sm' | 'md';
  icon?: IconName;
  busy?: boolean;
  type?: 'button' | 'submit';
  disabled?: boolean;
};

export function Button({ variant = 'default', size = 'md', icon, busy, children, class: cls, type = 'button', disabled, ...rest }: ButtonProps) {
  return (
    <button
      type={type}
      class={`btn btn-${variant}${size === 'sm' ? ' btn-sm' : ''}${children ? '' : ' btn-icon'}${busy ? ' is-busy' : ''}${cls ? ` ${String(cls)}` : ''}`}
      disabled={disabled || busy}
      aria-busy={busy || undefined}
      {...rest}
    >
      {busy ? <span class="spinner" aria-hidden="true" /> : icon ? <Icon name={icon} size={size === 'sm' ? 15 : 17} /> : null}
      {children}
    </button>
  );
}

export function LinkButton({ href, variant = 'default', size = 'md', icon, children, target, title }: {
  href: string; variant?: 'primary' | 'default' | 'ghost'; size?: 'sm' | 'md'; icon?: IconName; children?: ComponentChildren; target?: string; title?: string;
}) {
  return (
    <a href={href} class={`btn btn-${variant}${size === 'sm' ? ' btn-sm' : ''}`} target={target} rel={target ? 'noopener' : undefined} title={title}>
      {icon ? <Icon name={icon} size={size === 'sm' ? 15 : 17} /> : null}
      {children}
    </a>
  );
}

/* ------------------------------------------------------------------ status */

export type Tone = 'ok' | 'warn' | 'bad' | 'neutral' | 'info' | 'brand';
const TONE_ICON: Partial<Record<Tone, IconName>> = { ok: 'check', warn: 'clock', bad: 'alert', info: 'info' };

/** A status label. Never colour alone: always text, and an icon for ok/warn/bad. */
export function Pill({ tone = 'neutral', children, icon, title }: { tone?: Tone; children: ComponentChildren; icon?: IconName | false; title?: string }) {
  const ic = icon === false ? null : (icon ?? TONE_ICON[tone]);
  return (
    <span class={`pill pill-${tone}`} title={title}>
      {ic ? <Icon name={ic} size={12} /> : null}
      {children}
    </span>
  );
}

const STATUS_TONE: Record<string, Tone> = {
  published: 'ok', draft: 'neutral', cancelled: 'bad',
  confirmed: 'ok', held: 'warn', expired: 'neutral', released: 'neutral', voided: 'bad',
  captured: 'ok', refund_due: 'warn', refund_pending: 'warn', refunded: 'neutral', refund_failed: 'bad',
  active: 'ok', archived: 'neutral', suspended: 'bad',
  live: 'ok', next: 'info', waitlist: 'neutral',
  final: 'ok', attended: 'ok', no_show: 'bad',
  submitted: 'ok', in_progress: 'warn',
  queued: 'info', sending: 'warn', sent: 'ok', delivered: 'ok', read: 'ok', failed: 'bad', skipped: 'neutral', scheduled: 'info',
};
const STATUS_TEXT: Record<string, string> = {
  refund_due: 'refund due', refund_pending: 'refunding', refund_failed: 'refund failed', no_show: 'no-show', in_progress: 'in progress',
};

export function StatusPill({ status }: { status: string }) {
  return <Pill tone={STATUS_TONE[status] ?? 'neutral'}>{STATUS_TEXT[status] ?? status.replace(/_/g, ' ')}</Pill>;
}

/* ------------------------------------------------------------------ layout */

export function PageHeader({ title, sub, actions, back }: { title: ComponentChildren; sub?: ComponentChildren; actions?: ComponentChildren; back?: { href: string; label: string } }) {
  return (
    <header class="page-h">
      <div class="page-h-text">
        {back ? (
          <a class="back" href={back.href}>
            <Icon name="chevronLeft" size={15} /> {back.label}
          </a>
        ) : null}
        <h1 class="page-title">{title}</h1>
        {sub ? <p class="page-sub">{sub}</p> : null}
      </div>
      {actions ? <div class="page-actions">{actions}</div> : null}
    </header>
  );
}

export function Card({ title, actions, children, class: cls, pad = true, id }: { title?: ComponentChildren; actions?: ComponentChildren; children: ComponentChildren; class?: string; pad?: boolean; id?: string }) {
  return (
    <section class={`card${pad ? ' card-pad' : ''}${cls ? ` ${cls}` : ''}`} id={id} aria-label={typeof title === 'string' ? title : undefined}>
      {title || actions ? (
        <div class="card-h">
          {title ? <h2 class="card-title">{title}</h2> : <span />}
          {actions ? <div class="card-actions">{actions}</div> : null}
        </div>
      ) : null}
      {children}
    </section>
  );
}

/** label/value pairs */
export function Facts({ items }: { items: Array<[ComponentChildren, ComponentChildren] | null | false> }) {
  return (
    <dl class="facts">
      {items.filter(Boolean).map((it, i) => {
        const [k, v] = it as [ComponentChildren, ComponentChildren];
        return (
          <div class="fact" key={i}>
            <dt>{k}</dt>
            <dd>{v ?? '—'}</dd>
          </div>
        );
      })}
    </dl>
  );
}

/* ------------------------------------------------------------------ states */

export function Spinner({ label = 'loading' }: { label?: string }) {
  return (
    <span class="spinner-wrap" role="status">
      <span class="spinner" aria-hidden="true" />
      <span class="sr-only">{label}</span>
    </span>
  );
}

export function Skeleton({ rows = 4, height = 18 }: { rows?: number; height?: number }) {
  return (
    <div class="skeleton" role="status" aria-label="loading">
      {Array.from({ length: rows }, (_, i) => (
        <span key={i} class="sk-line" style={{ height: `${height}px`, width: `${92 - ((i * 17) % 35)}%` }} />
      ))}
    </div>
  );
}

export function EmptyState({ title, children, action, froggy = true }: { title: string; children?: ComponentChildren; action?: ComponentChildren; froggy?: boolean }) {
  return (
    <div class="empty">
      {froggy ? <img class="empty-frog" src={froggyHead} alt="" width={64} height={64} /> : null}
      <p class="empty-title">{title}</p>
      {children ? <p class="empty-text">{children}</p> : null}
      {action ? <div class="empty-action">{action}</div> : null}
    </div>
  );
}

export function ErrorState({ error, onRetry, compact = false }: { error: unknown; onRetry?: () => void; compact?: boolean }) {
  const requestId = (error as { requestId?: string } | null)?.requestId;
  return (
    <div class={`error-state${compact ? ' is-compact' : ''}`} role="alert">
      <Icon name="alert" size={20} />
      <div>
        <p class="error-title">{errorText(error)}</p>
        {requestId ? <p class="error-ref">ref <code>{requestId}</code></p> : null}
      </div>
      {onRetry ? <Button size="sm" icon="refresh" onClick={onRetry}>try again</Button> : null}
    </div>
  );
}

export function InlineError({ error }: { error: unknown }) {
  if (!error) return null;
  return (
    <p class="inline-error" role="alert">
      <Icon name="alert" size={15} /> {errorText(error)}
    </p>
  );
}

export function Notice({ tone = 'info', children, title }: { tone?: 'info' | 'warn' | 'bad' | 'ok'; children: ComponentChildren; title?: string }) {
  const icon: IconName = tone === 'ok' ? 'ok' : tone === 'info' ? 'info' : 'alert';
  return (
    <div class={`notice notice-${tone}`} role={tone === 'bad' ? 'alert' : undefined}>
      <Icon name={icon} size={18} />
      <div>
        {title ? <p class="notice-title">{title}</p> : null}
        <div class="notice-body">{children}</div>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ small things */

export function Copy({ value, label }: { value: string; label?: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      class="copy"
      title={`copy ${label ?? value}`}
      onClick={() => {
        void navigator.clipboard?.writeText(value).then(() => {
          setDone(true);
          setTimeout(() => setDone(false), 1200);
        });
      }}
    >
      <code>{label ?? value}</code>
      <Icon name={done ? 'check' : 'copy'} size={13} />
      <span class="sr-only" aria-live="polite">{done ? 'copied' : ''}</span>
    </button>
  );
}

export function Avatar({ name, size = 32 }: { name: string | null | undefined; size?: number }) {
  const initials = (name ?? '?').trim().split(/\s+/).slice(0, 2).map((w) => w[0]?.toUpperCase() ?? '').join('') || '?';
  let hash = 0;
  for (const ch of name ?? '') hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
  return (
    <span class={`avatar av-${hash % 6}`} style={{ width: `${size}px`, height: `${size}px`, fontSize: `${Math.round(size * 0.4)}px` }} aria-hidden="true">
      {initials}
    </span>
  );
}

export function Kbd({ children }: { children: ComponentChildren }) {
  return <kbd class="kbd">{children}</kbd>;
}

/** A seats bar: confirmed (solid) + held (light) of capacity, with the minimum marked. */
export function SeatBar({ confirmed, held = 0, capacity, min }: { confirmed: number; held?: number; capacity: number; min?: number }) {
  const c = Math.min(100, (confirmed / Math.max(1, capacity)) * 100);
  const hl = Math.min(100 - c, (held / Math.max(1, capacity)) * 100);
  const below = min !== undefined && confirmed < min;
  return (
    <span class="seatbar" title={`${confirmed} confirmed${held ? `, ${held} paying` : ''} of ${capacity}${min ? ` (minimum ${min})` : ''}`}>
      <span class="seatbar-track">
        <span class={`seatbar-fill${below ? ' is-below' : ''}`} style={{ width: `${c}%` }} />
        {hl > 0 ? <span class="seatbar-held" style={{ left: `${c}%`, width: `${hl}%` }} /> : null}
        {min ? <span class="seatbar-min" style={{ left: `${Math.min(100, (min / Math.max(1, capacity)) * 100)}%` }} /> : null}
      </span>
      <span class="seatbar-num">{confirmed}/{capacity}</span>
    </span>
  );
}

/* ------------------------------------------------------------------ toasts */

export interface ToastItem { id: number; text: string; tone: 'ok' | 'bad' | 'info'; action?: { label: string; run: () => void } }
export const toasts = signal<ToastItem[]>([]);
let toastId = 0;

export function toast(text: string, tone: ToastItem['tone'] = 'ok', action?: ToastItem['action']): void {
  const id = ++toastId;
  toasts.value = [...toasts.value.slice(-3), { id, text, tone, action }];
  setTimeout(() => dismissToast(id), tone === 'bad' ? 9000 : 4500);
}
export const toastError = (err: unknown): void => toast(errorText(err), 'bad');
export function dismissToast(id: number): void {
  toasts.value = toasts.value.filter((t) => t.id !== id);
}

/**
 * Toasts render in their own root that follows the top layer: inside the open dialog when there is
 * one (so they aren't hidden behind its backdrop or made inert by it), else at the end of <body>.
 */
export function Toaster() {
  useEffect(() => {
    const host = document.createElement('div');
    host.className = 'toast-host';
    const place = () => {
      const to = topHost();
      if (host.parentNode !== to) to.append(host);
    };
    place();
    render(<ToastList />, host);
    const off = onLayerChange(place);
    return () => {
      off();
      render(null, host);
      host.remove();
    };
  }, []);
  return null;
}

function ToastList() {
  return (
    <div class="toaster" aria-live="polite" aria-relevant="additions">
      {toasts.value.map((t) => (
        <div key={t.id} class={`toast toast-${t.tone}`} role={t.tone === 'bad' ? 'alert' : 'status'}>
          <Icon name={t.tone === 'bad' ? 'alert' : t.tone === 'ok' ? 'check' : 'info'} size={17} />
          <span class="toast-text">{t.text}</span>
          {t.action ? (
            <button type="button" class="toast-action" onClick={() => { t.action!.run(); dismissToast(t.id); }}>
              {t.action.label}
            </button>
          ) : null}
          <button type="button" class="toast-x" aria-label="dismiss" onClick={() => dismissToast(t.id)}>
            <Icon name="x" size={15} />
          </button>
        </div>
      ))}
    </div>
  );
}
