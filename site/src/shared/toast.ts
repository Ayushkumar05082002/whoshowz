import { rich } from './dom.ts';

const timers = new WeakMap<HTMLElement, ReturnType<typeof setTimeout>>();

/**
 * Shows a toast. `**bold**` renders neon (text only, never HTML). While a modal dialog is open
 * the toast is shown inside it (the page's own #toast would sit underneath the top layer). With
 * dialogs stacked (Froggy over the events page's sheet), the last one in the document wins — pages
 * keep their dialogs in the order they stack, and Froggy's is appended last.
 */
export function toast(message: string, ms = 3200): void {
  const inDialogs = document.querySelectorAll<HTMLElement>('dialog[open] .toast');
  const el = inDialogs[inDialogs.length - 1] ?? document.getElementById('toast');
  if (!el) return;
  el.replaceChildren(rich(message));
  el.classList.add('show');
  clearTimeout(timers.get(el));
  timers.set(el, setTimeout(() => el.classList.remove('show'), ms));
}
