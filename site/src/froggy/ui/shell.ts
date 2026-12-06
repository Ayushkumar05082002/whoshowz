/**
 * The full-screen chat: a native modal <dialog> (focus trap, inert page, Esc) over the sky.
 *
 *  ┌ header: back · brand · lily-pad progress · sync chip · close ┐
 *  │ stage (Froggy on his cloud) │ chat (bubbles, then the step's controls) │
 */
import sky1280jpg from '../../../assets/img/froggy/sky-1280.jpg';
import sky1280 from '../../../assets/img/froggy/sky-1280.webp';
import sky2048 from '../../../assets/img/froggy/sky-2048.webp';
import skyPortrait from '../../../assets/img/froggy/sky-portrait-900.webp';
import { h, icon } from '../../shared/dom.ts';
import { Progress } from './progress.ts';
import { Thread } from './thread.ts';

export interface Shell {
  dialog: HTMLDialogElement;
  stage: HTMLElement;
  chat: HTMLElement;
  thread: Thread;
  controls: HTMLElement;
  back: HTMLButtonElement;
  close: HTMLButtonElement;
  progress: Progress;
  sync: HTMLElement;
  captcha: HTMLElement;
}

export const SKY_SOURCES = { sky1280, sky2048, skyPortrait, sky1280jpg };

export function buildShell(): Shell {
  const sky = h(
    'div',
    { class: 'fg-sky', attrs: { 'aria-hidden': 'true' } },
    h(
      'picture',
      {},
      h('source', { attrs: { media: '(orientation: portrait) and (max-width: 899px)', type: 'image/webp', srcset: skyPortrait } }),
      h('source', { attrs: { type: 'image/webp', srcset: `${sky1280} 1280w, ${sky2048} 2048w`, sizes: '100vw' } }),
      h('img', { attrs: { src: sky1280jpg, alt: '', decoding: 'async' } }),
    ),
    h('div', { class: 'clouds' }),
    h('div', { class: 'clouds c-soft fg-clouds-b' }),
  );

  const back = h('button', { class: 'fg-icon-btn fg-back', attrs: { type: 'button', 'aria-label': 'back', hidden: true } }, h('span', { text: '←', attrs: { 'aria-hidden': 'true' } }));
  const close = h('button', { class: 'fg-icon-btn fg-close', attrs: { type: 'button', 'aria-label': 'close — your answers are saved' } }, icon('i-x'));
  const progress = new Progress();
  const sync = h('span', { class: 'fg-sync', attrs: { role: 'status', 'aria-live': 'polite' } });
  const brand = h(
    'p',
    { class: 'fg-brand', attrs: { 'aria-hidden': 'true' } },
    icon('i-ast', 'fg-brand-mark'),
    h('span', { text: 'froggy' }),
  );

  const header = h('header', { class: 'fg-top' }, back, brand, progress.el, sync, close);
  const stage = h('div', { class: 'fg-stage' }, h('div', { class: 'fg-cloud', attrs: { 'aria-hidden': 'true' } }));
  const threadEl = h('div', { class: 'fg-thread' });
  const controls = h('div', { class: 'fg-controls' });
  const captcha = h('div', { class: 'fg-captcha' });
  const chat = h('section', { class: 'fg-chat', attrs: { 'aria-label': 'chat with froggy' } }, threadEl, controls, captcha);
  const log = h('div', { class: 'sr-only', attrs: { role: 'log', 'aria-live': 'polite', 'aria-label': 'froggy says' } });

  const dialog = h(
    'dialog',
    { class: 'fg', attrs: { 'aria-labelledby': 'fg-title' } },
    sky,
    h('h2', { class: 'sr-only', text: 'chat with froggy — save my seat', attrs: { id: 'fg-title' } }),
    h('div', { class: 'fg-frame' }, header, h('div', { class: 'fg-main' }, stage, chat)),
    log,
    h('div', { class: 'toast', attrs: { role: 'status', 'aria-live': 'polite' } }),
  );

  return { dialog, stage, chat, thread: new Thread(threadEl, log), controls, back, close, progress, sync, captcha };
}
