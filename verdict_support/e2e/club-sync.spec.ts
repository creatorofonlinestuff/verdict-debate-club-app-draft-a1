import { expect, test, type Page } from '@playwright/test';

// Three clients in one browser context: each tab has its own sessionStorage
// seat, shares the localStorage room and talks over BroadcastChannel. This is
// the same reducer and transport path Supabase Realtime uses.

async function noOverflow(page: Page) {
  const measured = await page.evaluate(() => ({ scrollWidth: document.documentElement.scrollWidth, clientWidth: document.documentElement.clientWidth }));
  expect(measured.scrollWidth).toBeLessThanOrEqual(measured.clientWidth);
}

async function seat(page: Page, name: string, role: string) {
  const nameInput = page.getByRole('textbox', { name: 'Name' }).first();
  await nameInput.fill(name);
  const roleSelect = page.getByRole('combobox', { name: 'Role' }).first();
  await roleSelect.selectOption(role);
  await page.getByRole('button', { name: 'Update seat' }).click();
}

test('four clients converge on seats, flow and a released ballot with no duplicates', async ({ context }) => {
  const chair = await context.newPage();
  const errors: string[] = [];
  for (const page of [chair]) {
    page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
    page.on('pageerror', error => errors.push(String(error)));
  }
  await chair.goto('/club');
  await chair.getByRole('textbox', { name: 'Your name' }).fill('Chair Judge');
  await chair.getByRole('combobox', { name: 'Your role' }).selectOption('chair');
  await chair.getByRole('button', { name: /Create room/i }).click();
  await expect(chair).toHaveURL(/\/club\/[A-Z0-9]{6}$/);
  const roomCode = chair.url().split('/').pop()!;

  const spawn = async (name: string, role: string) => {
    const page = await context.newPage();
    page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
    page.on('pageerror', error => errors.push(String(error)));
    await page.goto(`/club/${roomCode}`);
    await seat(page, name, role);
    return page;
  };
  const prop = await spawn('Prop One', 'prop');
  const wing = await spawn('Wing Two', 'wing');
  const spectator = await spawn('Spec One', 'spectator');

  await expect(chair.locator('.club-room-seats')).toContainText('Prop One');
  await expect(chair.locator('.club-room-seats')).toContainText('Wing Two');
  await expect(chair.locator('.club-room-seats')).toContainText('Spec One');

  await chair.getByRole('button', { name: /Start live round/i }).click();
  await expect(prop.getByRole('button', { name: /Offer a point of information/i })).toBeVisible();

  const addCard = async (index: number) => {
    await prop.getByRole('textbox', { name: 'Claim' }).fill(`Flow point ${index}: AI tutors widen access`);
    await prop.getByRole('textbox', { name: 'Warrant' }).fill(`Because specialist teachers cannot reach every school ${index}`);
    await prop.getByRole('textbox', { name: 'Impact' }).fill(`Rural students lose whole subjects ${index}`);
    await prop.getByRole('button', { name: 'Add card' }).click();
  };
  await addCard(1);
  await addCard(2);
  await addCard(3);

  await expect.poll(async () => chair.locator('.club-flow-card').count()).toBe(3);
  await expect.poll(async () => spectator.locator('.club-flow-card').count()).toBe(3);
  const claims = await spectator.locator('.club-flow-card b').allTextContents();
  expect(new Set(claims).size).toBe(3);

  // A reconnect/reload restores from ResilientStorage and merges a snapshot:
  // the same three cards, never six.
  await prop.reload();
  await expect.poll(async () => prop.locator('.club-flow-card').count()).toBe(3);

  // Wing drafts travel on the judge-only panel channel: the chair sees it,
  // the debater and spectator pages never receive it.
  await wing.getByRole('button', { name: /Submit private ballot to panel/i }).click();
  await expect(chair.locator('.club-panel-drafts')).toContainText('Wing Two');
  await expect(prop.locator('.club-panel-drafts')).toHaveCount(0);
  await expect(spectator.locator('.club-panel-drafts')).toHaveCount(0);
  await expect(prop.getByText('PANEL ONLY', { exact: false })).toHaveCount(0);

  // Only the chair can release it into the shared room.
  await chair.getByRole('button', { name: 'Release to room' }).click();
  await expect.poll(async () => prop.locator('.club-ballot-list li').count()).toBe(1);
  await expect.poll(async () => spectator.locator('.club-ballot-list li').count()).toBe(1);

  // A spectator cannot write the flow: the composer button stays disabled.
  await expect(spectator.getByRole('button', { name: 'Add card' })).toBeDisabled();

  await noOverflow(chair);
  await noOverflow(prop);
  await noOverflow(spectator);
  expect(errors).toEqual([]);

  await chair.close();
  await prop.close();
  await wing.close();
  await spectator.close();
});
