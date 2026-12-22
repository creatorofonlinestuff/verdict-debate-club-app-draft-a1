import { expect, test, type Page } from '@playwright/test';

// Runs against the deployed site: the local preview has no Supabase session, so
// only production can prove the authenticated Flow Room. The test-session
// endpoint returns a real Supabase session for a synthetic identity; nothing
// here weakens production auth (the endpoint is 404 without the secret).
const PRODUCTION = 'https://verdict-debate-lab.vercel.app';
const SECRET = process.env.VERDICT_TEST_AUTH_SECRET ?? '';

async function overflow(page: Page) {
  return page.evaluate(() => ({ scrollWidth: document.documentElement.scrollWidth, clientWidth: document.documentElement.clientWidth }));
}

test.describe('authenticated Flow Room', () => {
  test.describe.configure({ timeout: 300_000 });
  test('Map a point, Hygiene and Delivery in Parchment and Espresso', async ({ page, request }, testInfo) => {
    test.skip(!SECRET, 'Set VERDICT_TEST_AUTH_SECRET to run the authenticated audit.');
    test.skip(testInfo.project.name.includes('dark'), 'Both themes are audited inside one run.');
    const auth = await request.post(`${PRODUCTION}/api/auth/test-session`, {
      headers: { 'x-verdict-test-secret': SECRET },
      data: { role: 'prop1', email: 'prop1@verdict.test', displayName: 'Prop One' },
    });
    expect(auth.status()).toBe(200);
    const { session } = await auth.json() as { session: Record<string, unknown> };
    await page.addInitScript(value => {
      localStorage.setItem('verdict-support-auth', JSON.stringify(value));
    }, session);

    const errors: string[] = [];
    const failed: string[] = [];
    page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
    page.on('pageerror', error => errors.push(String(error)));
    page.on('response', response => {
      if (response.status() >= 400) failed.push(`${response.status()} ${response.request().method()} ${response.url()}`);
    });

    await page.goto(PRODUCTION);
    const flowNav = page.getByRole('button', { name: /Flow & delivery/i });
    await expect(flowNav).toBeVisible({ timeout: 60_000 });
    await flowNav.click();
    await expect(page.getByRole('tab', { name: 'Map a point' })).toBeVisible({ timeout: 60_000 });

    // Twelve linked cards across the flow, one per speech when possible.
    for (let index = 0; index < 12; index += 1) {
      await page.locator('.flow-composer').getByLabel('Speech').selectOption({ index: index % 8 });
      await page.getByLabel('Claim').fill(`Point ${index + 1}: rural students lose specialist subjects`);
      await page.getByLabel(/Warrant/).fill(`Because one teacher cannot reach every school, mechanism ${index + 1}`);
      await page.getByLabel(/Impact/).fill(`Whole cohorts lose access, impact ${index + 1}`);
      if (index % 3 === 2) {
        await page.getByRole('combobox', { name: 'Type' }).selectOption('rebuttal');
      }
      await page.getByRole('button', { name: /Add to flow/ }).click();
    }
    await expect(page.locator('.flow-card')).toHaveCount(12);
    const occupiedColumns = await page.locator('.flow-column').filter({ has: page.locator('.flow-card') }).count();
    expect(occupiedColumns).toBeGreaterThanOrEqual(4);

    // Keyboard-only flowing: move a card one speech right, then add a card
    // entirely with Tab/Enter and no mouse.
    const firstCard = page.locator('.flow-card').first();
    const movedClaim = await firstCard.locator('b').first().innerText();
    await firstCard.focus();
    await page.keyboard.press('ArrowRight');
    await expect(page.locator('.flow-card').filter({ hasText: movedClaim })).toHaveCount(1);
    await page.getByLabel('Claim').focus();
    await page.keyboard.type('Keyboard-only point');
    await page.keyboard.press('Tab');
    await page.keyboard.type('Typed without a mouse');
    await page.keyboard.press('Tab');
    await page.keyboard.type('Focus stays on the flow');
    await page.keyboard.press('Enter');
    await expect(page.locator('.flow-card')).toHaveCount(13);
    // Clash linking: the first card with a suggested parent gets linked.
    const linkButton = page.locator('.flow-card').locator('button:enabled').filter({ hasText: 'Link clash' }).first();
    await expect(linkButton).toBeVisible();
    await linkButton.click();
    await expect(page.locator('.flow-parent-chip, .flow-thread-chip').first()).toBeVisible();

    await page.getByRole('tab', { name: /Hygiene/ }).click();
    await page.getByLabel('Passage to review for fallacies').fill(
      'Everyone knows experts agree, so the policy must be right. Either we adopt it or nothing changes, and it will inevitably lead to collapse.',
    );
    await expect(page.locator('.fallacy-list article').first()).toBeVisible();

    await page.getByRole('tab', { name: 'Delivery' }).click();
    await page.getByLabel('Speaking time (seconds)').fill('120');
    await page.getByRole('textbox', { name: 'Transcript', exact: true }).fill(
      'Um, so basically the mechanism is clear, like, because rural schools cannot hire specialists. Uh, therefore access improves, you know, and even if costs rise the benefit outweighs them.',
    );
    await expect(page.locator('.delivery-pace b')).not.toHaveText('0');
    await expect(page.locator('.delivery-chips')).toContainText('um');

    // Deterministic RFD drawer and its four tabs.
    await page.getByLabel('Motion').first().fill('This House would make AI tutoring compulsory');
    await page.getByRole('button', { name: 'Generate RFD' }).click();
    await page.getByRole('button', { name: 'Open ballot drawer' }).click();
    for (const tab of ['Decision', 'Drops', 'Rubric', 'Next argument']) {
      await expect(page.getByRole('tab', { name: new RegExp(`^${tab}`) })).toBeVisible();
    }
    await page.getByRole('button', { name: 'Close panel' }).click();

    // Espresso (dark) theme, then reload: the flow must persist.
    await page.evaluate(() => localStorage.setItem('verdict-color-theme', 'espresso'));
    await page.reload();
    await expect(flowNav).toBeVisible({ timeout: 60_000 });
    await flowNav.click();
    await expect(page.getByRole('tab', { name: 'Map a point' })).toBeVisible({ timeout: 60_000 });
    await expect(page.locator('.flow-card')).toHaveCount(13);
    expect(await page.evaluate(() => document.documentElement.dataset.theme)).toBe('espresso');
    for (const tab of ['Map a point', /Hygiene/, 'Delivery']) {
      await page.getByRole('tab', { name: tab }).click();
    }

    const measured = await overflow(page);
    expect(measured.scrollWidth).toBeLessThanOrEqual(measured.clientWidth);
    // Server-only optional probes are the only tolerated non-2xx responses.
    const unexpected = failed.filter(entry => !/\/api\/(admin\/me|guest\/status)/.test(entry));
    expect(unexpected).toEqual([]);
    expect(errors).toEqual([]);
    await page.screenshot({ path: `test-results/authenticated-flow-${testInfo.project.name}.png`, fullPage: false });
  });
});
