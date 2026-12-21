import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  DualWriteFailover, MemoryQueueStorage, WriteAheadQueue, backoffDelay, canonicalJson,
  idempotencyKeyFor, type FailoverSink,
} from '../src/lib/failover.ts';

test('canonical JSON and idempotency keys are order-independent', () => {
  assert.equal(canonicalJson({ b: 2, a: 1 }), canonicalJson({ a: 1, b: 2 }));
  assert.notEqual(canonicalJson({ a: 1 }), canonicalJson({ a: 2 }));
  assert.equal(idempotencyKeyFor('grade', { score: 7, team: 'Alpha' }), idempotencyKeyFor('grade', { team: 'Alpha', score: 7 }));
  assert.notEqual(idempotencyKeyFor('grade', { score: 7 }), idempotencyKeyFor('submission', { score: 7 }));
});

test('exponential backoff grows, caps and stays deterministic with an injected random', () => {
  const delays = [1, 2, 3, 4, 5].map(attempt => backoffDelay(attempt, { baseMs: 500, factor: 2, jitter: 0, random: () => 0.5 }));
  assert.deepEqual(delays, [500, 1000, 2000, 4000, 8000]);
  assert.equal(backoffDelay(9, { baseMs: 500, factor: 2, jitter: 0 }), 60000, 'the cap holds');
  const jittered = backoffDelay(3, { baseMs: 500, jitter: 0.5, random: () => 0 });
  assert.ok(jittered >= 500 && jittered <= 2000, `jittered delay ${jittered} stays in range`);
});

test('the write-ahead queue dedupes, retries with backoff and dead-letters', () => {
  let clock = 1000;
  let counter = 0;
  const queue = new WriteAheadQueue(new MemoryQueueStorage(), { now: () => clock, idFactory: () => `id-${++counter}`, maxAttempts: 3 });
  const first = queue.append('submission', { team: 'Alpha', score: 9 });
  const duplicate = queue.append('submission', { score: 9, team: 'Alpha' });
  assert.equal(duplicate.id, first.id, 'same payload reuses the live entry');
  queue.append('submission', { team: 'Beta', score: 8 });
  assert.equal(queue.due().length, 2);

  queue.markInflight(first.id);
  const failed = queue.fail(first.id, new Error('503 upstream'));
  assert.equal(failed?.status, 'pending');
  assert.equal(failed?.attempts, 1);
  assert.ok((failed?.nextAttemptAt ?? 0) > clock, 'retry is scheduled in the future');
  assert.equal(queue.due().some(entry => entry.id === first.id), false, 'not due before the backoff elapses');

  clock = failed!.nextAttemptAt + 1;
  assert.equal(queue.due().some(entry => entry.id === first.id), true);
  queue.fail(first.id, 'down');
  queue.fail(first.id, 'down');
  assert.equal(queue.stats().dead, 1);
  assert.equal(queue.list().find(entry => entry.id === first.id)?.lastError, 'down');
});

test('the queue Merkle root is stable for a set and changes with content', () => {
  const storage = new MemoryQueueStorage();
  const queue = new WriteAheadQueue(storage, { now: () => 1, idFactory: () => `id-${Math.random().toString(36).slice(2, 8)}` });
  queue.append('grade', { room: 1, score: 75 });
  queue.append('grade', { room: 2, score: 70 });
  const rootA = queue.stats().merkleRoot;
  const reloaded = new WriteAheadQueue(storage, { now: () => 1 });
  assert.equal(reloaded.stats().merkleRoot, rootA, 'reloading the same entries reproduces the root');
  reloaded.append('grade', { room: 3, score: 68 });
  assert.notEqual(reloaded.stats().merkleRoot, rootA, 'a new entry changes the root');
});

test('dual-write fails over primary to replica to the write-ahead queue', async () => {
  let primaryFailures = 3;
  let replicaCalls = 0;
  const primaryWrites: string[] = [];
  const primary: FailoverSink = {
    async write(operation) {
      if (primaryFailures > 0) { primaryFailures -= 1; throw new Error('primary down'); }
      primaryWrites.push(operation.idempotencyKey);
    },
  };
  const replica: FailoverSink = {
    async write() {
      replicaCalls += 1;
      if (replicaCalls === 2) throw new Error('replica down');
    },
  };
  let clock = 1;
  const queue = new WriteAheadQueue(new MemoryQueueStorage(), { now: () => clock });
  const adapter = new DualWriteFailover({ primary, replica }, queue, { now: () => clock });

  assert.equal((await adapter.submit('grade', { room: 1 })).via, 'replica', 'primary down, replica answers');
  assert.equal((await adapter.submit('grade', { room: 2 })).via, 'queued', 'both down means durable local queue');
  assert.equal(adapter.health().mode, 'queued');
  assert.equal(adapter.health().pending, 1);

  assert.equal((await adapter.flush()).synced, 0, 'the flush keeps failing while primary is down');
  assert.equal(queue.stats().pending, 1, 'nothing is dropped');
  assert.ok(queue.stats().nextAttemptAt! > clock, 'a retry is scheduled with backoff');

  clock = queue.stats().nextAttemptAt! + 1;
  const flushed = await adapter.flush();
  assert.equal(flushed.synced, 1);
  assert.equal(flushed.remaining, 0);
  assert.equal(adapter.health().mode, 'primary');
  assert.equal(adapter.health().replays, 1);

  assert.equal((await adapter.submit('grade', { room: 3 })).via, 'primary');
  assert.equal(primaryWrites.length, 2);
});

test('chaos: repeated outages never lose an accepted write', async () => {
  let primaryDown = true;
  const accepted = new Set<string>();
  const primary: FailoverSink = { async write(operation) { if (primaryDown) throw new Error('auth outage'); accepted.add(operation.idempotencyKey); } };
  const replica: FailoverSink = { async write() { throw new Error('replica region down'); } };
  const queue = new WriteAheadQueue(new MemoryQueueStorage(), { now: () => 1 });
  const adapter = new DualWriteFailover({ primary, replica }, queue, { now: () => 1 });

  for (let index = 0; index < 5; index += 1) assert.equal((await adapter.submit('submission', { id: index })).via, 'queued');
  assert.equal(queue.stats().pending, 5);

  primaryDown = false;
  const flushed = await adapter.flush();
  assert.equal(flushed.synced, 5);
  assert.equal(accepted.size, 5, 'every queued write replayed exactly once');
  assert.equal(queue.stats().pending, 0);
});
