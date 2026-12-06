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
  },
});
