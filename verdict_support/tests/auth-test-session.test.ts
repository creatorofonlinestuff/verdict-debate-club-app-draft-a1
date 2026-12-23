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
  await handleRequest({ method: 'POST', url: '/api/auth/test-session', headers: {}, ...request }, response, env);
  return state;
};

const SECRET = 'local-test-auth-secret-that-is-long-enough-123';

const cleanup = async (request: Partial<ApiRequest>, env: Record<string, string | undefined> = {}) => {
  const { response, state } = fakeResponse();
  await handleRequest({ method: 'POST', url: '/api/tests/cleanup', headers: {}, ...request }, response, env);
  return state;
};

test('the test-session route is invisible without a configured secret', async () => {
  const unset = await call({ body: { role: 'chair' } }, {});
  assert.equal(unset.status, 404);
  assert.equal((unset.body as { error: string }).error, 'Not found.');

  const wrong = await call({ headers: { 'x-verdict-test-secret': `${SECRET}-but-different` }, body: { role: 'chair' } }, { VERDICT_TEST_AUTH_SECRET: SECRET });
  assert.equal(wrong.status, 404);

  const shortSecret = 'too-short';
  const short = await call({ headers: { 'x-verdict-test-secret': shortSecret }, body: {} }, { VERDICT_TEST_AUTH_SECRET: shortSecret });
  assert.equal(short.status, 404, 'a short secret is never accepted');
});

test('a valid secret still needs a cloud database and service role', async () => {
  const noCloud = await call({ headers: { 'x-verdict-test-secret': SECRET }, body: { role: 'prop1' } }, { VERDICT_TEST_AUTH_SECRET: SECRET });
  assert.equal(noCloud.status, 503);
  assert.match((noCloud.body as { error: string }).error, /database is not configured/i);

  const cloudEnv = { VITE_SUPABASE_URL: 'https://example.supabase.co', VITE_SUPABASE_ANON_KEY: 'anon-key', VERDICT_TEST_AUTH_SECRET: SECRET };
  const noService = await call({ headers: { 'x-verdict-test-secret': SECRET }, body: { role: 'prop1' } }, cloudEnv);
  assert.equal(noService.status, 503);
  assert.match((noService.body as { error: string }).error, /SUPABASE_SERVICE_ROLE_KEY/);
});

test('the cleanup route is gated by the same secret and needs the service role', async () => {
  const roundId = '11111111-1111-4111-8111-111111111111';
  const invisible = await cleanup({ body: { roundId } }, {});
  assert.equal(invisible.status, 404);
  const wrong = await cleanup({ headers: { 'x-verdict-test-secret': `${SECRET}-nope` }, body: { roundId } }, { VERDICT_TEST_AUTH_SECRET: SECRET });
  assert.equal(wrong.status, 404);
  const noCloud = await cleanup({ headers: { 'x-verdict-test-secret': SECRET }, body: { roundId } }, { VERDICT_TEST_AUTH_SECRET: SECRET });
  assert.equal(noCloud.status, 503);
  const cloudEnv = { VITE_SUPABASE_URL: 'https://example.supabase.co', VITE_SUPABASE_ANON_KEY: 'anon-key', VERDICT_TEST_AUTH_SECRET: SECRET };
  const noService = await cleanup({ headers: { 'x-verdict-test-secret': SECRET }, body: { roundId } }, cloudEnv);
  assert.equal(noService.status, 503);
  assert.match((noService.body as { error: string }).error, /SUPABASE_SERVICE_ROLE_KEY/);
  assert.doesNotMatch(JSON.stringify(noService.body), new RegExp(SECRET));
});

test('the route never echoes the secret and only answers POST', async () => {
  const state = await call({ headers: { 'x-verdict-test-secret': SECRET } }, { VERDICT_TEST_AUTH_SECRET: SECRET });
  assert.doesNotMatch(JSON.stringify(state.body), new RegExp(SECRET));
  assert.doesNotMatch(JSON.stringify(state.body), /test-secret/i);
  const get = await call({ method: 'GET', url: '/api/auth/test-session' }, { VERDICT_TEST_AUTH_SECRET: SECRET });
  assert.equal(get.status, 503, 'GET does not match the POST-only route');
});
