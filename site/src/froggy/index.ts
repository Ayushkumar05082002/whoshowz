/**
 * Froggy's public entry (lazy-loaded by the landing and events pages — see shared/froggy-launcher.ts).
 *   openFroggy({ city: 'gurgaon' })   opens the chat
 *   prefetchFroggy()                  warms images + the questionnaire on intent
 */
import './froggy.css';
import './mascot/mascot.css';
import { FroggyApp, type OpenOptions } from './app.ts';

export type { FroggyDone, OpenOptions } from './app.ts';
import type { Backend } from './backend.ts';
import { readConfig } from './config.ts';
import { SupabaseBackend } from './supabase.ts';

let app: Promise<FroggyApp> | null = null;

const captchaHost = () => document.querySelector<HTMLElement>('dialog.fg .fg-captcha') ?? document.body;

async function createBackend(): Promise<Backend> {
  const cfg = readConfig();
  // Statically false in production builds (unless VITE_FROGGY_MOCK=1), so the mock is dropped.
  if (import.meta.env.VITE_FROGGY_MOCK === '1' || (import.meta.env.DEV && cfg.mock)) {
    const { MockBackend } = await import('./mock.ts');
    return new MockBackend();
  }
  return new SupabaseBackend(cfg, captchaHost);
}

function getApp(): Promise<FroggyApp> {
  app ??= createBackend()
    .then((backend) => new FroggyApp(backend))
    .catch((err: unknown) => {
      app = null;
      throw err;
    });
  return app;
}

export async function openFroggy(opts: OpenOptions = {}): Promise<void> {
  await (await getApp()).open(opts);
}

export function prefetchFroggy(): void {
  getApp()
    .then((a) => a.prefetch())
    .catch(() => {});
}
