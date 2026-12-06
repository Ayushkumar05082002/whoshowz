/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_SITE_URL?: string;
  readonly VITE_SUPABASE_URL?: string;
  /** sb_publishable_… (or the legacy anon key). Safe to ship to browsers. */
  readonly VITE_SUPABASE_PUBLISHABLE_KEY?: string;
  /** Cloudflare Turnstile site key. Leave empty to skip the bot check. */
  readonly VITE_TURNSTILE_SITE_KEY?: string;
  /** "1" = in-browser mock backend (no Supabase needed). */
  readonly VITE_FROGGY_MOCK?: string;
  readonly VITE_FROGGY_QUESTIONNAIRE?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
