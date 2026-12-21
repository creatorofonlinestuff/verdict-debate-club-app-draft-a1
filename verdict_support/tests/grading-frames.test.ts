import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  applyDelta, decodeSparseGrade, encodeSparseGrade, framesBytes, gradingCacheKey, gradingFrames,
  progressiveGrades, type Grade,
} from '../shared/grading-frames.mjs';
import { BoundedGradeCache } from '../api/_lib/grading.ts';
import { chunkLines, decodeRubricSparse, parseGradingStream, payloadBytes } from '../src/lib/grading-stream.ts';

const grade: Grade = {
  criteria: [
    { id: 'mechanism', score: 3.5, max: 5, rationale: 'The warrant names the actor, the incentive and the intermediate effect, but never says where the chain could break.' },
    { id: 'impact', score: 4, max: 5, rationale: 'The magnitude is bounded and the timeframe is explicit; name who bears the cost when the policy is wrong.' },
    { id: 'clash', score: 3, max: 5, rationale: 'The reply answers the premise but drops the strongest extension; steelman it before refuting.' },
    { id: 'evidence', score: 2.5, max: 5, rationale: 'One citation is asserted without a source line; say what a reader should verify and where.' },
    { id: 'weighing', score: 4, max: 5, rationale: 'The comparison uses reversibility rather than volume, which is the right dimension for this motion.' },
    { id: 'strategy', score: 3, max: 5, rationale: 'The extension arrives before the rebuttal is closed; order the speech around the clash you must win.' },
  ],
  total: 20,
  maxTotal: 30,
  strengths: ['Clear mechanism', 'Comparative weighing'],
  improvements: ['Source the evidence', 'Close the rebuttal before extending'],
  fallacyFlags: ['Appeal to consequences'],
};

test('compact frames reconstruct the rubric delta by delta', () => {
  const frames = gradingFrames(grade, { rubricHash: 'rubric-v1', at: 0, steps: 5 });
  const ids = grade.criteria.map(criterion => criterion.id);
  const parsed = frames.map(line => JSON.parse(line));
  assert.equal(parsed[0].type, 'meta');
  assert.deepEqual(parsed[0].ids, ids);
  assert.equal(parsed.at(-1).type, 'done');
  assert.equal(parsed.at(-1).sparse, undefined, 'done never resends the whole rubric');

  let sparse = null;
  const updates = parsed.filter(frame => frame.type === 'update');
  assert.ok(updates.length >= 4);
  for (const frame of updates) sparse = applyDelta(sparse, frame.delta);
  assert.deepEqual(sparse, encodeSparseGrade(grade));

  const decoded = decodeSparseGrade(sparse, ids);
  assert.deepEqual(decoded.criteria.map(criterion => criterion.score), grade.criteria.map(criterion => criterion.score));
  assert.equal(decoded.criteria[0].rationale, grade.criteria[0].rationale);
  assert.equal(decoded.total, grade.total);
});

test('the browser decoder reads server frames across arbitrary chunk boundaries', async () => {
  const frames = gradingFrames(grade, { rubricHash: 'rubric-v1', at: 0, steps: 4 });
  const ids = grade.criteria.map(criterion => criterion.id);
  const events = [];
  for await (const event of parseGradingStream(chunkLines(frames, 7))) events.push(event);
  const done = events.at(-1);
  assert.equal(done?.type, 'done');
  if (done?.type === 'done') {
    const decoded = decodeRubricSparse(done.sparse, ids);
    assert.equal(decoded.criteria.length, grade.criteria.length);
    assert.equal(decoded.criteria[3].note, grade.criteria[3].rationale);
    assert.equal(decoded.overall, grade.total);
  }
  assert.equal(events.some(event => event.type === 'error'), false);
});

test('delta frames cut the rubric payload by more than 65%', () => {
  const frames = gradingFrames(grade, { rubricHash: 'rubric-v1', at: 0, steps: 5 });
  const baseline = progressiveGrades(grade, 5).length * payloadBytes(grade);
  const compact = framesBytes(frames);
  const saving = 1 - compact / baseline;
  assert.ok(saving > 0.65, `expected >65% saving, got ${Math.round(saving * 100)}% (${compact}/${baseline} bytes)`);
  const fullSize = payloadBytes(grade);
  for (const line of frames.slice(1, -1)) assert.ok(line.length < fullSize, 'every delta frame is smaller than the full rubric');
});

test('the grading cache key is a normalised SHA-256 of argument plus rubric', () => {
  assert.equal(gradingCacheKey('  Same   ARGUMENT. ', 'r1'), gradingCacheKey('same argument', 'r1'));
  assert.notEqual(gradingCacheKey('same argument', 'r1'), gradingCacheKey('same argument', 'r2'));
  assert.match(gradingCacheKey('x', 'r1'), /^[0-9a-f]{64}$/);
});

test('the bounded grade cache is an LRU with a TTL and useful stats', () => {
  let clock = 0;
  const cache = new BoundedGradeCache({ maxEntries: 2, ttlMs: 10_000, now: () => clock });
  assert.equal(cache.get('a'), null);
  cache.set('a', grade);
  assert.equal(cache.get('a')?.total, grade.total);
  const started = performance.now();
  for (let index = 0; index < 1000; index += 1) assert.ok(cache.get('a'));
  assert.ok(performance.now() - started < 100, 'warm lookups stay cheap');
  cache.set('b', grade);
  cache.set('c', grade);
  assert.equal(cache.stats().size, 2);
  assert.equal(cache.get('a'), null, 'least recently used entry was evicted');
  clock = 20_000;
  assert.equal(cache.get('c'), null, 'entries expire after the TTL');
  assert.ok(cache.stats().hits >= 1000);
  assert.ok(cache.stats().misses >= 3);
});
