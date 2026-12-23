import { expect, test, type BrowserContext, type Page } from '@playwright/test';

// Two tabs in one browser context share the room over BroadcastChannel, the
// same reducer and transport path Supabase Realtime uses. The audit proves the
// speech-to-flow kernel syncs nodes and that the POI window is closed during
// protected time on every tab.

async function seat(page: Page, name: string, role: string): Promise<void> {
  await page.getByRole('textbox', { name: 'Name' }).first().fill(name);
  await page.getByRole('combobox', { name: 'Role' }).first().selectOption(role);
  await page.getByRole('button', { name: 'Update seat' }).click();
}

async function openSeat(context: BrowserContext, code: string, name: string, role: string, errors: string[]): Promise<Page> {
  const page = await context.newPage();
  page.on('pageerror', error => errors.push(String(error)));
  await page.goto(`/club/${code}`);
  await seat(page, name, role);
  await expect(page.locator('.club-room-seats')).toContainText(name);
  return page;
}

test('a pasted speech becomes synced flow nodes while protected time keeps POIs closed', async ({ context }) => {
  const errors: string[] = [];
  const chair = await context.newPage();
  chair.on('pageerror', error => errors.push(String(error)));
  await chair.goto('/club');
  await chair.getByRole('textbox', { name: 'Your name' }).fill('Chair Judge');
  await chair.getByRole('combobox', { name: 'Your role' }).selectOption('chair');
  await chair.getByRole('button', { name: /Create room/i }).click();
  await expect(chair).toHaveURL(/\/club\/[A-Z0-9]{6}$/);
  const code = chair.url().split('/').pop()!;

  const prop = await openSeat(context, code, 'Prop One', 'prop', errors);
  await chair.getByRole('button', { name: /Start live round/i }).click();
  await expect(prop.locator('.club-room-head')).toContainText('LIVE');

  // The first minute of a BP speech is protected: both tabs agree it is closed.
  await expect(prop.getByRole('button', { name: /Offer a point of information/i })).toBeDisabled();
  await expect(chair.getByRole('button', { name: /Offer a point of information/i })).toBeDisabled();

  const transcript = [
    '[00:00] The proposition claims that AI tutoring improves access.',
    '[00:06] Because rural districts cannot staff every subject, the model fills a real gap.',
    '[00:12] This means students can study subjects their school cannot staff.',
    '[00:20] However, on their first point, they ignore the cost of devices.',
  ].join('\n');
  await prop.getByText('Paste a speech → flow nodes').click();
  await prop.getByRole('textbox', { name: 'Transcript' }).fill(transcript);
  await prop.getByRole('button', { name: 'Extract flow nodes' }).click();

  // The extraction dispatches one upsert per unit; both tabs converge on them.
  await expect.poll(async () => prop.locator('.club-flow-card').count(), { timeout: 20_000 }).toBeGreaterThanOrEqual(4);
  await expect.poll(async () => chair.locator('.club-flow-card').count(), { timeout: 20_000 }).toBeGreaterThanOrEqual(4);

  // Replaying the same transcript is idempotent: no duplicate cards. The
  // details panel is still open from the first extraction.
  await prop.getByRole('textbox', { name: 'Transcript' }).fill(transcript);
  await prop.getByRole('button', { name: 'Extract flow nodes' }).click();
  await prop.waitForTimeout(1_000);
  const claims = await prop.locator('.club-flow-card b').allTextContents();
  expect(new Set(claims).size).toBe(claims.length);

  // Private notes stay on the author's seat; promotion is the only way out.
  await prop.getByText('Private notes · only you').click();
  await prop.getByRole('textbox', { name: 'Note' }).fill('Private POI: who funds the devices?');
  await prop.getByRole('button', { name: 'Save note' }).click();
  await expect(prop.locator('.club-private-notes')).toContainText('Private POI: who funds the devices?');
  expect(await chair.locator('.club-private-notes').evaluate(element => element.textContent ?? '')).not.toContain('Private POI: who funds the devices?');
  await prop.getByRole('button', { name: 'Promote to shared flow' }).click();
  await expect.poll(async () => chair.locator('.club-flow-card').filter({ hasText: 'Private POI: who funds the devices?' }).count(), { timeout: 20_000 }).toBe(1);

  expect(errors).toEqual([]);
  await prop.close();
  await chair.close();
});
