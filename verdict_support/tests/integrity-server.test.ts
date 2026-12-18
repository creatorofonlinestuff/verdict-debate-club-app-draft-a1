import assert from 'node:assert/strict';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { createServer } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';

type ApiResult<T> = { response: Response; value: T; cookie: string | null };
type SafeAccount = { id: string; email: string; display_name: string; role: 'student' | 'mentor' | 'club_admin'; club_id: string | null };
type IntegritySnapshot = { mode: string; strikes: number; locked: boolean; strikeLimit: number | null };

async function unusedPort() {
  const server = createServer();
  await new Promise<void>((resolveListen, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolveListen);
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Could not reserve an integrity test port.');
  const port = address.port;
  await new Promise<void>((resolveClose, reject) => server.close(error => error ? reject(error) : resolveClose()));
  return port;
}

async function waitForServer(url: string, child: ChildProcessWithoutNullStreams, output: () => string) {
  for (let attempt = 0; attempt < 40; attempt += 1) {
    if (child.exitCode !== null) throw new Error(`Integrity test server exited early. ${output()}`);
    try {
      const response = await fetch(`${url}/api/health`, { signal: AbortSignal.timeout(800) });
      if (response.ok) return;
    } catch { /* still starting */ }
    await new Promise(resolveDelay => setTimeout(resolveDelay, 250));
  }
  throw new Error(`Integrity test server did not become ready. ${output()}`);
}

async function callApi<T>(url: string, path: string, options: { method?: string; body?: unknown; cookie?: string } = {}): Promise<ApiResult<T>> {
  const response = await fetch(`${url}${path}`, {
    method: options.method ?? 'GET',
    headers: {
      ...(options.body === undefined ? {} : { 'content-type': 'application/json' }),
      ...(options.cookie ? { cookie: options.cookie } : {}),
    },
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });
  const value = await response.json() as T;
  const cookie = response.headers.get('set-cookie')?.split(';', 1)[0] ?? options.cookie ?? null;
  return { response, value, cookie };
}

test('round integrity soft-locks are strike-limited, chair-unlockable and audit-logged against spoofing', async () => {
  const dataDirectory = mkdtempSync(join(tmpdir(), 'verdict-integrity-'));
  const port = await unusedPort();
  const url = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, ['server.mjs'], {
    cwd: process.cwd(),
    env: { ...process.env, PORT: String(port), VERDICT_DATA_DIR: dataDirectory },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.on('data', chunk => { output += String(chunk); });
  child.stderr.on('data', chunk => { output += String(chunk); });

  try {
    await waitForServer(url, child, () => output);
    const signup = async (body: Record<string, unknown>) => {
      const result = await callApi<{ user: SafeAccount }>(url, '/api/auth/signup', { method: 'POST', body });
      assert.equal(result.response.status, 201, JSON.stringify(result.value));
      return { cookie: result.cookie!, user: result.value.user };
    };
    const invite = async (role: 'mentor' | 'student') => {
      const result = await callApi<{ code: string }>(url, '/api/club/invitations', { method: 'POST', body: { role }, cookie: organizer.cookie });
      assert.equal(result.response.status, 201, JSON.stringify(result.value));
      return result.value.code;
    };

    const organizer = await signup({ display_name: 'Director', email: 'director@example.test', password: 'TestOnly-Password-2026', club_name: 'Integrity Club' });
    const chair = await signup({ display_name: 'Chair Judge', email: 'ichair@example.test', password: 'TestOnly-Password-2026', invite_code: await invite('mentor') });
    const debater = await signup({ display_name: 'Debater', email: 'idebater@example.test', password: 'TestOnly-Password-2026', invite_code: await invite('student') });
    const spectator = await signup({ display_name: 'Spectator', email: 'ispectator@example.test', password: 'TestOnly-Password-2026', invite_code: await invite('student') });

    const created = await callApi<{ id: string }>(url, '/api/rooms', { method: 'POST', body: { name: 'Integrity Round', format: 'BP' }, cookie: organizer.cookie });
    assert.equal(created.response.status, 201, JSON.stringify(created.value));
    const roomId = created.value.id;
    for (const [account, role] of [[chair, 'chair'], [debater, 'debater'], [spectator, 'spectator']] as const) {
      const assigned = await callApi(url, `/api/rooms/${roomId}/roles`, { method: 'POST', body: { user_id: account.user.id, role }, cookie: organizer.cookie });
      assert.equal(assigned.response.status, 200);
    }

    const initial = await callApi<{ mode: string; mine: IntegritySnapshot }>(url, `/api/rooms/${roomId}/integrity`, { cookie: debater.cookie });
    assert.equal(initial.response.status, 200);
    assert.equal(initial.value.mode, 'SOFT_LOCK_DETERRENT');
    assert.equal(initial.value.mine.strikes, 0);
    assert.equal(initial.value.mine.locked, false);

    const firstStrike = await callApi<{ integrity: IntegritySnapshot }>(url, `/api/rooms/${roomId}/integrity/event`, { method: 'POST', body: { type: 'tab_hidden' }, cookie: debater.cookie });
    assert.equal(firstStrike.response.status, 200);
    assert.equal(firstStrike.value.integrity.strikes, 1);
    assert.equal(firstStrike.value.integrity.locked, false);

    const secondStrike = await callApi<{ integrity: IntegritySnapshot }>(url, `/api/rooms/${roomId}/integrity/event`, { method: 'POST', body: { type: 'window_blur', detail: 'Switched to a search engine' }, cookie: debater.cookie });
    assert.equal(secondStrike.value.integrity.strikes, 2);
    assert.equal(secondStrike.value.integrity.locked, true);
    const whileLocked = await callApi<{ error: string }>(url, `/api/rooms/${roomId}/integrity/event`, { method: 'POST', body: { type: 'tab_hidden' }, cookie: debater.cookie });
    assert.equal(whileLocked.response.status, 409);

    const spoofMode = await callApi<{ error: string }>(url, `/api/rooms/${roomId}/integrity/mode`, { method: 'POST', body: { mode: 'OPEN' }, cookie: debater.cookie });
    assert.equal(spoofMode.response.status, 403);
    const spoofUnlock = await callApi<{ error: string }>(url, `/api/rooms/${roomId}/integrity/unlock`, { method: 'POST', body: { user_id: debater.user.id }, cookie: debater.cookie });
    assert.equal(spoofUnlock.response.status, 403);
    const spectatorEvent = await callApi<{ error: string }>(url, `/api/rooms/${roomId}/integrity/event`, { method: 'POST', body: { type: 'tab_hidden' }, cookie: spectator.cookie });
    assert.equal(spectatorEvent.response.status, 403);
    const spectatorView = await callApi<{ error: string }>(url, `/api/rooms/${roomId}/integrity`, { cookie: spectator.cookie });
    assert.equal(spectatorView.response.status, 403);
    const unknownEvent = await callApi<{ error: string }>(url, `/api/rooms/${roomId}/integrity/event`, { method: 'POST', body: { type: 'mouse_moved' }, cookie: debater.cookie });
    assert.equal(unknownEvent.response.status, 400);

    const chairView = await callApi<{ mode: string; subjects: { user_id: string; integrity: IntegritySnapshot }[]; log: { event: string; actor_id: string | null; subject_id: string | null }[] }>(url, `/api/rooms/${roomId}/integrity`, { cookie: chair.cookie });
    assert.equal(chairView.response.status, 200);
    assert.equal(chairView.value.subjects.length, 1);
    assert.equal(chairView.value.subjects[0].integrity.locked, true);
    assert.equal(chairView.value.subjects[0].integrity.strikes, 2);
    assert.ok(chairView.value.log.some(entry => entry.event === 'window_blur' && entry.subject_id === debater.user.id));

    const chairEvent = await callApi<{ error: string }>(url, `/api/rooms/${roomId}/integrity/event`, { method: 'POST', body: { type: 'tab_hidden' }, cookie: chair.cookie });
    assert.equal(chairEvent.response.status, 403);

    const modeChange = await callApi<{ mode: string }>(url, `/api/rooms/${roomId}/integrity/mode`, { method: 'POST', body: { mode: 'STRICT_PROCTOR' }, cookie: chair.cookie });
    assert.equal(modeChange.response.status, 200);
    assert.equal(modeChange.value.mode, 'STRICT_PROCTOR');

    const unlocked = await callApi<{ integrity: IntegritySnapshot }>(url, `/api/rooms/${roomId}/integrity/unlock`, { method: 'POST', body: { user_id: debater.user.id }, cookie: chair.cookie });
    assert.equal(unlocked.response.status, 200);
    assert.equal(unlocked.value.integrity.locked, false);
    assert.equal(unlocked.value.integrity.strikes, 2);
    assert.equal(unlocked.value.integrity.mode, 'STRICT_PROCTOR');

    const notADebater = await callApi<{ error: string }>(url, `/api/rooms/${roomId}/integrity/unlock`, { method: 'POST', body: { user_id: chair.user.id }, cookie: chair.cookie });
    assert.equal(notADebater.response.status, 400);

    const directorMode = await callApi<{ mode: string }>(url, `/api/rooms/${roomId}/integrity/mode`, { method: 'POST', body: { mode: 'OPEN' }, cookie: organizer.cookie });
    assert.equal(directorMode.response.status, 200);
    const directorUnlock = await callApi<{ integrity: IntegritySnapshot }>(url, `/api/rooms/${roomId}/integrity/unlock`, { method: 'POST', body: { user_id: debater.user.id }, cookie: organizer.cookie });
    assert.equal(directorUnlock.response.status, 200);

    const finalLog = await callApi<{ log: { event: string; detail: string | null }[] }>(url, `/api/rooms/${roomId}/integrity`, { cookie: organizer.cookie });
    assert.ok(finalLog.value.log.some(entry => entry.event === 'mode_changed' && entry.detail === 'STRICT_PROCTOR'));
    assert.ok(finalLog.value.log.filter(entry => entry.event === 'unlocked').length >= 2);
  } finally {
    child.kill('SIGTERM');
    await Promise.race([once(child, 'exit'), new Promise(resolveDelay => setTimeout(resolveDelay, 3000))]);
    const testRoot = resolve(tmpdir());
    if (resolve(dataDirectory).startsWith(`${testRoot}/`) || resolve(dataDirectory).startsWith(`${testRoot}\\`)) {
      rmSync(dataDirectory, { recursive: true, force: true });
    }
  }
});
