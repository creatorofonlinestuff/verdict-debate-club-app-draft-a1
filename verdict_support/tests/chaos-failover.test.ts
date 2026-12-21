// Fault-injection suite: flapping auth providers, database outages that span
// a storage reload, slow-3G stream chunking, truncated frames and cache
// stampedes. Everything is deterministic (seeded PRNG, injected clocks).

import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  DualWriteFailover, MemoryQueueStorage, PersistentQueueStorage, WriteAheadQueue,
  type FailoverSink, type KeyValueStorage,
} from '../src/lib/failover.ts';
import {
  cacheCloudSession, mintOfflineToken, resolveAuthTier, type SessionCache, type SessionClaims,
} from '../src/lib/auth-continuity.ts';
import {
  GradingCache, chunkLines, encodeGradingStream, encodeRubricSparse, parseGradingStream,
  type RubricEvaluation,
} from '../src/lib/grading-stream.ts';

function prng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

function memoryCache(): SessionCache {
  const data = new Map<string, string>();
  return { read: key => data.get(key) ?? null, write: (key, value) => { data.set(key, value); } };
}

const claims: SessionClaims = { sub: 'user-chaos', email: 'student@example.com', role: 'student', displayName: 'Chaos Student' };
const SECRET = 'device-secret-for-chaos-tests-0123456789';

test('chaos: a flapping auth provider never locks out an active session', () => {
  const cache = memoryCache();
  let now = 1000;
  cacheCloudSession(cache, claims, SECRET, { now, ttlSeconds: 600 });
  mintOfflineToken(cache, claims, SECRET, { now, ttlSeconds: 86_400 });
  const random = prng(7);
  for (let tick = 0; tick < 60; tick += 1) {
    now += 30;
    const cloudUp = random() > 0.45;
    const resolved = resolveAuthTier({ cloudSession: cloudUp ? claims : null, cache, secret: SECRET, now });
    assert.notEqual(resolved.tier, 'none', `tick ${tick}: an active user keeps a session`);
    if (cloudUp) {
      assert.equal(resolved.tier, 'cloud');
    } else if (now < 1600) {
      assert.equal(resolved.tier, 'cache');
      assert.equal(resolved.readOnly, false);
    } else {
      assert.equal(resolved.tier, 'offline');
      assert.equal(resolved.readOnly, true, 'past the cache window the offline tier is read-only');
    }
  }
});

test('chaos: writes survive a storage reload and replay exactly once', async () => {
  const data = new Map<string, string>();
  const storage: KeyValueStorage = {
    getItem: key => data.get(key) ?? null,
    setItem: (key, value) => { data.set(key, value); },
    removeItem: key => { data.delete(key); },
  };
  const random = prng(11);
  let clock = 1000;
  let idCounter = 0;
  let primaryUp = false;
  const applied = new Map<string, number>();
  const primary: FailoverSink = {
    async write(operation) {
      if (!primaryUp) throw new Error('primary database down');
      applied.set(operation.idempotencyKey, (applied.get(operation.idempotencyKey) ?? 0) + 1);
    },
  };
  const replica: FailoverSink = { async write() { throw new Error('replica region down'); } };

  const makeQueue = () => new WriteAheadQueue(new PersistentQueueStorage(storage), {
    now: () => clock,
    idFactory: () => `wal-chaos-${++idCounter}`,
  });
  let queue = makeQueue();
  let adapter = new DualWriteFailover({ primary, replica }, queue, { now: () => clock });
  const keys: string[] = [];

  for (let index = 0; index < 40; index += 1) {
    primaryUp = random() > 0.7;
    keys.push((await adapter.submit('submission', { id: index, argument: `argument-${index}` })).idempotencyKey);
    if (index === 20) {
      // The tab reloads mid-outage: a new queue reads the same durable log.
      const rootBefore = queue.stats().merkleRoot;
      queue = makeQueue();
      assert.equal(queue.stats().merkleRoot, rootBefore, 'the Merkle root proves the pending set is unchanged');
      adapter = new DualWriteFailover({ primary, replica }, queue, { now: () => clock });
    }
  }

  assert.ok(queue.stats().pending > 0, 'the outage left writes in the log');
  primaryUp = true;
  let guard = 0;
  while (queue.stats().pending > 0 && guard < 100) {
    await adapter.flush();
    const next = queue.stats().nextAttemptAt;
    if (next !== null) clock = Math.max(clock, next) + 1;
    guard += 1;
  }
  assert.equal(queue.stats().pending, 0, 'the queue drained after recovery');
  assert.equal(applied.size, 40, 'every accepted write reached the database');
  assert.ok([...applied.values()].every(count => count === 1), 'no idempotency key applied twice');
  assert.equal(new Set(keys).size, 40, 'each submission has its own idempotency key');
});

test('chaos: an ambiguous timeout replays under the same idempotency key', async () => {
  const seen: string[] = [];
  const primary: FailoverSink = {
    async write(operation) {
      seen.push(operation.idempotencyKey);
      if (seen.length === 1) throw new Error('socket timeout after commit');
    },
  };
  const replica: FailoverSink = { async write() { throw new Error('replica down'); } };
  const queue = new WriteAheadQueue(new MemoryQueueStorage(), { now: () => 1 });
  const adapter = new DualWriteFailover({ primary, replica }, queue, { now: () => 1 });
  assert.equal((await adapter.submit('submission', { id: 'ambiguous' })).via, 'queued');
  await adapter.flush();
  assert.equal(seen.length, 2);
  assert.equal(seen[0], seen[1], 'the replay key is stable so the server can deduplicate');
});

test('the write-ahead log survives a reload, heals corruption and mirrors a quota failure', () => {
  const data = new Map<string, string>();
  const storage: KeyValueStorage = {
    getItem: key => data.get(key) ?? null,
    setItem: (key, value) => { data.set(key, value); },
  };
  const first = new WriteAheadQueue(new PersistentQueueStorage(storage), { now: () => 5, idFactory: (() => { let index = 0; return () => `p-${++index}`; })() });
  const acknowledged = first.append('grade', { room: 1 });
  first.append('grade', { room: 2 });
  const root = first.stats().merkleRoot;

  const second = new WriteAheadQueue(new PersistentQueueStorage(storage), { now: () => 5 });
  assert.equal(second.stats().merkleRoot, root);
  second.acknowledge(acknowledged.id);
  const third = new WriteAheadQueue(new PersistentQueueStorage(storage), { now: () => 5 });
  assert.equal(third.stats().pending, 1, 'the acknowledged write stays acknowledged');

  data.set('verdict:write-ahead-queue', '{not json');
  assert.deepEqual(new WriteAheadQueue(new PersistentQueueStorage(storage), { now: () => 5 }).list(), []);

  const failing: KeyValueStorage = { getItem: () => null, setItem: () => { throw new Error('QuotaExceeded'); } };
  const mirrored = new WriteAheadQueue(new PersistentQueueStorage(failing), { now: () => 1 });
  mirrored.append('grade', { room: 9 });
  assert.equal(mirrored.list().length, 1, 'the memory mirror keeps the accepted write');
  assert.equal(new PersistentQueueStorage(failing).load().length, 0, 'nothing pretends to be durable');
});

const evaluation: RubricEvaluation = {
  rubricHash: 'rubric-chaos',
  criteria: Array.from({ length: 10 }, (_, index) => ({
    id: `criterion-${index}`,
    score: 2 + (index % 4) * 0.5,
    max: 5,
    band: (['developing', 'secure', 'excellent'] as const)[index % 3],
    note: `Criterion ${index}: the argument names a mechanism, ties it to an impact and answers an objection; add a source line and a magnitude to strengthen it.`,
  })),
  overall: 64.5,
  confidence: 0.71,
};

test('chaos: slow-3G jittered chunks reconstruct every rubric frame', async () => {
  const lines = encodeGradingStream(evaluation, { steps: 6, at: 0 });
  const random = prng(3);
  async function* flakyNetwork() {
    const text = `${lines.join('\n')}\n`;
    let offset = 0;
    while (offset < text.length) {
      const size = 1 + Math.floor(random() * 9);
      await new Promise(resolve => setImmediate(resolve));
      yield text.slice(offset, offset + size);
      offset += size;
    }
  }
  const events = [];
  for await (const event of parseGradingStream(flakyNetwork())) events.push(event);
  const done = events.at(-1);
  assert.equal(done?.type, 'done');
  if (done?.type === 'done') assert.deepEqual(done.sparse, encodeRubricSparse(evaluation));
  assert.equal(events.some(event => event.type === 'error'), false);
});

test('chaos: a truncated stream reports an error instead of hanging', async () => {
  const lines = encodeGradingStream(evaluation, { steps: 3, at: 0 });
  const text = lines.join('\n');
  const lastLineStart = text.lastIndexOf('\n') + 1;
  const truncated = text.slice(0, lastLineStart + 5);
  async function* source() { yield truncated; }
  const events = [];
  for await (const event of parseGradingStream(source())) events.push(event);
  assert.equal(events.at(-1)?.type, 'error');
});

test('chaos: one corrupt frame does not drop the frames after it', async () => {
  const lines = encodeGradingStream(evaluation, { steps: 3, at: 0 });
  lines.splice(2, 1, '{corrupt');
  const events = [];
  for await (const event of parseGradingStream(chunkLines(lines, 11))) events.push(event);
  assert.ok(events.some(event => event.type === 'error'));
  assert.equal(events.at(-1)?.type, 'done');
});

test('chaos: 1000 identical submissions spend one compute and stay under 10ms each', () => {
  let clock = 0;
  let computes = 0;
  const cache = new GradingCache({ now: () => clock, ttlMs: 60_000 });
  const resolve = (argument: string) => {
    const hit = cache.get(argument, 'r1');
    if (hit) return hit;
    computes += 1;
    const value: RubricEvaluation = { rubricHash: 'r1', criteria: [{ id: 'c1', score: 3, max: 5 }], overall: 60 };
    cache.set(argument, 'r1', value);
    return value;
  };
  const started = performance.now();
  for (let index = 0; index < 1000; index += 1) assert.ok(resolve('  Identical   ARGUMENT. '));
  const average = (performance.now() - started) / 1000;
  assert.equal(computes, 1, 'a stampede of identical submissions computes once');
  assert.ok(average < 10, `average cached lookup ${average.toFixed(3)}ms`);
  clock = 61_000;
  resolve('identical argument');
  assert.equal(computes, 2, 'an expired entry recomputes');
});
