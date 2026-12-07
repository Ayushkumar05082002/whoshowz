/**
 * Opens Froggy from any `[data-froggy]` element without putting Froggy in the page's bundle:
 * the chunk is fetched on intent (hover / focus / touch) or when the browser is idle, and the
 * click itself awaits it. Used by the landing page and the events page.
 *
 *   <a href="#join" data-froggy="nav">save my seat</a>
 *   <button data-froggy="city" data-city="gurgaon">…</button>
 *   https://www.whoshowz.in/#save-my-seat   (deep link, e.g. from the Instagram bio)
 */
import type { OpenOptions } from '../froggy/app.ts';
import type * as FroggyEntry from '../froggy/index.ts';
import { toast } from './toast.ts';

type FroggyModule = typeof FroggyEntry;

export const DEEP_LINK = '#save-my-seat';

/** Options every trigger-opened Froggy gets on this page (e.g. the events page's `onDone`). */
export type LauncherDefaults = Omit<OpenOptions, 'source' | 'city' | 'returnFocus'>;

let chunk: Promise<FroggyModule> | null = null;

export function loadFroggy(): Promise<FroggyModule> {
  chunk ??= import('../froggy/index.ts').catch((err: unknown) => {
    chunk = null; // let the next click retry (e.g. after a flaky connection)
    throw err;
  });
  return chunk;
}

let warmed = false;
/** Fetches the code, images and questionnaire ahead of a likely click. */
export function warmFroggy(): void {
  if (warmed) return;
  warmed = true;
  loadFroggy()
    .then((m) => m.prefetchFroggy())
    .catch(() => {
      warmed = false;
    });
}

let opening = false;
export async function openFroggyWith(opts: OpenOptions): Promise<void> {
  if (opening) return;
  opening = true;
  const trigger = opts.returnFocus;
  trigger?.setAttribute('aria-busy', 'true');
  try {
    const m = await loadFroggy();
    await m.openFroggy(opts);
  } catch (err) {
    console.error('[froggy] failed to open', err);
    toast("froggy couldn't hop in — check your connection and **try again** 🐸", 4200);
  } finally {
    trigger?.removeAttribute('aria-busy');
    opening = false;
  }
}

export function initFroggyLauncher(defaults: LauncherDefaults = {}): void {
  const intent = (e: Event) => {
    if ((e.target as Element | null)?.closest?.('[data-froggy]')) warmFroggy();
  };
  document.addEventListener('pointerover', intent, { passive: true });
  document.addEventListener('touchstart', intent, { passive: true });
  document.addEventListener('focusin', intent);

  // idle: fetch the code only (images + questionnaire wait for intent)
  const idle = (cb: () => void) =>
    'requestIdleCallback' in window ? requestIdleCallback(cb, { timeout: 4000 }) : setTimeout(cb, 2500);
  const onLoad = () => setTimeout(() => idle(() => void loadFroggy().catch(() => {})), 2500);
  if (document.readyState === 'complete') onLoad();
  else addEventListener('load', onLoad, { once: true });

  document.addEventListener('click', (e) => {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    const trigger = (e.target as Element | null)?.closest<HTMLElement>('[data-froggy]');
    if (!trigger) return;
    e.preventDefault();
    void openFroggyWith({ ...defaults, source: trigger.dataset.froggy || 'cta', city: trigger.dataset.city, returnFocus: trigger });
  });

  const fromHash = () => {
    if (location.hash === DEEP_LINK) void openFroggyWith({ ...defaults, source: 'deeplink' });
  };
  fromHash();
  addEventListener('hashchange', fromHash);
}
