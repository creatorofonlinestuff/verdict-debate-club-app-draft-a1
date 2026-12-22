import { expect, test, type Page } from '@playwright/test';

const overflow = (page: Page) => page.evaluate(() => ({
  scrollWidth: document.documentElement.scrollWidth,
  clientWidth: document.documentElement.clientWidth,
  bodyScroll: document.body.scrollWidth,
}));

function watch(page: Page) {
  const errors: string[] = [];
  const failed: string[] = [];
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  page.on('pageerror', error => errors.push(String(error)));
  page.on('response', response => {
    if (response.status() >= 400) failed.push(`${response.status()} ${response.request().method()} ${response.url()}`);
  });
  return { errors, failed };
}

test('login, sandbox and club render without overflow or console errors', async ({ page }) => {
  const log = watch(page);
  await page.goto('/');
  await expect(page.getByRole('link', { name: /Try Live Sandbox Round/i })).toBeVisible();
  await expect(page.getByRole('heading', { level: 2 }).first()).toBeVisible();
  const loginOverflow = await overflow(page);
  expect(loginOverflow.scrollWidth).toBeLessThanOrEqual(loginOverflow.clientWidth);

  await page.goto('/sandbox');
  await expect(page.getByRole('heading', { name: /first clash in five seconds/i })).toBeVisible();
  // Live route through the preview proxy: the deterministic engine answers an
  // anonymous sandbox request with a grounded three-step rebuttal.
  await page.getByRole('button', { name: 'Counter-rebuttal' }).first().click();
  await expect(page.getByText(/SURGICAL REBUTTAL/)).toBeVisible();
  await page.getByRole('button', { name: 'Generate RFD' }).click();
  await page.getByRole('button', { name: 'Open ballot drawer' }).click();
  for (const tab of ['Decision', 'Drops', 'Rubric', 'Next argument']) {
    await expect(page.getByRole('tab', { name: new RegExp(`^${tab}`) })).toBeVisible();
  }
  await page.getByRole('button', { name: 'Close panel' }).click();
  // Dark theme round trip persists locally.
  await page.getByRole('button', { name: 'Obsidian theme' }).click();
  await expect(page.getByRole('button', { name: 'Parchment theme' })).toBeVisible();
  await page.reload();
  await expect(page.getByRole('button', { name: 'Parchment theme' })).toBeVisible();
  await page.getByRole('button', { name: 'Parchment theme' }).click();
  const sandboxOverflow = await overflow(page);
  expect(sandboxOverflow.scrollWidth).toBeLessThanOrEqual(sandboxOverflow.clientWidth);

  await page.goto('/club');
  await expect(page.getByRole('heading', { name: /One code/i })).toBeVisible();
  const clubOverflow = await overflow(page);
  expect(clubOverflow.scrollWidth).toBeLessThanOrEqual(clubOverflow.clientWidth);

  expect(log.errors).toEqual([]);
});
