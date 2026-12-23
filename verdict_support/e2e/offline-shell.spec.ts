import { expect, test } from '@playwright/test';

// Offline shell audit: a hard reload of /club with the network off must render
// the app from the cached shell + hashed assets instead of the browser error
// page, while a mutation still fails rather than being served from cache.

test('club reload renders the shell offline and mutations are never cached', async ({ page, context }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-light', 'One viewport is enough for the offline shell audit.');
  test.setTimeout(120_000);

  const brand = page.locator('.club-brand');
  await page.goto('/club');
  await expect(brand).toBeVisible();

  // Wait for the production worker to activate, then reload once online so
  // every asset of this page is fetched through it and cached.
  await page.evaluate(async () => { await navigator.serviceWorker.ready; });
  await page.waitForFunction(() => Boolean(navigator.serviceWorker.controller), null, { timeout: 30_000 });
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => Boolean(navigator.serviceWorker.controller), null, { timeout: 30_000 });

  await context.setOffline(true);
  expect(await page.evaluate(() => navigator.onLine)).toBe(false);

  // Hard reload with no network: the worker answers with the cached shell.
  await page.reload({ waitUntil: 'domcontentloaded' });
  await expect(brand).toBeVisible({ timeout: 30_000 });
  expect(new URL(page.url()).pathname).toBe('/club');
  expect(await page.content()).not.toContain('ERR_INTERNET_DISCONNECTED');

  // A mutation must reach the network or fail: never a cached response.
  const mutation = await page.evaluate(async () => {
    try {
      const response = await fetch('/api/tests/draft', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ probe: 'offline-shell' }),
      });
      return { settled: 'response' as const, status: response.status };
    } catch {
      return { settled: 'rejected' as const, status: 0 };
    }
  });
  expect(mutation.settled).toBe('rejected');

  // Back online the same page recovers without any cache weirdness.
  await context.setOffline(false);
  expect(await page.evaluate(() => navigator.onLine)).toBe(true);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await expect(brand).toBeVisible({ timeout: 30_000 });
  await expect.poll(
    () => page.evaluate(() => fetch('/api/health').then(response => response.ok).catch(() => false)),
    { timeout: 30_000 },
  ).toBe(true);
});
