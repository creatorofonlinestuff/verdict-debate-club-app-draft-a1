// IndexedDB mirror for club rooms and their pending operations.
//
// localStorage is capped at a few megabytes and can be evicted under quota
// pressure; a multi-round flow sheet plus its ballot drafts outgrows it. The
// mirror is best-effort by design: every entry point returns a fallback
// (null/false) in restricted contexts instead of throwing, so the room keeps
// working on the existing storage when IndexedDB is unavailable.

import { openDB, type IDBPDatabase } from 'idb';
import { sanitizeClubState, type ClubOperation, type ClubRoundState } from '../liveClub';

const DB_NAME = 'verdict-club-offline';
const DB_VERSION = 1;
const ROOMS = 'rooms';
const OPERATIONS = 'operations';

type RoomRecord = { roomCode: string; state: ClubRoundState; savedAtMs: number };
type OperationRecord = { key: string; roomCode: string; opId: string; operation: ClubOperation; queuedAtMs: number };

let cached: IDBPDatabase | null = null;

export function offlineStoreAvailable(): boolean {
  return typeof indexedDB !== 'undefined';
}

async function database(): Promise<IDBPDatabase | null> {
  if (!offlineStoreAvailable()) return null;
  if (cached) return cached;
  try {
    cached = await openDB(DB_NAME, DB_VERSION, {
      upgrade(db) {
        if (!db.objectStoreNames.contains(ROOMS)) db.createObjectStore(ROOMS, { keyPath: 'roomCode' });
        if (!db.objectStoreNames.contains(OPERATIONS)) {
          const store = db.createObjectStore(OPERATIONS, { keyPath: 'key' });
          store.createIndex('byRoom', 'roomCode');
        }
      },
    });
    return cached;
  } catch {
    return null;
  }
}

/** Persist the latest materialised room. */
export async function saveOfflineRoom(state: ClubRoundState, nowMs = Date.now()): Promise<boolean> {
  if (!state?.roomCode) return false;
  const db = await database();
  if (!db) return false;
  try {
    await db.put(ROOMS, { roomCode: state.roomCode, state, savedAtMs: nowMs } satisfies RoomRecord);
    return true;
  } catch {
    return false;
  }
}

/** Hydrate a room after a cold reload; corrupted records are rejected, not trusted. */
export async function loadOfflineRoom(roomCode: string): Promise<ClubRoundState | null> {
  const db = await database();
  if (!db) return null;
  try {
    const record = await db.get(ROOMS, String(roomCode ?? '')) as RoomRecord | undefined;
    const state = sanitizeClubState(record?.state);
    return state && state.roomCode === roomCode ? state : null;
  } catch {
    return null;
  }
}

/** Mirror one unsent operation, keyed by room + opId so retries collapse. */
export async function saveOfflineOperation(roomCode: string, operation: ClubOperation, nowMs = Date.now()): Promise<boolean> {
  if (!roomCode || !operation?.opId) return false;
  const db = await database();
  if (!db) return false;
  try {
    await db.put(OPERATIONS, { key: `${roomCode}:${operation.opId}`, roomCode, opId: operation.opId, operation, queuedAtMs: nowMs } satisfies OperationRecord);
    return true;
  } catch {
    return false;
  }
}

/** Every operation still pending for a room, oldest first. */
export async function loadOfflineOperations(roomCode: string): Promise<ClubOperation[]> {
  const db = await database();
  if (!db) return [];
  try {
    const records = await db.getAllFromIndex(OPERATIONS, 'byRoom', String(roomCode ?? '')) as OperationRecord[];
    return records
      .filter(record => record?.operation && typeof record.operation.opId === 'string')
      .sort((left, right) => left.queuedAtMs - right.queuedAtMs || left.opId.localeCompare(right.opId))
      .map(record => record.operation);
  } catch {
    return [];
  }
}

export async function clearOfflineOperation(roomCode: string, opId: string): Promise<boolean> {
  const db = await database();
  if (!db) return false;
  try {
    await db.delete(OPERATIONS, `${roomCode}:${opId}`);
    return true;
  } catch {
    return false;
  }
}

/** Drop both the room and its operations (used when a room is left for good). */
export async function clearOfflineRoom(roomCode: string): Promise<boolean> {
  const db = await database();
  if (!db) return false;
  try {
    const tx = db.transaction([ROOMS, OPERATIONS], 'readwrite');
    await tx.objectStore(ROOMS).delete(roomCode);
    const index = tx.objectStore(OPERATIONS).index('byRoom');
    for (const key of await index.getAllKeys(roomCode)) await tx.objectStore(OPERATIONS).delete(key);
    await tx.done;
    return true;
  } catch {
    return false;
  }
}

/** Test seam: drop the cached connection so a fresh fake IndexedDB is used. */
export function resetOfflineStoreForTests(): void {
  cached = null;
}
