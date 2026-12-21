import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  backoffDelayMs, createOutboxEntry, enqueue, idempotencyKey, markAttempt, nonceFor,
  outboxDigest, reconcile, syncPlan, type OutboxEntry,
} from '../src/lib/outbox.ts';

const at = '2026-01-01T00:00:00.000Z';

const makeEntry = (overrides: Partial<Parameters<typeof createOutboxEntry>[0]> = {}): OutboxEntry =>
  createOutboxEntry({ kind: 'ballot', roundId: 'R1', judgeAlias: 'Judge-A', payload: { ranking: ['a', 'b'] }, nonce: 'n1', createdAt: at, ...overrides });

test('H(roundId || judgeAlias || nonce) is deterministic and field-sensitive', () => {
  assert.equal(idempotencyKey('R1', 'Judge-A', 'n1'), idempotencyKey('R1', 'Judge-A', 'n1'));
  assert.equal(idempotencyKey('R1', 'Judge-A', 'n1').length, 64);
  assert.notEqual(idempotencyKey('R1', 'Judge-A', 'n1'), idempotencyKey('R1', 'Judge-A', 'n2'));
  assert.notEqual(idempotencyKey('R1', 'Judge-A', 'n1'), idempotencyKey('R2', 'Judge-A', 'n1'));
  assert.notEqual(idempotencyKey('R1', 'Judge-A', 'n1'), idempotencyKey('R1', 'Judge-B', 'n1'));
  // The delimiter keeps the concatenation unambiguous.
  assert.notEqual(idempotencyKey('R1|Judge', 'A', 'n'), idempotencyKey('R1', 'Judge|A', 'n'));
});

test('a retry of the same payload reuses the same key', () => {
  const first = createOutboxEntry({ kind: 'ballot', roundId: 'R1', judgeAlias: 'A', payload: { score: 7 } });
  const retry = createOutboxEntry({ kind: 'ballot', roundId: 'R1', judgeAlias: 'A', payload: { score: 7 } });
  assert.equal(first.key, retry.key);
  assert.equal(first.nonce, nonceFor({ score: 7 }));
  const changed = createOutboxEntry({ kind: 'ballot', roundId: 'R1', judgeAlias: 'A', payload: { score: 8 } });
  assert.notEqual(first.key, changed.key);
});

test('enqueue never stores the same key twice', () => {
  const entry = makeEntry();
  const first = enqueue([], entry);
  assert.equal(first.queue.length, 1);
  assert.equal(first.duplicate, false);
  const second = enqueue(first.queue, { ...entry, payload: { tampered: true } });
  assert.equal(second.duplicate, true);
  assert.equal(second.queue.length, 1);
  assert.deepEqual(second.queue[0].payload, { ranking: ['a', 'b'] });
});

test('reconciliation removes acknowledged keys and keeps unacknowledged ones', () => {
  const one = makeEntry({ nonce: 'n1' });
  const two = makeEntry({ nonce: 'n2' });
  const result = reconcile([one, two], [{ key: one.key, status: 'acked' }]);
  assert.deepEqual(result.acked, [one.key]);
  assert.deepEqual(result.queue.map(row => row.key), [two.key]);
});

test('a conflicting commitment under the same key is quarantined, not overwritten', () => {
  const entry = { ...makeEntry(), commitment: 'local-commitment' };
  const result = reconcile([entry], [{ key: entry.key, status: 'conflict', commitment: 'server-commitment' }]);
  assert.deepEqual(result.conflicts, [entry.key]);
  assert.equal(result.queue[0].status, 'conflict');
  assert.match(result.queue[0].lastError ?? '', /different commitment/i);
});

test('an identical commitment under the same key is a duplicate ack', () => {
  const entry = { ...makeEntry(), commitment: 'same' };
  const result = reconcile([entry], [{ key: entry.key, status: 'conflict', commitment: 'same' }]);
  assert.deepEqual(result.acked, [entry.key]);
  assert.deepEqual(result.queue, []);
});

test('the sync plan holds offline, drains oldest first and respects backoff', () => {
  const base = Date.parse(at);
  const older = { ...makeEntry({ nonce: 'old' }), createdAt: '2026-01-01T00:00:00.000Z' };
  const newer = { ...makeEntry({ nonce: 'new' }), createdAt: '2026-01-01T00:01:00.000Z' };
  assert.deepEqual(syncPlan([older, newer], false).send, []);
  const online = syncPlan([older, newer], true, { now: base + 1000, maxBatch: 1 });
  assert.deepEqual(online.send.map(row => row.key), [older.key]);
  assert.deepEqual(online.hold.map(row => row.key), [newer.key]);

  const attempted = markAttempt([older], older.key, false, 'offline', new Date(base + 5000).toISOString());
  const tooSoon = syncPlan(attempted, true, { now: base + 5000 + 100 });
  assert.deepEqual(tooSoon.send, []);
  const due = syncPlan(attempted, true, { now: base + 5000 + backoffDelayMs(1) });
  assert.deepEqual(due.send.map(row => row.key), [older.key]);
});

test('backoff is exponential and bounded', () => {
  assert.equal(backoffDelayMs(0), 500);
  assert.equal(backoffDelayMs(1), 1000);
  assert.equal(backoffDelayMs(3), 4000);
  assert.equal(backoffDelayMs(99), 300_000);
});

test('an accepted attempt is marked sent; repeated failures dead-letter', () => {
  const entry = makeEntry();
  const sent = markAttempt([entry], entry.key, true);
  assert.equal(sent[0].status, 'sent');
  let failed = [entry];
  for (let attempt = 0; attempt < 8; attempt += 1) failed = markAttempt(failed, entry.key, false, 'network');
  assert.equal(failed[0].status, 'dead');
  assert.equal(syncPlan(failed, true).dead.length, 1);
});

test('the outbox digest ignores row order but not commitments', () => {
  const one = { ...makeEntry({ nonce: 'n1' }), commitment: 'c1' };
  const two = { ...makeEntry({ nonce: 'n2' }), commitment: 'c2' };
  assert.equal(outboxDigest([one, two]), outboxDigest([two, one]));
  assert.notEqual(outboxDigest([one, two]), outboxDigest([{ ...one, commitment: 'c3' }, two]));
});
