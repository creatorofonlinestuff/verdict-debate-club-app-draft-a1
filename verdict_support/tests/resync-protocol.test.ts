import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  acceptLive, acknowledgeOutbox, beginCatchUp, classifyFrame, completeCatchUp, createResyncState,
  MAX_BUFFERED, replayInOrder, retryDelay, RETRY_BASE_MS, RETRY_MAX_MS,
  type SequencedOp,
} from '../src/lib/club/resyncProtocol.ts';

const op = (seq: number, overrides: Partial<SequencedOp> = {}): SequencedOp => ({
  opId: `op-${seq}`,
  seq,
  prevSeq: seq - 1,
  actor: `seat-${seq % 3}`,
  lamport: seq,
  ...overrides,
});

/** Deterministic LCG so every seed is reproducible. */
const rng = (seed: number): (() => number) => {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 0x1_0000_0000;
  };
};

test('a frame is applied when contiguous, buffered when future and ignored when stale', () => {
  assert.equal(classifyFrame(4, op(5)), 'apply');
  assert.equal(classifyFrame(4, op(7)), 'buffer');
  assert.equal(classifyFrame(4, op(4)), 'duplicate');
  assert.equal(classifyFrame(4, op(0)), 'duplicate');
  assert.equal(classifyFrame(4, { ...op(5), opId: '' }), 'duplicate');
});

test('out-of-order frames are buffered and replayed exactly once in seq order', () => {
  let state = createResyncState();
  const applied: number[] = [];
  for (const seq of [3, 1, 2, 3, 5]) {
    const result = acceptLive(state, op(seq));
    state = result.state;
    applied.push(...result.apply.map(entry => entry.seq));
  }
  assert.deepEqual(applied, [1, 2, 3], '3 was duplicated, 5 stays buffered');
  assert.equal(state.lastAppliedSeq, 3);
  assert.deepEqual(state.buffered.map(entry => entry.seq), [5]);
  assert.equal(state.catchingUp, true);

  const catchUp = completeCatchUp(state, [op(4)], false);
  assert.deepEqual(catchUp.apply.map(entry => entry.seq), [4, 5], 'the fetched hole drains the live buffer');
  assert.equal(catchUp.missing, false);
  assert.equal(catchUp.state.lastAppliedSeq, 5);
});

test('a fetch with a hole never skips an operation', () => {
  const state = createResyncState(2);
  const result = completeCatchUp(state, [op(3), op(5)], false);
  assert.deepEqual(result.apply.map(entry => entry.seq), [3]);
  assert.equal(result.missing, true, '5 cannot apply before 4');
  assert.equal(result.state.buffered[0].seq, 5);
});

test('a full window keeps the catch-up open even with an empty buffer', () => {
  const state = createResyncState(0);
  const window = Array.from({ length: 20 }, (_, index) => op(index + 1));
  const first = completeCatchUp(state, window, true);
  assert.equal(first.apply.length, 20);
  assert.equal(first.missing, true, 'hasMore means fetch again');
  const second = completeCatchUp(first.state, [op(21)], false);
  assert.equal(second.missing, false);
  assert.equal(second.state.lastAppliedSeq, 21);
});

test('the buffer cap forces a catch-up instead of growing without bound', () => {
  let state = createResyncState();
  let overflow = acceptLive(state, op(2));
  state = overflow.state;
  for (let seq = 3; seq <= MAX_BUFFERED + 5 && overflow.action !== 'overflow'; seq += 1) {
    overflow = acceptLive(state, op(seq));
    state = overflow.state;
  }
  assert.equal(overflow.action, 'overflow');
  assert.deepEqual(overflow.state.buffered, []);
  assert.equal(overflow.state.catchingUp, true);
  const { afterSeq } = beginCatchUp(overflow.state);
  assert.equal(afterSeq, 0);
});

test('the outbox keeps unacknowledged operations and drops cumulative ACKs', () => {
  const entries = [{ opId: 'a' }, { opId: 'b' }, { opId: 'c' }];
  const result = acknowledgeOutbox(entries, ['b', 'c', 'unknown']);
  assert.deepEqual(result.keep, [{ opId: 'a' }]);
  assert.deepEqual(result.drop, [{ opId: 'b' }, { opId: 'c' }]);
  assert.deepEqual(acknowledgeOutbox([], ['a']), { keep: [], drop: [] });
});

test('retry backoff grows from 250ms to a hard 5s cap with bounded jitter', () => {
  assert.equal(retryDelay(0, () => 0.5), RETRY_BASE_MS);
  assert.equal(retryDelay(1, () => 0.5), 500);
  assert.equal(retryDelay(2, () => 0.5), 1_000);
  assert.equal(retryDelay(20, () => 1), RETRY_MAX_MS);
  for (let attempt = 0; attempt < 12; attempt += 1) {
    const delay = retryDelay(attempt, () => 0);
    assert.ok(delay >= RETRY_BASE_MS && delay <= RETRY_MAX_MS, `${attempt}: ${delay}`);
  }
});

test('replay input is deduplicated, ordered and validated', () => {
  const replayed = replayInOrder([op(3), op(1), op(3, { opId: 'op-3' }), { ...op(2), opId: '' }, op(2)]);
  assert.deepEqual(replayed.map(entry => entry.seq), [1, 2, 3]);
});

test('fuzz: four peers with blackouts, duplicates and reconnects converge bit-identically', () => {
  for (let seed = 1; seed <= 60; seed += 1) {
    const random = rng(seed);
    const total = 40 + Math.floor(random() * 60);
    const server = Array.from({ length: total }, (_, index) => op(index + 1));
    const peers = Array.from({ length: 4 }, () => ({ state: createResyncState(), log: [] as string[] }));
    for (const peer of peers) {
      // Live delivery with loss, duplication and reordering.
      const frames = server.filter(() => random() > 0.3);
      for (let index = 0; index < frames.length; index += 1) {
        const frame = frames[index];
        const delivered = [frame, ...(random() < 0.15 ? [frame] : []), ...(random() < 0.1 && frames[index + 1] ? [frames[index + 1]] : [])];
        for (const incoming of delivered) {
          const result = acceptLive(peer.state, incoming);
          peer.state = result.state;
          peer.log.push(...result.apply.map(entry => entry.opId));
        }
      }
      // Reconnect: bounded catch-up pages until the server has nothing more.
      let guard = 0;
      while (guard < 20) {
        guard += 1;
        const started = beginCatchUp(peer.state);
        peer.state = started.state;
        const window = server.filter(entry => entry.seq > started.afterSeq).slice(0, 20);
        const hasMore = window.length === 20;
        const result = completeCatchUp(peer.state, window, hasMore);
        peer.state = result.state;
        peer.log.push(...result.apply.map(entry => entry.opId));
        if (!result.missing) break;
      }
      assert.equal(peer.state.lastAppliedSeq, total, `seed ${seed}: peer caught up`);
      assert.deepEqual(peer.log, server.map(entry => entry.opId), `seed ${seed}: applied exactly once in order`);
      assert.deepEqual(peer.log, peers[0].log, `seed ${seed}: peers agree`);
    }
  }
});
