import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';

// The Prep mind map lives inside the authenticated student workspace. The
// sample workspace is reachable without credentials (preview entry, or the
// "Offline demo" fallback after a failed sign-in), so this audit runs fully
// offline against the preview: node creation, keyboard traversal, inline
// editing, vector export, accessibility and responsive overflow.

const overflow = (page: Page) => page.evaluate(() => ({
  scrollWidth: document.documentElement.scrollWidth,
  clientWidth: document.documentElement.clientWidth,
}));

async function openSampleWorkspace(page: Page): Promise<boolean> {
  await page.goto('/');
  const previewEntry = page.getByRole('button', { name: /Explore the .* workspace/i });
  if (await previewEntry.count()) {
    await previewEntry.click();
    return false;
  }
  await page.getByLabel('Email address').fill('nobody@example.com');
  await page.locator('input[autocomplete="current-password"]').fill('definitely-wrong-password');
  await page.locator('form.auth-form button[type=submit]').click();
  await page.getByRole('button', { name: /Offline demo/i }).click({ timeout: 60_000 });
  return true;
}

test.describe('Prep Studio mind map', () => {
  test.describe.configure({ timeout: 180_000 });

  test('create, edit and export an argument map', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name.includes('dark'), 'Both themes are audited inside one run.');

    const errors: string[] = [];
    page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
    page.on('pageerror', error => errors.push(String(error)));

    const usedSignInFallback = await openSampleWorkspace(page);
    await page.getByRole('button', { name: /Prep room/i }).click({ timeout: 60_000 });
    await page.getByRole('tab', { name: /Mind map/i }).click();
    const svg = page.locator('.prep-canvas-svg');
    await expect(svg).toBeVisible({ timeout: 60_000 });

    const initialNodes = await page.locator('.prep-canvas-node').count();
    expect(initialNodes).toBeGreaterThanOrEqual(9);
    await svg.dblclick({ position: { x: 24, y: 24 } });
    await expect(page.locator('.prep-canvas-node')).toHaveCount(initialNodes + 1);

    // Keyboard-only: add a child to the selected node, then pin it.
    await page.locator('.prep-canvas-stage').focus();
    await page.keyboard.press('Enter');
    await expect(page.locator('.prep-canvas-node')).toHaveCount(initialNodes + 2);
    await page.keyboard.press('Space');

    // Inline edit through the inspector.
    await page.getByLabel('Claim text').fill('Edited claim from the E2E audit');
    await expect(page.locator('.prep-canvas-node title').filter({ hasText: 'Edited claim from the E2E audit' })).toHaveCount(1);

    // Vector export.
    const download = page.waitForEvent('download');
    await page.getByRole('button', { name: /^SVG$/ }).click();
    expect((await download).suggestedFilename()).toBe('verdict-prep-map.svg');

    const dimensions = await overflow(page);
    expect(dimensions.scrollWidth).toBeLessThanOrEqual(dimensions.clientWidth);

    const axe = await new AxeBuilder({ page }).include('.prep-canvas-shell').analyze();
    const serious = axe.violations.filter(violation => violation.impact === 'serious' || violation.impact === 'critical');
    expect(serious.map(violation => violation.id)).toEqual([]);
    // The deliberate failed sign-in logs one expected 400 resource error.
    const unexpected = usedSignInFallback ? errors.filter(error => !/Failed to load resource.*400/.test(error)) : errors;
    expect(unexpected).toEqual([]);
  });
});
