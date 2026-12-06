/** Small DOM helpers shared by the landing page and Froggy. No dependencies. */

export const $ = <T extends Element = HTMLElement>(sel: string, root: ParentNode = document): T | null =>
  root.querySelector<T>(sel);

export const $$ = <T extends Element = HTMLElement>(sel: string, root: ParentNode = document): T[] => [
  ...root.querySelectorAll<T>(sel),
];

/** querySelector that throws when the element is missing (for markup the page can't work without). */
export function must<T extends Element = HTMLElement>(sel: string, root: ParentNode = document): T {
  const el = root.querySelector<T>(sel);
  if (!el) throw new Error(`missing element: ${sel}`);
  return el;
}

export const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));
export const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
export const reducedMotion = (): boolean => matchMedia('(prefers-reduced-motion: reduce)').matches;
export const finePointer = (): boolean => matchMedia('(hover: hover) and (pointer: fine)').matches;

type Attr = string | number | boolean | null | undefined;
type Child = Node | string | null | undefined | false;
type Handlers = { [K in keyof HTMLElementEventMap]?: (e: HTMLElementEventMap[K]) => void };

export interface Props {
  class?: string;
  text?: string;
  attrs?: Record<string, Attr>;
  data?: Record<string, string>;
  style?: Record<string, string>;
  on?: Handlers;
}

/**
 * Builds an element. Text is always set via textContent, never parsed as HTML, so content from
 * the database can't inject markup.
 */
export function h<K extends keyof HTMLElementTagNameMap>(tag: K, props: Props = {}, ...children: Child[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (props.class) el.className = props.class;
  if (props.text != null) el.textContent = props.text;
  for (const [k, v] of Object.entries(props.attrs ?? {})) {
    if (v === false || v == null) continue;
    el.setAttribute(k, v === true ? '' : String(v));
  }
  for (const [k, v] of Object.entries(props.data ?? {})) el.dataset[k] = v;
  for (const [k, v] of Object.entries(props.style ?? {})) el.style.setProperty(k, v);
  for (const [k, fn] of Object.entries(props.on ?? {})) el.addEventListener(k, fn as EventListener);
  for (const c of children) if (c) el.append(c);
  return el;
}

/** `<svg class="ic"><use href="#id"/></svg>` for the page's icon sprite. */
export function icon(id: string, className = 'ic'): SVGSVGElement {
  const NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('class', className);
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  const use = document.createElementNS(NS, 'use');
  use.setAttribute('href', `#${id}`);
  svg.append(use);
  return svg;
}

/**
 * Safe inline markup for copy: `**bold**` → <b>, `*accent*` → <em class="serif"> (Fraunces).
 * Everything else is text.
 */
export function rich(src: string): DocumentFragment {
  const frag = document.createDocumentFragment();
  const re = /\*\*(.+?)\*\*|\*(.+?)\*/g;
  let last = 0;
  for (let m = re.exec(src); m; m = re.exec(src)) {
    if (m.index > last) frag.append(src.slice(last, m.index));
    if (m[1] != null) frag.append(h('b', { text: m[1] }));
    else frag.append(h('em', { class: 'serif', text: m[2] ?? '' }));
    last = m.index + m[0].length;
  }
  if (last < src.length) frag.append(src.slice(last));
  return frag;
}

/** Plain text of `rich()` markup (for screen-reader logs, titles). */
export const plain = (src: string): string => src.replace(/\*\*(.+?)\*\*|\*(.+?)\*/g, '$1$2');
