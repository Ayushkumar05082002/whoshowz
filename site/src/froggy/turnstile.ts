/**
 * Cloudflare Turnstile (bot check) for anonymous sign-in and OTP requests. Only used when
 * VITE_TURNSTILE_SITE_KEY is set and captcha is enabled in supabase/config.jsonc.
 * "interaction-only": invisible unless Cloudflare decides it needs a click.
 */
interface TurnstileApi {
  render(el: HTMLElement, opts: Record<string, unknown>): string;
  remove(id: string): void;
}

declare global {
  interface Window {
    turnstile?: TurnstileApi;
  }
}

const SRC = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
let loading: Promise<TurnstileApi> | null = null;

function load(): Promise<TurnstileApi> {
  if (window.turnstile) return Promise.resolve(window.turnstile);
  loading ??= new Promise<TurnstileApi>((resolve, reject) => {
    const s = document.createElement('script');
    s.src = SRC;
    s.async = true;
    s.onload = () => (window.turnstile ? resolve(window.turnstile) : reject(new Error('turnstile_unavailable')));
    s.onerror = () => {
      loading = null;
      reject(new Error('turnstile_load_failed'));
    };
    document.head.append(s);
  });
  return loading;
}

export async function turnstileToken(siteKey: string, host: HTMLElement): Promise<string> {
  const api = await load();
  return new Promise<string>((resolve, reject) => {
    const slot = document.createElement('div');
    host.append(slot);
    let id = '';
    const done = (fn: () => void) => {
      fn();
      queueMicrotask(() => {
        try {
          api.remove(id);
        } catch {
          /* already gone */
        }
        slot.remove();
      });
    };
    id = api.render(slot, {
      sitekey: siteKey,
      appearance: 'interaction-only',
      theme: 'light',
      action: 'froggy',
      callback: (token: string) => done(() => resolve(token)),
      'error-callback': () => done(() => reject(new Error('turnstile_failed'))),
      'timeout-callback': () => done(() => reject(new Error('turnstile_timeout'))),
    });
  });
}
