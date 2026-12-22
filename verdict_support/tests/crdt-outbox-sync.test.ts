import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  ballotCrdtDigest, createBallotCrdt, fnv1a, hlcCompare, hlcReceive, hlcTick, hlcToString, hlcFromString,
  lwwMerge, lwwSet, mergeBallotCrdt, merkleDiff, merkleDivergedKeys, merkleEntries, merkleRoot,
  pnCounter, pnIncrement, pnMerge, pnValue, type Hlc,
} from '../src/lib/math/crdtOutboxSync.ts';

const clock = (wall: number, counter = 0, node = 'judge-a'): Hlc => ({ wall, counter, node });

test('the HLC is strictly monotone under a backward wall-clock jump', () => {
  const start = clock(1_000);
  const backward = hlcTick(start, 400);
  assert.equal(backward.clock.wall, 1_000);
  assert.equal(backward.clock.counter, 1);
  assert.equal(hlcCompare(backward.clock, start), 1);
  const again = hlcTick(backward.clock, 900);
  assert.equal(again.clock.counter, 2);
  assert.equal(hlcCompare(again.clock, backward.clock), 1);
});

test('a forward jump is bounded by maxDrift and reported', () => {
  const start = clock(1_000);
  const bounded = hlcTick(start, 1_000_000, 'judge-a', 60_000);
  assert.equal(bounded.clock.wall, 61_000);
  assert.equal(bounded.driftRejected, true);
  const normal = hlcTick(start, 2_000, 'judge-a', 60_000);
  assert.equal(normal.clock.wall, 2_000);
  assert.equal(normal.driftRejected, false);
});

test('receiving a remote HLC advances past both clocks', () => {
  const local = clock(1_000, 3, 'a');
  const remote = clock(2_000, 1, 'b');
  const received = hlcReceive(local, remote, 1_500);
  assert.equal(received.clock.wall, 2_000);
  assert.equal(received.clock.counter, 2);
  assert.ok(hlcCompare(received.clock, remote) > 0);
  assert.ok(hlcCompare(received.clock, local) > 0);
});

test('HLC string round-trips', () => {
  const value = clock(1_700_000_000_000, 42, 'judge-z');
  assert.deepEqual(hlcFromString(hlcToString(value)), value);
  assert.equal(hlcFromString('not-a-clock'), null);
});

test('the PN-counter is a join-semilattice', () => {
  const a = pnIncrement(pnCounter(), 'a', 3);
  const b = pnIncrement(pnCounter(), 'b', 2);
  const c = pnIncrement(pnCounter(), 'a', -1);
  assert.equal(pnValue(pnMerge(a, b)), 5);
  assert.deepEqual(pnMerge(a, b), pnMerge(b, a));
  assert.deepEqual(pnMerge(pnMerge(a, b), c), pnMerge(a, pnMerge(b, c)));
  assert.deepEqual(pnMerge(a, a), a);
  assert.equal(pnValue(pnMerge(a, c)), 2);
});

test('the LWW register merges by HLC and breaks exact ties deterministically', () => {
  const early = lwwSet('early', clock(100, 0, 'a'));
  const late = lwwSet('late', clock(200, 0, 'a'));
  assert.deepEqual(lwwMerge(early, late), late);
  assert.deepEqual(lwwMerge(late, early), late);
  const tieA = lwwSet('a', clock(100, 0, 'a'));
  const tieB = lwwSet('b', clock(100, 0, 'b'));
  assert.deepEqual(lwwMerge(tieA, tieB), lwwMerge(tieB, tieA));
});

test('ballot CRDT merge is commutative, associative and idempotent', () => {
  const base = { id: 'ballot-1', roundId: 'R1', judgeAlias: 'Judge-A' };
  const a = createBallotCrdt({ ...base, clock: clock(100, 0, 'a'), speakerPoints: { s1: 75, s2: 70 }, rubric: { matter: 20 }, poiCount: 2 });
  const b = createBallotCrdt({ ...base, clock: clock(200, 0, 'b'), speakerPoints: { s1: 78, s3: 65 }, rubric: { matter: 22, style: 18 }, poiCount: 1 });
  const c = createBallotCrdt({ ...base, clock: clock(150, 0, 'c'), speakerPoints: { s2: 72 }, clashWeights: { c1: 0.6 }, commitment: 'seal' });

  assert.equal(ballotCrdtDigest(mergeBallotCrdt(a, b)), ballotCrdtDigest(mergeBallotCrdt(b, a)));
  assert.equal(ballotCrdtDigest(mergeBallotCrdt(mergeBallotCrdt(a, b), c)), ballotCrdtDigest(mergeBallotCrdt(a, mergeBallotCrdt(b, c))));
  assert.equal(ballotCrdtDigest(mergeBallotCrdt(a, a)), ballotCrdtDigest(a));
  const merged = mergeBallotCrdt(a, b);
  assert.equal(merged.speakerPoints.s1.value, 78);
  assert.equal(pnValue(merged.poiCount), 3);
});

test('a different ballot is a schema failure, not a silent merge', () => {
  const a = createBallotCrdt({ id: 'ballot-1', roundId: 'R1', judgeAlias: 'Judge-A', clock: clock(100) });
  const b = createBallotCrdt({ id: 'ballot-2', roundId: 'R1', judgeAlias: 'Judge-A', clock: clock(200) });
  assert.throws(() => mergeBallotCrdt(a, b), /Incompatible ballot CRDT schema/);
});

test('FNV-1a is deterministic and bucket-stable', () => {
  assert.equal(fnv1a('verdict'), fnv1a('verdict'));
  assert.notEqual(fnv1a('verdict'), fnv1a('Verdict'));
  assert.match(fnv1a('round-1'), /^[0-9a-f]{8}$/);
});

test('the Merkle root is order independent and sensitive to every entry', () => {
  const entries = merkleEntries({ alpha: 'a1', beta: 'b2', gamma: 'c3' });
  assert.equal(merkleRoot(entries), merkleRoot([...entries].reverse()));
  assert.notEqual(merkleRoot(entries), merkleRoot(merkleEntries({ alpha: 'a1', beta: 'b2', gamma: 'CHANGED' })));
  assert.equal(merkleRoot([]), merkleRoot([]));
});

test('the 16-ary diff finds exactly the diverging keys', () => {
  const local = merkleEntries({ a: '1', b: '2', c: '3', d: '4' });
  const remote = merkleEntries({ a: '1', b: 'CHANGED', c: '3', e: '5' });
  const diverged = merkleDivergedKeys(local, remote);
  assert.deepEqual(diverged.local.sort(), ['d']);
  assert.deepEqual(diverged.remote.sort(), ['e']);
  assert.deepEqual(diverged.changed.sort(), ['b']);
  assert.deepEqual(merkleDiff(local, local), []);
  const frames = merkleDiff(local, remote);
  assert.ok(frames.length <= 6, `frames ${frames.length}`);
});
