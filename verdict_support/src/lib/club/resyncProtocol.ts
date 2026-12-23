// Durable, sequence-ordered catch-up for club round operations.
//
// Realtime broadcast is not a durable log: a client that is offline or
// reconnecting misses frames forever. This module is the pure state machine
// behind the ACK-based resync:
//
//   - every frame carries a server-assigned `seq`,
//   - a contiguous frame is applied immediately,
//   - a future frame is buffered until the hole is filled,
//   - a gap, a reconnect or a cold join triggers a bounded fetch of
//     `club_round_ops` after `lastAppliedSeq`,
//   - the sender keeps an operation in its outbox until a snapshot or an ACK
//     proves the server has it.
//
// The caller owns persistence and side effects; everything here is total,
// deterministic and free of clocks.

export type SequencedOp = {
  /** Server idempotency key: one operation can be retried under the same id. */
  opId: string;
  /** Monotonic per-round sequence assigned by the server. */
  seq: number;
  /** The sender's view of the previous sequence (0 for the first op). */
  prevSeq: number;
  actor: string;
  lamport: number;
};

export type ResyncState = {
  lastAppliedSeq: number;
  /** Bounded ledger of applied op ids, for duplicate suppression. */
  applied: string[];
  /** Out-of-order frames waiting for the hole to fill. */
  buffered: SequencedOp[];
  catchingUp: boolean;
};

export const MAX_APPLIED = 2000;
export const MAX_BUFFERED = 500;
export const RETRY_BASE_MS = 250;
export const RETRY_MAX_MS = 5_000;

export function createResyncState(lastAppliedSeq = 0): ResyncState {
  return { lastAppliedSeq: Math.max(0, Math.floor(Number(lastAppliedSeq) || 0)), applied: [], buffered: [], catchingUp: false };
}

const valid = (op: SequencedOp | null | undefined): op is SequencedOp =>
  op != null && typeof op.opId === 'string' && op.opId.length > 0 && op.opId.length <= 120
  && Number.isInteger(op.seq) && op.seq > 0 && Number.isInteger(op.prevSeq) && op.prevSeq >= 0;

const known = (state: ResyncState, opId: string): boolean =>
  state.applied.includes(opId) || state.buffered.some(op => op.opId === opId);

/** Why a live frame should be applied now, buffered, or ignored. */
export function classifyFrame(lastAppliedSeq: number, op: SequencedOp): 'apply' | 'buffer' | 'duplicate' {
  if (!valid(op)) return 'duplicate';
  if (op.seq <= lastAppliedSeq) return 'duplicate';
  return op.seq === lastAppliedSeq + 1 ? 'apply' : 'buffer';
}

/** Move every contiguous buffered operation into the applied ledger. */
function drain(state: ResyncState): SequencedOp[] {
  const applied: SequencedOp[] = [];
  for (;;) {
    const index = state.buffered.findIndex(op => op.seq === state.lastAppliedSeq + 1);
    if (index < 0) return applied;
    const [op] = state.buffered.splice(index, 1);
    state.applied = [...state.applied, op.opId].slice(-MAX_APPLIED);
    state.lastAppliedSeq = op.seq;
    applied.push(op);
  }
}

export type AcceptResult = {
  state: ResyncState;
  /** Operations to apply, already in seq order. */
  apply: SequencedOp[];
  action: 'apply' | 'buffer' | 'duplicate' | 'overflow';
};

/**
 * Accept one live frame. `overflow` means the buffer cap was hit: the caller
 * must drop the buffer and run a full catch-up from `lastAppliedSeq`.
 */
export function acceptLive(state: ResyncState, op: SequencedOp): AcceptResult {
  if (!valid(op)) return { state, apply: [], action: 'duplicate' };
  if (known(state, op.opId) || op.seq <= state.lastAppliedSeq) return { state, apply: [], action: 'duplicate' };
  const next: ResyncState = { ...state, applied: [...state.applied], buffered: [...state.buffered, op] };
  if (classifyFrame(state.lastAppliedSeq, op) === 'buffer') {
    next.catchingUp = true;
    if (next.buffered.length > MAX_BUFFERED) return { state: { ...next, buffered: [], catchingUp: true }, apply: [], action: 'overflow' };
    return { state: next, apply: [], action: 'buffer' };
  }
  const apply = drain(next);
  return { state: next, apply, action: 'apply' };
}

/** Start a bounded catch-up fetch after `afterSeq`. */
export function beginCatchUp(state: ResyncState): { state: ResyncState; afterSeq: number } {
  return { state: { ...state, catchingUp: true }, afterSeq: state.lastAppliedSeq };
}

export type CatchUpResult = {
  state: ResyncState;
  apply: SequencedOp[];
  /** True when the fetched window still has a hole; keep fetching. */
  missing: boolean;
};

/**
 * Replay a server window in seq order, then drain live frames buffered meanwhile.
 * `hasMore` is the API's pagination flag; a full window means the caller should
 * fetch again even when nothing is buffered.
 */
export function completeCatchUp(state: ResyncState, fetched: SequencedOp[], hasMore = false): CatchUpResult {
  const next: ResyncState = { ...state, applied: [...state.applied], buffered: [...state.buffered] };
  const apply: SequencedOp[] = [];
  const ordered = replayInOrder(fetched);
  const windowMax = ordered.reduce((max, op) => Math.max(max, op.seq), 0);
  for (const op of ordered) {
    if (op.seq <= next.lastAppliedSeq || known(next, op.opId)) continue;
    if (op.seq !== next.lastAppliedSeq + 1) {
      // A hole in the server window: keep the op for the next page, never skip.
      next.buffered.push(op);
      break;
    }
    next.applied = [...next.applied, op.opId].slice(-MAX_APPLIED);
    next.lastAppliedSeq = op.seq;
    apply.push(op);
  }
  apply.push(...drain(next));
  next.catchingUp = hasMore
    || next.buffered.some(op => op.seq > next.lastAppliedSeq)
    || next.lastAppliedSeq < windowMax;
  return { state: next, apply, missing: next.catchingUp };
}

/** Deduplicate by opId and order by seq; invalid entries are dropped. */
export function replayInOrder(ops: SequencedOp[]): SequencedOp[] {
  const seen = new Set<string>();
  return (Array.isArray(ops) ? ops : [])
    .filter(valid)
    .filter(op => (seen.has(op.opId) ? false : (seen.add(op.opId), true)))
    .sort((left, right) => left.seq - right.seq);
}

export type OutboxEntry = { opId: string };

/** Keep unacknowledged operations; a snapshot's `seenOps` is a cumulative ACK. */
export function acknowledgeOutbox<T extends OutboxEntry>(entries: T[], acknowledged: Iterable<string>): { keep: T[]; drop: T[] } {
  const acked = new Set(acknowledged);
  const keep: T[] = [];
  const drop: T[] = [];
  for (const entry of Array.isArray(entries) ? entries : []) {
    if (entry && typeof entry.opId === 'string' && acked.has(entry.opId)) drop.push(entry);
    else if (entry) keep.push(entry);
  }
  return { keep, drop };
}

/** Exponential retry with +/-20% jitter, clamped to [RETRY_BASE_MS, RETRY_MAX_MS]. */
export function retryDelay(attempt: number, random: () => number = Math.random): number {
  const step = 2 ** Math.max(0, Math.min(10, Math.floor(Number(attempt) || 0)));
  const jitter = 0.8 + 0.4 * Math.max(0, Math.min(1, random()));
  return Math.min(RETRY_MAX_MS, Math.max(RETRY_BASE_MS, Math.round(RETRY_BASE_MS * step * jitter)));
}
