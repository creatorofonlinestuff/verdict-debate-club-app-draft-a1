import assert from 'node:assert/strict';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { createServer } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';

// Exercises the paper endpoints' auth + validation paths only — invalid
// requests are rejected before any Gemini call, so no API key or network
// is needed for these assertions.

async function unusedPort() {
  const server = createServer();
  await new Promise<void>((resolveListen, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolveListen);
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Could not reserve a test port.');
  const port = address.port;
  await new Promise<void>((resolveClose, reject) => server.close(error => error ? reject(error) : resolveClose()));
  return port;
}

async function waitForServer(url: string, child: ChildProcessWithoutNullStreams, output: () => string) {
  for (let attempt = 0; attempt < 40; attempt += 1) {
    if (child.exitCode !== null) throw new Error(`Test server exited early. ${output()}`);
    try {
      const response = await fetch(`${url}/api/health`, { signal: AbortSignal.timeout(800) });
      if (response.ok) return;
    } catch { /* starting */ }
    await new Promise(resolveDelay => setTimeout(resolveDelay, 250));
  }
  throw new Error(`Test server did not become ready. ${output()}`);
}

async function callApi(url: string, path: string, options: { method?: string; body?: unknown; cookie?: string } = {}) {
  const response = await fetch(`${url}${path}`, {
    method: options.method ?? 'GET',
    headers: {
      ...(options.body === undefined ? {} : { 'content-type': 'application/json' }),
      ...(options.cookie ? { cookie: options.cookie } : {}),
    },
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });
  const value = await response.json() as Record<string, unknown>;
  const cookie = response.headers.get('set-cookie')?.split(';', 1)[0] ?? options.cookie ?? null;
  return { status: response.status, value, cookie };
}

test('paper endpoints require a student and validate media before any AI call', async () => {
  const dataDirectory = mkdtempSync(join(tmpdir(), 'verdict-paper-api-'));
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

    const anonymous = await callApi(url, '/api/paper/generate', { method: 'POST', body: { topic: 'Public transport' } });
    // 401 (not signed in) or 503 (no AI key in this environment) — never 200.
    assert.ok([401, 503].includes(anonymous.status), `unexpected status ${anonymous.status}`);

    const signup = await callApi(url, '/api/auth/signup', {
      method: 'POST',
      body: { display_name: 'Paper Student', email: 'paper-student@example.test', password: 'TestOnly-Password-2026' },
    });
    assert.equal(signup.status, 201);
    const cookie = signup.cookie!;

    const badVideo = await callApi(url, '/api/paper/generate', {
      method: 'POST', cookie,
      body: { topic: 'Free public transport', stimuli: [{ id: 's1', kind: 'youtube', title: 'Clip', url: 'https://example.com/not-a-video' }] },
    });
    assert.equal(badVideo.status, 400);
    assert.match(String(badVideo.value.error ?? ''), /YouTube/);

    const badImage = await callApi(url, '/api/paper/generate', {
      method: 'POST', cookie,
      body: { topic: 'Free public transport', stimuli: [{ id: 's1', kind: 'image', title: 'Chart', url: 'http://insecure.example.test/chart.png' }] },
    });
    assert.equal(badImage.status, 400);
    assert.match(String(badImage.value.error ?? ''), /https image/);

    const noTitle = await callApi(url, '/api/paper/generate', { method: 'POST', cookie, body: {} });
    assert.equal(noTitle.status, 400);

    const gradeNoQuestions = await callApi(url, '/api/paper/grade', {
      method: 'POST', cookie,
      body: { paper: { title: 'Empty', questions: [] }, answer: 'A reasonably long practice answer goes here.' },
    });
    assert.equal(gradeNoQuestions.status, 400);

    const list = await callApi(url, '/api/paper/list', { cookie });
    assert.equal(list.status, 200);
    assert.deepEqual(list.value.papers, []);
  } finally {
    child.kill('SIGTERM');
    await Promise.race([once(child, 'exit'), new Promise(resolveDelay => setTimeout(resolveDelay, 3000))]);
    const testRoot = resolve(tmpdir());
    if (resolve(dataDirectory).startsWith(`${testRoot}/`) || resolve(dataDirectory).startsWith(`${testRoot}\\`)) {
      rmSync(dataDirectory, { recursive: true, force: true });
    }
  }
});
