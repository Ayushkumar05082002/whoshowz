/**
 * Email preferences (/unsubscribe/?t=…): the page every email's footer links to. The signed token
 * in the link is the only key: no sign-in. It's taken out of the address bar as soon as the page
 * reads it (screenshots, shared tabs), and the page sends no Referer.
 */
import type { PrefsDTO } from '@shared/contract.ts';
import { readConfig } from '../froggy/config.ts';
import { h, must } from '../shared/dom.ts';

const TOKEN_RE = /^[0-9a-f]{32}\.[0-9a-f]{32}$/;
const body = must('#up-body');

const params = new URLSearchParams(location.search);
const token = params.get('t') ?? '';
if (params.has('t')) history.replaceState(null, '', location.pathname);

type Api = {
  get(): Promise<PrefsDTO>;
  save(change: Partial<Pick<PrefsDTO, 'news' | 'announcements' | 'whatsapp'>>): Promise<PrefsDTO>;
};

class HttpFail extends Error {
  constructor(readonly status: number) {
    super(`HTTP ${status}`);
  }
}

function httpApi(): Api {
  const cfg = readConfig();
  if (cfg.mock) return demoApi();
  const call = async (init?: RequestInit, query = ''): Promise<PrefsDTO> => {
    const res = await fetch(`${cfg.apiBase}/v1/email-prefs${query}`, {
      ...init,
      headers: { apikey: cfg.publishableKey, ...(init?.body ? { 'content-type': 'application/json' } : {}) },
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw new HttpFail(res.status);
    return (await res.json()) as PrefsDTO;
  };
  return {
    get: () => call(undefined, `?${new URLSearchParams({ t: token })}`),
    save: (change) => call({ method: 'POST', body: JSON.stringify({ t: token, ...change }) }),
  };
}

/** `vite dev` without Supabase: a pretend account, so the page can be seen and tested. */
function demoApi(): Api {
  let p: PrefsDTO = { email: 'f•••@example.com', news: false, announcements: true, hasWhatsapp: true, whatsapp: true };
  return {
    get: async () => p,
    save: async (c) => {
      p = { ...p, ...c };
      if (c.news) p.announcements = true;
      if (c.announcements === false) p.news = false;
      return p;
    },
  };
}

function message(text: string, extra?: Node): void {
  body.replaceChildren(h('p', { class: 'up-note', text }), ...(extra ? [extra] : []));
}

function badLink(): void {
  const p = h('p', { class: 'up-note' }, 'open the newest email from us and tap its link again, or ', h('a', { attrs: { href: '/legal/contact/' }, text: 'write to us' }), ' and we\'ll sort it.');
  message('this link doesn\'t work any more.', p);
}

function toggle(name: keyof PrefsDTO, title: string, sub: string, checked: boolean): HTMLLabelElement {
  const input = h('input', { attrs: { type: 'checkbox', name, role: 'switch' } });
  input.checked = checked;
  return h('label', { class: 'up-row' }, h('span', { class: 'up-row-title', text: title }), input, h('span', { class: 'up-row-sub', text: sub }));
}

function render(api: Api, p: PrefsDTO): void {
  const form = h('form', { class: 'up-form', attrs: { novalidate: true } });
  const ann = toggle('announcements', 'city launches & announcements', 'when tables open in your city, or something big changes for everyone.', p.announcements);
  const news = toggle('news', 'news', 'new tables and events near you, every now and then.', p.news);
  const wa = p.hasWhatsapp ? toggle('whatsapp', 'WhatsApp', 'messages about your own table: the venue drop, changes, reminders.', p.whatsapp) : null;
  const status = h('span', { class: 'up-status', attrs: { role: 'status' } });
  const save = h('button', { class: 'up-save', attrs: { type: 'submit' }, text: 'save' });
  const allOff = h('button', { class: 'up-off', attrs: { type: 'button' }, text: 'unsubscribe from all of these' });
  form.append(
    h('div', { class: 'up-list' }, ann, news, wa),
    h('div', { class: 'up-actions' }, save, allOff, status),
  );
  const input = (l: HTMLLabelElement | null) => l?.querySelector('input') ?? null;

  // news needs announcements on; announcements off takes news with it (what the server does too)
  input(news)!.addEventListener('change', () => {
    if (input(news)!.checked) input(ann)!.checked = true;
  });
  input(ann)!.addEventListener('change', () => {
    if (!input(ann)!.checked) input(news)!.checked = false;
  });

  const send = async (change: Parameters<Api['save']>[0]) => {
    save.disabled = true;
    allOff.disabled = true;
    status.className = 'up-status';
    status.textContent = 'saving…';
    try {
      const next = await api.save(change);
      render(api, next);
      const s = body.querySelector('.up-status')!;
      s.textContent = 'saved ✓';
    } catch (e) {
      save.disabled = false;
      allOff.disabled = false;
      status.className = 'up-status is-error';
      status.textContent = e instanceof HttpFail && e.status === 404 ? 'this link doesn\'t work any more.' : 'couldn\'t save. check your connection and try again.';
    }
  };

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const change: Parameters<Api['save']>[0] = {};
    if (input(ann)!.checked !== p.announcements) change.announcements = input(ann)!.checked;
    if (input(news)!.checked !== p.news) change.news = input(news)!.checked;
    if (wa && input(wa)!.checked !== p.whatsapp) change.whatsapp = input(wa)!.checked;
    if (!Object.keys(change).length) {
      status.className = 'up-status';
      status.textContent = 'nothing changed.';
      return;
    }
    void send(change);
  });
  allOff.addEventListener('click', () => void send({ announcements: false }));

  body.replaceChildren(
    h('p', { class: 'up-for' }, 'for ', h('b', { text: p.email ?? 'your account' })),
    form,
    h('p', { class: 'up-always', text: 'emails about your own seats (confirmations, the venue drop, changes and refunds) always come: they\'re part of your booking.' }),
  );
}

async function start(): Promise<void> {
  let api: Api;
  try {
    api = httpApi();
  } catch {
    message('preferences aren\'t available right now. please try again later.');
    return;
  }
  if (!TOKEN_RE.test(token) && !readConfig().mock) {
    badLink();
    return;
  }
  try {
    render(api, await api.get());
  } catch (e) {
    if (e instanceof HttpFail && (e.status === 404 || e.status === 422)) badLink();
    else message('couldn\'t load your preferences. check your connection and reload.');
  }
}

void start();
