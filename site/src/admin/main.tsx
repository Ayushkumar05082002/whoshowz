/** hq (/admin/): the WhoShowz control panel. */
import './zod-setup.ts';
import { render } from 'preact';
import { readConfig } from '../froggy/config.ts';
import { createApi } from './api.ts';
import { App } from './App.tsx';
import { createAdminBackend } from './backend.ts';
import { setServices } from './session.ts';

async function start(): Promise<void> {
  const root = document.getElementById('app')!;
  try {
    const backend = await createAdminBackend(readConfig());
    setServices({ backend, api: createApi(backend) });
    render(<App />, root);
  } catch (err) {
    console.error('[hq] could not start', err);
    root.innerHTML = '';
    const p = document.createElement('p');
    p.className = 'noscript';
    p.textContent = 'hq is not configured on this site (VITE_SUPABASE_URL / VITE_SUPABASE_PUBLISHABLE_KEY).';
    root.append(p);
  }
}

void start();
