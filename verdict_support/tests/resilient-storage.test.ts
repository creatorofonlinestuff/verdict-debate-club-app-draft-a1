import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ResilientStorage, type StorageLike } from '../src/lib/resilientStorage.ts';

const memory = (): StorageLike & { map: Map<string, string> } => {
  const map = new Map<string, string>();
  return {
    map,
    getItem: key => map.get(key) ?? null,
    setItem: (key, value) => { map.set(key, String(value)); },
    removeItem: key => { map.delete(key); },
    key: index => [...map.keys()][index] ?? null,
    get length() { return map.size; },
  };
};

test('values round-trip inside a versioned envelope', () => {
  const storage = new ResilientStorage({ namespace: 'test', storage: memory() });
  assert.deepEqual(storage.write('flow', { cards: [1, 2] }), { ok: true });
  const read = storage.read('flow', { cards: [] as number[] });
  assert.deepEqual(read.data, { cards: [1, 2] });
  assert.equal(read.healed, false);
});

test('corrupted JSON is quarantined and the backup is restored', () => {
  const backing = memory();
  const storage = new ResilientStorage({ namespace: 'test', storage: backing });
  storage.write('prefs', { theme: 'parchment' });
  storage.write('prefs', { theme: 'velvet' });
  backing.setItem('test:prefs', '{"schemaVersion":1,"data":'); // corrupt main value
  const read = storage.read('prefs', { theme: 'garden' });
  assert.deepEqual(read.data, { theme: 'parchment' }, 'the previous good value is restored');
  assert.equal(read.healed, true);
  assert.equal(read.error, 'restored-from-backup');
  assert.ok(backing.getItem('test:prefs.corrupt'), 'the corrupt value is kept aside');
  // A second read is clean again.
  assert.equal(storage.read('prefs', { theme: 'garden' }).healed, false);
});

test('corruption without a backup resets to the fallback instead of crashing', () => {
  const backing = memory();
  backing.setItem('test:draft', 'not json at all');
  const storage = new ResilientStorage({ namespace: 'test', storage: backing });
  const read = storage.read('draft', { answers: {} });
  assert.deepEqual(read.data, { answers: {} });
  assert.equal(read.error, 'reset-corrupt-value');
  assert.deepEqual(storage.read('draft', { answers: {} }).data, { answers: {} });
});

test('an older schema is migrated and persisted', () => {
  const backing = memory();
  backing.setItem('test:profile', JSON.stringify({ schemaVersion: 1, savedAt: '', data: { name: 'Riley' } }));
  const storage = new ResilientStorage({
    namespace: 'test', storage: backing, schemaVersion: 2,
    migrate: (data, fromVersion) => fromVersion === 1 ? { ...(data as object), email: '' } : data,
  });
  const read = storage.read('profile', { name: '', email: '' });
  assert.deepEqual(read.data, { name: 'Riley', email: '' });
  assert.equal(read.healed, true);
  const persisted = JSON.parse(backing.getItem('test:profile')!);
  assert.equal(persisted.schemaVersion, 2);
});

test('data from a newer schema is never overwritten', () => {
  const backing = memory();
  const newer = JSON.stringify({ schemaVersion: 9, savedAt: '', data: { from: 'future' } });
  backing.setItem('test:profile', newer);
  const storage = new ResilientStorage({ namespace: 'test', storage: backing, schemaVersion: 2 });
  const read = storage.read('profile', { from: 'fallback' });
  assert.deepEqual(read.data, { from: 'fallback' });
  assert.equal(read.error, 'newer-schema');
  assert.equal(backing.getItem('test:profile'), newer);
});

test('blocked or full storage returns a failure instead of throwing', () => {
  const backing = memory();
  backing.setItem = () => { throw new Error('QuotaExceededError'); };
  const storage = new ResilientStorage({ namespace: 'test', storage: backing });
  assert.equal(storage.write('anything', { a: 1 }).ok, false);
  assert.match(storage.write('anything', { a: 1 }).error ?? '', /Quota/);
  assert.deepEqual(storage.read('anything', { a: 0 }).data, { a: 0 });
});

test('the sync outbox queues, deduplicates, retries and drains', async () => {
  const storage = new ResilientStorage({ namespace: 'test', storage: memory(), maxOutbox: 3 });
  storage.queueOutbox('debate', { motion: 'A' }, 'task-1');
  storage.queueOutbox('debate', { motion: 'B' }, 'task-1');
  storage.queueOutbox('debate', { motion: 'C' }, 'task-2');
  assert.deepEqual(storage.outbox().map(task => task.id), ['task-1', 'task-2']);
  assert.equal(storage.outbox()[0].payload.motion, 'B', 'same id is replaced, not duplicated');
  const first = await storage.drainOutbox(async task => task.id === 'task-2');
  assert.deepEqual(first, { sent: 1, remaining: 1, failed: 1 });
  assert.equal(storage.outbox()[0].attempts, 1);
  const second = await storage.drainOutbox(async () => true);
  assert.deepEqual(second, { sent: 1, remaining: 0, failed: 0 });
  for (let index = 0; index < 5; index += 1) storage.queueOutbox('event', index, `event-${index}`);
  assert.equal(storage.outbox().length, 3, 'the outbox is capped');
});
