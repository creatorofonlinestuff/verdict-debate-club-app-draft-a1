import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
import {
  QueueIntegrityError,
  QueueKeyUnavailableError,
  decryptQueuePayload,
  encryptQueuePayload,
  isEncryptedQueueRecord,
  migrateLegacyQueueRows,
  offlineQueueKeyring,
  type EncryptedQueueRecord,
  type LegacyQueueRow,
  type QueueContext,
  type QueueKeyring,
} from './offline-queue-crypto';

export const SYNC_QUEUE_DB = 'papertrail_sync_db';
export const SYNC_QUEUE_STORE = 'sync_queue';
export const SYNC_QUEUE_QUARANTINE_STORE = 'sync_queue_quarantine';

export interface QuarantinedQueueRecord {
  task_id: string;
  reason: string;
  quarantined_at: string;
  record: Partial<EncryptedQueueRecord>;
}

interface SyncQueueDB extends DBSchema {
  sync_queue: {
    key: string;
    value: EncryptedQueueRecord;
    indexes: { 'by-created-at': string; 'by-idempotency-key': string };
  };
  sync_queue_quarantine: { key: string; value: QuarantinedQueueRecord };
}

export type SyncQueueDatabase = IDBPDatabase<SyncQueueDB>;

export async function openSyncQueue(databaseName = SYNC_QUEUE_DB, version = 1): Promise<SyncQueueDatabase> {
  return openDB<SyncQueueDB>(databaseName, version, {
    upgrade(db, _oldVersion, _newVersion, transaction) {
      const queue = db.objectStoreNames.contains(SYNC_QUEUE_STORE)
        ? transaction.objectStore(SYNC_QUEUE_STORE)
        : db.createObjectStore(SYNC_QUEUE_STORE, { keyPath: 'task_id' });
      if (!queue.indexNames.contains('by-created-at')) queue.createIndex('by-created-at', 'created_at');
      if (!queue.indexNames.contains('by-idempotency-key')) queue.createIndex('by-idempotency-key', 'idempotency_key');
      if (!db.objectStoreNames.contains(SYNC_QUEUE_QUARANTINE_STORE)) db.createObjectStore(SYNC_QUEUE_QUARANTINE_STORE, { keyPath: 'task_id' });
    },
  });
}

export async function findByIdempotencyKey(db: SyncQueueDatabase, idempotencyKey: string): Promise<EncryptedQueueRecord | undefined> {
  return db.transaction(SYNC_QUEUE_STORE).store.index('by-idempotency-key').get(idempotencyKey);
}

export async function enqueueTask(
  db: SyncQueueDatabase,
  payload: unknown,
  context: QueueContext,
  keyring: QueueKeyring = offlineQueueKeyring,
): Promise<EncryptedQueueRecord> {
  const existing = await findByIdempotencyKey(db, context.idempotencyKey);
  if (existing) return existing;
  const record = await encryptQueuePayload(payload, context, keyring);
  await db.put(SYNC_QUEUE_STORE, record);
  return record;
}

export async function getQueuedTask(db: SyncQueueDatabase, taskId: string): Promise<EncryptedQueueRecord | undefined> {
  return db.get(SYNC_QUEUE_STORE, taskId);
}

export async function listQueuedTasks(db: SyncQueueDatabase): Promise<EncryptedQueueRecord[]> {
  return db.getAll(SYNC_QUEUE_STORE);
}

export async function listQuarantinedTasks(db: SyncQueueDatabase): Promise<QuarantinedQueueRecord[]> {
  return db.getAll(SYNC_QUEUE_QUARANTINE_STORE);
}

export async function quarantineQueueRecord(db: SyncQueueDatabase, record: unknown, reason: string): Promise<void> {
  const item = record && typeof record === 'object' ? record as Partial<EncryptedQueueRecord> : {};
  const taskId = typeof item.task_id === 'string' && item.task_id ? item.task_id : `unknown-${crypto.randomUUID()}`;
  const tx = db.transaction([SYNC_QUEUE_STORE, SYNC_QUEUE_QUARANTINE_STORE], 'readwrite');
  await tx.objectStore(SYNC_QUEUE_QUARANTINE_STORE).put({ task_id: taskId, reason, quarantined_at: new Date().toISOString(), record: item });
  if (typeof item.task_id === 'string' && item.task_id) await tx.objectStore(SYNC_QUEUE_STORE).delete(item.task_id);
  await tx.done;
}

export async function drainQueue(
  db: SyncQueueDatabase,
  handler: (payload: unknown, record: EncryptedQueueRecord) => Promise<void>,
  keyring: QueueKeyring = offlineQueueKeyring,
): Promise<{ processed: number; quarantined: number }> {
  const rows = await listQueuedTasks(db);
  rows.sort((left, right) => String(left.created_at).localeCompare(String(right.created_at)));
  let processed = 0;
  let quarantined = 0;
  for (const record of rows) {
    let payload: unknown;
    try {
      payload = await decryptQueuePayload(record, keyring);
    } catch (error) {
      if (error instanceof QueueKeyUnavailableError) throw error;
      if (error instanceof QueueIntegrityError) {
        await quarantineQueueRecord(db, record, error.message);
        quarantined += 1;
        continue;
      }
      throw error;
    }
    await handler(payload, record);
    await db.delete(SYNC_QUEUE_STORE, record.task_id);
    processed += 1;
  }
  return { processed, quarantined };
}

export async function migrateLegacyQueueDatabase(db: SyncQueueDatabase, keyring: QueueKeyring = offlineQueueKeyring): Promise<{ migrated: number; skipped: number }> {
  const rows = await listQueuedTasks(db) as unknown as LegacyQueueRow[];
  const { migrated, skipped } = await migrateLegacyQueueRows(rows, keyring);
  const tx = db.transaction(SYNC_QUEUE_STORE, 'readwrite');
  for (const record of migrated) await tx.store.put(record);
  await tx.done;
  return { migrated: migrated.length, skipped };
}

export async function purgeLegacyQueueDatabase(db: SyncQueueDatabase): Promise<number> {
  const rows = await listQueuedTasks(db) as unknown[];
  const legacyKeys = rows
    .filter(row => !isEncryptedQueueRecord(row))
    .map(row => (row as LegacyQueueRow).task_id)
    .filter((key): key is string => typeof key === 'string');
  const tx = db.transaction(SYNC_QUEUE_STORE, 'readwrite');
  for (const key of legacyKeys) await tx.store.delete(key);
  await tx.done;
  return legacyKeys.length;
}
