import assert from 'node:assert/strict';
import { test } from 'node:test';
import { bearerToken, clientIp, limitRequest, matchRoute, normalizePath, resetLimiter } from '../api/_lib/core.ts';

test('paths normalise before routing', () => {
  assert.equal(normalizePath('/api/health?x=1'), '/api/health');
  assert.equal(normalizePath('/api/boards/'), '/api/boards');
  assert.equal(normalizePath(''), '/');
  assert.equal(normalizePath('/'), '/');
});

test('the serverless router maps the migrated routes only', () => {
  assert.equal(matchRoute('GET', '/api/health')?.name, 'health');
  assert.equal(matchRoute('post', '/api/health'), null, 'method must match');
  assert.deepEqual(matchRoute('GET', '/api/boards/board-ib-myp-sciences')?.params, { id: 'board-ib-myp-sciences' });
  assert.equal(matchRoute('GET', '/api/boards/x/nodes'), null, 'unknown nested routes do not match');
  assert.equal(matchRoute('GET', '/api/admin/me')?.name, 'admin-me');
  assert.equal(matchRoute('POST', '/api/admin/users/u1/role')?.params.userId, 'u1');
  assert.equal(matchRoute('GET', '/api/admin/audit')?.name, 'admin-audit');
  assert.equal(matchRoute('GET', '/api/guest/status')?.name, 'guest-status');
  assert.equal(matchRoute('POST', '/api/guest/start')?.name, 'guest-start');
  assert.equal(matchRoute('POST', '/api/appeal')?.name, 'appeal');
  assert.equal(matchRoute('POST', '/api/flow/refine')?.name, 'flow-refine');
  assert.equal(matchRoute('GET', '/api/flow/refine'), null, 'refinement is a write');
  assert.equal(matchRoute('GET', '/api/student/workspace'), null);
});

test('the in-memory limiter sheds bursts and recovers after the window', () => {
  resetLimiter();
  const start = 1_800_000_000_000;
  assert.equal(limitRequest('ip-a', 2, 1000, start), true);
  assert.equal(limitRequest('ip-a', 2, 1000, start + 10), true);
  assert.equal(limitRequest('ip-a', 2, 1000, start + 20), false);
  assert.equal(limitRequest('ip-a', 2, 1000, start + 1001), true);
  assert.equal(limitRequest('ip-b', 2, 1000, start + 20), true, 'keys are independent');
});

test('request helpers read headers defensively', () => {
  const request = { headers: { authorization: 'Bearer abc.def', 'x-forwarded-for': '203.0.113.9, 10.0.0.1' } };
  assert.equal(bearerToken(request), 'abc.def');
  assert.equal(bearerToken({ headers: {} }), '');
  assert.equal(clientIp(request), '203.0.113.9');
  assert.equal(clientIp({ headers: { 'x-real-ip': '::ffff:198.51.100.4' } }), '198.51.100.4');
  assert.equal(clientIp({ headers: {} }), 'unknown');
});
