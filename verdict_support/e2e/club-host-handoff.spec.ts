import { expect, test, type BrowserContext, type Page } from '@playwright/test';

// Local four-tab chaos audit: the chair disappears mid-round, the monotonic
// host lease expires, and the room must hand itself to one live seat without a
// refresh. Unlike the signed-in production audit this needs no credentials.

async function watch(page: Page, errors: string[]): Promise<void> {
  page.on('pageerror', error => errors.push(String(error)));
}

async function join(context: BrowserContext, code: string, name: string, role: string, errors: string[]): Promise<Page> {
  const page = await context.newPage();
  await watch(page, errors);
  await page.goto(`/club/${code}`);
  await page.getByRole('textbox', { name: 'Name' }).first().fill(name);
  await page.getByRole('combobox', { name: 'Role' }).first().selectOption(role);
  await page.getByRole('button', { name: 'Update seat' }).click();
  await expect(page.locator('.club-room-seats')).toContainText(name);
  return page;
}

test('a vanished chair hands the round to a live seat and heals every tab', async ({ context }) => {
  const errors: string[] = [];
  const chair = await context.newPage();
  await watch(chair, errors);
  await chair.goto('/club');
  await chair.getByRole('textbox', { name: 'Your name' }).fill('Chair Judge');
  await chair.getByRole('combobox', { name: 'Your role' }).selectOption('chair');
  await chair.getByRole('button', { name: /Create room/i }).click();
  await expect(chair).toHaveURL(/\/club\/[A-Z0-9]{6}$/);
  const code = chair.url().split('/').pop()!;

  const wing = await join(context, code, 'Wing Two', 'wing', errors);
  const prop = await join(context, code, 'Prop One', 'prop', errors);
  const spectator = await join(context, code, 'Spec One', 'spectator', errors);
  await expect(chair.locator('.club-room-seats')).toContainText('Wing Two');

  await chair.getByRole('button', { name: /Start live round/i }).click();
  await expect(prop.locator('.club-room-head')).toContainText('LIVE');

  // The chair tab disappears without a leave event: only the lease can notice.
  await chair.close();

  let hostName = '';
  await expect.poll(async () => {
    const text = await wing.locator('.club-room-seats').innerText();
    hostName = /(Wing Two|Prop One) ★/.exec(text)?.[1] ?? '';
    return hostName;
  }, { timeout: 30_000, intervals: [500, 1000, 2000] }).not.toBe('');

  // A spectator is never a claimant, and the healed room agrees on the star.
  const seats = await spectator.locator('.club-room-seats').innerText();
  await expect.poll(async () => (await spectator.locator('.club-room-seats').innerText()).includes(`${hostName} ★`), { timeout: 30_000 }).toBe(true);
  expect(seats).not.toContain('Spec One ★');

  // The promoted host can still mutate the round, and everyone receives it.
  const hostPage = hostName === 'Wing Two' ? wing : prop;
  await hostPage.getByRole('textbox', { name: 'Claim' }).fill('The lease moved the host, not the round');
  await hostPage.getByRole('textbox', { name: 'Warrant' }).fill('Because the epoch only grows on a validated claim');
  await hostPage.getByRole('textbox', { name: 'Impact' }).fill('Every tab heals to one flow');
  await hostPage.getByRole('button', { name: 'Add card' }).click();
  await expect.poll(async () => spectator.locator('.club-flow-card').count(), { timeout: 30_000 }).toBe(1);

  expect(errors).toEqual([]);
  await wing.close();
  await prop.close();
  await spectator.close();
});
