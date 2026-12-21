import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openDB } from 'idb';
import {
  VerdictQueue, compareDeltas, mergeEntries, sealDelta, verifyDelta,
  type VerdictEntry,
} from '../src/lib/sync/verdictQueue.ts';

let databaseCounter = 0;
const databaseName = () => `verdict-wal-test-${process.pid}-${++databaseCounter}`;

function clockAt(start = 1000) {
  let value = start;
  return { now: () => value, advance: (ms: number) => { value += ms; }, set: (next: number) => { value = next; } };
}

function counterIds(prefix = 'entry') {
  let value = 0;
  return () => `${prefix}-${++value}`;
}

test('a submission survives a reload and a repeated click is idempotent', async () => {
  const name = databaseName();
  const clock = clockAt();
  const first = await VerdictQueue.open({ name, now: clock.now, actor: 'actor-a', idFactory: counterIds() });
  const entry = await first.append('submission', { round: 1, argument: 'AI tutors close the rural gap.' });
  const repeated = await first.append('submission', { round: 1, argument: 'AI tutors close the rural gap.' });
  assert.equal(repeated.id, entry.id, 'the same payload reuses the live entry');
  assert.equal(repeated.idempotencyKey, entry.idempotencyKey);
  const before = await first.stats();
  assert.equal(before.pending, 1);
  assert.equal(before.actor, 'actor-a');
  assert.equal((await first.verify()).ok, true, 'the Merkle root matches the metadata');
  first.close();

  const second = await VerdictQueue.open({ name, now: clock.now, actor: 'actor-a' });
  const entries = await second.list();
  assert.equal(entries.length, 1);
  assert.equal((entries[0].payload as { argument: string }).argument, 'AI tutors close the rural gap.');
  assert.equal((await second.stats()).merkleRoot, before.merkleRoot, 'the pending set is provably unchanged');
  second.close();
});

test('failed writes back off exponentially, stay bounded and dead-letter', async () => {
  const clock = clockAt();
  const queue = await VerdictQueue.open({
    name: databaseName(), now: clock.now, actor: 'actor-a', maxAttempts: 5,
    baseBackoffMs: 100, maxBackoffMs: 2000, random: () => 0.5, idFactory: () => 'entry-1',
  });
  const entry = await queue.append('grade', { room: 7 });
  await queue.markInflight(entry.id);
  const delays: number[] = [];
  for (let attempt = 1; attempt < 5; attempt += 1) {
    const failed = await queue.fail(entry.id, new Error(`attempt ${attempt} failed`));
    assert.equal(failed?.status, 'pending');
    delays.push((failed?.nextAttemptAt ?? 0) - clock.now());
  }
  const dead = await queue.fail(entry.id, new Error('attempt 5 failed'));
  assert.equal(dead?.status, 'dead');
  assert.equal(dead?.attempts, 5);
  assert.match(dead?.lastError ?? '', /attempt 5 failed/);
  assert.ok(delays.every(delay => delay > 0 && delay <= 2000), `bounded delays: ${delays.join(',')}`);
  assert.ok(delays[1] > delays[0] && delays[2] > delays[1], 'the delay grows before the cap');
  assert.equal((await queue.due()).length, 0, 'a dead entry is never retried');
  assert.equal((await queue.stats()).dead, 1);
  queue.close();
});

test('a failed write becomes due again only after its backoff window', async () => {
  const clock = clockAt();
  const queue = await VerdictQueue.open({ name: databaseName(), now: clock.now, actor: 'a', baseBackoffMs: 500, random: () => 0.5, idFactory: () => 'entry-1' });
  const entry = await queue.append('submission', { round: 1 });
  assert.equal((await queue.due()).length, 1);
  await queue.fail(entry.id, new Error('offline'));
  assert.equal((await queue.due()).length, 0, 'not due inside the backoff window');
  clock.advance(60_000);
  assert.equal((await queue.due()).length, 1);
  queue.close();
});

test('out-of-order and duplicate deltas converge to the same state', async () => {
  const clock = clockAt();
  const source = await VerdictQueue.open({ name: databaseName(), now: clock.now, actor: 'actor-a', idFactory: () => 'entry-shared' });
  await source.append('submission', { round: 3 });
  const pending = await source.exportDelta('entry-shared');
  await source.acknowledge('entry-shared');
  const done = await source.exportDelta('entry-shared');
  assert.ok(pending && done);
  assert.equal(done.lamport, pending.lamport + 1);
  assert.ok(verifyDelta(pending) && verifyDelta(done));

  const replica = await VerdictQueue.open({ name: databaseName(), now: clock.now, actor: 'actor-b' });
  assert.equal(await replica.mergeDelta(done), 'applied');
  assert.equal(await replica.mergeDelta(pending), 'stale', 'an older register loses');
  assert.equal(await replica.mergeDelta(done), 'duplicate', 'the op id makes replay idempotent');
  assert.equal((await replica.list())[0].status, 'done');
  assert.equal((await replica.verify()).ok, true);
  replica.close();
  source.close();
});

test('concurrent deltas at the same Lamport clock resolve by actor, in any order', async () => {
  const base: VerdictEntry = {
    id: 'entry-tie', kind: 'grade', payload: { room: 9 }, idempotencyKey: 'idem-tie',
    status: 'pending', attempts: 0, nextAttemptAt: 1, createdAt: 1, updatedAt: 1, lamport: 1, actor: 'actor-a',
  };
  const done = sealDelta({ entryId: base.id, state: { ...base, status: 'done', lamport: 2, actor: 'actor-a' }, lamport: 2, actor: 'actor-a' });
  const inflight = sealDelta({ entryId: base.id, state: { ...base, status: 'inflight', lamport: 2, actor: 'actor-b' }, lamport: 2, actor: 'actor-b' });
  assert.ok(compareDeltas(inflight, done) > 0, 'actor-b wins the tie');
  assert.deepEqual(mergeEntries(done.state, inflight), inflight.state);
  assert.deepEqual(mergeEntries(inflight.state, done), inflight.state, 'merge is commutative');

  const left = await VerdictQueue.open({ name: databaseName(), actor: 'left' });
  const right = await VerdictQueue.open({ name: databaseName(), actor: 'right' });
  await left.mergeDelta(done);
  await left.mergeDelta(inflight);
  await right.mergeDelta(inflight);
  await right.mergeDelta(done);
  const leftState = (await left.list())[0];
  const rightState = (await right.list())[0];
  assert.equal(leftState.status, 'inflight');
  assert.deepEqual(leftState, rightState, 'both replicas converge');
  left.close();
  right.close();
});

test('checksum verification detects a corrupt WAL and rebuild heals the view', async () => {
  const name = databaseName();
  const clock = clockAt();
  const queue = await VerdictQueue.open({ name, now: clock.now, actor: 'actor-a', idFactory: counterIds() });
  const kept = await queue.append('grade', { room: 1 });
  await queue.append('grade', { room: 2 });
  assert.equal((await queue.verify()).ok, true);

  // Tamper outside the queue API: flip the view and inject a forged op.
  const raw = await openDB(name, 1);
  const entries = await raw.getAll('entries');
  await raw.put('entries', { ...entries[0], status: 'done' });
  await raw.put('wal_ops', { opId: 'forged', delta: { v: 1, entryId: 'x', state: entries[0], lamport: 99, actor: 'evil', checksum: 'forged' } });
  raw.close();

  const broken = await queue.verify();
  assert.equal(broken.ok, false);
  assert.ok(broken.corrupt.includes('forged'));
  assert.ok(broken.corrupt.some(id => id.startsWith('entry:')), 'a tampered view entry is named');

  const healed = await queue.rebuild();
  assert.equal(healed.skipped, 1);
  assert.equal(healed.entries, 2);
  const after = await queue.verify();
  assert.equal(after.ok, true);
  assert.equal((await queue.list()).find(entry => entry.id === kept.id)?.status, 'pending', 'the view was restored from the log');
  queue.close();
});

test('compaction keeps one delta per entry without changing state', async () => {
  const queue = await VerdictQueue.open({ name: databaseName(), actor: 'actor-a', idFactory: () => 'entry-1' });
  const entry = await queue.append('submission', { round: 1 });
  await queue.markInflight(entry.id);
  await queue.acknowledge(entry.id);
  const before = await queue.stats();
  const result = await queue.compact();
  assert.equal(result.removed, 2);
  assert.equal(result.kept, 1);
  const after = await queue.stats();
  assert.equal(after.merkleRoot, before.merkleRoot);
  assert.equal(after.done, 1);
  assert.equal((await queue.verify()).ok, true);
  assert.equal((await queue.list())[0].status, 'done');
  queue.close();
});

test('a corrupt delta is rejected before it touches the log', async () => {
  const queue = await VerdictQueue.open({ name: databaseName(), actor: 'actor-a' });
  const entry: VerdictEntry = {
    id: 'entry-x', kind: 'grade', payload: {}, idempotencyKey: 'idem-x',
    status: 'pending', attempts: 0, nextAttemptAt: 0, createdAt: 0, updatedAt: 0, lamport: 1, actor: 'actor-a',
  };
  const delta = sealDelta({ entryId: entry.id, state: entry, lamport: 1, actor: 'actor-a' });
  assert.equal(await queue.mergeDelta({ ...delta, state: { ...entry, status: 'done' } }), 'corrupt');
  assert.equal(await queue.mergeDelta(delta), 'applied');
  assert.equal((await queue.stats()).pending, 1);
  queue.close();
});
