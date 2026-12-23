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

test('flow refinement without providers returns the deterministic baseline', async () => {
  const node = { id: 'n1', seatId: 'seat-pm', teamId: 'og', side: 'proposition', speechIndex: 0, kind: 'claim', text: 'AI tutors widen access', confidence: 0.8 };
  const state = await call({ method: 'POST', url: '/api/flow/refine', body: { motion: 'This House would tutor', baselineNodes: [node], baselineEdges: [] } }, {});
  assert.equal(state.status, 200);
  const body = state.body as { ok: boolean; source: string; nodes: { id: string }[] };
  assert.equal(body.ok, true);
  assert.equal(body.source, 'deterministic-fallback');
  assert.deepEqual(body.nodes.map(entry => entry.id), ['n1']);
});

test('flow refinement rejects an oversized body before any provider call', async () => {
  const state = await call({ method: 'POST', url: '/api/flow/refine', body: { motion: 'x'.repeat(70 * 1024) } }, {});
  assert.equal(state.status, 413);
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

test('the grading route streams compact NDJSON frames when the runtime can write', async () => {
  const chunks: string[] = [];
  const state = { status: 0, headers: {} as Record<string, string>, body: undefined as unknown };
  const response = {
    status(code: number) { state.status = code; return response; },
    json(value: unknown) { state.body = value; },
    setHeader(name: string, value: string) { state.headers[name] = value; },
    write(chunk: string) { chunks.push(chunk); return true; },
    end() {},
  };
  await handleRequest({
    method: 'POST', url: '/api/debate/grade', headers: {},
    body: {
      motion: 'This House would fund rural clinics',
      response: 'Because rural patients travel further, access falls; even if costs rise, the benefit outweighs the fee.',
      stream: true,
    },
  }, response, {});
  assert.equal(state.status, 200);
  assert.match(state.headers['content-type'], /application\/x-ndjson/);
  assert.equal(state.headers['x-verdict-stream'], 'rubric-delta-v1');
  const frames = chunks.join('').trim().split('\n').map(line => JSON.parse(line) as { type: string; delta?: unknown });
  assert.equal(frames[0].type, 'meta');
  assert.equal(frames.at(-1)?.type, 'done');
  const updates = frames.filter(frame => frame.type === 'update');
  assert.ok(updates.length >= 2, 'the rubric arrives as several deltas');
  assert.ok(updates.every(frame => frame.delta && !('criteria' in (frame as Record<string, unknown>))), 'deltas never resend the full rubric');

  // A runtime without a writer falls back to one JSON document.
  const fallback = await call({
    method: 'POST', url: '/api/debate/grade', body: {
      motion: 'This House would fund rural clinics',
      response: 'Because rural patients travel further, access falls; even if costs rise, the benefit outweighs the fee.',
      stream: true,
    },
  }, {});
  assert.equal(fallback.status, 200);
  assert.ok((fallback.body as { grade: unknown }).grade);
});

test('keyless AI routes answer with structured offline content, never 503', async () => {
  const motions = await call({ method: 'POST', url: '/api/motion/generate', body: { seed: 'school life', preferences: { categories: ['Education'], challenge: 'stretch' } } }, {});
  assert.equal(motions.status, 200);
  const motionBody = motions.body as { motions: { wording: string; difficultyFactors: Record<string, number>; rationale: string }[]; offline: boolean };
  assert.equal(motionBody.offline, true);
  assert.equal(motionBody.motions.length, 2);
  assert.ok(motionBody.motions[0].wording.length > 15);
  assert.equal(Object.keys(motionBody.motions[0].difficultyFactors).length, 6);
  assert.match(motionBody.motions[0].rationale, /Local generator/);

  const grade = await call({ method: 'POST', url: '/api/debate/grade', body: { motion: 'This House would fund clinics', response: 'Because rural patients travel further, access falls; even if costs rise, the benefit outweighs the fee.' } }, {});
  assert.equal(grade.status, 200);
  const gradeBody = grade.body as { grade: { criteria: { score: number; max: number; rationale: string }[]; total: number; improvements: string[] }; offline: boolean };
  assert.equal(gradeBody.offline, true);
  assert.equal(gradeBody.grade.criteria.length, 4);
  assert.ok(gradeBody.grade.criteria.every(item => item.score <= item.max && item.rationale.length > 0));
  assert.ok(gradeBody.grade.improvements.length >= 1);

  const coach = await call({ method: 'POST', url: '/api/coach', body: { mode: 'rebuttal', motion: 'This House would ban cars', message: 'Help me respond' } }, {});
  assert.equal(coach.status, 200);
  assert.match((coach.body as { reply: string }).reply, /Offline practice mode/);
  assert.match((coach.body as { reply: string }).reply, /ban cars/);
});
