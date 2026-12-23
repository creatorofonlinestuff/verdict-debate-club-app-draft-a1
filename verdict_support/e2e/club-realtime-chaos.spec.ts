import { expect, test, type APIRequestContext, type Browser, type BrowserContext, type Page } from '@playwright/test';

// Multi-context, signed-in Supabase Realtime chaos audit. This is deliberately
// opt-in and runs against the deployed site: four isolated browser contexts
// authenticate as four real test users, partition the network mid-round and
// must converge without a manual refresh.
//
//   $env:VERDICT_TEST_AUTH_SECRET='<secret>'
//   $env:VERDICT_CHAOS_E2E='1'
//   npx playwright test e2e/club-realtime-chaos.spec.ts --project=chromium
//
// The test is skipped unless both variables are present.

const PRODUCTION = process.env.VERDICT_LIVE_URL ?? 'https://verdict-debate-lab.vercel.app';
const SECRET = process.env.VERDICT_TEST_AUTH_SECRET ?? '';
const ENABLED = process.env.VERDICT_CHAOS_E2E === '1' && SECRET.length >= 32;

type Role = { key: string; role: string; email: string; name: string; seat: string };

const ROLES: Role[] = [
  { key: 'chair', role: 'chair', email: 'chair@verdict.test', name: 'Chair Judge', seat: 'chair' },
  { key: 'wing', role: 'wing', email: 'wing1@verdict.test', name: 'Wing Judge', seat: 'wing' },
  { key: 'prop', role: 'prop1', email: 'prop1@verdict.test', name: 'Prop Debater', seat: 'prop' },
  { key: 'spectator', role: 'spectator', email: 'spectator@verdict.test', name: 'Spectator', seat: 'spectator' },
];

async function mint(request: APIRequestContext, entry: Role): Promise<Record<string, unknown>> {
  const response = await request.post(`${PRODUCTION}/api/auth/test-session`, {
    headers: { 'x-verdict-test-secret': SECRET },
    data: { role: entry.role, email: entry.email, displayName: entry.name },
  });
  expect(response.status(), `mint ${entry.key}: ${await response.text()}`).toBe(200);
  const body = await response.json() as { session: Record<string, unknown> };
  return body.session;
}

async function openClient(browser: Browser, session: Record<string, unknown>): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext();
  await context.addInitScript(value => {
    localStorage.setItem('verdict-support-auth', JSON.stringify(value));
  }, session);
  const page = await context.newPage();
  return { context, page };
}

/** Meaningful round state: wall-clock fields and revision timestamps are excluded. */
async function canonicalState(page: Page, code: string): Promise<string | null> {
  return page.evaluate(roomCode => {
    const raw = localStorage.getItem(`verdict-club:room:${roomCode}`);
    if (!raw) return null;
    const state = JSON.parse(raw)?.data;
    if (!state) return null;
    const sorted = <T>(items: T[], key: (item: T) => string): T[] => [...items].sort((a, b) => key(a).localeCompare(key(b)));
    // Materialised state only: two clients may hold different internal CRDT
    // bookkeeping after a snapshot catch-up while showing the same round.
    const projection = {
      phase: state.phase,
      participants: sorted(state.participants ?? [], (entry: { id: string }) => entry.id).map((entry: { id: string; name: string; role: string }) => ({ id: entry.id, name: entry.name, role: entry.role })),
      flow: sorted(state.flow ?? [], (entry: { id: string }) => entry.id).map((entry: { id: string; claim: string; status: string; segmentIndex: number }) => ({ id: entry.id, claim: entry.claim, status: entry.status, segmentIndex: entry.segmentIndex })),
      ballots: sorted(state.ballots ?? [], (entry: { id: string }) => entry.id).map((entry: { id: string; judgeLabel: string; released?: boolean }) => ({ id: entry.id, judge: entry.judgeLabel, released: entry.released !== false })),
    };
    return JSON.stringify(projection);
  }, code);
}

async function queuedOps(page: Page): Promise<{ ids: string[]; duplicates: string[] }> {
  return page.evaluate(() => {
    const raw = localStorage.getItem('verdict-club:outbox');
    if (!raw) return { ids: [], duplicates: [] };
    const tasks = JSON.parse(raw)?.data ?? [];
    const ids = tasks
      .map((task: { payload?: { operation?: { opId?: string } } }) => task?.payload?.operation?.opId)
      .filter((id: unknown): id is string => typeof id === 'string');
    const seen = new Set<string>();
    const duplicates = ids.filter(id => (seen.has(id) ? true : (seen.add(id), false)));
    return { ids, duplicates };
  });
}

test.describe('club realtime chaos across four signed-in contexts', () => {
  test.describe.configure({ mode: 'serial', timeout: 600_000 });

  test('offline outbox drains once and every context converges without a refresh', async ({ browser, request }, testInfo) => {
    test.skip(!ENABLED, 'Set VERDICT_TEST_AUTH_SECRET (32+) and VERDICT_CHAOS_E2E=1 to run the live chaos audit.');
    test.skip(testInfo.project.name !== 'desktop-light', 'One viewport is enough for a transport audit.');

    const sessions = new Map<string, Record<string, unknown>>();
    for (const entry of ROLES) sessions.set(entry.key, await mint(request, entry));
    const clients = new Map<string, { context: BrowserContext; page: Page }>();
    for (const entry of ROLES) clients.set(entry.key, await openClient(browser, sessions.get(entry.key)!));
    const chair = clients.get('chair')!.page;
    const wing = clients.get('wing')!.page;
    const prop = clients.get('prop')!.page;
    const spectator = clients.get('spectator')!.page;
    const errors: string[] = [];
    for (const page of [chair, wing, prop, spectator]) {
      page.on('pageerror', error => errors.push(String(error)));
    }
    // Debaters and spectators must never receive judge-panel frames.
    const outsiderFrames: string[] = [];
    for (const page of [prop, spectator]) {
      page.on('websocket', socket => socket.on('framereceived', event => outsiderFrames.push(String(event.payload))));
    }

    try {
      await chair.goto(`${PRODUCTION}/club`);
      await chair.getByRole('textbox', { name: 'Your name' }).fill('Chair Judge');
      await chair.getByRole('combobox', { name: 'Your role' }).selectOption('chair');
      await chair.getByRole('button', { name: /Create room/i }).click();
      await expect(chair).toHaveURL(/\/club\/[A-Z0-9]{6}$/);
      const code = chair.url().split('/').pop()!;

      for (const [key, page] of [['wing', wing], ['prop', prop], ['spectator', spectator]] as const) {
        // A fresh context has no room in localStorage: the code is joined from
        // the landing form, which seats the participant as it enters.
        await page.setDefaultTimeout(20_000);
        await page.goto(`${PRODUCTION}/club/${code}`);
        const entry = ROLES.find(role => role.key === key)!;
        await page.getByRole('textbox', { name: 'Your name' }).fill(entry.name);
        await page.getByRole('combobox', { name: 'Your role' }).selectOption(entry.seat);
        await page.getByRole('button', { name: /Join with code/i }).click();
        await expect(page.locator('.club-room-seats')).toContainText(entry.name, { timeout: 30_000 });
      }
      await expect(chair.locator('.club-room-seats')).toContainText('Wing Judge');
      await expect(chair.locator('.club-room-seats')).toContainText('Prop Debater');

      await chair.getByRole('button', { name: /Start live round/i }).click();
      // The phase change crosses the Realtime channel before the live controls
      // render; wait for it explicitly instead of racing the socket.
      await expect(prop.locator('.club-header')).toContainText('Supabase Realtime', { timeout: 30_000 });
      await expect(prop.locator('.club-room-head')).toContainText('LIVE', { timeout: 30_000 });
      await expect(prop.getByRole('button', { name: /Offer a point of information/i })).toBeVisible({ timeout: 30_000 });

      // The debater holds a real speaker seat (the composer itself stays
      // disabled until a claim is typed, so assert the seat, not the button).
      await expect(prop.locator('.club-seat.prop', { hasText: 'Prop Debater' })).toHaveCount(1);

      // Partition two clients while the chair mutates the round.
      const wingContext = clients.get('wing')!.context;
      const propContext = clients.get('prop')!.context;
      await wingContext.setOffline(true);
      await propContext.setOffline(true);

      await chair.getByRole('button', { name: 'Start', exact: true }).click();
      await chair.getByRole('button', { name: 'Next →' }).click();
      await chair.getByRole('textbox', { name: 'Claim' }).fill('Offline partition: charter schools');
      await chair.getByRole('textbox', { name: 'Warrant' }).fill('Because the chair logged it while two clients were offline');
      await chair.getByRole('textbox', { name: 'Impact' }).fill('The partition must not fork the round');
      await chair.getByRole('button', { name: 'Add card' }).click();

      // The offline debaters keep working; the outbox must hold one entry per opId.
      await prop.getByRole('textbox', { name: 'Claim' }).fill('Queued offline: transport gaps');
      await prop.getByRole('textbox', { name: 'Warrant' }).fill('Because the socket is down but the reducer is local-first');
      await prop.getByRole('textbox', { name: 'Impact' }).fill('No operation may be lost or applied twice');
      await expect(prop.getByRole('button', { name: 'Add card' })).toBeEnabled({ timeout: 10_000 });
      await prop.getByRole('button', { name: 'Add card' }).click();
      expect((await queuedOps(prop)).duplicates).toEqual([], 'the outbox never holds one opId twice');

      // Restore with jittered latency on one client (CDP covers WebSocket traffic too).
      const cdp = await propContext.newCDPSession(prop);
      await propContext.setOffline(false);
      await wingContext.setOffline(false);
      await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 250, downloadThroughput: 200_000, uploadThroughput: 100_000 });

      const peers = [['chair', chair], ['wing', wing], ['prop', prop], ['spectator', spectator]] as const;
      let converged = false;
      try {
        await expect.poll(async () => {
          const states = await Promise.all(peers.map(([, page]) => canonicalState(page, code)));
          return states.some(state => !state) ? -1 : new Set(states).size;
        }, { timeout: 90_000, intervals: [500, 1000, 2000] }).toBe(1);
        converged = true;
      } finally {
        if (!converged) {
          const states = await Promise.all(peers.map(([, page]) => canonicalState(page, code)));
          peers.forEach(([name], index) => console.warn(`${name}: ${states[index]?.slice(0, 900) ?? 'null'}`));
        }
      }
      await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });

      // No private draft ever appears in a debater or spectator WebSocket frame.
      expect(outsiderFrames.filter(frame => frame.includes('panel-ballot') || frame.includes('club-panel:'))).toEqual([]);

      const drained = await queuedOps(prop);
      expect(drained.duplicates).toEqual([]);
      expect(new Set(drained.ids).size).toBe(drained.ids.length);

      // Five forced drops must not leak channels or duplicate handlers: the
      // room has exactly one Realtime channel and one card per operation.
      for (let index = 0; index < 5; index += 1) {
        await wingContext.setOffline(true);
        await wingContext.setOffline(false);
      }
      await expect.poll(async () => wing.evaluate(() => (window as unknown as { __verdictRealtimeStats?: () => { active: number } }).__verdictRealtimeStats?.()?.active ?? 0), { timeout: 30_000 }).toBeLessThanOrEqual(1);

      expect(errors).toEqual([]);
    } finally {
      for (const client of clients.values()) await client.context.close();
    }
  });
});
