import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  DEFAULT_NEAR_DUPLICATE_DISTANCE, SimHashIndex, hammingDistance, hash64, isNearDuplicate,
  popcount32, simhash64, simhashFeatures, simhashHex, simhashWeighted,
} from '../src/lib/math/simhash.ts';

const ARGUMENT = 'Because rural students often lack access to expert tutors, a mandatory AI tutor would close part of the opportunity gap. Even if the rollout costs more, the long-term gains outweigh the short-term spend, and the policy is reversible if the evidence turns negative.';

test('the same text always hashes to the same 64-bit fingerprint', () => {
  const first = simhash64(ARGUMENT);
  const second = simhash64(ARGUMENT);
  assert.equal(first, second);
  assert.ok(first >= 0n && first < 1n << 64n);
  assert.match(simhashHex(first), /^[0-9a-f]{16}$/);
});

test('case and punctuation do not change the fingerprint', () => {
  assert.equal(simhash64('Rural students need tutors!'), simhash64('rural students need tutors'));
});

test('a one-word edit stays within the near-duplicate threshold', () => {
  const edited = ARGUMENT.replace('mandatory AI tutor', 'mandatory AI tutoring');
  const distance = hammingDistance(simhash64(ARGUMENT), simhash64(edited));
  assert.ok(distance <= DEFAULT_NEAR_DUPLICATE_DISTANCE, `expected a small distance, got ${distance}`);
  assert.ok(isNearDuplicate(simhash64(ARGUMENT), simhash64(edited)));
});

test('unrelated arguments are far apart', () => {
  const other = 'The tournament should switch to a power-pairing scheme because the current bracket produces rematches and uneven side assignments for the top teams.';
  const distance = hammingDistance(simhash64(ARGUMENT), simhash64(other));
  assert.ok(distance > 10, `expected a large distance, got ${distance}`);
  assert.equal(isNearDuplicate(simhash64(ARGUMENT), simhash64(other)), false);
});

test('token shingles include words, bigrams and trigrams', () => {
  const features = simhashFeatures('one two three');
  assert.deepEqual(features, ['one', 'two', 'three', 'one two', 'two three', 'one two three']);
  assert.deepEqual(simhashFeatures(''), []);
});

test('weighted features let a caller stress a phrase', () => {
  const plain = simhashWeighted([['alpha', 1], ['beta', 1]]);
  const stressed = simhashWeighted([['alpha', 1], ['beta', 20]]);
  assert.notEqual(plain, stressed);
  assert.equal(simhashWeighted([]), 0n);
});

test('hash halves and popcount are stable primitives', () => {
  const { hi, lo } = hash64('stable');
  assert.equal(hash64('stable').hi, hi);
  assert.equal(hash64('stable').lo, lo);
  assert.equal(hash64('stable').hi >>> 0, hi);
  assert.equal(popcount32(0), 0);
  assert.equal(popcount32(0xffffffff), 32);
  assert.equal(popcount32(0b1011), 3);
  assert.equal(hammingDistance(0n, (1n << 64n) - 1n), 64);
  assert.equal(hammingDistance(0b1010n, 0b0011n), 2);
});

test('the banded index finds a two-bit neighbour among many entries', () => {
  const index = new SimHashIndex<string>({ maxEntries: 200, threshold: 3 });
  for (let entry = 0; entry < 120; entry += 1) index.set(`entry-${entry}`, simhash64(`argument number ${entry} about debate rounds and evidence`));
  const target = simhash64('argument number 77 about debate rounds and evidence');
  const perturbed = target ^ 0b11n;
  const nearest = index.nearest(perturbed);
  assert.equal(nearest?.value, 'entry-77');
  assert.equal(nearest?.distance, 2);
});

test('the index is bounded, deletes by value and honours a TTL', () => {
  let clock = 0;
  const index = new SimHashIndex<string>({ maxEntries: 3, now: () => clock, ttlMs: 100, threshold: 3 });
  index.set('a', 1n);
  index.set('b', 2n);
  index.set('c', 4n);
  assert.equal(index.size, 3);
  index.set('d', 8n);
  assert.equal(index.size, 3);
  assert.equal(index.nearest(1n, 0), null, 'the oldest value was evicted');
  assert.equal(index.delete('d'), true);
  assert.equal(index.delete('d'), false);
  clock = 1000;
  assert.equal(index.nearest(2n, 0), null, 'entries expire after the TTL');
  index.clear();
  assert.equal(index.size, 0);
});

test('near-duplicate lookups stay fast enough for a sub-10ms cache path', () => {
  const base = simhash64(ARGUMENT);
  const started = performance.now();
  for (let index = 0; index < 2000; index += 1) {
    const fingerprint = base ^ BigInt(index % 4);
    assert.ok(hammingDistance(base, fingerprint) <= 2);
  }
  const elapsed = performance.now() - started;
  assert.ok(elapsed / 2000 < 0.05, `hamming average ${(elapsed / 2000).toFixed(4)}ms`);
});
