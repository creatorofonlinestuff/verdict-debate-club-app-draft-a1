// Versioned, self-healing local storage with a sync outbox.
// Every value is wrapped in an envelope ({ schemaVersion, savedAt, data }) and
// mirrored to a backup key, so corrupted JSON, a schema change or a quota error
// can never crash a load: the layer recovers from the backup, migrates old
// versions, or returns the caller's fallback. Remote writes are queued in an
// outbox that can be drained whenever Supabase is reachable again.

export type StorageEnvelope<T> = { schemaVersion: number; savedAt: string; data: T };

export type StorageLike = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> & { key?: (index: number) => string | null; length?: number };

export type ResilientStorageOptions = {
  namespace?: string;
  schemaVersion?: number;
  storage?: StorageLike | null;
  migrate?: (data: unknown, fromVersion: number) => unknown;
  maxOutbox?: number;
};

export type ReadResult<T> = { data: T; healed: boolean; error?: string };
export type WriteResult = { ok: boolean; error?: string };

export type OutboxTask<T = unknown> = { id: string; kind: string; payload: T; createdAt: string; attempts: number };

const memoryStorage = (): StorageLike => {
  const map = new Map<string, string>();
  return {
    getItem: key => map.get(key) ?? null,
    setItem: (key, value) => { map.set(key, String(value)); },
    removeItem: key => { map.delete(key); },
    key: index => [...map.keys()][index] ?? null,
    get length() { return map.size; },
  };
};

const defaultStorage = (): StorageLike => {
  try {
    if (typeof localStorage !== 'undefined') {
      const probe = 'verdict-storage-probe';
      localStorage.setItem(probe, '1');
      localStorage.removeItem(probe);
      return localStorage;
    }
  } catch { /* private mode or blocked */ }
  return memoryStorage();
};

export const OUTBOX_KEY = 'outbox';

export class ResilientStorage {
  readonly namespace: string;
  readonly schemaVersion: number;
  private readonly storage: StorageLike;
  private readonly migrate?: (data: unknown, fromVersion: number) => unknown;
  private readonly maxOutbox: number;

  constructor(options: ResilientStorageOptions = {}) {
    this.namespace = options.namespace ?? 'verdict';
    this.schemaVersion = Math.max(1, Math.round(options.schemaVersion ?? 1));
    this.storage = options.storage ?? defaultStorage();
    this.migrate = options.migrate;
    this.maxOutbox = Math.max(1, Math.round(options.maxOutbox ?? 200));
  }

  private fullKey(key: string): string { return `${this.namespace}:${key}`; }
  private backupKey(key: string): string { return `${this.namespace}:${key}.bak`; }
  private corruptKey(key: string): string { return `${this.namespace}:${key}.corrupt`; }

  private parse(raw: string | null): StorageEnvelope<unknown> | null {
    if (!raw) return null;
    try {
      const parsed = JSON.parse(raw) as Partial<StorageEnvelope<unknown>>;
      if (!parsed || typeof parsed !== 'object' || typeof parsed.schemaVersion !== 'number' || !('data' in parsed)) return null;
      return { schemaVersion: parsed.schemaVersion, savedAt: String(parsed.savedAt ?? ''), data: parsed.data };
    } catch {
      return null;
    }
  }

  /** Read with recovery: backup restore, schema migration, or a fallback. */
  read<T>(key: string, fallback: T): ReadResult<T> {
    const full = this.fullKey(key);
    try {
      const envelope = this.parse(this.storage.getItem(full));
      if (envelope) {
        if (envelope.schemaVersion > this.schemaVersion) {
          // Data from a newer build: never overwrite or reinterpret it.
          return { data: fallback, healed: false, error: 'newer-schema' };
        }
        if (envelope.schemaVersion < this.schemaVersion) {
          const migrated = this.migrate ? this.migrate(envelope.data, envelope.schemaVersion) : envelope.data;
          this.write(key, migrated);
          return { data: migrated as T, healed: true };
        }
        return { data: envelope.data as T, healed: false };
      }
      const raw = this.storage.getItem(full);
      if (raw !== null) {
        // Corrupt main value: quarantine it once, then try the backup.
        try { this.storage.setItem(this.corruptKey(key), raw.slice(0, 10_000)); } catch { /* ignore */ }
        const backup = this.parse(this.storage.getItem(this.backupKey(key)));
        if (backup) {
          this.write(key, backup.data);
          return { data: backup.data as T, healed: true, error: 'restored-from-backup' };
        }
        this.write(key, fallback);
        return { data: fallback, healed: true, error: 'reset-corrupt-value' };
      }
      return { data: fallback, healed: false };
    } catch (error) {
      return { data: fallback, healed: false, error: error instanceof Error ? error.message : 'storage-error' };
    }
  }

  /** Write with a backup mirror; never throws (quota or blocked storage). */
  write<T>(key: string, data: T): WriteResult {
    const envelope: StorageEnvelope<T> = { schemaVersion: this.schemaVersion, savedAt: new Date().toISOString(), data };
    const serialized = (() => { try { return JSON.stringify(envelope); } catch { return null; } })();
    if (serialized === null) return { ok: false, error: 'not-serialisable' };
    try {
      const previous = this.storage.getItem(this.fullKey(key));
      if (previous) {
        const previousEnvelope = this.parse(previous);
        if (previousEnvelope && previousEnvelope.schemaVersion <= this.schemaVersion) {
          try { this.storage.setItem(this.backupKey(key), previous); } catch { /* backup is best effort */ }
        }
      }
      this.storage.setItem(this.fullKey(key), serialized);
      return { ok: true };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : 'storage-error' };
    }
  }

  remove(key: string): void {
    try {
      this.storage.removeItem(this.fullKey(key));
      this.storage.removeItem(this.backupKey(key));
    } catch { /* ignore */ }
  }

  keys(): string[] {
    const prefix = `${this.namespace}:`;
    const result: string[] = [];
    try {
      const length = this.storage.length ?? 0;
      for (let index = 0; index < length; index += 1) {
        const key = this.storage.key?.(index) ?? null;
        if (key && key.startsWith(prefix) && !key.endsWith('.bak') && !key.endsWith('.corrupt')) result.push(key.slice(prefix.length));
      }
    } catch { /* ignore */ }
    return result;
  }

  // ---- Sync outbox ----------------------------------------------------------
  outbox(): OutboxTask[] {
    return this.read<OutboxTask[]>(OUTBOX_KEY, []).data.filter(task => task && typeof task.id === 'string');
  }

  /** Queue a remote write (deduplicated by id). Returns the stored task. */
  queueOutbox<T>(kind: string, payload: T, id = `${kind}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`): OutboxTask<T> {
    const task: OutboxTask<T> = { id, kind, payload, createdAt: new Date().toISOString(), attempts: 0 };
    const tasks = this.outbox().filter(entry => entry.id !== id);
    tasks.push(task as OutboxTask);
    this.write(OUTBOX_KEY, tasks.slice(-this.maxOutbox));
    return task;
  }

  removeOutbox(id: string): void {
    this.write(OUTBOX_KEY, this.outbox().filter(task => task.id !== id));
  }

  markOutboxAttempt(id: string): void {
    this.write(OUTBOX_KEY, this.outbox().map(task => task.id === id ? { ...task, attempts: task.attempts + 1 } : task));
  }

  /**
   * Drain queued tasks once a remote is reachable. A failing task stays queued
   * (with an incremented attempt count) so nothing is lost.
   */
  async drainOutbox(send: (task: OutboxTask) => Promise<boolean>): Promise<{ sent: number; remaining: number; failed: number }> {
    let sent = 0;
    let failed = 0;
    for (const task of this.outbox()) {
      let ok = false;
      try { ok = await send(task); } catch { ok = false; }
      if (ok) { this.removeOutbox(task.id); sent += 1; } else { this.markOutboxAttempt(task.id); failed += 1; }
    }
    return { sent, remaining: this.outbox().length, failed };
  }
}
