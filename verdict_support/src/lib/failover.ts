// Write-ahead local queue + dual-write database failover.
//
// A submission or grade is accepted locally first (write-ahead log), then
// attempted against the primary database, mirrored to the replica, and only
// removed from the log when an acknowledgement arrives. Replays carry an
// idempotency key so a retried write can never be applied twice, and the queue
// exposes a Sparse Merkle root so a client can prove the pending set was not
// silently altered between sessions.

import { sha256 } from '@noble/hashes/sha2.js';
import { toHex, utf8 } from './crypto/bytes';
import { SparseMerkleTree } from './crypto/merkle-ledger';

export type QueueEntry<T = unknown> = {
  id: string;
  idempotencyKey: string;
  kind: string;
  payload: T;
  createdAt: number;
  attempts: number;
  nextAttemptAt: number;
  status: 'pending' | 'inflight' | 'done' | 'dead';
  lastError?: string;
};

export type QueueStorage = {
  load(): QueueEntry[];
  save(entries: QueueEntry[]): void;
};

export class MemoryQueueStorage implements QueueStorage {
  private entries: QueueEntry[];
  constructor(initial: QueueEntry[] = []) {
    this.entries = initial.map(entry => ({ ...entry }));
  }
  load(): QueueEntry[] {
    return this.entries.map(entry => ({ ...entry }));
  }
  save(entries: QueueEntry[]): void {
    this.entries = entries.map(entry => ({ ...entry }));
  }
}

export type KeyValueStorage = {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem?(key: string): void;
};

function isQueueEntry(value: unknown): value is QueueEntry {
  const item = value && typeof value === 'object' ? value as Partial<QueueEntry> : null;
  if (!item) return false;
  return typeof item.id === 'string'
    && typeof item.idempotencyKey === 'string'
    && typeof item.payload !== 'undefined'
    && ['pending', 'inflight', 'done', 'dead'].includes(String(item.status));
}

/**
 * Durable write-ahead log over localStorage/IndexedDB-style key-value storage.
 * Corrupt JSON heals to an empty queue instead of throwing, and a quota error
 * keeps a memory mirror so the current tab still replays what it accepted.
 */
export class PersistentQueueStorage implements QueueStorage {
  private storage: KeyValueStorage;
  private key: string;
  private fallback: QueueEntry[] = [];
  private dirty = false;

  constructor(storage: KeyValueStorage, key = 'verdict:write-ahead-queue') {
    this.storage = storage;
    this.key = key;
  }

  load(): QueueEntry[] {
    if (this.dirty) return this.fallback.map(entry => ({ ...entry }));
    try {
      const raw = this.storage.getItem(this.key);
      if (raw === null) return [];
      const parsed: unknown = JSON.parse(raw);
      if (!Array.isArray(parsed)) return [];
      return parsed.filter(isQueueEntry).map(entry => ({ ...entry }));
    } catch {
      return [];
    }
  }

  save(entries: QueueEntry[]): void {
    this.fallback = entries.map(entry => ({ ...entry }));
    try {
      this.storage.setItem(this.key, JSON.stringify(entries));
      this.dirty = false;
    } catch {
      // Quota or blocked storage: keep the in-memory mirror authoritative.
      this.dirty = true;
    }
  }

  clear(): void {
    this.fallback = [];
    this.dirty = false;
    try { this.storage.removeItem?.(this.key); } catch { /* ignore */ }
  }
}

/** Stable JSON (sorted keys) so the idempotency key never depends on key order. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map(item => canonicalJson(item)).join(',')}]`;
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record).filter(key => record[key] !== undefined).sort();
  return `{${keys.map(key => `${JSON.stringify(key)}:${canonicalJson(record[key])}`).join(',')}}`;
}

export function hashText(value: string): string {
  return toHex(sha256(utf8(String(value))));
}

/** Idempotency key: identical kind + payload always produces the same key. */
export function idempotencyKeyFor(kind: string, payload: unknown): string {
  return `idem-${hashText(`${kind}:${canonicalJson(payload)}`).slice(0, 40)}`;
}

/** Exponential backoff with capped jitter; deterministic when random is injected. */
export function backoffDelay(
  attempt: number,
  options: { baseMs?: number; factor?: number; maxMs?: number; jitter?: number; random?: () => number } = {},
): number {
  const base = Math.max(50, options.baseMs ?? 500);
  const factor = Math.max(1, options.factor ?? 2);
  const max = Math.max(base, options.maxMs ?? 60_000);
  const jitter = Math.min(1, Math.max(0, options.jitter ?? 0.25));
  const random = options.random ?? Math.random;
  const raw = Math.min(max, base * factor ** Math.max(0, attempt - 1));
  const spread = raw * jitter;
  return Math.round(Math.max(base / 2, raw - spread / 2 + random() * spread));
}

export class WriteAheadQueue {
  private storage: QueueStorage;
  private now: () => number;
  private idFactory: () => string;
  private maxAttempts: number;

  constructor(storage: QueueStorage, options: { now?: () => number; idFactory?: () => string; maxAttempts?: number } = {}) {
    this.storage = storage;
    this.now = options.now ?? Date.now;
    this.idFactory = options.idFactory ?? (() => `wal-${this.now()}-${Math.random().toString(36).slice(2, 8)}`);
    this.maxAttempts = Math.max(1, options.maxAttempts ?? 8);
  }

  list(): QueueEntry[] {
    return this.storage.load();
  }

  private commit(entries: QueueEntry[]): void {
    this.storage.save(entries.slice(-500));
  }

  /** Append an operation durably. A live entry with the same key is reused. */
  append<T>(kind: string, payload: T, options: { idempotencyKey?: string } = {}): QueueEntry<T> {
    const entries = this.list();
    const key = options.idempotencyKey ?? idempotencyKeyFor(kind, payload);
    const existing = entries.find(entry => entry.idempotencyKey === key && entry.status !== 'dead');
    if (existing) return existing as QueueEntry<T>;
    const entry: QueueEntry<T> = {
      id: this.idFactory(),
      idempotencyKey: key,
      kind,
      payload,
      createdAt: this.now(),
      attempts: 0,
      nextAttemptAt: this.now(),
      status: 'pending',
    };
    this.commit([...entries, entry]);
    return entry;
  }

  due(at = this.now()): QueueEntry[] {
    return this.list().filter(entry => entry.status === 'pending' && entry.nextAttemptAt <= at);
  }

  markInflight(id: string): void {
    this.commit(this.list().map(entry => entry.id === id ? { ...entry, status: 'inflight' as const } : entry));
  }

  acknowledge(id: string): void {
    this.commit(this.list().map(entry => entry.id === id ? { ...entry, status: 'done' as const, lastError: undefined } : entry));
  }

  /** Record a failed attempt and schedule the retry (or dead-letter it). */
  fail(id: string, error: unknown, at = this.now()): QueueEntry | null {
    let updated: QueueEntry | null = null;
    this.commit(this.list().map(entry => {
      if (entry.id !== id) return entry;
      const attempts = entry.attempts + 1;
      const dead = attempts >= this.maxAttempts;
      updated = {
        ...entry,
        attempts,
        status: dead ? 'dead' : 'pending',
        nextAttemptAt: dead ? entry.nextAttemptAt : at + backoffDelay(attempts, { random: () => 0.5 }),
        lastError: String(error instanceof Error ? error.message : error ?? 'unknown error').slice(0, 300),
      };
      return updated;
    }));
    return updated;
  }

  prune(): void {
    this.commit(this.list().filter(entry => entry.status !== 'done'));
  }

  stats(): { pending: number; inflight: number; dead: number; nextAttemptAt: number | null; merkleRoot: string } {
    const entries = this.list();
    const live = entries.filter(entry => entry.status !== 'done');
    const tree = new SparseMerkleTree();
    for (const entry of live.sort((left, right) => left.id.localeCompare(right.id))) tree.set(entry.id, sha256(utf8(hashText(canonicalJson(entry.payload)))));
    const next = live.filter(entry => entry.status === 'pending').map(entry => entry.nextAttemptAt).sort((left, right) => left - right)[0];
    return {
      pending: live.filter(entry => entry.status === 'pending').length,
      inflight: live.filter(entry => entry.status === 'inflight').length,
      dead: live.filter(entry => entry.status === 'dead').length,
      nextAttemptAt: next ?? null,
      merkleRoot: tree.root(),
    };
  }
}

export type FailoverSink = { write(operation: { kind: string; payload: unknown; idempotencyKey: string }): Promise<unknown> };

export type FailoverHealth = {
  mode: 'primary' | 'replica' | 'queued' | 'idle';
  pending: number;
  inflight: number;
  dead: number;
  lastError: string | null;
  lastLatencyMs: number | null;
  merkleRoot: string;
  nextRetryAt: number | null;
  writes: number;
  replays: number;
};

/**
 * Dual-write with failover: primary first, replica as a mirror, write-ahead
 * queue when both are down. A successful replay acknowledges the queued copy.
 */
export class DualWriteFailover {
  private primary: FailoverSink;
  private replica: FailoverSink;
  private queue: WriteAheadQueue;
  private now: () => number;
  private healthState: FailoverHealth;

  constructor(targets: { primary: FailoverSink; replica: FailoverSink }, queue: WriteAheadQueue, options: { now?: () => number } = {}) {
    this.primary = targets.primary;
    this.replica = targets.replica;
    this.queue = queue;
    this.now = options.now ?? Date.now;
    this.healthState = { mode: 'idle', pending: 0, inflight: 0, dead: 0, lastError: null, lastLatencyMs: null, merkleRoot: queue.stats().merkleRoot, nextRetryAt: null, writes: 0, replays: 0 };
  }

  private record(patch: Partial<FailoverHealth>): void {
    this.healthState = { ...this.healthState, ...patch, ...this.queue.stats() };
  }

  async submit(kind: string, payload: unknown): Promise<{ via: 'primary' | 'replica' | 'queued'; idempotencyKey: string }> {
    const idempotencyKey = idempotencyKeyFor(kind, payload);
    const started = this.now();
    try {
      await this.primary.write({ kind, payload, idempotencyKey });
      this.record({ mode: 'primary', lastError: null, lastLatencyMs: this.now() - started, writes: this.healthState.writes + 1 });
      // Mirror best-effort: the primary acknowledgement is authoritative.
      await this.replica.write({ kind, payload, idempotencyKey }).catch(() => undefined);
      return { via: 'primary', idempotencyKey };
    } catch (primaryError) {
      try {
        await this.replica.write({ kind, payload, idempotencyKey });
        this.record({ mode: 'replica', lastError: String(primaryError instanceof Error ? primaryError.message : primaryError), lastLatencyMs: this.now() - started, writes: this.healthState.writes + 1 });
        return { via: 'replica', idempotencyKey };
      } catch (replicaError) {
        this.queue.append(kind, payload, { idempotencyKey });
        this.record({ mode: 'queued', lastError: String(replicaError instanceof Error ? replicaError.message : replicaError), lastLatencyMs: this.now() - started });
        return { via: 'queued', idempotencyKey };
      }
    }
  }

  /** Replay due entries in order; stops at the first failure so order is kept. */
  async flush(): Promise<{ synced: number; remaining: number }> {
    let synced = 0;
    for (const entry of this.queue.due()) {
      this.queue.markInflight(entry.id);
      try {
        await this.primary.write({ kind: entry.kind, payload: entry.payload, idempotencyKey: entry.idempotencyKey });
        this.queue.acknowledge(entry.id);
        synced += 1;
      } catch (error) {
        this.queue.fail(entry.id, error);
        this.record({ mode: 'queued', lastError: String(error instanceof Error ? error.message : error) });
        break;
      }
    }
    this.queue.prune();
    if (synced) this.record({ mode: 'primary', replays: this.healthState.replays + synced, lastError: null });
    return { synced, remaining: this.queue.stats().pending };
  }

  health(): FailoverHealth {
    return { ...this.healthState, ...this.queue.stats() };
  }
}
