import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  GradingCache, applyRubricDelta, chunkLines, compressionRatio, decodeRubricSparse, deltaBetween,
  encodeGradingStream, encodeRubricSparse, gradingCacheKey, normalizeArgument, parseGradingStream,
  payloadBytes, type RubricEvaluation,
} from '../src/lib/grading-stream.ts';

const evaluation: RubricEvaluation = {
  rubricHash: 'rubric-v1',
  criteria: Array.from({ length: 12 }, (_, index) => ({
    id: `criterion-${index}`,
    score: 3 + (index % 3) * 0.5,
    max: 5,
    band: (['developing', 'secure', 'excellent'] as const)[index % 3],
    note: `Criterion ${index}: the argument names a mechanism, ties it to an impact and answers the obvious objection; the response would be stronger with a source line and a stated magnitude.`,
  })),
  overall: 72.5,
  confidence: 0.78,
};

test('normalisation and the cache key are deterministic', () => {
  assert.equal(normalizeArgument('  This HOUSE   would  Ban  homework. '), 'this house would ban homework');
  assert.equal(normalizeArgument('“Quoted” argument'), '"quoted" argument');
  assert.equal(gradingCacheKey('Same  argument', 'r1'), gradingCacheKey('same argument', 'r1'));
  assert.notEqual(gradingCacheKey('same argument', 'r1'), gradingCacheKey('same argument', 'r2'));
  assert.match(gradingCacheKey('x', 'r1'), /^[0-9a-f]{64}$/);
});

test('the bitmask encoding round-trips and the sparse delta reconstructs the frame', () => {
  const full = encodeRubricSparse(evaluation);
  const ids = evaluation.criteria.map(criterion => criterion.id);
  const decoded = decodeRubricSparse(full, ids);
  assert.equal(decoded.criteria.length, 12);
  assert.equal(decoded.criteria[4].score, evaluation.criteria[4].score);
  assert.equal(decoded.criteria[4].note, evaluation.criteria[4].note);

  const partial: RubricEvaluation = { ...evaluation, criteria: evaluation.criteria.slice(0, 5), overall: 60 };
  const first = encodeRubricSparse(partial);
  const second = encodeRubricSparse(evaluation);
  const delta = deltaBetween(first, second);
  assert.ok(delta.i && delta.i.length > 0, 'only changed slots are sent');
  assert.deepEqual(applyRubricDelta(first, delta), second);
});

test('streaming frames survive slow-3G chunk boundaries', async () => {
  const lines = encodeGradingStream(evaluation, { steps: 4, at: 0 });
  const events = [];
  for await (const event of parseGradingStream(chunkLines(lines, 17))) events.push(event);
  assert.equal(events[0].type, 'meta');
  assert.equal(events[events.length - 1].type, 'done');
  const done = events[events.length - 1];
  assert.equal(done.type, 'done');
  if (done.type === 'done') assert.deepEqual(done.sparse, encodeRubricSparse(evaluation));
  assert.equal(events.some(event => event.type === 'error'), false);
});

test('the delta protocol cuts the payload by more than 65%', () => {
  // A reasoning model streams many small frames; the baseline is the same
  // rubric resent in full on every frame.
  const steps = 8;
  const compact = encodeGradingStream(evaluation, { steps, at: 0 }).join('\n').length;
  // Baseline: the same rubric resent in full (notes included) on every frame.
  const monolithic = Array.from({ length: steps }, (_, index) => {
    const take = Math.max(1, Math.ceil((evaluation.criteria.length * (index + 1)) / steps));
    return payloadBytes({ ...evaluation, criteria: evaluation.criteria.slice(0, take) });
  }).reduce((sum, bytes) => sum + bytes, 0);
  const ratio = compressionRatio(monolithic, compact);
  assert.ok(ratio > 0.65, `expected >65% saving, got ${Math.round(ratio * 100)}% (${compact}/${monolithic} bytes)`);
});

test('a cached re-submission resolves instantly and the cache is bounded', () => {
  let clock = 1000;
  const cache = new GradingCache({ maxEntries: 2, ttlMs: 10_000, now: () => clock });
  assert.equal(cache.get('argument', 'r1'), null);
  cache.set('argument', 'r1', evaluation);
  assert.equal(cache.get('ARGUMENT ', 'r1')?.overall, 72.5, 'normalised key hits');

  const started = performance.now();
  for (let index = 0; index < 100; index += 1) assert.ok(cache.get('argument', 'r1'));
  const averageMs = (performance.now() - started) / 100;
  assert.ok(averageMs < 10, `average cached lookup ${averageMs.toFixed(3)}ms should be under 10ms`);

  cache.set('other', 'r1', evaluation);
  cache.set('third', 'r1', evaluation);
  assert.equal(cache.stats().size, 2, 'LRU keeps the bound');
  assert.equal(cache.get('argument', 'r1'), null, 'oldest entry was evicted');

  clock += 20_000;
  assert.equal(cache.get('third', 'r1'), null, 'entries expire after the TTL');
});

test('a minor edit resolves through SimHash without a new model call', () => {
  const cache = new GradingCache({ nearDuplicateDistance: 6 });
  const original = 'Because rural students often lack access to expert tutors, mandatory AI tutoring would close part of the opportunity gap. Even if the rollout costs more, the long-term gains outweigh the short-term spend, and the policy is reversible if the evidence turns negative.';
  cache.set(original, 'r1', evaluation);

  assert.equal(cache.resolve(`  ${original.toUpperCase()} .`, 'r1')?.mode, 'exact', 'an exact key always wins');

  const edited = original.replace('mandatory AI tutoring', 'mandatory AI tutors');
  const near = cache.resolve(edited, 'r1');
  assert.equal(near?.mode, 'near');
  assert.ok((near?.distance ?? 99) <= 6, `expected a close neighbour, got ${near?.distance}`);
  assert.equal(near?.evaluation.overall, evaluation.overall);
  assert.equal(cache.resolve(edited, 'r2'), null, 'the index is scoped to one rubric');
  assert.equal(cache.resolve('Tournament brackets should use power pairing to avoid rematches and uneven side assignments.', 'r1'), null, 'unrelated text is not a duplicate');

  const started = performance.now();
  for (let index = 0; index < 200; index += 1) assert.ok(cache.resolve(edited, 'r1'));
  const averageMs = (performance.now() - started) / 200;
  assert.ok(averageMs < 10, `near-duplicate lookup ${averageMs.toFixed(3)}ms should be under 10ms`);
  const stats = cache.stats();
  assert.equal(stats.nearHits, 201);
  assert.equal(stats.hits, 1);
});
