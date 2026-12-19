import assert from 'node:assert/strict';
import { test } from 'node:test';
import { handleRequest } from '../api/_lib/routes.ts';
import type { ApiRequest } from '../api/_lib/core.ts';

const fakeResponse = () => {
  const state = { status: 0, body: undefined as unknown, headers: {} as Record<string, string> };
  const response = {
    status(code: number) { state.status = code; return response; },
    json(value: unknown) { state.body = value; },
    setHeader(name: string, value: string) { state.headers[name] = value; },
    end() {},
  };
  return { response, state };
};

const call = async (request: Partial<ApiRequest>, env: Record<string, string | undefined> = {}) => {
  const { response, state } = fakeResponse();
  await handleRequest({ method: 'GET', url: '/', headers: {}, ...request }, response, env);
  return state;
};

const cloudEnv = { VITE_SUPABASE_URL: 'https://example.supabase.co', VITE_SUPABASE_ANON_KEY: 'anon-key' };

test('health works without any configuration and is edge-cacheable', async () => {
  const state = await call({ url: '/api/health' }, {});
  assert.equal(state.status, 200);
  const body = state.body as { ok: boolean; mode: string; services: Record<string, unknown> };
  assert.equal(body.ok, true);
  assert.equal(body.mode, 'serverless');
  assert.equal(body.services.supabase, false);
  assert.match(state.headers['cache-control'], /s-maxage/);
});

test('unmigrated routes answer a structured 503 instead of 404 or a crash', async () => {
  const state = await call({ url: '/api/student/workspace' });
  assert.equal(state.status, 503);
  assert.match((state.body as { error: string }).error, /not available in this deployment/);
  assert.equal((state.body as { code: string }).code, 'route_not_migrated');
});

test('database routes fail fast when Supabase is not configured', async () => {
  assert.equal((await call({ url: '/api/boards' }, {})).status, 503);
  assert.equal((await call({ url: '/api/admin/me' }, {})).status, 503);
});

test('protected routes reject missing tokens before any database call', async () => {
  const state = await call({ url: '/api/admin/me' }, cloudEnv);
  assert.equal(state.status, 401);
  assert.match((state.body as { error: string }).error, /Sign in/);
});

test('guest creation refuses cleanly without a service role key', async () => {
  const state = await call({ method: 'POST', url: '/api/guest/start', body: { fingerprint: 'fp-test' } }, cloudEnv);
  assert.equal(state.status, 503);
  assert.match((state.body as { error: string }).error, /SUPABASE_SERVICE_ROLE_KEY/);
});

test('appeals require a session', async () => {
  const state = await call({ method: 'POST', url: '/api/appeal', body: { justification: 'A shared school computer, each of us has a guest id.' } }, cloudEnv);
  assert.equal(state.status, 401);
});
