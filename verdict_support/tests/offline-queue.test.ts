import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  QueueIntegrityError,
  QueueKeyUnavailableError,
  QueueKeyring,
  decryptQueuePayload,
  encryptQueuePayload,
  migrateLegacyQueueRows,
  purgeLegacyLocalStorage,
} from '../src/lib/offline-queue-crypto.ts';
import {
  SYNC_QUEUE_DB,
  SYNC_QUEUE_STORE,
  drainQueue,
  enqueueTask,
  listQuarantinedTasks,
  listQueuedTasks,
  migrateLegacyQueueDatabase,
  openSyncQueue,
  purgeLegacyQueueDatabase,
} from '../src/lib/offline-queue.ts';

const encoder = new TextEncoder();

async function unlockedKeyring(secret = 'session-secret-material-0123456789'): Promise<QueueKeyring> {
  const keyring = new QueueKeyring();
  await keyring.unlockFromSecret(encoder.encode(secret), encoder.encode('test-hkdf-salt-0123456789'));
  return keyring;
}

function flipFirstByte(base64: string): string {
  const bytes = Uint8Array.from(atob(base64), character => character.charCodeAt(0));
  bytes[0] ^= 0x01;
  return btoa(String.fromCharCode(...bytes));
}

function uniqueDatabaseName(): string {
  return `papertrail_sync_db_test_${crypto.randomUUID()}`;
}

test('the sync queue targets the requested IndexedDB database and store', () => {
  assert.equal(SYNC_QUEUE_DB, 'papertrail_sync_db');
  assert.equal(SYNC_QUEUE_STORE, 'sync_queue');
});

test('round-trips a queue payload through AES-256-GCM with a non-extractable key', async () => {
  const keyring = await unlockedKeyring();
  const payload = { model: 'gpt-4o-mini', prompt: 'grade this', answer: 'private student answer' };
  const record = await encryptQueuePayload(payload, { taskId: 'task-1', idempotencyKey: 'idem-1' }, keyring);
  assert.equal(record.task_id, 'task-1');
  assert.equal(record.idempotency_key, 'idem-1');
  assert.equal(record.crypto_meta.alg, 'AES-256-GCM');
  assert.equal(record.crypto_meta.v, 1);
  assert.equal(record.crypto_meta.aad_version, 1);
  assert.match(record.crypto_meta.iv_b64, /^[A-Za-z0-9+/]+={0,2}$/);
  assert.deepEqual(await decryptQueuePayload(record, keyring), payload);
  const key = keyring.requireKey();
  assert.equal(key.extractable, false);
  assert.equal((key.algorithm as AesKeyAlgorithm).length, 256);
  const otherSession = await unlockedKeyring('another-session-secret-987654321');
  await assert.rejects(() => decryptQueuePayload(record, otherSession), QueueIntegrityError);
});

test('mutating one byte of ciphertext, IV, task identity or AAD fails authentication', async () => {
  const keyring = await unlockedKeyring();
  const record = await encryptQueuePayload({ verdict: 'guilty' }, { taskId: 'task-9', idempotencyKey: 'idem-9' }, keyring);

  await assert.rejects(() => decryptQueuePayload({ ...record, ciphertext_b64: flipFirstByte(record.ciphertext_b64) }, keyring), QueueIntegrityError);
  await assert.rejects(() => decryptQueuePayload({ ...record, crypto_meta: { ...record.crypto_meta, iv_b64: flipFirstByte(record.crypto_meta.iv_b64) } }, keyring), QueueIntegrityError);
  await assert.rejects(() => decryptQueuePayload({ ...record, task_id: 'task-other' }, keyring), QueueIntegrityError);
  await assert.rejects(() => decryptQueuePayload({ ...record, idempotency_key: 'idem-other' }, keyring), QueueIntegrityError);
  await assert.rejects(() => decryptQueuePayload(record, keyring, 'other_queue'), QueueIntegrityError);
  await assert.rejects(() => decryptQueuePayload({ ...record, ciphertext_b64: record.ciphertext_b64.slice(0, -4) }, keyring), QueueIntegrityError);
  await assert.rejects(() => decryptQueuePayload({ ...record, crypto_meta: { ...record.crypto_meta, v: 2 as unknown as 1 } }, keyring), QueueIntegrityError);
  await assert.rejects(() => decryptQueuePayload({ ...record, crypto_meta: { ...record.crypto_meta, iv_b64: 'not base64!' } }, keyring), QueueIntegrityError);
});

test('IVs are unique across 1000 encrypted entries', async () => {
  const keyring = await unlockedKeyring();
  const records = await Promise.all(Array.from({ length: 1000 }, (_, index) => encryptQueuePayload({ index }, { taskId: `task-${index}`, idempotencyKey: `idem-${index}` }, keyring)));
  assert.equal(new Set(records.map(record => record.crypto_meta.iv_b64)).size, 1000);
  assert.equal(new Set(records.map(record => record.ciphertext_b64)).size, 1000);
});

test('IndexedDB sync_queue never stores plaintext model, prompt or answer fields', async () => {
  const db = await openSyncQueue(uniqueDatabaseName());
  const keyring = await unlockedKeyring();
  await enqueueTask(db, { model: 'gpt-4o-mini', prompt: 'hidden prompt text', answer: 'student private answer' }, { taskId: 't1', idempotencyKey: 'i1' }, keyring);
  await enqueueTask(db, { model: 'gemini-flash', prompt: 'second prompt', answer: 'second answer' }, { taskId: 't2', idempotencyKey: 'i2' }, keyring);
  const duplicate = await enqueueTask(db, { model: 'gpt-4o-mini', prompt: 'hidden prompt text', answer: 'student private answer' }, { taskId: 't1-retry', idempotencyKey: 'i1' }, keyring);
  assert.equal(duplicate.task_id, 't1');
  assert.equal((await listQueuedTasks(db)).length, 2);

  const rows = await listQueuedTasks(db);
  const serialized = JSON.stringify(rows);
  for (const secret of ['gpt-4o-mini', 'gemini-flash', 'hidden prompt text', 'second prompt', 'student private answer', 'second answer']) {
    assert.equal(serialized.includes(secret), false, `plaintext leaked: ${secret}`);
  }
  for (const field of ['"model":', '"prompt":', '"answer":']) {
    assert.equal(serialized.includes(field), false, `plaintext field leaked: ${field}`);
  }
  assert.deepEqual(await decryptQueuePayload(rows[0], keyring), { model: 'gpt-4o-mini', prompt: 'hidden prompt text', answer: 'student private answer' });
});

test('locking the keyring blocks encryption and decryption until the session unlocks it again', async () => {
  const keyring = await unlockedKeyring();
  const record = await encryptQueuePayload({ queued: true }, { taskId: 'lock-1', idempotencyKey: 'lock-1' }, keyring);
  keyring.lock();
  assert.equal(keyring.locked, true);
  await assert.rejects(() => decryptQueuePayload(record, keyring), QueueKeyUnavailableError);
  await assert.rejects(() => encryptQueuePayload({ queued: true }, { taskId: 'lock-2', idempotencyKey: 'lock-2' }, keyring), QueueKeyUnavailableError);
  await keyring.unlockFromSecret(encoder.encode('session-secret-material-0123456789'), encoder.encode('test-hkdf-salt-0123456789'));
  assert.deepEqual(await decryptQueuePayload(record, keyring), { queued: true });
  assert.throws(() => new QueueKeyring().requireKey(), QueueKeyUnavailableError);
});

test('legacy plaintext rows migrate once into encrypted envelopes', async () => {
  const keyring = await unlockedKeyring();
  const { migrated, skipped } = await migrateLegacyQueueRows([
    { task_id: 'legacy-1', idempotency_key: 'legacy-idem-1', created_at: '2026-01-01T00:00:00.000Z', payload: JSON.stringify({ model: 'legacy-model', answer: 'legacy answer' }) },
    { task_id: 'legacy-2', payload: JSON.stringify(JSON.stringify({ nested: 'double escaped' })) },
    { task_id: 'legacy-3' },
  ], keyring);
  assert.equal(migrated.length, 2);
  assert.equal(skipped, 1);
  assert.deepEqual(await decryptQueuePayload(migrated[0], keyring), { model: 'legacy-model', answer: 'legacy answer' });
  assert.deepEqual(await decryptQueuePayload(migrated[1], keyring), { nested: 'double escaped' });
  assert.equal(JSON.stringify(migrated).includes('legacy answer'), false);

  const db = await openSyncQueue(uniqueDatabaseName());
  await db.put(SYNC_QUEUE_STORE, { task_id: 'db-legacy', payload: JSON.stringify({ secret: 'old plaintext' }) } as never);
  const result = await migrateLegacyQueueDatabase(db, keyring);
  assert.equal(result.migrated, 1);
  const rows = await listQueuedTasks(db);
  assert.equal(JSON.stringify(rows).includes('old plaintext'), false);
  assert.deepEqual(await decryptQueuePayload(rows[0], keyring), { secret: 'old plaintext' });

  await db.put(SYNC_QUEUE_STORE, { task_id: 'purge-me', payload: '{"legacy":true}' } as never);
  assert.equal(await purgeLegacyQueueDatabase(db), 1);
  assert.equal((await listQueuedTasks(db)).some(row => row.task_id === 'purge-me'), false);
});

test('a tampered queued task is quarantined instead of executed', async () => {
  const db = await openSyncQueue(uniqueDatabaseName());
  const keyring = await unlockedKeyring();
  const record = await enqueueTask(db, { action: 'charge-card', amount: 10 }, { taskId: 'evil-1', idempotencyKey: 'evil-1' }, keyring);
  await db.put(SYNC_QUEUE_STORE, { ...record, ciphertext_b64: flipFirstByte(record.ciphertext_b64) });

  const executed: unknown[] = [];
  const result = await drainQueue(db, async payload => { executed.push(payload); }, keyring);
  assert.deepEqual(result, { processed: 0, quarantined: 1 });
  assert.equal(executed.length, 0);
  assert.equal((await listQueuedTasks(db)).length, 0);
  const quarantined = await listQuarantinedTasks(db);
  assert.equal(quarantined.length, 1);
  assert.equal(quarantined[0].task_id, 'evil-1');
  assert.match(quarantined[0].reason, /authentication/i);

  await enqueueTask(db, { action: 'send-email' }, { taskId: 'good-1', idempotencyKey: 'good-1' }, keyring);
  const good = await drainQueue(db, async payload => { executed.push(payload); }, keyring);
  assert.deepEqual(good, { processed: 1, quarantined: 0 });
  assert.deepEqual(executed, [{ action: 'send-email' }]);

  await enqueueTask(db, { action: 'locked-task' }, { taskId: 'locked-1', idempotencyKey: 'locked-1' }, keyring);
  keyring.lock();
  await assert.rejects(() => drainQueue(db, async () => {}, keyring), QueueKeyUnavailableError);
  assert.equal((await listQueuedTasks(db)).length, 1);
});

test('legacy localStorage keys can be purged so raw responses do not linger', () => {
  const map = new Map<string, string>([
    ['papertrail:mistake-bank:v1', '{"answer":"raw student response"}'],
    ['draft:essay', 'raw draft'],
    ['keep:theme', 'dark'],
  ]);
  const storage = { getItem: (key: string) => map.get(key) ?? null, removeItem: (key: string) => { map.delete(key); } };
  const removed = purgeLegacyLocalStorage(storage, ['papertrail:mistake-bank:v1', 'draft:essay', 'missing:key']);
  assert.deepEqual(removed, ['papertrail:mistake-bank:v1', 'draft:essay']);
  assert.equal(storage.getItem('papertrail:mistake-bank:v1'), null);
  assert.equal(storage.getItem('keep:theme'), 'dark');
});
