// Real-time club rounds. The reducer is pure and clock-injected, so the UI and
// the tests replay exactly the same events. Two transports carry those events:
// Supabase Realtime broadcast when a session exists, and a same-browser
// BroadcastChannel otherwise, so a room still works offline or before sign-in.
// Every state change is written through ResilientStorage and queued in its
// outbox while the transport is down.

import { getFormatConfig } from './timers';
import { ResilientStorage, type StorageLike } from './resilientStorage';
import { acknowledgeOutbox } from './club/resyncProtocol';
import type { DigestHeartbeat } from './club/snapshotHeartbeat';
import type { TimerAnchor } from './club/timerSync';

export const CLUB_SCHEMA = 1;
export const ROOM_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export const ROOM_CODE_LENGTH = 6;
export const ROOM_TTL_MS = 4 * 60 * 60 * 1000;
export const MAX_SEEN_OPS = 500;
/**
 * How long the canonical host may stay silent before another seated member can
 * claim the round. Measured on the local monotonic clock, never wall time.
 * Heartbeats must be more frequent than this: active 2.5s, idle 4s.
 */
export const HOST_LEASE_TIMEOUT_MS = 6_000;
export const HEARTBEAT_ACTIVE_MS = 2_500;
export const HEARTBEAT_IDLE_MS = 4_000;

/** Speaker / judge / spectator caps per format. A format never grows past these. */
export const FORMAT_CAPACITY = Object.freeze({
  bp: Object.freeze({ speakers: 8, judges: 5, spectators: 10 }),
  wsdc: Object.freeze({ speakers: 6, judges: 5, spectators: 10 }),
  pf: Object.freeze({ speakers: 4, judges: 5, spectators: 10 }),
  ld: Object.freeze({ speakers: 2, judges: 5, spectators: 10 }),
});

export function roomCapacity(formatId: ClubFormatId = 'bp') {
  const caps = FORMAT_CAPACITY[formatId] ?? FORMAT_CAPACITY.bp;
  return { ...caps, total: caps.speakers + caps.judges + caps.spectators };
}

export function seatBucket(role: ClubRole): 'speakers' | 'judges' | 'spectators' {
  if (role === 'prop' || role === 'opp') return 'speakers';
  if (role === 'chair' || role === 'wing') return 'judges';
  return 'spectators';
}
export const CLUB_ROLES = [
  { id: 'prop', label: 'Proposition speaker', side: 'proposition' },
  { id: 'opp', label: 'Opposition speaker', side: 'opposition' },
  { id: 'chair', label: 'Chair judge', side: 'neutral' },
  { id: 'wing', label: 'Wing judge', side: 'neutral' },
  { id: 'spectator', label: 'Spectator', side: 'neutral' },
] as const;

export type ClubRole = typeof CLUB_ROLES[number]['id'];
export type ClubSide = 'proposition' | 'opposition' | 'neutral';
export type ClubFormatId = 'bp' | 'wsdc' | 'pf' | 'ld';
export type ClubPhase = 'lobby' | 'live' | 'completed';
export type PoiStatus = 'pending' | 'accepted' | 'declined' | 'withdrawn' | 'expired';

export type ClubSeat = {
  id: string;
  name: string;
  role: ClubRole;
  side: ClubSide;
  joinedAtMs: number;
  lastSeenAtMs: number;
};

export type ClubTimer = {
  segmentIndex: number;
  running: boolean;
  startedAtMs: number | null;
  elapsedMs: number;
  /**
   * Server-anchored clock (see club/timerSync.ts). Optional so legacy rooms and
   * fixtures keep the wall-clock fields above; when present the live countdown
   * renders from the anchor instead.
   */
  anchor?: TimerAnchor;
};

export type ClubPoi = {
  id: string;
  fromSeatId: string;
  fromLabel: string;
  toSegmentIndex: number;
  status: PoiStatus;
  offeredAtMs: number;
  resolvedAtMs: number | null;
  /** Set when the speaker accepts: the anchored 15-second POI window. */
  acceptedAtMs?: number | null;
  expiresAtMs?: number | null;
};

/** A POI runs for fifteen seconds once the speaker accepts it. */
export const POI_SPEAKING_WINDOW_MS = 15_000;

/** Milliseconds left in an accepted POI, clamped at zero. */
export function poiRemainingMs(poi: ClubPoi, nowMs: number): number {
  if (!poi || poi.status !== 'accepted' || !Number.isFinite(Number(poi.expiresAtMs))) return 0;
  return Math.max(0, Number(poi.expiresAtMs) - Math.max(0, Number(nowMs) || 0));
}

export type ClubFlowNode = {
  id: string;
  side: ClubSide;
  kind: 'argument' | 'rebuttal' | 'extension' | 'poi' | 'weighing';
  claim: string;
  warrant: string;
  impact: string;
  status: 'open' | 'answered' | 'dropped' | 'extended';
  segmentIndex: number;
  authorSeatId: string;
  createdAtMs: number;
  /** Deterministic extractor confidence, when the card came from speech-to-flow. */
  confidence?: number;
  /** The speech-to-flow unit that produced this card, for idempotent replay. */
  sourceUnitId?: string;
  /** An official adjudicator card: only judges may rewrite it. */
  locked?: boolean;
};

export type ClubFlowEdgeKind = 'supports' | 'rebuts' | 'weighs' | 'concedes';
export type ClubFlowEdge = { id: string; from: string; to: string; kind: ClubFlowEdgeKind };

/** A judge's timestamped suspicion of new matter in a whip / summary / reply. */
export type ClubNewMatterFlag = {
  id: string;
  segmentIndex: number;
  /** Server-clock timestamp supplied by the tagger. */
  atMs: number;
  /** Elapsed speaking time at the tag, derived from the speech anchor. */
  elapsedMs: number;
  taggedBySeatId: string;
  note: string;
};

export type ClubBallot = {
  id: string;
  judgeSeatId: string;
  judgeLabel: string;
  winner: 'proposition' | 'opposition' | 'tie';
  margin: number;
  rfd: string;
  speakerScores: { segmentIndex: number; speaker: string; points: number; scale: string }[];
  updatedAtMs: number;
  /** Ballots in shared state are always released; drafts never leave the panel channel. */
  released?: boolean;
  releasedAtMs?: number | null;
  authorRole?: ClubRole;
};

export type ClubRoundState = {
  schema: number;
  roomCode: string;
  motion: string;
  formatId: ClubFormatId;
  phase: ClubPhase;
  hostSeatId: string;
  participants: ClubSeat[];
  timer: ClubTimer;
  pois: ClubPoi[];
  flow: ClubFlowNode[];
  /** Clash/support links between flow nodes (bounded, append-only). */
  flowEdges: ClubFlowEdge[];
  /** Judge-tagged new-matter warnings, one per suspicious moment. */
  newMatterFlags: ClubNewMatterFlag[];
  /** Released ballots only - see the panel channel for drafts. */
  ballots: ClubBallot[];
  revision: number;
  updatedAtMs: number;
  /** Lamport clock and applied-op ledger for causal ordering. */
  lamport: number;
  seenOps: string[];
  clocks: Record<string, { lamport: number; clientId: string }>;
  clientSeqs: Record<string, number>;
  createdAtMs: number;
  lastActivityMs: number;
  /**
   * Host fencing epoch. It only ever grows, and only through a validated
   * host-transfer event, so a stale host cannot write itself back in.
   */
  hostEpoch: number;
  /**
   * Local monotonic receipt time of the canonical host's last heartbeat.
   * Never replicated: `performance.now()` is per page, so snapshots reset it.
   */
  lastHostHeartbeatMonoMs: number;
};

/** One causally ordered mutation. `seq` is per client, `lamport` orders across clients. */
export type ClubOperation = { opId: string; clientId: string; seq: number; lamport: number; hostEpoch?: number; event: ClubEvent };
export type ClubOpResult = { state: ClubRoundState; applied: boolean; reason: string };

export type ClubPanelBallot = ClubBallot & { status: 'draft' | 'submitted'; submittedBy: string };
export type ClubPanelMessage = { kind: 'panel-ballot'; roomCode: string; senderId: string; ballot: ClubPanelBallot; sentAtMs: number };

export type ClubEvent =
  | { type: 'join'; seat: ClubSeat }
  | { type: 'leave'; seatId: string }
  | { type: 'role'; seatId: string; role: ClubRole }
  | { type: 'motion'; motion: string }
  | { type: 'format'; formatId: ClubFormatId }
  | { type: 'phase'; phase: ClubPhase }
  | { type: 'timer'; action: 'start' | 'pause' | 'reset' | 'next' | 'previous'; atMs: number; serverNowMs?: number; speakerId?: string; maxSeconds?: number }
  | { type: 'heartbeat'; hostSeatId: string; hostEpoch: number; seq: number; merkleRoot: string; bucketHashes: DigestHeartbeat['bucketHashes']; sentAtMs: number }
  | { type: 'host-transfer'; newHostSeatId: string; nextEpoch: number; reason: 'lease-expired' | 'chair-left' | 'explicit' }
  | { type: 'poi-offer'; poi: ClubPoi }
  | { type: 'poi-resolve'; id: string; status: PoiStatus; atMs: number }
  | { type: 'flow-add'; node: ClubFlowNode }
  | { type: 'flow-node-upsert'; node: ClubFlowNode }
  | { type: 'flow-edge-link'; edge: ClubFlowEdge }
  | { type: 'new-matter-flag'; atMs: number; note?: string }
  | { type: 'flow-status'; id: string; status: ClubFlowNode['status'] }
  | { type: 'flow-remove'; id: string }
  | { type: 'ballot'; ballot: ClubBallot }
  | { type: 'ballot-release'; ballot: ClubBallot };

export type ClubMessage =
  | { schema: number; roomCode: string; kind: 'event'; senderId: string; event: ClubEvent; sentAtMs: number }
  | { schema: number; roomCode: string; kind: 'operation'; senderId: string; operation: ClubOperation; sentAtMs: number }
  | { schema: number; roomCode: string; kind: 'snapshot'; senderId: string; state: ClubRoundState; sentAtMs: number }
  | { schema: number; roomCode: string; kind: 'ack'; senderId: string; opIds: string[]; sentAtMs: number }
  | { schema: number; roomCode: string; kind: 'heartbeat'; senderId: string; heartbeat: DigestHeartbeat; sentAtMs: number }
  | { schema: number; roomCode: string; kind: 'sync-request'; senderId: string; reason: string; sentAtMs: number };

const clean = (value: unknown, max: number): string => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const clamp = (value: number, min: number, max: number): number => Math.max(min, Math.min(max, value));

const defaultRandom = (): number => {
  try {
    if (typeof crypto !== 'undefined' && crypto.getRandomValues) {
      return crypto.getRandomValues(new Uint32Array(1))[0] / 2 ** 32;
    }
  } catch { /* fall through */ }
  return Math.random();
};

/** Six characters from an unambiguous alphabet (no I/O/0/1). */
export function createRoomCode(random: () => number = defaultRandom): string {
  let code = '';
  for (let index = 0; index < ROOM_CODE_LENGTH; index += 1) {
    code += ROOM_CODE_ALPHABET[Math.floor(clamp(random(), 0, 0.999999) * ROOM_CODE_ALPHABET.length)];
  }
  return code;
}

export function normalizeRoomCode(value: unknown): string {
  const code = String(value ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  return code.length === ROOM_CODE_LENGTH && [...code].every(character => ROOM_CODE_ALPHABET.includes(character)) ? code : '';
}

export function roleSide(role: ClubRole): ClubSide {
  return CLUB_ROLES.find(entry => entry.id === role)?.side ?? 'neutral';
}

export function createSeat(input: { id: string; name: string; role?: ClubRole; nowMs?: number }): ClubSeat {
  const role: ClubRole = CLUB_ROLES.some(entry => entry.id === input.role) ? input.role as ClubRole : 'prop';
  return {
    id: clean(input.id, 60) || `seat-${Math.random().toString(36).slice(2, 8)}`,
    name: clean(input.name, 40) || 'Debater',
    role,
    side: roleSide(role),
    joinedAtMs: input.nowMs ?? Date.now(),
    lastSeenAtMs: input.nowMs ?? Date.now(),
  };
}

export function createClubRound(input: { roomCode: string; motion: string; formatId?: ClubFormatId; host: ClubSeat }): ClubRoundState {
  const roomCode = normalizeRoomCode(input.roomCode) || createRoomCode();
  return {
    schema: CLUB_SCHEMA,
    roomCode,
    motion: clean(input.motion, 300) || 'This House would hold a live club round',
    formatId: (['bp', 'wsdc', 'pf', 'ld'] as const).includes(input.formatId ?? 'bp') ? input.formatId as ClubFormatId : 'bp',
    phase: 'lobby',
    hostSeatId: input.host.id,
    participants: [input.host],
    timer: { segmentIndex: 0, running: false, startedAtMs: null, elapsedMs: 0 },
    pois: [],
    flow: [],
    flowEdges: [],
    newMatterFlags: [],
    ballots: [],
    revision: 1,
    updatedAtMs: Date.now(),
    lamport: 1,
    seenOps: [],
    clocks: {},
    clientSeqs: {},
    createdAtMs: Date.now(),
    lastActivityMs: Date.now(),
    hostEpoch: 0,
    lastHostHeartbeatMonoMs: 0,
  };
}

/**
 * Speaking time at `nowMs`. When the timer carries a server anchor, `nowMs`
 * must be server time (see club/timerSync.ts); legacy timers keep using the
 * wall-clock `startedAtMs` they always stored.
 */
export function timerElapsed(timer: ClubTimer, nowMs: number): number {
  const anchor = timer.anchor;
  if (anchor) {
    const running = anchor.running ? Math.max(0, nowMs - anchor.anchorServerMs) : 0;
    return Math.max(0, anchor.elapsedAtAnchorMs + running);
  }
  const running = timer.running && Number.isFinite(timer.startedAtMs) ? Math.max(0, nowMs - Number(timer.startedAtMs)) : 0;
  return Math.max(0, timer.elapsedMs + running);
}

export function clubTimerSnapshot(state: ClubRoundState, nowMs: number) {
  const format = getFormatConfig(state.formatId);
  const segmentIndex = clamp(state.timer.segmentIndex, 0, format.segments.length - 1);
  const segment = format.segments[segmentIndex];
  const elapsedMs = timerElapsed(state.timer, nowMs);
  const durationMs = segment.durationSeconds * 1000;
  return {
    segmentIndex,
    segmentCount: format.segments.length,
    segment,
    elapsedMs,
    remainingMs: Math.max(0, durationMs - elapsedMs),
    overtimeMs: Math.max(0, elapsedMs - durationMs),
    poiWindowOpen: segment.poiAllowed && elapsedMs >= segment.protectedTimeSeconds * 1000 && elapsedMs < durationMs - segment.poiCloseBeforeEndSeconds * 1000,
    progress: clamp(Math.round((elapsedMs / Math.max(1, durationMs)) * 100), 0, 100),
  };
}

const seatById = (state: ClubRoundState, id: string) => state.participants.find(seat => seat.id === id) ?? null;
const canManage = (state: ClubRoundState, actorId: string): boolean => actorId === state.hostSeatId || ['chair', 'wing'].includes(seatById(state, actorId)?.role ?? '');

/** Monotonic milliseconds when the platform has them; wall time is only a fallback. */
export function monotonicNow(): number {
  try {
    if (typeof performance !== 'undefined' && Number.isFinite(performance.now())) return performance.now();
  } catch { /* no performance clock */ }
  return Date.now();
}

/**
 * Who may claim the round, in priority order: seated chairs first (lowest id),
 * then the lowest active non-spectator seat. Spectators never appear.
 */
export function eligibleHostClaimants(state: ClubRoundState, nowMs = Date.now(), activeWithinMs = HOST_LEASE_TIMEOUT_MS): string[] {
  const seated = (state?.participants ?? []).filter(seat => seat && seat.id && seat.role !== 'spectator');
  const active = activeWithinMs > 0 ? seated.filter(seat => nowMs - (Number(seat.lastSeenAtMs) || 0) <= activeWithinMs) : seated;
  const pool = active.length ? active : seated;
  const chairs = pool.filter(seat => seat.role === 'chair').map(seat => seat.id).sort();
  return chairs.length ? chairs : pool.map(seat => seat.id).sort();
}

/**
 * Apply one event. Illegal actions return the same state object, so callers can
 * compare identity to know whether anything changed.
 *
 * `nowMonoMs` is the caller's monotonic clock. It only feeds the host lease, so
 * replaying a shared mutation with a different local clock cannot change any
 * replicated field.
 */
export function reduceClubEvent(state: ClubRoundState, event: ClubEvent, actorId: string, nowMonoMs: number = monotonicNow()): ClubRoundState {
  if (!state || state.schema !== CLUB_SCHEMA || !event || typeof event !== 'object') return state;
  const next = { ...state, participants: [...state.participants], pois: [...state.pois], flow: [...state.flow], flowEdges: [...(state.flowEdges ?? [])], newMatterFlags: [...(state.newMatterFlags ?? [])], ballots: [...state.ballots], timer: { ...state.timer } };
  const bump = () => {
    next.revision = state.revision + 1;
    next.updatedAtMs = Math.max(Date.now(), state.updatedAtMs + 1);
    next.lastActivityMs = next.updatedAtMs;
    return next;
  };
  const roleOf = (id: string) => next.participants.find(entry => entry.id === id)?.role ?? null;
  const isBench = (id: string) => ['prop', 'opp', 'chair', 'wing'].includes(roleOf(id) ?? '');
  const isSpeaker = (id: string) => ['prop', 'opp'].includes(roleOf(id) ?? '');
  const isChair = (id: string) => id === state.hostSeatId || roleOf(id) === 'chair';
  const ballotEntry = (ballot: ClubBallot, released: boolean): ClubBallot => ({
    ...ballot,
    id: clean(ballot.id, 60) || `ballot-${actorId}`,
    judgeSeatId: actorId,
    judgeLabel: clean(ballot.judgeLabel, 60) || seatById(state, actorId)?.name || 'Judge',
    margin: Number.isFinite(ballot.margin) ? Math.max(0, Math.round(ballot.margin * 1000) / 1000) : 0,
    rfd: clean(ballot.rfd, 4000),
    speakerScores: Array.isArray(ballot.speakerScores) ? ballot.speakerScores.slice(0, 20).map((score: ClubBallot['speakerScores'][number]) => ({
      segmentIndex: clamp(Math.round(Number(score.segmentIndex) || 0), 0, 40),
      speaker: clean(score.speaker, 80),
      points: clamp(Math.round(Number(score.points) || 0), 0, 100),
      scale: clean(score.scale, 20),
    })) : [],
    updatedAtMs: Math.max(0, Number(ballot.updatedAtMs) || Date.now()),
    released,
    releasedAtMs: released ? Date.now() : null,
    authorRole: roleOf(actorId) ?? 'spectator',
  });
  switch (event.type) {
    case 'join': {
      const seat = event.seat;
      if (!seat || typeof seat.id !== 'string' || seat.id.length > 60) return state;
      const existing = next.participants.findIndex(entry => entry.id === seat.id);
      if (existing >= 0) {
        next.participants[existing] = { ...next.participants[existing], ...seat, lastSeenAtMs: Math.max(next.participants[existing].lastSeenAtMs, seat.lastSeenAtMs) };
      } else {
        const bucket = seatBucket(seat.role);
        const capacity = roomCapacity(next.formatId);
        const used = next.participants.filter(entry => seatBucket(entry.role) === bucket).length;
        if (used >= capacity[bucket]) return state;
        next.participants.push({ ...seat, name: clean(seat.name, 40) || 'Debater' });
      }
      return bump();
    }
    case 'leave': {
      if (!next.participants.some(seat => seat.id === event.seatId)) return state;
      if (actorId !== event.seatId && !canManage(state, actorId)) return state;
      next.participants = next.participants.filter(seat => seat.id !== event.seatId);
      return bump();
    }
    case 'role': {
      if (!CLUB_ROLES.some(entry => entry.id === event.role)) return state;
      const index = next.participants.findIndex(seat => seat.id === event.seatId);
      if (index < 0) return state;
      if (actorId !== event.seatId && !canManage(state, actorId)) return state;
      if (state.phase !== 'lobby' && !canManage(state, actorId)) return state;
      const bucket = seatBucket(event.role);
      const capacity = roomCapacity(next.formatId);
      const used = next.participants.filter(entry => entry.id !== event.seatId && seatBucket(entry.role) === bucket).length;
      if (used >= capacity[bucket]) return state;
      next.participants[index] = { ...next.participants[index], role: event.role, side: roleSide(event.role) };
      return bump();
    }
    case 'motion': {
      if (!canManage(state, actorId)) return state;
      const motion = clean(event.motion, 300);
      if (motion.length < 5) return state;
      next.motion = motion;
      return bump();
    }
    case 'format': {
      if (!canManage(state, actorId)) return state;
      if (!(['bp', 'wsdc', 'pf', 'ld'] as const).includes(event.formatId)) return state;
      next.formatId = event.formatId;
      next.timer = { segmentIndex: 0, running: false, startedAtMs: null, elapsedMs: 0 };
      return bump();
    }
    case 'phase': {
      if (!canManage(state, actorId) || !['lobby', 'live', 'completed'].includes(event.phase)) return state;
      next.phase = event.phase;
      return bump();
    }
    case 'timer': {
      if (!canManage(state, actorId)) return state;
      const format = getFormatConfig(state.formatId);
      const currentSegment = format.segments[clamp(state.timer.segmentIndex, 0, format.segments.length - 1)];
      // Anchored timers live on server time; legacy timers bank elapsed time
      // against the wall clock carried by the event itself.
      const hasServerClock = Number.isFinite(Number(event.serverNowMs));
      const serverNowMs = hasServerClock ? Math.max(0, Number(event.serverNowMs)) : Math.max(0, Number(event.atMs) || 0);
      const speakerId = clean(event.speakerId, 60) || state.timer.anchor?.speakerId || actorId;
      const bankedMs = timerElapsed(state.timer, state.timer.anchor ? serverNowMs : event.atMs);
      // A legacy caller gets no anchor at all: the wall-clock fields keep
      // working exactly as before. Any server-clock caller gets the monotonic one.
      const anchor = (elapsedMs: number, running: boolean, maxSeconds: number) => hasServerClock || state.timer.anchor ? {
        anchorServerMs: serverNowMs,
        elapsedAtAnchorMs: Math.max(0, Math.round(elapsedMs)),
        running,
        speakerId,
        maxSeconds: Math.max(0, Math.round(maxSeconds)),
      } : undefined;
      if (event.action === 'start') {
        if (next.timer.running) return state;
        next.timer = { ...next.timer, running: true, startedAtMs: event.atMs, anchor: anchor(bankedMs, true, Number(event.maxSeconds) || currentSegment.durationSeconds) };
      } else if (event.action === 'pause') {
        if (!next.timer.running) return state;
        next.timer = { ...next.timer, running: false, elapsedMs: bankedMs, startedAtMs: null, anchor: anchor(bankedMs, false, Number(event.maxSeconds) || next.timer.anchor?.maxSeconds || currentSegment.durationSeconds) };
      } else if (event.action === 'reset') {
        next.timer = { segmentIndex: 0, running: false, startedAtMs: null, elapsedMs: 0, anchor: anchor(0, false, format.segments[0].durationSeconds) };
      } else {
        const delta = event.action === 'next' ? 1 : -1;
        const segmentIndex = clamp(state.timer.segmentIndex + delta, 0, format.segments.length - 1);
        if (segmentIndex === state.timer.segmentIndex) return state;
        next.timer = { segmentIndex, running: false, startedAtMs: null, elapsedMs: 0, anchor: anchor(0, false, format.segments[segmentIndex].durationSeconds) };
        next.pois = next.pois.map(poi => poi.status === 'pending' ? { ...poi, status: 'expired', resolvedAtMs: event.atMs } : poi);
      }
      return bump();
    }
    case 'heartbeat': {
      // Liveness only: a heartbeat never mutates shared round content, so it is
      // handled locally and never enters the operation log.
      const sender = seatById(state, event.hostSeatId);
      if (!sender || sender.role === 'spectator') return state;
      const incomingEpoch = Math.max(0, Math.round(Number(event.hostEpoch) || 0));
      if (incomingEpoch < state.hostEpoch) return state; // stale host: fenced out
      if (incomingEpoch !== state.hostEpoch || event.hostSeatId !== state.hostSeatId) return state;
      const mono = Math.max(0, nowMonoMs);
      if (mono <= state.lastHostHeartbeatMonoMs) return state; // replayed frame
      next.lastHostHeartbeatMonoMs = mono;
      // Presence freshness is local receipt time, never the sender's clock.
      next.participants = next.participants.map(entry => entry.id === event.hostSeatId ? { ...entry, lastSeenAtMs: Math.max(entry.lastSeenAtMs, Date.now()) } : entry);
      return next;
    }
    case 'host-transfer': {
      const actor = seatById(state, actorId);
      if (!actor || actor.role === 'spectator') return state;
      const target = seatById(state, event.newHostSeatId);
      if (!target || target.role === 'spectator') return state;
      if (Math.round(Number(event.nextEpoch)) !== state.hostEpoch + 1) return state;
      const explicit = event.reason === 'explicit' && actorId === state.hostSeatId;
      // The actor is demonstrably alive (it just sent this claim), so treat it
      // as fresh when ranking claimants; a disconnected chair stays stale.
      const claimantView = {
        ...state,
        participants: state.participants.map(entry => entry.id === actorId ? { ...entry, lastSeenAtMs: Date.now() } : entry),
      };
      if (!explicit && !eligibleHostClaimants(claimantView).includes(actorId)) return state;
      if (event.newHostSeatId !== actorId && !explicit) return state;
      const hostPresent = Boolean(seatById(state, state.hostSeatId));
      const leaseExpired = Math.max(0, nowMonoMs) - (state.lastHostHeartbeatMonoMs || 0) > HOST_LEASE_TIMEOUT_MS;
      const chairLeft = event.reason === 'chair-left' && !hostPresent;
      if (!leaseExpired && !chairLeft && !explicit) return state;
      next.hostSeatId = event.newHostSeatId;
      next.hostEpoch = state.hostEpoch + 1;
      next.lastHostHeartbeatMonoMs = Math.max(0, nowMonoMs);
      return bump();
    }
    case 'poi-offer': {
      const poi = event.poi;
      if (!poi || state.phase !== 'live' || !isSpeaker(actorId)) return state;
      if (next.pois.filter(entry => entry.status === 'pending').length >= 2) return state;
      if (next.pois.some(entry => entry.status === 'pending' && entry.fromSeatId === poi.fromSeatId)) return state;
      // An anchored clock enforces the protected-time window exactly. Legacy
      // fixtures without an anchor keep the historical permissive behaviour.
      if (state.timer.anchor) {
        const format = getFormatConfig(state.formatId);
        const segment = format.segments[clamp(state.timer.segmentIndex, 0, format.segments.length - 1)];
        const elapsedMs = timerElapsed(state.timer, Math.max(0, Number(poi.offeredAtMs) || 0));
        const durationMs = segment.durationSeconds * 1000;
        if (!segment.poiAllowed || elapsedMs < segment.protectedTimeSeconds * 1000 || elapsedMs >= durationMs - segment.poiCloseBeforeEndSeconds * 1000) return state;
      }
      const entry: ClubPoi = {
        id: clean(poi.id, 60) || `poi-${Date.now()}`,
        fromSeatId: actorId,
        fromLabel: clean(poi.fromLabel, 60) || seatById(state, actorId)?.name || 'Bench',
        toSegmentIndex: clamp(Number(poi.toSegmentIndex) || state.timer.segmentIndex, 0, 40),
        status: 'pending',
        offeredAtMs: Math.max(0, Number(poi.offeredAtMs) || Date.now()),
        resolvedAtMs: null,
      };
      next.pois = [...next.pois, entry].slice(-40);
      return bump();
    }
    case 'poi-resolve': {
      if (!canManage(state, actorId) && !isSpeaker(actorId)) return state;
      if (!['accepted', 'declined', 'withdrawn', 'expired'].includes(event.status)) return state;
      const index = next.pois.findIndex(poi => poi.id === event.id && poi.status === 'pending');
      if (index < 0) return state;
      next.pois[index] = {
        ...next.pois[index],
        status: event.status,
        resolvedAtMs: event.atMs,
        ...(event.status === 'accepted' ? { acceptedAtMs: event.atMs, expiresAtMs: event.atMs + POI_SPEAKING_WINDOW_MS } : {}),
      };
      return bump();
    }
    case 'flow-add': {
      const node = event.node;
      if (!node || !isBench(actorId)) return state;
      const claim = clean(node.claim, 400);
      if (claim.length < 3 || next.flow.length >= 200) return state;
      next.flow = [...next.flow, {
        ...node,
        id: clean(node.id, 60) || `flow-${Date.now()}`,
        claim,
        warrant: clean(node.warrant, 600),
        impact: clean(node.impact, 400),
        authorSeatId: actorId,
        createdAtMs: Math.max(0, Number(node.createdAtMs) || Date.now()),
      }];
      return bump();
    }
    case 'flow-node-upsert': {
      // Idempotent merge keyed by node id: a replayed packet cannot duplicate a
      // card, and an author can never be rewritten by the merge.
      const node = event.node;
      if (!node || !isBench(actorId)) return state;
      const id = clean(node.id, 60);
      const claim = clean(node.claim, 400);
      if (!id || claim.length < 3) return state;
      const judge = ['chair', 'wing'].includes(roleOf(actorId) ?? '') || actorId === state.hostSeatId;
      const index = next.flow.findIndex(entry => entry.id === id);
      if (index < 0) {
        if (next.flow.length >= 200) return state;
        next.flow = [...next.flow, {
          ...node, id, claim,
          warrant: clean(node.warrant, 600),
          impact: clean(node.impact, 400),
          status: ['open', 'answered', 'dropped', 'extended'].includes(node.status) ? node.status : 'open',
          segmentIndex: clamp(Math.round(Number(node.segmentIndex) || 0), 0, 40),
          authorSeatId: actorId,
          createdAtMs: Math.max(0, Number(node.createdAtMs) || Date.now()),
          confidence: Number.isFinite(Number(node.confidence)) ? clamp(Number(node.confidence), 0, 1) : 0.5,
          sourceUnitId: clean(node.sourceUnitId, 80) || undefined,
          locked: Boolean(node.locked) && judge,
        }];
      } else {
        const existing = next.flow[index];
        if (existing.authorSeatId !== actorId && !judge) return state;
        if (existing.locked && !judge) return state;
        const updated: ClubFlowNode = {
          ...existing,
          claim,
          warrant: clean(node.warrant, 600),
          impact: clean(node.impact, 400),
          status: ['open', 'answered', 'dropped', 'extended'].includes(node.status) ? node.status : existing.status,
          segmentIndex: clamp(Math.round(Number(node.segmentIndex) || existing.segmentIndex), 0, 40),
          confidence: Number.isFinite(Number(node.confidence)) ? clamp(Number(node.confidence), 0, 1) : existing.confidence,
          sourceUnitId: clean(node.sourceUnitId, 80) || existing.sourceUnitId,
          locked: existing.locked || (Boolean(node.locked) && judge),
        };
        if (JSON.stringify(updated) === JSON.stringify(existing)) return state;
        next.flow[index] = updated;
      }
      return bump();
    }
    case 'flow-edge-link': {
      if (!isBench(actorId)) return state;
      const edge = event.edge;
      if (!edge) return state;
      const from = clean(edge.from, 60);
      const to = clean(edge.to, 60);
      if (!from || !to || from === to) return state;
      if (!next.flow.some(node => node.id === from) || !next.flow.some(node => node.id === to)) return state;
      const kind: ClubFlowEdgeKind = ['supports', 'rebuts', 'weighs', 'concedes'].includes(edge.kind) ? edge.kind : 'supports';
      const judge = ['chair', 'wing'].includes(roleOf(actorId) ?? '') || actorId === state.hostSeatId;
      if (!judge && next.flow.some(node => (node.id === from || node.id === to) && node.locked)) return state;
      const id = clean(edge.id, 80) || `edge-${from}-${to}-${kind}`;
      if (next.flowEdges.some(entry => entry.id === id)) return state;
      next.flowEdges = [...next.flowEdges, { id, from, to, kind }].slice(-400);
      return bump();
    }
    case 'new-matter-flag': {
      // Only a judge (or the host) may tag new matter, only in a summary /
      // whip / reply, and only against the anchored speech clock.
      if (state.phase !== 'live') return state;
      const judge = ['chair', 'wing'].includes(roleOf(actorId) ?? '') || actorId === state.hostSeatId;
      if (!judge || !state.timer.anchor) return state;
      const format = getFormatConfig(state.formatId);
      const segmentIndex = clamp(state.timer.segmentIndex, 0, format.segments.length - 1);
      if (!/whip|summary|reply/i.test(format.segments[segmentIndex].name)) return state;
      const atMs = Math.max(0, Number(event.atMs) || 0);
      const elapsedMs = Math.round(timerElapsed(state.timer, atMs));
      const id = `nm-${segmentIndex}-${elapsedMs}-${actorId}`;
      if (next.newMatterFlags.some(flag => flag.id === id)) return state;
      next.newMatterFlags = [...next.newMatterFlags, {
        id, segmentIndex, atMs, elapsedMs, taggedBySeatId: actorId, note: clean(event.note, 200),
      }].slice(-40);
      return bump();
    }
    case 'flow-status': {
      if (!isBench(actorId)) return state;
      const index = next.flow.findIndex(node => node.id === event.id);
      if (index < 0 || !['open', 'answered', 'dropped', 'extended'].includes(event.status)) return state;
      next.flow[index] = { ...next.flow[index], status: event.status };
      return bump();
    }
    case 'flow-remove': {
      if (!isBench(actorId)) return state;
      const filtered = next.flow.filter(node => node.id !== event.id);
      if (filtered.length === next.flow.length) return state;
      next.flow = filtered;
      return bump();
    }
    case 'ballot':
    case 'ballot-release': {
      // Shared ballots are always released, and only the chair (or host) may
      // release. A wing judge drafts on the private panel channel instead.
      if (!isChair(actorId)) return state;
      const ballot = event.ballot;
      if (!ballot || !['proposition', 'opposition', 'tie'].includes(ballot.winner)) return state;
      const entry = ballotEntry(ballot, true);
      next.ballots = [...next.ballots.filter(existing => existing.judgeSeatId !== actorId), entry].slice(-12);
      return bump();
    }
    default:
      return state;
  }
}

const HOST_AUTHORITY_EVENTS = new Set<ClubEvent['type']>([
  'timer', 'phase', 'motion', 'format', 'role', 'ballot', 'ballot-release', 'host-transfer', 'heartbeat', 'new-matter-flag',
]);

const operationKey = (event: ClubEvent, clientId: string): string => {
  switch (event.type) {
    case 'flow-add': return `flow:add:${event.node?.id ?? ''}`;
    case 'flow-node-upsert': return `flow:node:${event.node?.id ?? ''}`;
    case 'flow-edge-link': return `flow:edge:${event.edge?.id ?? ''}`;
    case 'new-matter-flag': return `new-matter:${Math.round(Number(event.atMs) || 0)}`;
    case 'flow-status':
    case 'flow-remove': return `flow:${event.id}`;
    case 'timer': return 'timer';
    case 'host-transfer': return 'host:transfer';
    case 'heartbeat': return '';
    case 'poi-offer': return `poi:${event.poi?.id ?? ''}`;
    case 'poi-resolve': return `poi:${event.id}`;
    case 'ballot':
    case 'ballot-release': return `ballot:${clientId}`;
    case 'motion': return 'room:motion';
    case 'format': return 'room:format';
    case 'phase': return 'room:phase';
    case 'role': return `role:${event.seatId}`;
    case 'join':
    case 'leave': return `seat:${event.type === 'join' ? event.seat?.id : event.seatId}`;
    default: return '';
  }
};

/**
 * Apply one causally ordered operation. Stale or replayed packets are rejected
 * before the reducer runs:
 *  - a repeated opId is a duplicate (outbox drain can resend),
 *  - a seq not newer than that client's last seq is out of order,
 *  - a Lamport clock older than the key's last writer loses the LWW race,
 *  - a POI status transition out of a terminal state is monotonic-invalid.
 */
export function applyClubOperation(state: ClubRoundState, operation: ClubOperation, nowMonoMs: number = monotonicNow()): ClubOpResult {
  if (!state || state.schema !== CLUB_SCHEMA) return { state, applied: false, reason: 'invalid-state' };
  const opId = clean(operation?.opId, 80);
  const clientId = clean(operation?.clientId, 60);
  const lamport = Math.round(Number(operation?.lamport));
  const seq = Math.round(Number(operation?.seq));
  if (!opId || !clientId || !Number.isFinite(lamport) || !Number.isFinite(seq) || !operation.event) return { state, applied: false, reason: 'malformed-operation' };
  const event = operation.event;
  if (state.seenOps.includes(opId)) return { state, applied: false, reason: 'duplicate' };
  if (seq <= (state.clientSeqs[clientId] ?? 0)) return { state, applied: false, reason: 'stale-seq' };
  // A packet stamped with an older host epoch may not move host-owned state:
  // the seat that lost a handoff cannot write itself back in.
  const opEpoch = Number(operation.hostEpoch);
  if (Number.isFinite(opEpoch) && opEpoch < state.hostEpoch && HOST_AUTHORITY_EVENTS.has(event.type)) {
    return { state, applied: false, reason: 'stale-host' };
  }
  if (event.type !== 'join' && !state.participants.some(seat => seat.id === clientId)) return { state, applied: false, reason: 'unknown-seat' };
  if (event.type === 'poi-resolve') {
    const poi = state.pois.find(entry => entry.id === event.id);
    if (!poi) return { state, applied: false, reason: 'unknown-poi' };
    if (poi.status !== 'pending' && poi.status !== event.status) return { state, applied: false, reason: 'poi-terminal' };
  }
  const key = operationKey(event, clientId);
  const current = key ? state.clocks[key] : undefined;
  if (current && (lamport < current.lamport || (lamport === current.lamport && clientId < current.clientId))) {
    return { state, applied: false, reason: 'stale-lamport' };
  }
  const reduced = reduceClubEvent(state, event, clientId, nowMonoMs);
  if (reduced === state) return { state, applied: false, reason: 'rejected-by-reducer' };
  const next: ClubRoundState = {
    ...reduced,
    lamport: Math.max(state.lamport, lamport),
    seenOps: [...state.seenOps, opId].slice(-MAX_SEEN_OPS),
    clocks: key ? { ...state.clocks, [key]: { lamport, clientId } } : state.clocks,
    clientSeqs: { ...state.clientSeqs, [clientId]: seq },
  };
  return { state: next, applied: true, reason: '' };
}

/**
 * Defence in depth for anything rendered in a debater or spectator context:
 * unreleased legacy ballots are stripped even if a malformed snapshot smuggled
 * them into shared state. Wing drafts live only on the panel channel.
 */
export function redactClubStateFor(state: ClubRoundState, viewerRole: ClubRole): ClubRoundState {
  const panel = viewerRole === 'chair' || viewerRole === 'wing';
  if (panel) return state;
  return { ...state, ballots: state.ballots.filter(ballot => ballot.released !== false) };
}

/** Validate a state that arrived from storage or the network. */
export function sanitizeClubState(raw: unknown): ClubRoundState | null {
  if (!raw || typeof raw !== 'object') return null;
  const value = raw as Partial<ClubRoundState>;
  const roomCode = normalizeRoomCode(value.roomCode);
  if (!roomCode || value.schema !== CLUB_SCHEMA) return null;
  const participants = (Array.isArray(value.participants) ? value.participants : []).slice(0, 60).flatMap(seat => {
    if (!seat || typeof seat !== 'object') return [];
    const role = CLUB_ROLES.some(entry => entry.id === seat.role) ? seat.role : 'spectator';
    return [{
      id: clean(seat.id, 60), name: clean(seat.name, 40) || 'Debater', role,
      side: roleSide(role), joinedAtMs: Math.max(0, Number(seat.joinedAtMs) || 0), lastSeenAtMs: Math.max(0, Number(seat.lastSeenAtMs) || 0),
    }];
  }).filter(seat => seat.id);
  if (!participants.length) return null;
  const hostSeatId = participants.some(seat => seat.id === value.hostSeatId) ? String(value.hostSeatId) : participants[0].id;
  const timer = (value.timer && typeof value.timer === 'object' ? value.timer : {}) as Partial<ClubTimer>;
  const anchorRaw = timer.anchor && typeof timer.anchor === 'object' ? timer.anchor as Partial<TimerAnchor> : null;
  const anchor: TimerAnchor | undefined = anchorRaw && Number.isFinite(Number(anchorRaw.anchorServerMs))
    ? {
      anchorServerMs: Math.max(0, Number(anchorRaw.anchorServerMs)),
      elapsedAtAnchorMs: clamp(Math.round(Number(anchorRaw.elapsedAtAnchorMs) || 0), 0, 24 * 60 * 60 * 1000),
      running: Boolean(anchorRaw.running),
      speakerId: clean(anchorRaw.speakerId, 60),
      maxSeconds: clamp(Math.round(Number(anchorRaw.maxSeconds) || 0), 0, 24 * 60 * 60),
    }
    : undefined;
  return {
    schema: CLUB_SCHEMA,
    roomCode,
    motion: clean(value.motion, 300) || 'This House would hold a live club round',
    formatId: (['bp', 'wsdc', 'pf', 'ld'] as const).includes(value.formatId as ClubFormatId) ? value.formatId as ClubFormatId : 'bp',
    phase: ['lobby', 'live', 'completed'].includes(String(value.phase)) ? value.phase as ClubPhase : 'lobby',
    hostSeatId,
    participants,
    timer: {
      segmentIndex: clamp(Math.round(Number(timer.segmentIndex) || 0), 0, 40),
      running: Boolean(timer.running),
      startedAtMs: Number.isFinite(Number(timer.startedAtMs)) ? Number(timer.startedAtMs) : null,
      elapsedMs: clamp(Math.round(Number(timer.elapsedMs) || 0), 0, 24 * 60 * 60 * 1000),
      ...(anchor ? { anchor } : {}),
    },
    pois: (Array.isArray(value.pois) ? value.pois : []).slice(-40).flatMap(poi => {
      if (!poi || typeof poi !== 'object' || !['pending', 'accepted', 'declined', 'withdrawn', 'expired'].includes(String(poi.status))) return [];
      return [{
        id: clean(poi.id, 60), fromSeatId: clean(poi.fromSeatId, 60), fromLabel: clean(poi.fromLabel, 60), toSegmentIndex: clamp(Math.round(Number(poi.toSegmentIndex) || 0), 0, 40),
        status: poi.status as PoiStatus, offeredAtMs: Math.max(0, Number(poi.offeredAtMs) || 0),
        resolvedAtMs: Number.isFinite(Number(poi.resolvedAtMs)) ? Number(poi.resolvedAtMs) : null,
        ...(Number.isFinite(Number(poi.acceptedAtMs)) ? { acceptedAtMs: Math.max(0, Number(poi.acceptedAtMs)) } : {}),
        ...(Number.isFinite(Number(poi.expiresAtMs)) ? { expiresAtMs: Math.max(0, Number(poi.expiresAtMs)) } : {}),
      }];
    }).filter(poi => poi.id),
    flow: (Array.isArray(value.flow) ? value.flow : []).slice(0, 200).flatMap(node => {
      if (!node || typeof node !== 'object' || clean(node.claim, 400).length < 3) return [];
      const confidence = Number(node.confidence);
      return [{
        id: clean(node.id, 60), side: ['proposition', 'opposition', 'neutral'].includes(String(node.side)) ? node.side as ClubSide : 'neutral',
        kind: ['argument', 'rebuttal', 'extension', 'poi', 'weighing'].includes(String(node.kind)) ? node.kind as ClubFlowNode['kind'] : 'argument',
        claim: clean(node.claim, 400), warrant: clean(node.warrant, 600), impact: clean(node.impact, 400),
        status: ['open', 'answered', 'dropped', 'extended'].includes(String(node.status)) ? node.status as ClubFlowNode['status'] : 'open',
        segmentIndex: clamp(Math.round(Number(node.segmentIndex) || 0), 0, 40), authorSeatId: clean(node.authorSeatId, 60), createdAtMs: Math.max(0, Number(node.createdAtMs) || 0),
        ...(Number.isFinite(confidence) ? { confidence: clamp(confidence, 0, 1) } : {}),
        ...(clean(node.sourceUnitId, 80) ? { sourceUnitId: clean(node.sourceUnitId, 80) } : {}),
        ...(node.locked === true ? { locked: true } : {}),
      }];
    }).filter(node => node.id),
    newMatterFlags: (Array.isArray(value.newMatterFlags) ? value.newMatterFlags : []).slice(-40).flatMap(flag => {
      if (!flag || typeof flag !== 'object') return [];
      const atMs = Number(flag.atMs);
      const elapsedMs = Number(flag.elapsedMs);
      if (!Number.isFinite(atMs) || !Number.isFinite(elapsedMs)) return [];
      return [{
        id: clean(flag.id, 80) || `nm-${Math.round(elapsedMs)}`,
        segmentIndex: clamp(Math.round(Number(flag.segmentIndex) || 0), 0, 40),
        atMs: Math.max(0, atMs),
        elapsedMs: Math.max(0, elapsedMs),
        taggedBySeatId: clean(flag.taggedBySeatId, 60),
        note: clean(flag.note, 200),
      }];
    }),
    flowEdges: (Array.isArray(value.flowEdges) ? value.flowEdges : []).slice(-400).flatMap(edge => {
      if (!edge || typeof edge !== 'object') return [];
      const from = clean(edge.from, 60);
      const to = clean(edge.to, 60);
      const kind = String(edge.kind);
      if (!from || !to || from === to || !['supports', 'rebuts', 'weighs', 'concedes'].includes(kind)) return [];
      return [{ id: clean(edge.id, 80) || `edge-${from}-${to}-${kind}`, from, to, kind: kind as ClubFlowEdgeKind }];
    }),
    ballots: (Array.isArray(value.ballots) ? value.ballots : []).slice(-12).flatMap(ballot => {
      if (!ballot || typeof ballot !== 'object' || !['proposition', 'opposition', 'tie'].includes(String(ballot.winner))) return [];
      return [{
        id: clean(ballot.id, 60), judgeSeatId: clean(ballot.judgeSeatId, 60), judgeLabel: clean(ballot.judgeLabel, 60),
        winner: ballot.winner as ClubBallot['winner'], margin: Math.max(0, Number(ballot.margin) || 0), rfd: clean(ballot.rfd, 4000),
        speakerScores: (Array.isArray(ballot.speakerScores) ? ballot.speakerScores : []).slice(0, 20).map(score => ({ segmentIndex: clamp(Math.round(Number(score.segmentIndex) || 0), 0, 40), speaker: clean(score.speaker, 80), points: clamp(Math.round(Number(score.points) || 0), 0, 100), scale: clean(score.scale, 20) })),
        updatedAtMs: Math.max(0, Number(ballot.updatedAtMs) || 0),
      }];
    }).filter(ballot => ballot.id),
    revision: Math.max(1, Math.round(Number(value.revision) || 1)),
    updatedAtMs: Math.max(0, Number(value.updatedAtMs) || 0),
    lamport: Math.max(0, Math.round(Number(value.lamport) || 0)),
    seenOps: (Array.isArray(value.seenOps) ? value.seenOps : []).slice(-MAX_SEEN_OPS).map(entry => clean(entry, 80)).filter(Boolean),
    clocks: value.clocks && typeof value.clocks === 'object'
      ? Object.fromEntries(Object.entries(value.clocks).slice(0, 300).flatMap(([key, clock]) => {
        if (!clock || typeof clock !== 'object') return [];
        return [[clean(key, 100), { lamport: Math.max(0, Math.round(Number(clock.lamport) || 0)), clientId: clean(clock.clientId, 60) }]];
      }))
      : {},
    clientSeqs: value.clientSeqs && typeof value.clientSeqs === 'object'
      ? Object.fromEntries(Object.entries(value.clientSeqs).slice(0, 100).map(([key, seq]) => [clean(key, 60), Math.max(0, Math.round(Number(seq) || 0))]))
      : {},
    createdAtMs: Math.max(0, Number(value.createdAtMs) || Number(value.updatedAtMs) || 0),
    lastActivityMs: Math.max(0, Number(value.lastActivityMs) || Number(value.updatedAtMs) || 0),
    hostEpoch: Math.max(0, Math.round(Number(value.hostEpoch) || 0)),
    // A monotonic reading is only meaningful inside the page that took it.
    lastHostHeartbeatMonoMs: 0,
  };
}

/** An inactive room expires after ROOM_TTL_MS; callers prune before joining. */
export function isRoomExpired(state: ClubRoundState, nowMs = Date.now()): boolean {
  return nowMs - Math.max(state.lastActivityMs, state.updatedAtMs) > ROOM_TTL_MS;
}

export type RateBucket = { count: number; resetAtMs: number };

/** Sliding-window token bucket used for room creation and join attempts. */
export function consumeRateLimit(bucket: RateBucket | null, limit: number, windowMs: number, nowMs = Date.now()): { allowed: boolean; bucket: RateBucket; retryAfterMs: number } {
  const current = bucket && bucket.resetAtMs > nowMs ? bucket : { count: 0, resetAtMs: nowMs + windowMs };
  if (current.count >= limit) return { allowed: false, bucket: current, retryAfterMs: Math.max(0, current.resetAtMs - nowMs) };
  return { allowed: true, bucket: { count: current.count + 1, resetAtMs: current.resetAtMs }, retryAfterMs: 0 };
}

/** Exponential backoff with jitter, capped at 15 seconds. */
export function reconnectDelay(attempt: number, random: () => number = Math.random): number {
  const base = Math.min(15_000, 500 * 2 ** Math.max(0, Math.min(6, Math.round(attempt))));
  return Math.min(15_000, Math.round(base * (0.75 + Math.max(0, Math.min(1, random())) * 0.5)));
}

// ---- Persistence and the write-through outbox --------------------------------

export const clubStorage = (storageOverride?: StorageLike | null) => new ResilientStorage({ namespace: 'verdict-club', schemaVersion: 1, storage: storageOverride });

export function saveClubRound(state: ClubRoundState, storageOverride?: StorageLike | null): boolean {
  return clubStorage(storageOverride).write(`room:${state.roomCode}`, state).ok;
}

export function loadClubRound(roomCode: string, storageOverride?: StorageLike | null): ClubRoundState | null {
  const code = normalizeRoomCode(roomCode);
  if (!code) return null;
  const storage = clubStorage(storageOverride);
  const state = sanitizeClubState(storage.read<unknown>(`room:${code}`, null).data);
  if (state && isRoomExpired(state)) { storage.remove(`room:${code}`); return null; }
  return state;
}

/** Drop every inactive room from local storage; returns the removed codes. */
export function pruneExpiredRooms(storageOverride?: StorageLike | null, nowMs = Date.now()): string[] {
  const storage = clubStorage(storageOverride);
  const removed: string[] = [];
  for (const key of storage.keys()) {
    if (!key.startsWith('room:')) continue;
    const state = sanitizeClubState(storage.read<unknown>(key, null).data);
    if (state && isRoomExpired(state, nowMs)) { storage.remove(key); removed.push(state.roomCode); }
  }
  return removed;
}

/** Queue an event while the transport is down; drain it on reconnect. */
export function queueClubEvent(roomCode: string, event: ClubEvent, storageOverride?: StorageLike | null): void {
  const code = normalizeRoomCode(roomCode);
  if (!code) return;
  clubStorage(storageOverride).queueOutbox('club-event', { roomCode: code, event }, `club-${code}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`);
}

export async function drainClubEvents(send: (event: ClubEvent, roomCode: string) => Promise<boolean>, storageOverride?: StorageLike | null): Promise<{ sent: number; failed: number; remaining: number }> {
  const storage = clubStorage(storageOverride);
  const result = await storage.drainOutbox(async task => {
    if (task.kind !== 'club-event') return true;
    const payload = task.payload as { roomCode?: string; event?: ClubEvent };
    if (!payload?.roomCode || !payload.event) return true;
    return send(payload.event, payload.roomCode);
  });
  return { sent: result.sent, failed: result.failed, remaining: result.remaining };
}

/**
 * Queue a whole operation, not just its event: the opId survives the round
 * trip, so a resend after reconnect is deduplicated by the reducer instead of
 * duplicating a flow card.
 */
export function queueClubOperation(roomCode: string, operation: ClubOperation, storageOverride?: StorageLike | null): void {
  const code = normalizeRoomCode(roomCode);
  if (!code || !operation?.opId) return;
  clubStorage(storageOverride).queueOutbox('club-operation', { roomCode: code, operation }, `club-${code}-${operation.opId}`);
}

export async function drainClubOperations(send: (operation: ClubOperation, roomCode: string) => Promise<boolean>, storageOverride?: StorageLike | null): Promise<{ sent: number; failed: number; remaining: number }> {
  const storage = clubStorage(storageOverride);
  const result = await storage.drainOutbox(async task => {
    if (task.kind !== 'club-operation') return true;
    const payload = task.payload as { roomCode?: string; operation?: ClubOperation };
    if (!payload?.roomCode || !payload.operation) return true;
    return send(payload.operation, payload.roomCode);
  });
  return { sent: result.sent, failed: result.failed, remaining: result.remaining };
}

// ---- In-flight operations (ACK retention) -----------------------------------
// The outbox deletes a task as soon as the socket accepts it. That is not a
// proof of delivery: a receiver can miss the broadcast forever. Sent
// operations therefore stay in a bounded in-flight list until a snapshot's
// seenOps (a cumulative ACK) or a stale-seq rejection releases them.

const INFLIGHT_LIMIT = 200;
const inflightKey = (code: string) => `inflight:${code}`;

const isOperation = (value: unknown): value is ClubOperation => {
  const entry = value as Partial<ClubOperation> | null;
  return Boolean(entry) && typeof entry?.opId === 'string' && typeof entry?.clientId === 'string'
    && Number.isFinite(entry?.seq) && Number.isFinite(entry?.lamport) && Boolean(entry?.event);
};

export function readInflightOperations(roomCode: string, storageOverride?: StorageLike | null): ClubOperation[] {
  const code = normalizeRoomCode(roomCode);
  if (!code) return [];
  const saved = clubStorage(storageOverride).read<unknown>(inflightKey(code), []).data;
  return Array.isArray(saved) ? saved.filter(isOperation).slice(-INFLIGHT_LIMIT) : [];
}

/** Retain a sent operation until it is acknowledged; duplicate opIds are ignored. */
export function addInflightOperation(roomCode: string, operation: ClubOperation, storageOverride?: StorageLike | null): void {
  const code = normalizeRoomCode(roomCode);
  if (!code || !isOperation(operation)) return;
  const current = readInflightOperations(code, storageOverride);
  if (current.some(entry => entry.opId === operation.opId)) return;
  clubStorage(storageOverride).write(inflightKey(code), [...current, operation].slice(-INFLIGHT_LIMIT));
}

/** Drop acknowledged operations; returns the ones that were released. */
export function acknowledgeInflightOperations(roomCode: string, acknowledged: Iterable<string>, storageOverride?: StorageLike | null): ClubOperation[] {
  const code = normalizeRoomCode(roomCode);
  if (!code) return [];
  const { keep, drop } = acknowledgeOutbox(readInflightOperations(code, storageOverride), acknowledged);
  if (drop.length) clubStorage(storageOverride).write(inflightKey(code), keep);
  return drop;
}

/**
 * Merge an authoritative snapshot with unacknowledged local operations.
 *
 * A snapshot can be newer than our local state yet older than an operation we
 * already sent. Re-applying the in-flight op keeps the optimistic change; ops
 * the snapshot already contains (or has superseded by seq) are acknowledged
 * and dropped. Nothing is ever lost by adopting a snapshot.
 */
export function mergeInflightIntoSnapshot(snapshot: ClubRoundState, inflight: ClubOperation[]): { state: ClubRoundState; acknowledged: string[] } {
  let state = snapshot;
  const acknowledged = new Set<string>(snapshot.seenOps);
  for (const operation of Array.isArray(inflight) ? inflight.filter(isOperation) : []) {
    const result = applyClubOperation(state, operation);
    if (result.applied) state = result.state;
    else if (result.reason === 'stale-seq' || result.reason === 'duplicate') acknowledged.add(operation.opId);
  }
  return { state, acknowledged: [...acknowledged] };
}

// ---- Transports --------------------------------------------------------------

export type ClubTransportStatus = 'connecting' | 'connected' | 'offline';
export type ClubTransport = {
  kind: 'local' | 'supabase';
  send(message: ClubMessage): void;
  /** Judge-only channel: ballots here never touch the main room feed. */
  sendPanel?(message: ClubPanelMessage): void;
  close(): void;
  status(): ClubTransportStatus;
};

export type ClubTransportOptions = {
  panel?: boolean;
  onPanel?: (message: ClubPanelMessage) => void;
  /**
   * Database round that authorizes the private judge channel. Without it the
   * panel fails closed: drafts stay local instead of riding a public topic.
   */
  roundId?: string;
  /** Reports why the private panel channel is unavailable (never the payload). */
  onPanelBlocked?: (reason: string) => void;
};

/** A Supabase private channel is only as private as its RLS-authorized topic. */
const panelTopicFor = (roundId: string | undefined): string =>
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(roundId ?? '')) ? `club-panel:${roundId}` : '';

/** Validate a private panel ballot before it can be stored or released. */
export function sanitizePanelBallot(raw: unknown): ClubPanelBallot | null {
  if (!raw || typeof raw !== 'object') return null;
  const value = raw as Partial<ClubPanelBallot>;
  if (!['proposition', 'opposition', 'tie'].includes(String(value.winner))) return null;
  return {
    id: clean(value.id, 60) || 'panel-ballot',
    judgeSeatId: clean(value.judgeSeatId, 60),
    judgeLabel: clean(value.judgeLabel, 60) || 'Judge',
    winner: value.winner as ClubBallot['winner'],
    margin: Number.isFinite(Number(value.margin)) ? Math.max(0, Math.round(Number(value.margin) * 1000) / 1000) : 0,
    rfd: clean(value.rfd, 4000),
    speakerScores: (Array.isArray(value.speakerScores) ? value.speakerScores : []).slice(0, 20).map(score => ({
      segmentIndex: clamp(Math.round(Number(score.segmentIndex) || 0), 0, 40),
      speaker: clean(score.speaker, 80),
      points: clamp(Math.round(Number(score.points) || 0), 0, 100),
      scale: clean(score.scale, 20),
    })),
    updatedAtMs: Math.max(0, Number(value.updatedAtMs) || Date.now()),
    status: value.status === 'submitted' ? 'submitted' : 'draft',
    submittedBy: clean(value.submittedBy, 60),
  };
}

export function parsePanelMessage(raw: unknown, roomCode: string): ClubPanelMessage | null {
  if (!raw || typeof raw !== 'object') return null;
  const value = raw as Partial<ClubPanelMessage>;
  if (value.kind !== 'panel-ballot' || normalizeRoomCode(value.roomCode) !== roomCode || !value.senderId) return null;
  const ballot = sanitizePanelBallot(value.ballot);
  if (!ballot) return null;
  return { kind: 'panel-ballot', roomCode, senderId: String(value.senderId), ballot, sentAtMs: Number(value.sentAtMs) || Date.now() };
}

const messageKey = (message: ClubMessage): string => {
  const detail = (() => {
    switch (message.kind) {
      case 'event': return message.event.type;
      case 'operation': return message.operation.opId;
      case 'ack': return message.opIds.join(',');
      case 'sync-request': return message.reason;
      case 'heartbeat': return `${message.heartbeat.hostEpoch}:${message.heartbeat.seq}:${message.heartbeat.merkleRoot}`;
      case 'snapshot': return String(message.state.revision);
      default: return '';
    }
  })();
  return `${message.kind}-${message.sentAtMs}-${message.senderId}-${detail}`;
};

const parseMessage = (raw: unknown, roomCode: string): ClubMessage | null => {
  if (!raw || typeof raw !== 'object') return null;
  const value = raw as Partial<ClubMessage>;
  if (value.schema !== CLUB_SCHEMA || normalizeRoomCode(value.roomCode) !== roomCode || !value.senderId) return null;
  if (value.kind === 'snapshot') {
    const state = sanitizeClubState((value as { state?: unknown }).state);
    return state ? { schema: CLUB_SCHEMA, roomCode, kind: 'snapshot', senderId: String(value.senderId), state, sentAtMs: Number(value.sentAtMs) || Date.now() } : null;
  }
  if (value.kind === 'event' && value.event && typeof value.event.type === 'string') {
    return { schema: CLUB_SCHEMA, roomCode, kind: 'event', senderId: String(value.senderId), event: value.event, sentAtMs: Number(value.sentAtMs) || Date.now() };
  }
  if (value.kind === 'operation' && value.operation && typeof value.operation === 'object') {
    const operation = value.operation as ClubOperation;
    // A client may only act as its own seat.
    if (operation.clientId !== value.senderId) return null;
    if (!clean(operation.opId, 80) || !Number.isFinite(Number(operation.seq)) || !Number.isFinite(Number(operation.lamport)) || !operation.event) return null;
    return { schema: CLUB_SCHEMA, roomCode, kind: 'operation', senderId: String(value.senderId), operation, sentAtMs: Number(value.sentAtMs) || Date.now() };
  }
  if (value.kind === 'ack') {
    const raw = (value as { opIds?: unknown }).opIds;
    const opIds = (Array.isArray(raw) ? raw : []).filter((id): id is string => typeof id === 'string' && id.length > 0 && id.length <= 80).slice(0, 50);
    if (!opIds.length) return null;
    return { schema: CLUB_SCHEMA, roomCode, kind: 'ack', senderId: String(value.senderId), opIds, sentAtMs: Number(value.sentAtMs) || Date.now() };
  }
  if (value.kind === 'heartbeat') {
    const raw = (value as { heartbeat?: Partial<DigestHeartbeat> }).heartbeat;
    if (!raw || typeof raw !== 'object' || !raw.bucketHashes || typeof raw.bucketHashes !== 'object') return null;
    const merkleRoot = clean(raw.merkleRoot, 40);
    if (!merkleRoot) return null;
    const bucketHashes = Object.fromEntries(
      (['cards', 'speakers', 'timer', 'ballotsMeta'] as const).flatMap(bucket => {
        const hash = clean((raw.bucketHashes as Record<string, unknown>)[bucket], 40);
        return hash ? [[bucket, hash]] : [];
      }),
    ) as DigestHeartbeat['bucketHashes'];
    return {
      schema: CLUB_SCHEMA, roomCode, kind: 'heartbeat', senderId: String(value.senderId),
      heartbeat: {
        roomCode, seq: Math.max(0, Math.round(Number(raw.seq) || 0)), merkleRoot, bucketHashes,
        hostEpoch: Math.max(0, Math.round(Number(raw.hostEpoch) || 0)),
        opCount: Math.max(0, Math.round(Number(raw.opCount) || 0)),
        cardCount: Math.max(0, Math.round(Number(raw.cardCount) || 0)),
        sentAtMs: Number(raw.sentAtMs) || Date.now(),
      },
      sentAtMs: Number(value.sentAtMs) || Date.now(),
    };
  }
  if (value.kind === 'sync-request') {
    return { schema: CLUB_SCHEMA, roomCode, kind: 'sync-request', senderId: String(value.senderId), reason: clean((value as { reason?: unknown }).reason, 40), sentAtMs: Number(value.sentAtMs) || Date.now() };
  }
  return null;
};

/**
 * Same-browser transport: BroadcastChannel between tabs, with a localStorage
 * storage-event fallback. Tests run the reducer directly; this keeps the room
 * alive in a browser that has no Supabase session.
 */
export function createLocalClubTransport(roomCode: string, onMessage: (message: ClubMessage) => void, options: ClubTransportOptions = {}): ClubTransport {
  const code = normalizeRoomCode(roomCode);
  const seen = new Set<string>();
  const deliver = (raw: unknown) => {
    const message = parseMessage(raw, code);
    if (!message) return;
    const key = messageKey(message);
    if (seen.has(key)) return;
    seen.add(key);
    if (seen.size > 400) seen.delete(seen.values().next().value as string);
    onMessage(message);
  };
  let channel: BroadcastChannel | null = null;
  try { channel = typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel(`verdict-club:${code}`) : null; } catch { channel = null; }
  // Node's BroadcastChannel keeps the event loop alive; browsers have no unref.
  (channel as (BroadcastChannel & { unref?: () => void }) | null)?.unref?.();
  const onChannel = (event: MessageEvent) => deliver(event.data);
  if (channel) channel.addEventListener('message', onChannel);
  const wireKey = `verdict-club:${code}:wire`;
  const onStorage = (event: StorageEvent) => { if (event.key === wireKey && event.newValue) { try { deliver(JSON.parse(event.newValue)); } catch { /* ignore */ } } };
  if (typeof window !== 'undefined') window.addEventListener('storage', onStorage);
  // Judge-only side channel. Debaters and spectators never open it, so a wing
  // draft physically never reaches their tab.
  let panelChannel: BroadcastChannel | null = null;
  const onPanel = (event: MessageEvent) => {
    const message = parsePanelMessage(event.data, code);
    if (message) options.onPanel?.(message);
  };
  if (options.panel) {
    try { panelChannel = typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel(`verdict-club:${code}:panel`) : null; } catch { panelChannel = null; }
    (panelChannel as (BroadcastChannel & { unref?: () => void }) | null)?.unref?.();
    if (panelChannel) panelChannel.addEventListener('message', onPanel);
  }
  return {
    kind: 'local',
    send(message) {
      const envelope = { ...message, schema: CLUB_SCHEMA, roomCode: code };
      try { channel?.postMessage(envelope); } catch { /* closed */ }
      try { localStorage.setItem(wireKey, JSON.stringify(envelope)); } catch { /* blocked */ }
      deliver(envelope);
    },
    sendPanel(message) {
      try { panelChannel?.postMessage({ ...message, roomCode: code }); } catch { /* closed */ }
    },
    close() {
      if (channel) { channel.removeEventListener('message', onChannel); channel.close(); channel = null; }
      if (panelChannel) { panelChannel.removeEventListener('message', onPanel); panelChannel.close(); panelChannel = null; }
      if (typeof window !== 'undefined') window.removeEventListener('storage', onStorage);
    },
    status: () => 'connected',
  };
}

/**
 * Total order for room snapshots: revision, then seated participants, then
 * freshness. It prevents a cold joiner's empty fork from replacing a real room.
 */
export function preferSnapshot(current: ClubRoundState, incoming: ClubRoundState): boolean {
  if (!current || !incoming) return false;
  // A provisional cold join has no host and always yields to a real room.
  if (!current.hostSeatId && incoming.hostSeatId) return true;
  // Epoch fencing outranks revision: a stale host's snapshot can never win.
  const currentEpoch = Math.max(0, Math.round(Number(current.hostEpoch) || 0));
  const incomingEpoch = Math.max(0, Math.round(Number(incoming.hostEpoch) || 0));
  if (incomingEpoch !== currentEpoch) return incomingEpoch > currentEpoch;
  if (incoming.revision !== current.revision) return incoming.revision > current.revision;
  if (incoming.participants.length !== current.participants.length) return incoming.participants.length > current.participants.length;
  return incoming.updatedAtMs > current.updatedAtMs;
}

// Debug surface for the reconnection audit: it counts live Supabase channels,
// never payloads. Exposed on window by ClubRoom in every environment.
const activeRealtimeChannels = new Set<string>();
export function realtimeChannelStats(): { active: number; topics: string[] } {
  return { active: activeRealtimeChannels.size, topics: [...activeRealtimeChannels].sort() };
}

type RealtimeChannelLike = {
  on(type: string, filter: Record<string, unknown>, callback: (payload: unknown) => void): RealtimeChannelLike;
  subscribe(callback?: (status: string) => void): unknown;
  send(payload: unknown): Promise<unknown>;
  unsubscribe(): Promise<unknown>;
  presenceState(): Record<string, unknown[]>;
  track?(payload: Record<string, unknown>): Promise<unknown>;
};
type RealtimeClientLike = { channel(name: string, options?: Record<string, unknown>): RealtimeChannelLike };

/**
 * Supabase Realtime broadcast for one round. The channel is unsubscribed in
 * close(); callers run that in their effect cleanup so a navigation cannot
 * leave a socket subscribed.
 */
export function createSupabaseClubTransport(client: RealtimeClientLike, roomCode: string, onMessage: (message: ClubMessage) => void, onStatus: (status: ClubTransportStatus, presenceCount?: number) => void, senderId: string, options: ClubTransportOptions = {}): ClubTransport {
  const code = normalizeRoomCode(roomCode);
  let status: ClubTransportStatus = 'connecting';
  let ready = false;
  let panelReady = false;
  const pending: ClubMessage[] = [];
  const panelPending: ClubPanelMessage[] = [];
  let roomChannel: RealtimeChannelLike | null = null;
  let closed = false;
  let attempt = 0;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  // Judge drafts never travel on a public topic. A private channel is
  // authorized by realtime.messages RLS against the round's judge seats; with
  // no database round there is nothing to authorize against, so we fail closed.
  const panelTopic = panelTopicFor(options.roundId);
  const panelChannel = options.panel && panelTopic
    ? client.channel(panelTopic, { config: { private: true, broadcast: { self: false }, presence: { key: senderId } } })
    : null;
  activeRealtimeChannels.add(`club-room:${code}`);
  if (panelChannel) activeRealtimeChannels.add(panelTopic);
  if (options.panel && !panelChannel) options.onPanelBlocked?.('A private judge channel needs a database round id.');
  if (panelChannel) {
    panelChannel
      .on('broadcast', { event: 'club-panel' }, payload => {
        const raw = payload && typeof payload === 'object' ? (payload as { payload?: unknown }).payload : null;
        const message = parsePanelMessage(raw, code);
        if (message) options.onPanel?.(message);
      })
      .subscribe(nextStatus => {
        if (nextStatus !== 'SUBSCRIBED') {
          if (nextStatus === 'CHANNEL_ERROR' || nextStatus === 'TIMED_OUT' || nextStatus === 'CLOSED') {
            // RLS rejected the subscription (or the socket died): drop queued
            // drafts rather than retrying them forever in memory.
            panelReady = false;
            panelPending.length = 0;
            options.onPanelBlocked?.('The private judge channel was rejected.');
          }
          return;
        }
        panelReady = true;
        for (const message of panelPending.splice(0)) {
          void panelChannel.send({ type: 'broadcast', event: 'club-panel', payload: { ...message, roomCode: code } }).catch(() => {});
        }
      });
  }
  const wire = (message: ClubMessage) => {
    void roomChannel?.send({ type: 'broadcast', event: 'club-message', payload: { ...message, schema: CLUB_SCHEMA, roomCode: code } }).catch(() => {
      status = 'offline';
      scheduleReconnect();
    });
  };
  // A dropped WebSocket does not rejoin by itself: unsubscribe the dead
  // channel and open a fresh one with bounded backoff. The channel registry
  // is keyed by topic, so five drops still count as one active channel.
  const scheduleReconnect = (): void => {
    if (closed || reconnectTimer) return;
    const delay = reconnectDelay(attempt);
    attempt += 1;
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      if (closed) return;
      const dead = roomChannel;
      roomChannel = null;
      void dead?.unsubscribe().finally(() => {
        if (!closed) openRoom();
      });
    }, delay);
  };
  const openRoom = (): void => {
    const next = client.channel(`club-room:${code}`, { config: { broadcast: { self: false }, presence: { key: senderId } } });
    roomChannel = next;
    next
      .on('broadcast', { event: 'club-message' }, payload => {
        const raw = payload && typeof payload === 'object' ? (payload as { payload?: unknown }).payload : null;
        const message = parseMessage(raw, code);
        if (message) onMessage(message);
      })
      .on('presence', { event: 'sync' }, () => onStatus(status, Object.keys(next.presenceState()).length))
      .subscribe(nextStatus => {
        if (closed || roomChannel !== next) return;
        if (nextStatus === 'SUBSCRIBED') {
          attempt = 0;
          status = 'connected';
          ready = true;
          void next.track?.({ seatId: senderId, onlineAt: Date.now() });
          for (const message of pending.splice(0)) wire(message);
          onStatus(status);
          return;
        }
        ready = false;
        status = nextStatus === 'CLOSED' || nextStatus === 'CHANNEL_ERROR' || nextStatus === 'TIMED_OUT' ? 'offline' : 'connecting';
        onStatus(status);
        if (status === 'offline') scheduleReconnect();
      });
  };
  openRoom();
  return {
    kind: 'supabase',
    send(message) {
      // Sends before SUBSCRIBED are queued, not lost: the join + snapshot must
      // land once the socket is ready.
      if (!ready) { pending.push(message); return; }
      wire(message);
    },
    sendPanel(message) {
      if (!panelChannel) { options.onPanelBlocked?.('No private judge channel is available.'); return; }
      if (!panelReady) { if (panelPending.length < 50) panelPending.push(message); return; }
      void panelChannel.send({ type: 'broadcast', event: 'club-panel', payload: { ...message, roomCode: code } }).catch(() => {});
    },
    close() {
      closed = true;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      reconnectTimer = null;
      activeRealtimeChannels.delete(`club-room:${code}`);
      if (panelChannel) activeRealtimeChannels.delete(panelTopic);
      void roomChannel?.unsubscribe();
      roomChannel = null;
      if (panelChannel) void panelChannel.unsubscribe();
    },
    status: () => status,
  };
}
