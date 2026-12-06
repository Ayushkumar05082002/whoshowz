import { QUESTIONNAIRE_SLUG } from '@shared/rules.ts';

export interface FroggyConfig {
  /** In-browser mock backend: set VITE_FROGGY_MOCK=1, or leave Supabase unset during `vite dev`. */
  mock: boolean;
  supabaseUrl: string;
  publishableKey: string;
  apiBase: string;
  turnstileSiteKey: string | null;
  slug: string;
}

export class ConfigError extends Error {
  override name = 'ConfigError';
}

export function readConfig(): FroggyConfig {
  const env = import.meta.env;
  const supabaseUrl = (env.VITE_SUPABASE_URL ?? '').trim().replace(/\/+$/, '');
  const publishableKey = (env.VITE_SUPABASE_PUBLISHABLE_KEY ?? '').trim();
  const configured = Boolean(supabaseUrl && publishableKey);
  const mock = env.VITE_FROGGY_MOCK === '1' || (import.meta.env.DEV && !configured);

  if (!mock && !configured) {
    throw new ConfigError('VITE_SUPABASE_URL and VITE_SUPABASE_PUBLISHABLE_KEY must be set (see .env.example).');
  }
  if (mock && import.meta.env.DEV && !configured && env.VITE_FROGGY_MOCK !== '1') {
    // eslint-disable-next-line no-console -- dev-only hint
    console.info('[froggy] Supabase env not set — using the in-browser mock backend.');
  }

  return {
    mock,
    supabaseUrl,
    publishableKey,
    apiBase: `${supabaseUrl}/functions/v1/api`,
    turnstileSiteKey: env.VITE_TURNSTILE_SITE_KEY?.trim() || null,
    slug: env.VITE_FROGGY_QUESTIONNAIRE?.trim() || QUESTIONNAIRE_SLUG,
  };
}
