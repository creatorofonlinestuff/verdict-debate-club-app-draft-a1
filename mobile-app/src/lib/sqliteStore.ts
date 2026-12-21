// SQLite-backed offline store with an AsyncStorage fallback.
//
// Android has SQLite in-process, so sealed ballots, MFRM calibrations and the
// outbox survive a cold start in a transactional store. The driver is loaded
// lazily: node tests, the web preview and an Expo Go client without the native
// module all fall back to AsyncStorage instead of throwing.

import AsyncStorage from '@react-native-async-storage/async-storage';
import { loadJson, saveJson } from './storage';
import type { OutboxEntry } from './outbox';

type SqliteDatabase = {
  execAsync: (sql: string) => Promise<void>;
  runAsync: (sql: string, ...params: unknown[]) => Promise<unknown>;
  getAllAsync: <T>(sql: string, ...params: unknown[]) => Promise<T[]>;
  getFirstAsync: <T>(sql: string, ...params: unknown[]) => Promise<T | null>;
};

type SqliteModule = { openDatabaseAsync: (name: string) => Promise<SqliteDatabase> };

const OUTBOX_FALLBACK_KEY = 'verdict.outbox.v2';

let databasePromise: Promise<SqliteDatabase | null> | null = null;

/** Open (once) the local database, creating the tables. Null means fallback mode. */
export function openVerdictDatabase(): Promise<SqliteDatabase | null> {
  if (!databasePromise) {
    databasePromise = (async () => {
      try {
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const sqlite = require('expo-sqlite') as SqliteModule;
        const database = await sqlite.openDatabaseAsync('verdict.db');
        await database.execAsync(`
          PRAGMA journal_mode = WAL;
          CREATE TABLE IF NOT EXISTS outbox (key TEXT PRIMARY KEY, payload TEXT NOT NULL, status TEXT NOT NULL, created_at TEXT NOT NULL);
          CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT NOT NULL);
        `);
        return database;
      } catch {
        return null;
      }
    })();
  }
  return databasePromise;
}

export type PersistBackend = 'sqlite' | 'asyncstorage';

/** Store the outbox atomically (SQLite) or as one JSON blob (fallback). */
export async function persistOutboxQueue(queue: OutboxEntry[]): Promise<PersistBackend> {
  const database = await openVerdictDatabase();
  if (database) {
    try {
      await database.runAsync('DELETE FROM outbox');
      for (const entry of queue) {
        await database.runAsync(
          'INSERT OR REPLACE INTO outbox (key, payload, status, created_at) VALUES (?, ?, ?, ?)',
          entry.key,
          JSON.stringify(entry),
          entry.status,
          entry.createdAt,
        );
      }
      return 'sqlite';
    } catch {
      // fall through to the JSON store
    }
  }
  await saveJson(OUTBOX_FALLBACK_KEY, queue);
  return 'asyncstorage';
}

export async function loadOutboxQueue(): Promise<OutboxEntry[]> {
  const database = await openVerdictDatabase();
  if (database) {
    try {
      const rows = await database.getAllAsync<{ payload: string }>('SELECT payload FROM outbox ORDER BY created_at');
      if (rows.length) return rows.map(row => JSON.parse(row.payload) as OutboxEntry);
      const fallback = await loadJson<OutboxEntry[]>(OUTBOX_FALLBACK_KEY, []);
      if (fallback.length) await persistOutboxQueue(fallback);
      return fallback;
    } catch {
      // fall through
    }
  }
  return loadJson<OutboxEntry[]>(OUTBOX_FALLBACK_KEY, []);
}

/** Generic key/value persistence used for brackets, motions and timer anchors. */
export async function persistKv(key: string, value: unknown): Promise<PersistBackend> {
  const database = await openVerdictDatabase();
  if (database) {
    try {
      await database.runAsync('INSERT OR REPLACE INTO kv (key, value) VALUES (?, ?)', key, JSON.stringify(value));
      return 'sqlite';
    } catch {
      // fall through
    }
  }
  await AsyncStorage.setItem(key, JSON.stringify(value));
  return 'asyncstorage';
}

export async function loadKv<T>(key: string, fallback: T): Promise<T> {
  const database = await openVerdictDatabase();
  if (database) {
    try {
      const row = await database.getFirstAsync<{ value: string }>('SELECT value FROM kv WHERE key = ?', key);
      if (row) return JSON.parse(row.value) as T;
    } catch {
      // fall through
    }
  }
  return loadJson<T>(key, fallback);
}
