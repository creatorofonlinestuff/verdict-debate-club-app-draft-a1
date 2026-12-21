// Durable submission queue for debate rounds and grades.
//
// Two layers share one IndexedDB database:
//   * wal_ops  - an append-only log of sealed Delta-CRDT deltas. Each delta is
//     a Last-Writer-Wins register for one submission, ordered by a Lamport
//     clock and tie-broken by actor id. Merge is idempotent, commutative and
//     associative, so deltas can arrive twice or out of order after a network
//     drop and still converge to the same state.
//   * entries  - the materialised view, updated in the same transaction as the
//     delta that produced it. A crash either lands both or neither.
//
// Every delta carries SHA-256(canonical body) as its checksum and op id, and
// the queue exposes a Sparse Merkle root over the materialised entries. verify()
// re-hashes the log and the view, so silent IndexedDB corruption is detected
// instead of replayed; rebuild() heals the view from the valid log.

import { openDB, type DBSchema, type IDBPDatabase, type IDBPTransaction } from 'idb';
import { sha256 } from '@noble/hashes/sha2.js';
import { toHex, utf8 } from '../crypto/bytes';
import { SparseMerkleTree } from '../crypto/merkle-ledger';
import { backoffDelay, canonicalJson, idempotencyKeyFor } from '../failover';

export const WAL_DB_NAME = 'verdict_wal_db';
export const WAL_DB_VERSION = 1;
export const WAL_OPS_STORE = 'wal_ops';
export const WAL_ENTRIES_STORE = 'entries';
export const WAL_META_STORE = 'meta';

export type VerdictEntryStatus = 'pending' | 'inflight' | 'done' | 'dead';

/** One submission (or grade) as a CRDT register value. */
export type VerdictEntry = {
  id: string;
  kind: string;
  payload: unknown;
  idempotencyKey: string;
  status: VerdictEntryStatus;
  attempts: number;
  nextAttemptAt: number;
  createdAt: number;
  updatedAt: number;
  lastError?: string;
  /** Logical clock of the last write that produced this value. */
  lamport: number;
  /** Actor that produced it; the deterministic tie-breaker at equal clocks. */
  actor: string;
};

/** A sealed delta: one LWW-register assignment. */
export type VerdictDelta = {
  v: 1;
  entryId: string;
  state: VerdictEntry;
  lamport: number;
  actor: string;
  checksum: string;
};

export type WalRecord = { opId: string; delta: VerdictDelta };

export type WalMeta = { key: string; value: string | number };

interface VerdictWalDB extends DBSchema {
  wal_ops: {
    key: string;
    value: WalRecord;
    indexes: { 'by-entry': string; 'by-lamport': number };
  };
  entries: {
    key: string;
    value: VerdictEntry;
    indexes: { 'by-idem': string; 'by-status': string };
  };
  meta: { key: string; value: WalMeta };
}

type WalTransaction = IDBPTransaction<VerdictWalDB, Array<'wal_ops' | 'entries' | 'meta'>, 'readwrite'>;

export type MergeOutcome = 'applied' | 'duplicate' | 'stale' | 'corrupt';

export type VerdictQueueStats = {
  total: number;
  pending: number;
  inflight: number;
  done: number;
  dead: number;
  attempts: number;
  nextAttemptAt: number | null;
  merkleRoot: string;
  lamport: number;
  actor: string;
};

export type QueueVerifyResult = {
  ok: boolean;
  checked: number;
  corrupt: string[];
  root: string;
  storedRoot: string | null;
};

export type VerdictQueueOptions = {
  name?: string;
  actor?: string;
  now?: () => number;
  random?: () => number;
  idFactory?: () => string;
  maxAttempts?: number;
  baseBackoffMs?: number;
  maxBackoffMs?: number;
};

const deltaBody = (delta: Pick<VerdictDelta, 'entryId' | 'state' | 'lamport' | 'actor'>): string =>
  canonicalJson({ v: 1, entryId: delta.entryId, state: delta.state, lamport: delta.lamport, actor: delta.actor });

/** Seal a register assignment with its content checksum. */
export function sealDelta(input: { entryId: string; state: VerdictEntry; lamport: number; actor: string }): VerdictDelta {
  const checksum = toHex(sha256(utf8(deltaBody(input))));
  return { v: 1, ...input, checksum };
}

/** Recompute the checksum: false means the delta was corrupted or forged. */
export function verifyDelta(delta: VerdictDelta | null | undefined): delta is VerdictDelta {
  if (!delta || delta.v !== 1 || typeof delta.entryId !== 'string' || !delta.state) return false;
  if (!Number.isInteger(delta.lamport) || delta.lamport < 1 || typeof delta.actor !== 'string' || !delta.actor) return false;
  return delta.checksum === toHex(sha256(utf8(deltaBody(delta))));
}

/** Total order on deltas: Lamport clock, then actor, then checksum. */
export function compareDeltas(left: VerdictDelta, right: VerdictDelta): number {
  if (left.lamport !== right.lamport) return left.lamport - right.lamport;
  if (left.actor !== right.actor) return left.actor < right.actor ? -1 : 1;
  return left.checksum < right.checksum ? -1 : left.checksum > right.checksum ? 1 : 0;
}

/** LWW merge: the greater delta wins and an older delta is a no-op. */
export function mergeEntries(current: VerdictEntry | null, delta: VerdictDelta): VerdictEntry {
  if (!current) return delta.state;
  if (current.lamport > delta.lamport) return current;
  if (current.lamport === delta.lamport && current.actor > delta.actor) return current;
  return delta.state;
}

function defaultId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  return `wal-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * IndexedDB-backed write-ahead log with Delta-CRDT merge.
 *
 * All mutations run in one readwrite transaction spanning the log, the view
 * and the metadata, so the Merkle root can never describe a half-applied write.
 */
export class VerdictQueue {
  private db: IDBPDatabase<VerdictWalDB>;
  private actor: string;
  private now: () => number;
  private random: () => number;
  private idFactory: () => string;
  private maxAttempts: number;
  private baseBackoffMs: number;
  private maxBackoffMs: number;
  private lamport: number;

  private constructor(db: IDBPDatabase<VerdictWalDB>, options: VerdictQueueOptions, actor: string, lamport: number) {
    this.db = db;
    this.actor = actor;
    this.now = options.now ?? Date.now;
    this.random = options.random ?? Math.random;
    this.idFactory = options.idFactory ?? defaultId;
    this.maxAttempts = Math.max(1, Math.floor(options.maxAttempts ?? 8));
    this.baseBackoffMs = Math.max(50, options.baseBackoffMs ?? 400);
    this.maxBackoffMs = Math.max(this.baseBackoffMs, options.maxBackoffMs ?? 60_000);
    this.lamport = lamport;
  }

  /** Open (or create) the queue database. Requires IndexedDB. */
  static async open(options: VerdictQueueOptions = {}): Promise<VerdictQueue> {
    if (typeof indexedDB === 'undefined') throw new Error('IndexedDB is not available in this environment.');
    const db = await openDB<VerdictWalDB>(options.name ?? WAL_DB_NAME, WAL_DB_VERSION, {
      upgrade(database) {
        if (!database.objectStoreNames.contains(WAL_OPS_STORE)) {
          const ops = database.createObjectStore(WAL_OPS_STORE, { keyPath: 'opId' });
          ops.createIndex('by-entry', 'delta.entryId');
          ops.createIndex('by-lamport', 'delta.lamport');
        }
        if (!database.objectStoreNames.contains(WAL_ENTRIES_STORE)) {
          const entries = database.createObjectStore(WAL_ENTRIES_STORE, { keyPath: 'id' });
          entries.createIndex('by-idem', 'idempotencyKey');
          entries.createIndex('by-status', 'status');
        }
        if (!database.objectStoreNames.contains(WAL_META_STORE)) database.createObjectStore(WAL_META_STORE, { keyPath: 'key' });
      },
      blocking() {
        db.close();
      },
    });
    const rows = await Promise.all([db.get(WAL_META_STORE, 'actor'), db.get(WAL_META_STORE, 'lamport'), db.getAll(WAL_ENTRIES_STORE)]);
    const actor = options.actor ?? (typeof rows[0]?.value === 'string' ? rows[0].value : defaultId());
    const entryMax = rows[2].reduce((max, entry) => Math.max(max, entry.lamport), 0);
    const lamport = Math.max(Number(rows[1]?.value ?? 0), entryMax);
    if (rows[0]?.value !== actor) await db.put(WAL_META_STORE, { key: 'actor', value: actor });
    if (Number(rows[1]?.value ?? 0) !== lamport) await db.put(WAL_META_STORE, { key: 'lamport', value: lamport });
    return new VerdictQueue(db, options, actor, lamport);
  }

  get currentActor(): string {
    return this.actor;
  }

  /** Every materialised submission, oldest first. */
  async list(): Promise<VerdictEntry[]> {
    const entries = await this.db.getAll(WAL_ENTRIES_STORE);
    return entries.sort((left, right) => left.createdAt - right.createdAt || left.id.localeCompare(right.id));
  }

  /** Submissions whose backoff window has elapsed. */
  async due(at = this.now()): Promise<VerdictEntry[]> {
    const entries = await this.db.getAllFromIndex(WAL_ENTRIES_STORE, 'by-status', 'pending');
    return entries.filter(entry => entry.nextAttemptAt <= at).sort((left, right) => left.nextAttemptAt - right.nextAttemptAt || left.createdAt - right.createdAt);
  }

  /** Latest sealed delta for one entry (the whole register value). */
  async exportDelta(entryId: string): Promise<VerdictDelta | null> {
    const entry = await this.db.get(WAL_ENTRIES_STORE, entryId);
    return entry ? sealDelta({ entryId, state: entry, lamport: entry.lamport, actor: entry.actor }) : null;
  }

  /** Every current register value as a mergeable delta. */
  async exportDeltas(): Promise<VerdictDelta[]> {
    return (await this.list()).map(entry => sealDelta({ entryId: entry.id, state: entry, lamport: entry.lamport, actor: entry.actor }));
  }

  private async nextLamport(tx: WalTransaction, atLeast: number): Promise<number> {
    const row = await tx.objectStore(WAL_META_STORE).get('lamport');
    const next = Math.max(this.lamport, Number(row?.value ?? 0), atLeast) + 1;
    this.lamport = next;
    await tx.objectStore(WAL_META_STORE).put({ key: 'lamport', value: next });
    return next;
  }

  private async rootOf(tx: WalTransaction): Promise<string> {
    const entries = await tx.objectStore(WAL_ENTRIES_STORE).getAll();
    const tree = new SparseMerkleTree();
    for (const entry of entries.sort((left, right) => left.id.localeCompare(right.id))) tree.set(entry.id, sha256(utf8(canonicalJson(entry))));
    return tree.root();
  }

  private async commitRoot(tx: WalTransaction): Promise<string> {
    const root = await this.rootOf(tx);
    await tx.objectStore(WAL_META_STORE).put({ key: 'root', value: root });
    return root;
  }

  /**
   * Accept a submission durably. The same idempotency key never creates a
   * second live entry, so a retried click or a replayed request is a no-op.
   */
  async append<T>(kind: string, payload: T, options: { idempotencyKey?: string } = {}): Promise<VerdictEntry> {
    const key = options.idempotencyKey ?? idempotencyKeyFor(kind, payload);
    const tx = this.db.transaction([WAL_OPS_STORE, WAL_ENTRIES_STORE, WAL_META_STORE], 'readwrite');
    const entries = tx.objectStore(WAL_ENTRIES_STORE);
    const existing = await entries.index('by-idem').getAll(key);
    const live = existing.filter(entry => entry.status !== 'dead').sort((left, right) => right.lamport - left.lamport || right.actor.localeCompare(left.actor))[0];
    if (live) {
      await tx.done;
      return live;
    }
    const now = this.now();
    const lamport = await this.nextLamport(tx, 0);
    const entry: VerdictEntry = {
      id: this.idFactory(),
      kind,
      payload,
      idempotencyKey: key,
      status: 'pending',
      attempts: 0,
      nextAttemptAt: now,
      createdAt: now,
      updatedAt: now,
      lamport,
      actor: this.actor,
    };
    const delta = sealDelta({ entryId: entry.id, state: entry, lamport, actor: this.actor });
    await tx.objectStore(WAL_OPS_STORE).put({ opId: delta.checksum, delta });
    await entries.put(entry);
    await this.commitRoot(tx);
    await tx.done;
    return entry;
  }

  private async mutate(entryId: string, update: (entry: VerdictEntry) => VerdictEntry): Promise<VerdictEntry | null> {
    const tx = this.db.transaction([WAL_OPS_STORE, WAL_ENTRIES_STORE, WAL_META_STORE], 'readwrite');
    const entries = tx.objectStore(WAL_ENTRIES_STORE);
    const current = await entries.get(entryId);
    if (!current) {
      await tx.done;
      return null;
    }
    const now = this.now();
    const lamport = await this.nextLamport(tx, current.lamport);
    const state: VerdictEntry = { ...update(current), id: current.id, createdAt: current.createdAt, lamport, actor: this.actor, updatedAt: now };
    const delta = sealDelta({ entryId, state, lamport, actor: this.actor });
    await tx.objectStore(WAL_OPS_STORE).put({ opId: delta.checksum, delta });
    await entries.put(state);
    await this.commitRoot(tx);
    await tx.done;
    return state;
  }

  async markInflight(entryId: string): Promise<VerdictEntry | null> {
    return this.mutate(entryId, entry => ({ ...entry, status: 'inflight' }));
  }

  /** The server confirmed the write: terminal success, kept for idempotency. */
  async acknowledge(entryId: string): Promise<VerdictEntry | null> {
    return this.mutate(entryId, entry => ({ ...entry, status: 'done', lastError: undefined }));
  }

  /** Record a failed attempt; bounded exponential backoff, then dead-letter. */
  async fail(entryId: string, error: unknown): Promise<VerdictEntry | null> {
    return this.mutate(entryId, entry => {
      const attempts = entry.attempts + 1;
      const dead = attempts >= this.maxAttempts;
      return {
        ...entry,
        attempts,
        status: dead ? 'dead' : 'pending',
        nextAttemptAt: dead ? entry.nextAttemptAt : this.now() + backoffDelay(attempts, { baseMs: this.baseBackoffMs, maxMs: this.maxBackoffMs, random: this.random }),
        lastError: String(error instanceof Error ? error.message : error ?? 'unknown error').slice(0, 300),
      };
    });
  }

  /** Merge one remote delta. Corrupt deltas are rejected before touching the log. */
  async mergeDelta(delta: VerdictDelta): Promise<MergeOutcome> {
    if (!verifyDelta(delta)) return 'corrupt';
    const tx = this.db.transaction([WAL_OPS_STORE, WAL_ENTRIES_STORE, WAL_META_STORE], 'readwrite');
    const ops = tx.objectStore(WAL_OPS_STORE);
    const entries = tx.objectStore(WAL_ENTRIES_STORE);
    if (await ops.get(delta.checksum)) {
      await tx.done;
      return 'duplicate';
    }
    const current = await entries.get(delta.entryId);
    const merged = mergeEntries(current ?? null, delta);
    if (current && merged === current) {
      await tx.done;
      return 'stale';
    }
    await ops.put({ opId: delta.checksum, delta });
    await entries.put(merged);
    await this.nextLamport(tx, delta.lamport);
    await this.commitRoot(tx);
    await tx.done;
    return 'applied';
  }

  /** Merge many deltas (out-of-order is fine by design). */
  async merge(deltas: VerdictDelta[]): Promise<Record<MergeOutcome, number>> {
    const counts: Record<MergeOutcome, number> = { applied: 0, duplicate: 0, stale: 0, corrupt: 0 };
    for (const delta of deltas) counts[await this.mergeDelta(delta)] += 1;
    return counts;
  }

  /**
   * Re-hash the log and the view. Reports checksum mismatches, entries with no
   * matching latest delta, and a Merkle root that does not match the metadata.
   */
  async verify(): Promise<QueueVerifyResult> {
    const [ops, entries, metaRoot] = await Promise.all([
      this.db.getAll(WAL_OPS_STORE),
      this.db.getAll(WAL_ENTRIES_STORE),
      this.db.get(WAL_META_STORE, 'root'),
    ]);
    const corrupt: string[] = [];
    const latest = new Map<string, VerdictDelta>();
    for (const record of ops) {
      if (!verifyDelta(record.delta) || record.opId !== record.delta.checksum) {
        corrupt.push(record.opId);
        continue;
      }
      const best = latest.get(record.delta.entryId);
      if (!best || compareDeltas(record.delta, best) > 0) latest.set(record.delta.entryId, record.delta);
    }
    for (const entry of entries) {
      const delta = latest.get(entry.id);
      if (!delta || canonicalJson(delta.state) !== canonicalJson(entry)) corrupt.push(`entry:${entry.id}`);
    }
    const tree = new SparseMerkleTree();
    for (const entry of entries.sort((left, right) => left.id.localeCompare(right.id))) tree.set(entry.id, sha256(utf8(canonicalJson(entry))));
    const root = tree.root();
    const storedRoot = typeof metaRoot?.value === 'string' ? metaRoot.value : null;
    return { ok: corrupt.length === 0 && root === storedRoot, checked: ops.length, corrupt, root, storedRoot };
  }

  /** Rebuild the materialised view from the valid log after corruption. */
  async rebuild(): Promise<{ entries: number; skipped: number; root: string }> {
    const tx = this.db.transaction([WAL_OPS_STORE, WAL_ENTRIES_STORE, WAL_META_STORE], 'readwrite');
    const ops = await tx.objectStore(WAL_OPS_STORE).getAll();
    const winners = new Map<string, VerdictDelta>();
    let skipped = 0;
    for (const record of ops) {
      if (!verifyDelta(record.delta) || record.opId !== record.delta.checksum) {
        skipped += 1;
        await tx.objectStore(WAL_OPS_STORE).delete(record.opId);
        continue;
      }
      const best = winners.get(record.delta.entryId);
      if (!best || compareDeltas(record.delta, best) > 0) winners.set(record.delta.entryId, record.delta);
    }
    const store = tx.objectStore(WAL_ENTRIES_STORE);
    await store.clear();
    let maxLamport = 0;
    for (const delta of winners.values()) {
      await store.put(delta.state);
      maxLamport = Math.max(maxLamport, delta.lamport);
    }
    this.lamport = Math.max(this.lamport, maxLamport);
    await tx.objectStore(WAL_META_STORE).put({ key: 'lamport', value: this.lamport });
    const root = await this.commitRoot(tx);
    await tx.done;
    return { entries: winners.size, skipped, root };
  }

  /** Collapse the log to one delta per entry. Safe: the view already converges. */
  async compact(): Promise<{ removed: number; kept: number }> {
    const tx = this.db.transaction([WAL_OPS_STORE], 'readwrite');
    const ops = tx.objectStore(WAL_OPS_STORE);
    const records = await ops.getAll();
    const winners = new Map<string, WalRecord>();
    for (const record of records) {
      const best = winners.get(record.delta.entryId);
      if (!best || compareDeltas(record.delta, best.delta) > 0) winners.set(record.delta.entryId, record);
    }
    const keep = new Set([...winners.values()].map(record => record.opId));
    for (const record of records) if (!keep.has(record.opId)) await ops.delete(record.opId);
    await tx.done;
    return { removed: records.length - keep.size, kept: keep.size };
  }

  async stats(): Promise<VerdictQueueStats> {
    const [entries, metaRoot, metaLamport] = await Promise.all([
      this.db.getAll(WAL_ENTRIES_STORE),
      this.db.get(WAL_META_STORE, 'root'),
      this.db.get(WAL_META_STORE, 'lamport'),
    ]);
    const pending = entries.filter(entry => entry.status === 'pending');
    const next = pending.map(entry => entry.nextAttemptAt).sort((left, right) => left - right)[0];
    return {
      total: entries.length,
      pending: pending.length,
      inflight: entries.filter(entry => entry.status === 'inflight').length,
      done: entries.filter(entry => entry.status === 'done').length,
      dead: entries.filter(entry => entry.status === 'dead').length,
      attempts: entries.reduce((sum, entry) => sum + entry.attempts, 0),
      nextAttemptAt: next ?? null,
      merkleRoot: typeof metaRoot?.value === 'string' ? metaRoot.value : '',
      lamport: Number(metaLamport?.value ?? this.lamport),
      actor: this.actor,
    };
  }

  close(): void {
    this.db.close();
  }
}
