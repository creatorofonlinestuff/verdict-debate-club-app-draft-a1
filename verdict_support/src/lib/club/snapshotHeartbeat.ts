// Canonical host election and Merkle-bucketed state digests for the club room.
//
// A digest is a commutative fingerprint of the materialised round: the same
// round produces the same root no matter how each client ordered its arrays.
// Heartbeats carry only the root and its buckets, never a ballot draft or a
// note, so an observer learns "we differ" and nothing else.

import type { ClubBallot, ClubRoundState, ClubSeat } from '../liveClub';

export type HeartbeatBucket = 'cards' | 'speakers' | 'timer' | 'ballotsMeta';

export type StateDigest = {
  stateHash: string;
  merkleRoot: string;
  buckets: Record<HeartbeatBucket, string>;
  opCount: number;
  cardCount: number;
};

export type DigestHeartbeat = {
  roomCode: string;
  seq: number;
  merkleRoot: string;
  bucketHashes: Record<HeartbeatBucket, string>;
  hostEpoch: number;
  opCount: number;
  cardCount: number;
  sentAtMs: number;
};

export type HostCandidate = { id: string; role: string; lastSeenAtMs?: number };

const FNV_OFFSET = 2166136261;
const FNV_PRIME = 16777619;

/** FNV-1a over UTF-16 code units, as 8 hex digits. */
export function fnv1a(text: string): string {
  let hash = FNV_OFFSET;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, FNV_PRIME);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

const by = <T>(items: T[], key: (item: T) => string): T[] => [...items].sort((left, right) => key(left).localeCompare(key(right)));

/**
 * Exactly one heartbeat emitter: the seated chair, else the lexicographically
 * smallest active seat. Inactive seats (stale `lastSeenAtMs`) are ignored when
 * a freshness window is supplied.
 */
export function electCanonicalHost(candidates: HostCandidate[], nowMs = Date.now(), activeWithinMs = 0): string | null {
  const list = (Array.isArray(candidates) ? candidates : []).filter(candidate => candidate && typeof candidate.id === 'string' && candidate.id);
  const active = activeWithinMs > 0
    ? list.filter(candidate => nowMs - (Number(candidate.lastSeenAtMs) || 0) <= activeWithinMs)
    : list;
  const pool = active.length ? active : list;
  if (!pool.length) return null;
  const chair = pool.filter(candidate => candidate.role === 'chair').sort((a, b) => a.id.localeCompare(b.id))[0];
  return chair?.id ?? [...pool].sort((a, b) => a.id.localeCompare(b.id))[0].id;
}

/** Fence two hosts after a partition: newer epoch wins, then the lower id. */
export function preferHostEpoch(candidate: { hostEpoch: number; id: string }, current: { hostEpoch: number; id: string }): boolean {
  if (!current) return true;
  if (candidate.hostEpoch !== current.hostEpoch) return candidate.hostEpoch > current.hostEpoch;
  return candidate.id.localeCompare(current.id) < 0;
}

const canonicalCards = (state: ClubRoundState): unknown => ({
  nodes: by(Array.isArray(state.flow) ? state.flow : [], card => card.id)
    .map(card => ({ id: card.id, side: card.side, kind: card.kind, claim: card.claim, warrant: card.warrant, impact: card.impact, status: card.status, segmentIndex: card.segmentIndex, author: card.authorSeatId })),
  edges: (Array.isArray(state.flowEdges) ? state.flowEdges : [])
    .map(edge => ({ id: edge.id, from: edge.from, to: edge.to, kind: edge.kind }))
    .sort((left, right) => left.id.localeCompare(right.id)),
});

/** Released ballots only: a draft can never enter a digest. */
const canonicalBallots = (ballots: ClubBallot[]): unknown[] =>
  by((Array.isArray(ballots) ? ballots : []).filter(ballot => ballot.released !== false), ballot => ballot.id)
    .map(ballot => ({ id: ballot.id, judge: ballot.judgeSeatId, label: ballot.judgeLabel, winner: ballot.winner, margin: ballot.margin, released: ballot.released !== false }));

const canonicalSpeakers = (participants: ClubSeat[]): unknown[] =>
  by(Array.isArray(participants) ? participants : [], seat => seat.id)
    .map(seat => ({ id: seat.id, name: seat.name, role: seat.role, side: seat.side }));

const canonicalTimer = (state: ClubRoundState): unknown => ({
  running: state.timer.running,
  segmentIndex: state.timer.segmentIndex,
  startedAtMs: state.timer.startedAtMs,
  elapsedMs: state.timer.elapsedMs,
  ...(state.timer.anchor ? {
    anchor: {
      anchorServerMs: state.timer.anchor.anchorServerMs,
      elapsedAtAnchorMs: state.timer.anchor.elapsedAtAnchorMs,
      running: state.timer.anchor.running,
      speakerId: state.timer.anchor.speakerId,
      maxSeconds: state.timer.anchor.maxSeconds,
    },
  } : {}),
  newMatter: (state.newMatterFlags ?? [])
    .map(flag => ({ segmentIndex: flag.segmentIndex, elapsedMs: flag.elapsedMs }))
    .sort((left, right) => left.segmentIndex - right.segmentIndex || left.elapsedMs - right.elapsedMs),
});

const bucketPayloads = (state: ClubRoundState): Record<HeartbeatBucket, unknown> => ({
  cards: canonicalCards(state),
  speakers: canonicalSpeakers(state.participants),
  timer: canonicalTimer(state),
  ballotsMeta: canonicalBallots(state.ballots),
});

/**
 * Digest of the materialised state. Wall-clock bookkeeping (`updatedAtMs`,
 * `lastActivityMs`, `revision`) is excluded so two converged clients agree.
 */
export function clubStateDigest(state: ClubRoundState): StateDigest {
  const payloads = bucketPayloads(state);
  const buckets = Object.fromEntries(
    (Object.keys(payloads) as HeartbeatBucket[]).map(bucket => [bucket, fnv1a(JSON.stringify(payloads[bucket]))]),
  ) as Record<HeartbeatBucket, string>;
  const rootInput = (Object.keys(buckets) as HeartbeatBucket[]).sort().map(bucket => `${bucket}:${buckets[bucket]}`).join('|');
  return {
    stateHash: fnv1a(JSON.stringify({ motion: state.motion, format: state.formatId, phase: state.phase, buckets: rootInput })),
    merkleRoot: fnv1a(rootInput),
    buckets,
    opCount: (state.seenOps ?? []).length,
    cardCount: (state.flow ?? []).length,
  };
}

/** Build the compact frame the canonical host broadcasts. */
export function digestHeartbeat(state: ClubRoundState, hostEpoch = 0, sentAtMs = Date.now()): DigestHeartbeat {
  const digest = clubStateDigest(state);
  return {
    roomCode: state.roomCode,
    seq: state.lamport,
    merkleRoot: digest.merkleRoot,
    bucketHashes: digest.buckets,
    hostEpoch: Math.max(0, Math.floor(hostEpoch)),
    opCount: digest.opCount,
    cardCount: digest.cardCount,
    sentAtMs,
  };
}

/**
 * Which buckets need healing. A newer seq always heals; at the same seq only
 * the differing buckets are pulled, and an entirely stale heartbeat is ignored.
 */
export function heartbeatMismatch(local: DigestHeartbeat, incoming: DigestHeartbeat): HeartbeatBucket[] | 'stale' {
  if (!incoming || incoming.roomCode !== local.roomCode) return 'stale';
  if (incoming.seq < local.seq) return 'stale';
  if (incoming.seq > local.seq) return ['cards', 'speakers', 'timer', 'ballotsMeta'];
  if (incoming.merkleRoot === local.merkleRoot) return [];
  return (Object.keys(local.bucketHashes) as HeartbeatBucket[]).filter(bucket => incoming.bucketHashes?.[bucket] !== local.bucketHashes[bucket]);
}
