/**
 * One Supabase Auth client per page, shared by Froggy and the events page. Same storage key on
 * every page, so finishing the quiz on the landing page means you're signed in on /events/ too.
 * (Two GoTrueClients on one page would fight over the same storage key and its lock.)
 */
import { GoTrueClient } from '@supabase/auth-js';

export const AUTH_STORAGE_KEY = 'whoshowz-froggy-auth';

let client: GoTrueClient | null = null;

/**
 * A separate Auth client with its own storage, for hq (/admin/): its session lives in
 * sessionStorage under its own key, so it never mixes with a member's session in this browser
 * and is gone when the tab closes. Public pages load third-party scripts (Razorpay, Turnstile);
 * hq doesn't, and its staff tokens shouldn't sit in localStorage next to them.
 */
export function createAuthClient(cfg: { supabaseUrl: string; publishableKey: string; storageKey: string; storage: Storage }): GoTrueClient {
  return new GoTrueClient({
    url: `${cfg.supabaseUrl}/auth/v1`,
    headers: { apikey: cfg.publishableKey },
    storageKey: cfg.storageKey,
    storage: cfg.storage,
    persistSession: true,
    autoRefreshToken: true,
    detectSessionInUrl: false,
  });
}

export function authClient(cfg: { supabaseUrl: string; publishableKey: string }): GoTrueClient {
  client ??= new GoTrueClient({
    url: `${cfg.supabaseUrl}/auth/v1`,
    headers: { apikey: cfg.publishableKey },
    storageKey: AUTH_STORAGE_KEY,
    persistSession: true,
    autoRefreshToken: true,
    detectSessionInUrl: false,
  });
  return client;
}
