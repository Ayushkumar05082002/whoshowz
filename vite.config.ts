import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

const fromRoot = (p: string) => fileURLToPath(new URL(p, import.meta.url));

export default defineConfig({
  root: fromRoot('site'),
  envDir: fromRoot('.'),
  publicDir: fromRoot('site/public'),
  resolve: {
    alias: {
      // Shared with the Supabase Edge Function (Deno): API contract + validation rules.
      '@shared': fromRoot('supabase/functions/_shared'),
      // Questionnaire content (used only by the dev-only mock backend).
      '@content': fromRoot('supabase/content'),
    },
  },
  // JSX is only used by hq (/admin/, Preact). Vite 8's oxc transform handles it; no plugin needed.
  oxc: { jsx: { runtime: 'automatic', importSource: 'preact' } },
  // several pages, no SPA fallback: an unknown path is a 404, not the landing page. Always link
  // folders with the trailing slash (/events/), which is what the static host serves.
  appType: 'mpa',
  server: {
    port: 5173,
    fs: { allow: [fromRoot('.')] },
  },
  preview: { port: 4173 },
  build: {
    outDir: fromRoot('dist'),
    emptyOutDir: true,
    target: 'es2022',
    sourcemap: true,
    reportCompressedSize: true,
    rolldownOptions: {
      input: {
        main: fromRoot('site/index.html'),
        events: fromRoot('site/events/index.html'),
        terms: fromRoot('site/legal/terms/index.html'),
        privacy: fromRoot('site/legal/privacy/index.html'),
        refunds: fromRoot('site/legal/refunds/index.html'),
        contact: fromRoot('site/legal/contact/index.html'),
        admin: fromRoot('site/admin/index.html'),
        unsubscribe: fromRoot('site/unsubscribe/index.html'),
      },
    },
  },
});
