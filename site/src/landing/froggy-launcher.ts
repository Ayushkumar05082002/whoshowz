/**
 * Opens Froggy from any `[data-froggy]` element without putting Froggy in the landing bundle:
 * the chunk is fetched on intent (hover / focus / touch) or when the browser is idle, and the
 * click itself awaits it.
 *
 *   <a href="#join" data-froggy="nav">save my seat</a>
 *   <button data-froggy="city" data-city="gurgaon">…</button>
 *   https://www.whoshowz.in/#save-my-seat   (deep link, e.g. from the Instagram bio)
 */
import type * as FroggyEntry from '../froggy/index.ts';
import { toast } from '../shared/toast.ts';

type FroggyModule = typeof FroggyEntry;

export const DEEP_LINK = '#save-my-seat';

let chunk: Promise<FroggyModule> | null = null;

export function loadFroggy(): Promise<FroggyModule> {
  chunk ??= import('../froggy/index.ts').catch((err: unknown) => {
    chunk = null; // let the next click retry (e.g. after a flaky connection)
    throw err;
  });
  return chunk;
}

let warmed = false;
function warm(): void {
  if (warmed) return;
  warmed = true;
  loadFroggy()
    .then((m) => m.prefetchFroggy())
    .catch(() => {
      warmed = false;
    });
}

let opening = false;
async function open(source: string, city?: string, trigger?: HTMLElement | null): Promise<void> {
  if (opening) return;
  opening = true;
  trigger?.setAttribute('aria-busy', 'true');
  try {
    const m = await loadFroggy();
    await m.openFroggy({ source, city, returnFocus: trigger ?? undefined });
  } catch (err) {
    console.error('[froggy] failed to open', err);
    toast("froggy couldn't hop in — check your connection and **try again** 🐸", 4200);
  } finally {
    trigger?.removeAttribute('aria-busy');
    opening = false;
  }
}

export function initFroggyLauncher(): void {
  const intent = (e: Event) => {
    if ((e.target as Element | null)?.closest?.('[data-froggy]')) warm();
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
    void open(trigger.dataset.froggy || 'cta', trigger.dataset.city, trigger);
  });

  const fromHash = () => {
    if (location.hash === DEEP_LINK) void open('deeplink');
  };
  fromHash();
  addEventListener('hashchange', fromHash);
}
