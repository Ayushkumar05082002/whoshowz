/**
 * Which element is on top: the newest open modal <dialog>, else <body>. A modal dialog sits in the
 * browser's top layer and makes the rest of the page inert, so anything that must stay visible and
 * clickable while one is open (toasts) has to live inside it.
 */
const stack: HTMLElement[] = [];
const listeners = new Set<() => void>();

export const topHost = (): HTMLElement => stack[stack.length - 1] ?? document.body;

function changed() {
  for (const fn of listeners) fn();
}

export function pushLayer(el: HTMLElement): void {
  if (!stack.includes(el)) stack.push(el);
  changed();
}

export function popLayer(el: HTMLElement): void {
  const i = stack.lastIndexOf(el);
  if (i < 0) return;
  stack.splice(i, 1);
  changed();
}

export function onLayerChange(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
