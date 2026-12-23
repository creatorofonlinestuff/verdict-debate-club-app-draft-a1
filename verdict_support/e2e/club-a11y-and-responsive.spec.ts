import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';

// Permanent accessibility + responsive gate for the club room. Runs in every
// Playwright project (light/dark, desktop/mobile) and checks both target
// viewports inside each run.

const VIEWPORTS = [{ width: 1440, height: 900 }, { width: 390, height: 844 }] as const;

async function noOverflow(page: Page): Promise<void> {
  const measured = await page.evaluate(() => ({ scrollWidth: document.documentElement.scrollWidth, clientWidth: document.documentElement.clientWidth }));
  expect(measured.scrollWidth, `horizontal overflow at ${measured.clientWidth}px`).toBeLessThanOrEqual(measured.clientWidth);
}

async function noSeriousAxeViolations(page: Page): Promise<void> {
  const results = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .analyze();
  const blocking = results.violations.filter(violation => violation.impact === 'critical' || violation.impact === 'serious');
  expect(
    blocking.map(violation => `${violation.id}: ${violation.help} (${violation.nodes.length} node(s)) ${violation.nodes.map(node => `${node.target.join(' ')} :: ${String(node.failureSummary ?? '').replace(/\s+/g, ' ')}`).join(' | ')}`),
    'critical/serious Axe violations',
  ).toEqual([]);
}

test('the club landing is accessible and fits both viewports', async ({ page }) => {
  await page.goto('/club');
  await expect(page.getByRole('heading', { name: /One code/i })).toBeVisible();
  for (const viewport of VIEWPORTS) {
    await page.setViewportSize(viewport);
    await noOverflow(page);
    await noSeriousAxeViolations(page);
  }
});

test('a live room, its ballot drawer and analytics are accessible at both viewports', async ({ page }) => {
  await page.goto('/club');
  await page.getByRole('textbox', { name: 'Your name' }).fill('Chair Judge');
  await page.getByRole('combobox', { name: 'Your role' }).selectOption('chair');
  await page.getByRole('button', { name: /Create room/i }).click();
  await expect(page).toHaveURL(/\/club\/[A-Z0-9]{6}$/);
  await page.getByRole('button', { name: /Start live round/i }).click();

  for (const viewport of VIEWPORTS) {
    await page.setViewportSize(viewport);
    await noOverflow(page);
    await noSeriousAxeViolations(page);
  }

  await page.getByRole('textbox', { name: 'Claim' }).fill('Accessibility gate: the ballot drawer is a dialog');
  await page.getByRole('textbox', { name: 'Warrant' }).fill('Because every judge surface must be reachable by keyboard');
  await page.getByRole('textbox', { name: 'Impact' }).fill('A screen-reader user loses the whole decision otherwise');
  await page.getByRole('button', { name: 'Add card' }).click();
  // The analytics panel is a lazy chunk; audit it before the modal hides the
  // rest of the page from the accessibility tree.
  await expect(page.locator('.post-round-analytics')).toBeVisible({ timeout: 20_000 });
  for (const viewport of VIEWPORTS) {
    await page.setViewportSize(viewport);
    await noOverflow(page);
    await noSeriousAxeViolations(page);
  }

  await page.getByRole('button', { name: /Generate & release chair RFD/i }).click();
  await page.getByRole('button', { name: /Open ballot drawer/i }).click();
  await expect(page.getByRole('dialog')).toBeVisible();
  for (const viewport of VIEWPORTS) {
    await page.setViewportSize(viewport);
    await noOverflow(page);
    await noSeriousAxeViolations(page);
  }
});
