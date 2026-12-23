import { expect, test } from '@playwright/test';

// Malformed percent-encoding, null bytes and double-encoded traversal must
// degrade to a clean page: never a 500, never an unhandled URIError, never
// horizontal overflow. The room parser is regex-gated, so these paths fall
// through to the landing page.

const MALFORMED_PATHS = ['/room/%E0%A4%A', '/room/%ZZ', '/room/%00', '/room/%252e%252e', '/arena/%ZZ'];

test('malformed room URLs degrade cleanly without console errors or overflow', async ({ page }) => {
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  page.on('console', message => { if (message.type() === 'error') consoleErrors.push(message.text()); });
  page.on('pageerror', error => pageErrors.push(String(error)));

  for (const path of MALFORMED_PATHS) {
    const response = await page.goto(path);
    expect(response?.status() ?? 200, path).toBeLessThan(500);
    await expect(page.locator('body')).toBeVisible();
    const dimensions = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth: document.documentElement.clientWidth,
    }));
    expect(dimensions.scrollWidth, path).toBeLessThanOrEqual(dimensions.clientWidth);
  }
  // A 404 document navigation legitimately logs a resource error; anything
  // else - especially an uncaught URIError - still fails the audit.
  expect(pageErrors).toEqual([]);
  expect(consoleErrors.filter(text => !/Failed to load resource.*404/.test(text))).toEqual([]);
});
