import { defineConfig, devices } from '@playwright/test';

/**
 * E2E runs against a production build with the in-browser mock backend compiled in
 * (VITE_FROGGY_MOCK=1), so it needs no Supabase project and leaves `dist/` alone.
 * Most tests use reduced motion (no typing delays) to stay fast; `@motion` tests run the full show.
 *
 *   npm run test:e2e
 *   PW_CHROMIUM_PATH=/path/to/chrome npm run test:e2e   (use an already-installed Chromium)
 */
const PORT = 4173;
const executablePath = process.env.PW_CHROMIUM_PATH || undefined;

export default defineConfig({
  testDir: 'tests/e2e',
  timeout: 90_000,
  expect: { timeout: 15_000 },
  fullyParallel: true,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['github'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL: `http://localhost:${PORT}`,
    reducedMotion: 'reduce',
    trace: 'retain-on-failure',
    launchOptions: { executablePath },
  },
  projects: [
    { name: 'desktop', use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } } },
    { name: 'mobile', use: { ...devices['Pixel 7'] } },
  ],
  webServer: {
    command: `npx vite build --outDir ../dist-e2e --emptyOutDir && npx vite preview --outDir ../dist-e2e --port ${PORT} --strictPort`,
    port: PORT,
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
    env: { VITE_FROGGY_MOCK: '1' },
  },
});
