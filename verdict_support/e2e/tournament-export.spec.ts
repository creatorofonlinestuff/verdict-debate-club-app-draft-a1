import { expect, test } from '@playwright/test';
import { readFileSync } from 'node:fs';

// Authenticated export audit against the deployed site. The Tabbycat/Calico
// writers are lazy-loaded, so this also proves the dynamic chunk resolves in a
// real browser. Skipped unless the test-session secret is available.
const PRODUCTION = process.env.VERDICT_LIVE_URL ?? 'https://verdict-debate-lab.vercel.app';
const SECRET = process.env.VERDICT_TEST_AUTH_SECRET ?? '';

test.describe('authenticated tournament exports', () => {
  test.describe.configure({ timeout: 240_000 });

  test('the full Tabbycat/Calico bundle downloads four valid files', async ({ page, request }, testInfo) => {
    test.skip(!SECRET, 'Set VERDICT_TEST_AUTH_SECRET to run the authenticated export audit.');
    test.skip(testInfo.project.name.includes('dark'), 'One theme is enough for a download audit.');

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
    page.on('pageerror', error => errors.push(String(error)));
    page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });

    await page.goto(PRODUCTION);
    await page.getByRole('button', { name: /Tournament room/i }).click({ timeout: 60_000 });
    await expect(page.getByRole('heading', { name: 'Run the room like a tournament director.' })).toBeVisible({ timeout: 60_000 });

    // Seeded by TournamentRoom's default teams and ballots.
    await page.getByRole('tab', { name: /Leaderboard/i }).click();
    await expect(page.getByRole('heading', { name: 'Standards exports' })).toBeVisible();

    const downloads: { name: string; text: string }[] = [];
    page.on('download', async download => {
      const path = await download.path();
      downloads.push({ name: download.suggestedFilename(), text: path ? readFileSync(path, 'utf8') : '' });
    });
    await page.getByRole('button', { name: 'Tabbycat/Calico · full bundle' }).click();
    await expect.poll(() => downloads.length, { timeout: 20_000 }).toBe(4);

    const byName = new Map(downloads.map(entry => [entry.name, entry.text]));
    for (const name of ['tabbycat-bundle.json', 'round_results.csv', 'standings-tabbycat.csv', 'calico-tournament.xml']) {
      const text = byName.get(name);
      expect(text, `${name} should have downloaded`).toBeTruthy();
      expect(text!.length).toBeGreaterThan(0);
    }
    const bundle = JSON.parse(byName.get('tabbycat-bundle.json')!) as { format: string; version: number; teams: unknown[]; round_results: unknown[] };
    expect(bundle.format).toBe('tabbycat-bundle');
    expect(bundle.version).toBe(1);
    expect(bundle.teams.length).toBeGreaterThan(0);
    expect(bundle.round_results.length).toBeGreaterThan(0);
    // Sealed prose never rides a machine export.
    expect(JSON.stringify(bundle)).not.toMatch(/"rfd"|SECRET DRAFT/);
    expect(byName.get('round_results.csv')).toMatch(/^round,room,judge,team_id,team,position,rank,speaker_points,win/);
    expect(byName.get('standings-tabbycat.csv')).toMatch(/^rank,team_id,team,wins,points,speaker_total,trimmed_mean/);
    expect(byName.get('calico-tournament.xml')).toMatch(/^<\?xml version="1.0" encoding="UTF-8"\?>/);

    expect(errors).toEqual([]);
  });
});
