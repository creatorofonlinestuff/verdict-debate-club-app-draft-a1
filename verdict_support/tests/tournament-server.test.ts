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
type RoomView = {
  room: { id: string; name: string; format: string };
  access: { role: string; canControlTimer: boolean; canSubmitBallot: boolean; canRequestPoi: boolean };
  timer: { phase: string; elapsedMs: number; segmentIndex: number; poiWindowOpen: boolean; serverTime: number };
  motion: { id: string; releaseAt: string; released: boolean; motion?: string } | null;
  pendingPois: number;
  publishedAt: string | null;
};
type BallotList = { publishedAt: string | null; ballots: { role: string; mine: boolean; payload: { winner: string; speakerScores: { total: number }[] } }[] };

const MOTION = 'This house believes AI adjudicators should replace human judges';

async function unusedPort() {
  const server = createServer();
  await new Promise<void>((resolveListen, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolveListen);
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Could not reserve a tournament test port.');
  const port = address.port;
  await new Promise<void>((resolveClose, reject) => server.close(error => error ? reject(error) : resolveClose()));
  return port;
}

async function waitForServer(url: string, child: ChildProcessWithoutNullStreams, output: () => string) {
  for (let attempt = 0; attempt < 40; attempt += 1) {
    if (child.exitCode !== null) throw new Error(`Tournament test server exited early. ${output()}`);
    try {
      const response = await fetch(`${url}/api/health`, { signal: AbortSignal.timeout(800) });
      if (response.ok) return;
    } catch { /* still starting */ }
    await new Promise(resolveDelay => setTimeout(resolveDelay, 250));
  }
  throw new Error(`Tournament test server did not become ready. ${output()}`);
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

function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(message)), ms); });
  return Promise.race([promise, timeout]).finally(() => { if (timer) clearTimeout(timer); }) as Promise<T>;
}

function assertNoMotionLeak(payload: unknown) {
  const text = JSON.stringify(payload);
  assert.equal(text.includes(MOTION), false, 'motion text leaked');
  assert.equal(text.includes('sealed_payload'), false, 'sealed payload leaked');
}

test('sealed motions, room RBAC, authoritative clocks, POI limits and ballot publishing resist a hostile debater', async () => {
  const dataDirectory = mkdtempSync(join(tmpdir(), 'verdict-tournament-'));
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
  let stream: { readUntil: (needle: string, timeoutMs?: number) => Promise<string>; close: () => void } | null = null;

  try {
    await waitForServer(url, child, () => output);

    const signup = async (body: Record<string, unknown>) => {
      const result = await callApi<{ user: SafeAccount }>(url, '/api/auth/signup', { method: 'POST', body });
      assert.equal(result.response.status, 201, JSON.stringify(result.value));
      return { cookie: result.cookie!, user: result.value.user };
    };
    const organizer = await signup({ display_name: 'Organiser', email: 'organiser@example.test', password: 'TestOnly-Password-2026', club_name: 'Tournament Club' });
    const invite = async (role: 'mentor' | 'student') => {
      const result = await callApi<{ code: string }>(url, '/api/club/invitations', { method: 'POST', body: { role }, cookie: organizer.cookie });
      assert.equal(result.response.status, 201, JSON.stringify(result.value));
      return result.value.code;
    };
    const chair = await signup({ display_name: 'Chair Judge', email: 'chair@example.test', password: 'TestOnly-Password-2026', invite_code: await invite('mentor') });
    const wing = await signup({ display_name: 'Wing Judge', email: 'wing@example.test', password: 'TestOnly-Password-2026', invite_code: await invite('mentor') });
    const debater = await signup({ display_name: 'Debater', email: 'debater@example.test', password: 'TestOnly-Password-2026', invite_code: await invite('student') });
    const spectator = await signup({ display_name: 'Spectator', email: 'spectator@example.test', password: 'TestOnly-Password-2026', invite_code: await invite('student') });

    const created = await callApi<{ id: string }>(url, '/api/rooms', { method: 'POST', body: { name: 'Round 1', format: 'World Schools' }, cookie: organizer.cookie });
    assert.equal(created.response.status, 201, JSON.stringify(created.value));
    const roomId = created.value.id;

    for (const [account, role] of [[chair, 'chair'], [wing, 'wing'], [debater, 'debater'], [spectator, 'spectator']] as const) {
      const assigned = await callApi<{ role: string }>(url, `/api/rooms/${roomId}/roles`, { method: 'POST', body: { user_id: account.user.id, role }, cookie: organizer.cookie });
      assert.equal(assigned.response.status, 200, JSON.stringify(assigned.value));
      assert.equal(assigned.value.role, role);
    }

    const releaseAt = Date.now() + 120_000;
    const sealed = await callApi<{ id: string; releaseAt: string; keySize: number }>(url, `/api/rooms/${roomId}/motions`, { method: 'POST', body: { motion: MOTION, releaseAt, keySize: 1024 }, cookie: organizer.cookie });
    assert.equal(sealed.response.status, 201, JSON.stringify(sealed.value));
    assert.equal(sealed.value.releaseAt, new Date(releaseAt).toISOString());
    assert.equal(sealed.value.keySize, 1024);
    assertNoMotionLeak(sealed.value);
    const badKeySize = await callApi<{ error: string }>(url, `/api/rooms/${roomId}/motions`, { method: 'POST', body: { motion: MOTION, releaseAt, keySize: 256 }, cookie: organizer.cookie });
    assert.equal(badKeySize.response.status, 400);

    const anonymous = await callApi<{ error: string }>(url, `/api/rooms/${roomId}`);
    assert.equal(anonymous.response.status, 401);

    const debaterRoom = await callApi<RoomView>(url, `/api/rooms/${roomId}`, { cookie: debater.cookie });
    assert.equal(debaterRoom.response.status, 200);
    assert.equal(debaterRoom.value.motion?.released, false);
    assert.equal(debaterRoom.value.motion?.motion, undefined);
    assert.equal(debaterRoom.value.access.role, 'debater');
    assertNoMotionLeak(debaterRoom.value);

    const spectatorRoom = await callApi<RoomView>(url, `/api/rooms/${roomId}`, { cookie: spectator.cookie });
    assert.equal(spectatorRoom.value.motion?.motion, undefined);
    assertNoMotionLeak(spectatorRoom.value);

    const chairRoom = await callApi<RoomView>(url, `/api/rooms/${roomId}`, { cookie: chair.cookie });
    assert.equal(chairRoom.value.motion?.motion, MOTION);
    const organizerRoom = await callApi<RoomView>(url, `/api/rooms/${roomId}`, { cookie: organizer.cookie });
    assert.equal(organizerRoom.value.motion?.motion, MOTION);

    const debaterList = await callApi<{ rooms: unknown[] }>(url, '/api/rooms', { cookie: debater.cookie });
    assertNoMotionLeak(debaterList.value);
    const debaterState = await callApi<unknown>(url, `/api/rooms/${roomId}/state`, { cookie: debater.cookie });
    assertNoMotionLeak(debaterState.value);

    const roleSpoof = await callApi<{ error: string }>(url, `/api/rooms/${roomId}/roles`, { method: 'POST', body: { user_id: debater.user.id, role: 'chair' }, cookie: debater.cookie });
    assert.equal(roleSpoof.response.status, 403);
    const motionSpoof = await callApi<{ error: string }>(url, `/api/rooms/${roomId}/motions`, { method: 'POST', body: { motion: MOTION, releaseAt }, cookie: debater.cookie });
    assert.equal(motionSpoof.response.status, 403);

    const debaterStart = await callApi<{ error: string }>(url, `/api/rooms/${roomId}/timer`, { method: 'POST', body: { action: 'start' }, cookie: debater.cookie });
    assert.equal(debaterStart.response.status, 403);
    const started = await callApi<{ timer: { phase: string } }>(url, `/api/rooms/${roomId}/timer`, { method: 'POST', body: { action: 'start' }, cookie: chair.cookie });
    assert.equal(started.value.timer.phase, 'running');
    await new Promise(resolveDelay => setTimeout(resolveDelay, 1100));
    const desyncAttempt = await callApi<{ timer: { phase: string; elapsedMs: number; segmentIndex: number } }>(url, `/api/rooms/${roomId}/timer`, {
      method: 'POST',
      body: { action: 'pause', elapsedMs: 999_999_999, runningSince: 0, segmentIndex: 7, phase: 'finished' },
      cookie: chair.cookie,
    });
    assert.equal(desyncAttempt.value.timer.phase, 'paused');
    assert.equal(desyncAttempt.value.timer.segmentIndex, 0);
    assert.ok(desyncAttempt.value.timer.elapsedMs >= 1000 && desyncAttempt.value.timer.elapsedMs < 5000, `elapsed ${desyncAttempt.value.timer.elapsedMs}`);

    stream = await (async () => {
      const controller = new AbortController();
      const response = await fetch(`${url}/api/rooms/${roomId}/events`, { headers: { cookie: spectator.cookie }, signal: controller.signal });
      assert.equal(response.status, 200);
      const reader = response.body!.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      return {
        readUntil: async (needle: string, timeoutMs = 8000) => {
          while (!buffer.includes(needle)) {
            const chunk = await withTimeout(reader.read(), timeoutMs, `Timed out waiting for SSE "${needle}".`);
            if (chunk.done) throw new Error('SSE stream ended early.');
            buffer += decoder.decode(chunk.value, { stream: true });
          }
          return buffer;
        },
        close: () => controller.abort(),
      };
    })();
    const initialStream = await stream.readUntil('"phase":"paused"');
    assertNoMotionLeak(initialStream);
    await callApi(url, `/api/rooms/${roomId}/timer`, { method: 'POST', body: { action: 'resume' }, cookie: chair.cookie });
    await stream.readUntil('"phase":"running"');
    stream.close();
    stream = null;

    const poiStatuses: number[] = [];
    for (let attempt = 0; attempt < 8; attempt += 1) {
      const poi = await callApi<{ error: string }>(url, `/api/rooms/${roomId}/pois`, { method: 'POST', body: {}, cookie: debater.cookie });
      poiStatuses.push(poi.response.status);
    }
    assert.ok(poiStatuses.includes(409), `expected a closed-window rejection, got ${poiStatuses.join(',')}`);
    assert.equal(poiStatuses.filter(status => status === 429).length, 2, `expected POI flood limiting, got ${poiStatuses.join(',')}`);
    const spectatorPoi = await callApi<{ error: string }>(url, `/api/rooms/${roomId}/pois`, { method: 'POST', body: {}, cookie: spectator.cookie });
    assert.equal(spectatorPoi.response.status, 403);

    const released = await callApi<{ released: boolean }>(url, `/api/rooms/${roomId}/motions/${sealed.value.id}/release`, { method: 'POST', body: {}, cookie: chair.cookie });
    assert.equal(released.response.status, 200);
    const debaterAfterRelease = await callApi<RoomView>(url, `/api/rooms/${roomId}`, { cookie: debater.cookie });
    assert.equal(debaterAfterRelease.value.motion?.released, true);
    assert.equal(debaterAfterRelease.value.motion?.motion, MOTION);
    const debaterRelease = await callApi<{ error: string }>(url, `/api/rooms/${roomId}/motions/${sealed.value.id}/release`, { method: 'POST', body: {}, cookie: debater.cookie });
    assert.equal(debaterRelease.response.status, 403);

    const invalidWinner = await callApi<{ error: string }>(url, `/api/rooms/${roomId}/ballots`, { method: 'POST', body: { winner: 'nobody' }, cookie: wing.cookie });
    assert.equal(invalidWinner.response.status, 400);
    const invalidScore = await callApi<{ error: string }>(url, `/api/rooms/${roomId}/ballots`, { method: 'POST', body: { winner: 'proposition', speakerScores: [{ segmentIndex: 0, matter: 999, manner: 1, method: 1 }] }, cookie: wing.cookie });
    assert.equal(invalidScore.response.status, 400);
    const debaterBallot = await callApi<{ error: string }>(url, `/api/rooms/${roomId}/ballots`, { method: 'POST', body: { winner: 'proposition' }, cookie: debater.cookie });
    assert.equal(debaterBallot.response.status, 403);

    const wingBallot = await callApi<{ ballot: { role: string } }>(url, `/api/rooms/${roomId}/ballots`, { method: 'POST', body: { winner: 'proposition', speakerScores: [{ segmentIndex: 0, matter: 30, manner: 28, method: 15 }], comments: 'Wing ballot' }, cookie: wing.cookie });
    assert.equal(wingBallot.response.status, 200);
    assert.equal(wingBallot.value.ballot.role, 'wing');
    const chairBallot = await callApi<{ ballot: { role: string } }>(url, `/api/rooms/${roomId}/ballots`, {
      method: 'POST',
      body: { winner: 'opposition', speakerScores: [{ segmentIndex: 0, matter: 31, manner: 29, method: 16 }], role: 'wing', judge_id: wing.user.id },
      cookie: chair.cookie,
    });
    assert.equal(chairBallot.value.ballot.role, 'chair');

    const wingList = await callApi<BallotList>(url, `/api/rooms/${roomId}/ballots`, { cookie: wing.cookie });
    assert.equal(wingList.value.ballots.length, 1);
    const chairList = await callApi<BallotList>(url, `/api/rooms/${roomId}/ballots`, { cookie: chair.cookie });
    assert.equal(chairList.value.ballots.length, 2);
    const debaterListBeforePublish = await callApi<{ error: string }>(url, `/api/rooms/${roomId}/ballots`, { cookie: debater.cookie });
    assert.equal(debaterListBeforePublish.response.status, 403);

    const wingPublish = await callApi<{ error: string }>(url, `/api/rooms/${roomId}/publish`, { method: 'POST', body: {}, cookie: wing.cookie });
    assert.equal(wingPublish.response.status, 403);
    const published = await callApi<{ publishedAt: string }>(url, `/api/rooms/${roomId}/publish`, { method: 'POST', body: {}, cookie: chair.cookie });
    assert.equal(published.response.status, 200);
    const debaterListAfterPublish = await callApi<BallotList>(url, `/api/rooms/${roomId}/ballots`, { cookie: debater.cookie });
    assert.equal(debaterListAfterPublish.value.ballots.length, 2);
    assert.ok(debaterListAfterPublish.value.publishedAt);
    const frozen = await callApi<{ error: string }>(url, `/api/rooms/${roomId}/ballots`, { method: 'POST', body: { winner: 'proposition' }, cookie: chair.cookie });
    assert.equal(frozen.response.status, 409);
  } finally {
    stream?.close();
    child.kill('SIGTERM');
    await Promise.race([once(child, 'exit'), new Promise(resolveDelay => setTimeout(resolveDelay, 3000))]);
    const testRoot = resolve(tmpdir());
    if (resolve(dataDirectory).startsWith(`${testRoot}/`) || resolve(dataDirectory).startsWith(`${testRoot}\\`)) {
      rmSync(dataDirectory, { recursive: true, force: true });
    }
  }
});
