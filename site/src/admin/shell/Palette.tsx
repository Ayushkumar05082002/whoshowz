/** ⌘K: jump to a page, or find a person, event, booking or payment by name, email or id. */
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { SearchDTO } from '@shared/admin-contract.ts';
import { day, inr } from '../format.ts';
import { href } from '../router.ts';
import { api } from '../session.ts';
import { Icon, type IconName } from '../ui/icons.tsx';
import { Modal } from '../ui/overlay.tsx';
import type { NavItem } from './nav.ts';

interface Hit { key: string; icon: IconName; label: string; meta?: string; href: string; group: string }

export function Palette({ open, onClose, nav }: { open: boolean; onClose: () => void; nav: NavItem[] }) {
  const [q, setQ] = useState('');
  const [res, setRes] = useState<SearchDTO | null>(null);
  const [loading, setLoading] = useState(false);
  const [active, setActive] = useState(0);
  const list = useRef<HTMLUListElement>(null);

  useEffect(() => {
    if (open) {
      setQ('');
      setRes(null);
      setActive(0);
    }
  }, [open]);

  useEffect(() => {
    const term = q.trim();
    if (term.length < 2) {
      setRes(null);
      return;
    }
    let live = true;
    setLoading(true);
    const t = setTimeout(() => {
      api().search(term).then(
        (r) => live && setRes(r),
        () => live && setRes(null),
      ).finally(() => live && setLoading(false));
    }, 220);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [q]);

  const hits = useMemo<Hit[]>(() => {
    const term = q.trim().toLowerCase();
    const pages: Hit[] = nav
      .filter((n) => !term || n.label.includes(term) || n.keywords?.some((k) => k.includes(term)))
      .map((n) => ({ key: `p-${n.path}`, icon: n.icon, label: n.label, meta: 'go to', href: href(n.path), group: 'pages' }));
    const out: Hit[] = [];
    if (res) {
      for (const u of res.users) out.push({ key: `u-${u.user_id}`, icon: 'user', label: u.display_name ?? u.email ?? 'someone', meta: u.email ?? undefined, href: href(`/people/${u.user_id}`), group: 'people' });
      for (const e of res.events) out.push({ key: `e-${e.id}`, icon: 'calendar', label: e.title, meta: `${day(e.starts_at)} · ${e.status}`, href: href(`/events/${e.id}`), group: 'events' });
      for (const b of res.bookings) out.push({ key: `b-${b.id}`, icon: 'ticket', label: b.event_title, meta: `booking ${b.id.slice(0, 8)} · ${b.status}`, href: href('/bookings', { id: b.id }), group: 'bookings' });
      for (const p of res.payments) out.push({ key: `pay-${p.id}`, icon: 'wallet', label: p.rzp_payment_id, meta: `${inr(p.amount_paise)} · ${p.status.replace(/_/g, ' ')}`, href: href('/payments', { id: p.id }), group: 'payments' });
    }
    return [...out, ...pages.slice(0, term ? 5 : 12)];
  }, [q, res, nav]);

  useEffect(() => setActive(0), [hits.length]);

  const go = (h: Hit | undefined) => {
    if (!h) return;
    onClose();
    location.hash = h.href.slice(1);
  };

  let lastGroup = '';
  return (
    <Modal open={open} onClose={onClose} title="search hq" size="md">
      <div class="palette">
        <div class="palette-input">
          <Icon name="search" />
          <input
            class="input"
            autoFocus
            role="combobox"
            aria-expanded="true"
            aria-controls="palette-list"
            aria-activedescendant={hits[active] ? `pal-${hits[active]!.key}` : undefined}
            placeholder="a name, email, event, booking id, pay_…"
            value={q}
            onInput={(e) => setQ(e.currentTarget.value)}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown') { e.preventDefault(); setActive((a) => Math.min(hits.length - 1, a + 1)); }
              if (e.key === 'ArrowUp') { e.preventDefault(); setActive((a) => Math.max(0, a - 1)); }
              if (e.key === 'Enter') { e.preventDefault(); go(hits[active]); }
            }}
          />
          {loading ? <span class="spinner" aria-label="searching" /> : null}
        </div>
        <ul class="palette-list" id="palette-list" role="listbox" ref={list} aria-label="results">
          {hits.map((h, i) => {
            const head = h.group !== lastGroup ? h.group : null;
            lastGroup = h.group;
            return (
              <li key={h.key} role="presentation">
                {head ? <p class="palette-group" role="presentation">{head}</p> : null}
                <a
                  id={`pal-${h.key}`}
                  role="option"
                  aria-selected={i === active}
                  class={`palette-item${i === active ? ' is-active' : ''}`}
                  href={h.href}
                  onClick={(e) => { e.preventDefault(); go(h); }}
                  onMouseMove={() => setActive(i)}
                >
                  <Icon name={h.icon} size={16} />
                  <span class="palette-label">{h.label}</span>
                  {h.meta ? <span class="palette-meta">{h.meta}</span> : null}
                </a>
              </li>
            );
          })}
          {q.trim().length >= 2 && !loading && res && hits.every((h) => h.group === 'pages') ? (
            <li class="palette-empty" role="presentation">nothing found for “{q.trim()}”</li>
          ) : null}
        </ul>
      </div>
    </Modal>
  );
}
