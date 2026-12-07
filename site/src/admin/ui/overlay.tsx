/**
 * Dialogs (native <dialog>: focus trap, Esc and the top layer for free), side drawers, typed
 * confirmations, tabs and menus.
 */
import type { ComponentChildren } from 'preact';
import { useEffect, useId, useRef, useState } from 'preact/hooks';
import { Button } from './core.tsx';
import { Icon, type IconName } from './icons.tsx';
import { popLayer, pushLayer } from './layer.ts';

function useDialog(open: boolean, onClose: () => void) {
  const ref = useRef<HTMLDialogElement>(null);
  const closing = useRef(false);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) {
      closing.current = false;
      d.showModal();
      pushLayer(d);
    } else if (!open && d.open) {
      closing.current = true;
      d.close();
      popLayer(d);
    }
  }, [open]);
  // unmounted while open: the dialog leaves the DOM (and the top layer) with it
  useEffect(() => () => {
    if (ref.current) popLayer(ref.current);
  }, []);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    const onCancel = (e: Event) => {
      e.preventDefault();
      onClose();
    };
    const onClick = (e: MouseEvent) => {
      // a click on the backdrop (the dialog element itself, outside its box)
      if (e.target !== d) return;
      const r = d.getBoundingClientRect();
      if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) onClose();
    };
    d.addEventListener('cancel', onCancel);
    d.addEventListener('click', onClick);
    return () => {
      d.removeEventListener('cancel', onCancel);
      d.removeEventListener('click', onClick);
    };
  }, [onClose]);
  return ref;
}

export function Modal({ open, onClose, title, children, footer, size = 'md' }: {
  open: boolean; onClose: () => void; title: ComponentChildren; children: ComponentChildren; footer?: ComponentChildren; size?: 'sm' | 'md' | 'lg';
}) {
  const ref = useDialog(open, onClose);
  const id = useId();
  return (
    <dialog ref={ref} class={`modal modal-${size}`} aria-labelledby={id}>
      {open ? (
        <div class="modal-box">
          <div class="modal-h">
            <h2 id={id} class="modal-title">{title}</h2>
            <button type="button" class="icon-btn" aria-label="close" onClick={onClose}><Icon name="x" /></button>
          </div>
          <div class="modal-body">{children}</div>
          {footer ? <div class="modal-f">{footer}</div> : null}
        </div>
      ) : null}
    </dialog>
  );
}

export function Drawer({ open, onClose, title, sub, children, footer, wide = false }: {
  open: boolean; onClose: () => void; title: ComponentChildren; sub?: ComponentChildren; children: ComponentChildren; footer?: ComponentChildren; wide?: boolean;
}) {
  const ref = useDialog(open, onClose);
  const id = useId();
  return (
    <dialog ref={ref} class={`drawer${wide ? ' drawer-wide' : ''}`} aria-labelledby={id}>
      {open ? (
        <div class="drawer-box">
          <div class="drawer-h">
            <div>
              <h2 id={id} class="drawer-title">{title}</h2>
              {sub ? <p class="drawer-sub">{sub}</p> : null}
            </div>
            <button type="button" class="icon-btn" aria-label="close" onClick={onClose}><Icon name="x" /></button>
          </div>
          <div class="drawer-body">{children}</div>
          {footer ? <div class="drawer-f">{footer}</div> : null}
        </div>
      ) : null}
    </dialog>
  );
}

/**
 * Confirms a consequential action. `typed` makes them type a word (the event slug, "refund", …)
 * before the button unlocks.
 */
export function ConfirmDialog({ open, onClose, onConfirm, title, children, confirmLabel, danger = false, typed, busy }: {
  open: boolean; onClose: () => void; onConfirm: () => void; title: string; children?: ComponentChildren;
  confirmLabel: string; danger?: boolean; typed?: string; busy?: boolean;
}) {
  const [value, setValue] = useState('');
  const inputId = useId();
  useEffect(() => {
    if (open) setValue('');
  }, [open]);
  const ok = !typed || value.trim() === typed;
  return (
    <Modal
      open={open}
      onClose={onClose}
      title={title}
      size="sm"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>keep it</Button>
          <Button variant={danger ? 'danger' : 'primary'} onClick={onConfirm} disabled={!ok} busy={busy}>{confirmLabel}</Button>
        </>
      }
    >
      <div class="confirm-body">{children}</div>
      {typed ? (
        <div class="field">
          <label for={inputId}>type <code>{typed}</code> to confirm</label>
          <input id={inputId} class="input" value={value} autoComplete="off" spellcheck={false} onInput={(e) => setValue(e.currentTarget.value)} />
        </div>
      ) : null}
    </Modal>
  );
}

export interface TabDef { key: string; label: ComponentChildren; count?: number | null }

export function Tabs({ tabs, active, onChange, label }: { tabs: TabDef[]; active: string; onChange: (k: string) => void; label: string }) {
  const refs = useRef<Record<string, HTMLButtonElement | null>>({});
  const move = (dir: number) => {
    const i = tabs.findIndex((t) => t.key === active);
    const next = tabs[(i + dir + tabs.length) % tabs.length]!;
    onChange(next.key);
    refs.current[next.key]?.focus();
  };
  return (
    <div class="tabs" role="tablist" aria-label={label}>
      {tabs.map((t) => (
        <button
          key={t.key}
          ref={(el) => { refs.current[t.key] = el; }}
          type="button"
          role="tab"
          id={`tab-${t.key}`}
          aria-selected={t.key === active}
          tabIndex={t.key === active ? 0 : -1}
          class="tab"
          onClick={() => onChange(t.key)}
          onKeyDown={(e) => {
            if (e.key === 'ArrowRight') { e.preventDefault(); move(1); }
            if (e.key === 'ArrowLeft') { e.preventDefault(); move(-1); }
          }}
        >
          {t.label}
          {t.count !== undefined && t.count !== null ? <span class="tab-count">{t.count}</span> : null}
        </button>
      ))}
    </div>
  );
}

export interface MenuItem { label: string; icon?: IconName; onSelect: () => void; danger?: boolean; disabled?: boolean; hint?: string }

/** A "more actions" menu (button + list), keyboard navigable. */
export function Menu({ items, label = 'more actions', buttonLabel, align = 'end' }: { items: Array<MenuItem | null | false>; label?: string; buttonLabel?: string; align?: 'start' | 'end' }) {
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  const list = items.filter(Boolean) as MenuItem[];
  useEffect(() => {
    if (!open) return;
    const off = (e: MouseEvent) => {
      if (!wrap.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', off);
    wrap.current?.querySelector<HTMLButtonElement>('[role="menuitem"]:not([disabled])')?.focus();
    return () => document.removeEventListener('pointerdown', off);
  }, [open]);
  if (!list.length) return null;
  const focusNext = (dir: number) => {
    const els = [...(wrap.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not([disabled])') ?? [])];
    const i = els.indexOf(document.activeElement as HTMLButtonElement);
    els[(i + dir + els.length) % els.length]?.focus();
  };
  return (
    <div class="menu-wrap" ref={wrap}>
      <button
        type="button"
        class={buttonLabel ? 'btn btn-default' : 'icon-btn'}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={buttonLabel ? undefined : label}
        onClick={() => setOpen(!open)}
      >
        {buttonLabel ? <>{buttonLabel} <Icon name="chevronDown" size={15} /></> : <Icon name="more" />}
      </button>
      {open ? (
        <div
          class={`menu menu-${align}`}
          role="menu"
          aria-label={label}
          onKeyDown={(e) => {
            if (e.key === 'Escape') { setOpen(false); (wrap.current?.firstElementChild as HTMLElement | null)?.focus(); }
            if (e.key === 'ArrowDown') { e.preventDefault(); focusNext(1); }
            if (e.key === 'ArrowUp') { e.preventDefault(); focusNext(-1); }
          }}
        >
          {list.map((it) => (
            <button
              key={it.label}
              type="button"
              role="menuitem"
              class={`menu-item${it.danger ? ' is-danger' : ''}`}
              disabled={it.disabled}
              title={it.hint}
              onClick={() => { setOpen(false); it.onSelect(); }}
            >
              {it.icon ? <Icon name={it.icon} size={16} /> : null}
              {it.label}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}
