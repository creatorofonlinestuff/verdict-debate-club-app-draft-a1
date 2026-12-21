// Offline-first submission outbox with cryptographic idempotency keys.
//
// A ballot sealed on a phone may be retried after a tunnel, a background kill
// or a duplicate radio packet. The queue therefore identifies an entry by
//     key = H(roundId || judgeAlias || nonce)
// (SHA-256 over the three fields joined by a delimiter). Re-sealing the same
// payload produces the same nonce by default, so a retry is recognised as the
// same write instead of creating a second ballot. The server acknowledges
// keys; reconciliation removes acknowledged rows, marks a genuine conflict
// when the server holds a different commitment under the same key, and keeps
// everything else pending with bounded exponential backoff.

import { sha256Hex } from '../core';

export type OutboxKind = 'ballot' | 'calibration' | 'speaker-score' | 'bracket';
export type OutboxStatus = 'pending' | 'sent' | 'conflict' | 'dead';

export type OutboxEntry = {
  key: string;
  kind: OutboxKind;
  roundId: string;
  judgeAlias: string;
  nonce: string;
  /** Blind-ballot commitment, when the payload is a sealed ballot. */
  commitment: string | null;
  payload: unknown;
  createdAt: string;
  attempts: number;
  lastAttemptAt: string | null;
  status: OutboxStatus;
  lastError: string | null;
};

export type OutboxInput = {
  kind: OutboxKind;
  roundId: string;
  judgeAlias: string;
  payload: unknown;
  nonce?: string;
  commitment?: string | null;
  createdAt?: string;
};

export type RemoteAck = { key: string; status: 'acked' | 'conflict'; commitment?: string | null };

export type SyncPlan = {
  send: OutboxEntry[];
  hold: OutboxEntry[];
  dead: OutboxEntry[];
};

export type SyncOptions = {
  maxBatch?: number;
  /** Injected clock so the plan is deterministic under test. */
  now?: number;
  maxAttempts?: number;
  baseDelayMs?: number;
  maxDelayMs?: number;
};

const DEFAULT_NONCE_LENGTH = 16;

/** H(roundId || judgeAlias || nonce) as lowercase hex.
 *
 * The fields are length-prefixed before hashing, so the encoding of the
 * concatenation is injective: ('R1|Judge', 'A', 'n') and ('R1', 'Judge|A', 'n')
 * can never collide even though ids may contain the delimiter.
 */
export function idempotencyKey(roundId: string, judgeAlias: string, nonce: string): string {
  const field = (value: string): string => `${String(value).length}:${String(value)}`;
  return sha256Hex(`${field(roundId)}|${field(judgeAlias)}|${field(nonce)}`);
}

/** Deterministic nonce from the payload: a retry of the same write keeps its key. */
export function nonceFor(payload: unknown): string {
  return sha256Hex(JSON.stringify(payload ?? null)).slice(0, DEFAULT_NONCE_LENGTH);
}

export function createOutboxEntry(input: OutboxInput): OutboxEntry {
  const roundId = String(input.roundId ?? '').trim() || 'round';
  const judgeAlias = String(input.judgeAlias ?? '').trim() || 'judge';
  const nonce = String(input.nonce ?? '').trim() || nonceFor(input.payload);
  return {
    key: idempotencyKey(roundId, judgeAlias, nonce),
    kind: input.kind,
    roundId,
    judgeAlias,
    nonce,
    commitment: input.commitment ?? null,
    payload: input.payload,
    createdAt: input.createdAt ?? new Date().toISOString(),
    attempts: 0,
    lastAttemptAt: null,
    status: 'pending',
    lastError: null,
  };
}

/** Insert an entry once. A duplicate key keeps the original row untouched. */
export function enqueue(queue: OutboxEntry[], entry: OutboxEntry): { queue: OutboxEntry[]; duplicate: boolean } {
  const existing = (Array.isArray(queue) ? queue : []).find(row => row.key === entry.key);
  if (existing) return { queue: [...queue], duplicate: true };
  const next = [...queue, entry].sort((left, right) => left.createdAt.localeCompare(right.createdAt) || left.key.localeCompare(right.key));
  return { queue: next, duplicate: false };
}

/** Merge the server's acknowledgements back into the local queue. */
export function reconcile(queue: OutboxEntry[], remote: RemoteAck[]): { queue: OutboxEntry[]; acked: string[]; conflicts: string[] } {
  const byKey = new Map((Array.isArray(remote) ? remote : []).map(row => [row.key, row]));
  const acked: string[] = [];
  const conflicts: string[] = [];
  const next: OutboxEntry[] = [];
  for (const entry of Array.isArray(queue) ? queue : []) {
    const server = byKey.get(entry.key);
    if (!server) { next.push(entry); continue; }
    if (server.status === 'acked') { acked.push(entry.key); continue; }
    // A conflict is only real when the commitments differ; an identical
    // commitment under the same key is a duplicate ack.
    if (server.commitment && entry.commitment && server.commitment !== entry.commitment) {
      conflicts.push(entry.key);
      next.push({ ...entry, status: 'conflict', lastError: 'The server already holds a different commitment for this key.' });
    } else {
      acked.push(entry.key);
    }
  }
  return { queue: next, acked, conflicts };
}

export function backoffDelayMs(attempts: number, baseDelayMs = 500, maxDelayMs = 300_000): number {
  const safeAttempts = Math.max(0, Math.min(20, Math.floor(Number(attempts) || 0)));
  return Math.min(maxDelayMs, baseDelayMs * 2 ** safeAttempts);
}

/** Entries due for a retry right now, oldest first, bounded by maxBatch. */
export function syncPlan(queue: OutboxEntry[], online: boolean, options: SyncOptions = {}): SyncPlan {
  const maxBatch = Math.max(1, Math.round(options.maxBatch ?? 10));
  const now = Number.isFinite(options.now) ? Number(options.now) : Date.now();
  const maxAttempts = Math.max(1, Math.round(options.maxAttempts ?? 8));
  const baseDelayMs = options.baseDelayMs ?? 500;
  const maxDelayMs = options.maxDelayMs ?? 300_000;
  const rows = (Array.isArray(queue) ? queue : []).filter(row => row.status !== 'sent');
  const dead = rows.filter(row => row.status === 'dead' || row.attempts >= maxAttempts);
  const live = rows.filter(row => row.status !== 'dead' && row.attempts < maxAttempts);
  if (!online) return { send: [], hold: live, dead };
  const due = live.filter(row => {
    if (!row.lastAttemptAt) return true;
    const attempted = Date.parse(row.lastAttemptAt);
    if (!Number.isFinite(attempted)) return true;
    return now - attempted >= backoffDelayMs(row.attempts, baseDelayMs, maxDelayMs);
  });
  const send = due.slice(0, maxBatch);
  const sendKeys = new Set(send.map(row => row.key));
  return { send, hold: live.filter(row => !sendKeys.has(row.key)), dead };
}

/** Record one delivery attempt. */
export function markAttempt(queue: OutboxEntry[], key: string, accepted: boolean, error: string | null = null, at: string = new Date().toISOString()): OutboxEntry[] {
  return queue.map(entry => entry.key !== key ? entry : {
    ...entry,
    attempts: entry.attempts + 1,
    lastAttemptAt: at,
    status: accepted ? 'sent' : entry.attempts + 1 >= 8 ? 'dead' : 'pending',
    lastError: accepted ? null : error,
  });
}

/** Stable fingerprint of the queue's keys and commitments, for conflict checks. */
export function outboxDigest(queue: OutboxEntry[]): string {
  const canonical = [...(Array.isArray(queue) ? queue : [])]
    .map(row => `${row.key}:${row.commitment ?? ''}:${row.status}`)
    .sort()
    .join('\n');
  return sha256Hex(canonical);
}
