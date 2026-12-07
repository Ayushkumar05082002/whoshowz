/**
 * Site content run from hq: banners (a dismissible card in the corner) and the FAQ. Fetched from
 * GET /v1/content once the page is idle; until then (and whenever the API can't be reached) the
 * page keeps its static HTML, which starts out identical to what hq seeds. Used by the landing
 * page and /events/. No framework and no zod here: public bundles stay small.
 */
import type { BannerPublicDTO, ContentDTO, FaqPublicDTO } from '@shared/contract.ts';
import { readConfig } from '../froggy/config.ts';

type Page = 'landing' | 'events';

const DISMISSED_KEY = 'whoshowz.banners.dismissed';
const SAFE_LINK = /^(https:\/\/[^\s<>"']+|\/[^\s<>"']*)$/;
const INLINE = /\*\*(.+?)\*\*|\[([^\]\n]+)\]\(([^)\s]+)\)/g;

/** **bold** and [label](https://… or /path) as DOM nodes; everything else is text. */
export function richText(text: string, linkClass?: string): DocumentFragment {
  const frag = document.createDocumentFragment();
  let at = 0;
  for (const m of text.matchAll(INLINE)) {
    if (m.index! > at) frag.append(text.slice(at, m.index));
    if (m[1] !== undefined) {
      const b = document.createElement('b');
      b.textContent = m[1];
      frag.append(b);
    } else if (SAFE_LINK.test(m[3]!)) {
      frag.append(link(m[3]!, m[2]!, linkClass));
    } else {
      frag.append(m[2]!);
    }
    at = m.index! + m[0].length;
  }
  if (at < text.length) frag.append(text.slice(at));
  return frag;
}

function link(href: string, label: string, cls?: string): HTMLAnchorElement {
  const a = document.createElement('a');
  a.href = href;
  a.textContent = label;
  if (cls) a.className = cls;
  if (href.startsWith('https://') && new URL(href).host !== location.host) {
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
  }
  return a;
}

/* ---------------------------------------------------------------- banners */

function dismissed(): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(DISMISSED_KEY) ?? '[]') as unknown;
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

function dismiss(id: string): void {
  try {
    localStorage.setItem(DISMISSED_KEY, JSON.stringify([id, ...dismissed().filter((x) => x !== id)].slice(0, 50)));
  } catch {
    // private mode: it comes back next visit, which is fine
  }
}

/** One banner at a time (the first not yet dismissed); closing it shows the next. */
export function renderBanners(banners: BannerPublicDTO[]): void {
  document.querySelector('.site-banner')?.remove();
  const gone = new Set(dismissed());
  const b = banners.find((x) => !gone.has(x.id));
  if (!b) return;
  const card = document.createElement('aside');
  card.className = `site-banner site-banner-${b.tone}`;
  card.setAttribute('aria-label', 'announcement');
  card.dataset.id = b.id;
  const msg = document.createElement('p');
  msg.className = 'site-banner-msg';
  msg.textContent = b.message;
  card.append(msg);
  if (b.linkUrl && SAFE_LINK.test(b.linkUrl)) {
    const a = link(b.linkUrl, b.linkLabel || 'see more', 'site-banner-link');
    a.append(' →');
    card.append(a);
  }
  const close = document.createElement('button');
  close.type = 'button';
  close.className = 'site-banner-close';
  close.setAttribute('aria-label', 'dismiss announcement');
  close.textContent = '×';
  close.addEventListener('click', () => {
    dismiss(b.id);
    renderBanners(banners);
  });
  card.append(close);
  document.body.append(card);
}

/* ---------------------------------------------------------------- FAQ */

const signature = (items: Array<{ q: string; a: string }>) => items.map((x) => `${x.q.trim()}\u0001${x.a.replace(/\s+/g, ' ').trim()}`).join('\u0002');

/** Replaces the FAQ list when hq's differs from the HTML (same markup the page already uses). */
export function renderFaqs(page: Page, faqs: FaqPublicDTO[]): void {
  const list = document.querySelector<HTMLElement>(page === 'landing' ? '.faq-list' : '.ev-faq-list');
  if (!list || faqs.length === 0) return;
  const current = [...list.querySelectorAll('details')].map((d) => ({
    q: d.querySelector('summary')?.textContent ?? '',
    a: d.querySelector('.ans')?.textContent ?? '',
  }));
  const next = faqs.map((f) => ({ f, ans: richText(f.answer, page === 'events' ? 'ev-link' : undefined) }));
  if (signature(current) === signature(next.map((x) => ({ q: x.f.question, a: x.ans.textContent ?? '' })))) return;

  const open = list.querySelector('details[open] summary')?.textContent?.trim();
  list.replaceChildren(...next.map(({ f, ans }, i) => {
    const d = document.createElement('details');
    d.name = 'faq';
    d.open = open ? f.question.trim() === open : i === 0;
    const s = document.createElement('summary');
    s.append(f.question);
    if (page === 'landing') {
      // the "+" that turns into "×" (landing styles)
      const NS = 'http://www.w3.org/2000/svg';
      const plus = document.createElement('span');
      plus.className = 'plus';
      const svg = document.createElementNS(NS, 'svg');
      const use = document.createElementNS(NS, 'use');
      use.setAttribute('href', '#i-plus');
      svg.append(use);
      plus.append(svg);
      s.append(' ', plus);
    }
    const a = document.createElement('div');
    a.className = 'ans';
    a.append(ans);
    d.append(s, a);
    return d;
  }));
}

/* ---------------------------------------------------------------- load */

async function fetchContent(page: Page, city: string | null): Promise<ContentDTO | null> {
  let cfg;
  try {
    cfg = readConfig();
  } catch {
    return null;
  }
  if (cfg.mock) return null;
  const q = new URLSearchParams({ page });
  if (city) q.set('city', city);
  const res = await fetch(`${cfg.apiBase}/v1/content?${q}`, {
    headers: { apikey: cfg.publishableKey },
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) return null;
  return (await res.json()) as ContentDTO;
}

const idle = (fn: () => void) =>
  'requestIdleCallback' in window ? requestIdleCallback(fn, { timeout: 3000 }) : setTimeout(fn, 1200);

/** Once the page is idle: banners and FAQ from hq. Failures leave the static page as it is. */
export function loadSiteContent(page: Page, city: () => string | null = () => null): void {
  idle(() => {
    fetchContent(page, city())
      .then((c) => {
        if (!c) return;
        renderBanners(c.banners);
        renderFaqs(page, c.faqs);
      })
      .catch((err: unknown) => {
        if (import.meta.env.DEV) console.warn('[content] could not load banners/FAQ', err);
      });
  });
}
