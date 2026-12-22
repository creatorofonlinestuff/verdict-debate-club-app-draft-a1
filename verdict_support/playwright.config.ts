import { defineConfig } from '@playwright/test';
import { existsSync, readFileSync } from 'node:fs';

// Load local env files into process.env without overriding anything already
// set. Values are never printed; the authenticated spec only needs to know
// whether VERDICT_TEST_AUTH_SECRET exists.
for (const file of ['.env', '.env.local']) {
  if (!existsSync(file)) continue;
  for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
    const match = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(line.trim());
    if (!match || process.env[match[1]] !== undefined) continue;
    // Pulled Vercel runtime markers would make the local server refuse to run.
    if (match[1] === 'VERCEL' || match[1].startsWith('VERCEL_') || match[1].startsWith('TURBO_') || match[1] === 'NX_DAEMON') continue;
    process.env[match[1]] = match[2].replace(/^['"]|['"]$/g, '');
  }
}

export default defineConfig({
  testDir: './e2e',
  outputDir: 'test-results',
  timeout: 90_000,
  expect: { timeout: 10_000 },
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [['list'], ['html', { open: 'never', outputFolder: 'playwright-report' }]],
  use: {
    baseURL: 'http://localhost:4189',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [
    { name: 'desktop-light', use: { viewport: { width: 1440, height: 900 }, colorScheme: 'light' } },
    { name: 'desktop-dark', use: { viewport: { width: 1440, height: 900 }, colorScheme: 'dark' } },
    { name: 'mobile-light', use: { viewport: { width: 390, height: 844 }, colorScheme: 'light' } },
    { name: 'mobile-dark', use: { viewport: { width: 390, height: 844 }, colorScheme: 'dark' } },
  ],
  webServer: [
    {
      // Local API + SQLite for the preview's /api proxy.
      command: 'node server.mjs',
      port: 4190,
      reuseExistingServer: false,
      timeout: 120_000,
      env: { ...process.env, PORT: '4190' },
    },
    {
      // Exactly one preview instance on the pinned port; a busy port fails the
      // run instead of silently testing someone else's server.
      command: 'npx vite preview --port 4189 --strictPort',
      port: 4189,
      reuseExistingServer: false,
      timeout: 120_000,
      env: { ...process.env },
    },
  ],
});
