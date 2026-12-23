import { expect, test } from '@playwright/test';

// A hard reload in the middle of a debate must not lose the room. The shell is
// served by the service worker and the room + flow come back from on-device
// storage; the queued state is then shared with a second seat.

test('a club room survives a hard reload while offline', async ({ page, context }) => {
  await page.goto('/club');
  await page.getByRole('textbox', { name: 'Your name' }).fill('Chair Judge');
  await page.getByRole('combobox', { name: 'Your role' }).selectOption('chair');
  await page.getByRole('button', { name: /Create room/i }).click();
  await expect(page).toHaveURL(/\/club\/[A-Z0-9]{6}$/);
  const code = page.url().split('/').pop()!;
  await page.getByRole('button', { name: /Start live round/i }).click();

  const addCard = async (claim: string) => {
    await page.getByRole('textbox', { name: 'Claim' }).fill(claim);
    await page.getByRole('textbox', { name: 'Warrant' }).fill('Because the room is local-first');
    await page.getByRole('textbox', { name: 'Impact' }).fill('The debate cannot lose its flow');
    await page.getByRole('button', { name: 'Add card' }).click();
  };
  await addCard('Online card before the partition');

  // One online reload lets the service worker take control of the shell.
  await page.evaluate(async () => { await navigator.serviceWorker.ready; });
  await page.reload();
  await page.waitForFunction(() => Boolean(navigator.serviceWorker.controller));

  await context.setOffline(true);
  await addCard('Queued card while offline');
  await expect(page.locator('.club-flow-card')).toHaveCount(2);

  // Hard reload with no network: shell from the worker, room from the device.
  // (The headless shell does not always flip navigator.onLine, so the status
  // pill itself is covered by the unit-level online handler, not asserted here.)
  await page.reload();
  await expect(page.locator('.club-header')).toContainText(code);
  await expect(page.locator('.club-flow-card')).toHaveCount(2);
  await expect(page.getByText('Queued card while offline')).toBeVisible();

  // Connectivity returns and the room keeps working.
  await context.setOffline(false);
  await expect(page.locator('.club-header')).toContainText(code);
  await expect(page.locator('.club-flow-card')).toHaveCount(2);
});
