// Real-time club rounds. The reducer is pure and clock-injected, so the UI and
// the tests replay exactly the same events. Two transports carry those events:
// Supabase Realtime broadcast when a session exists, and a same-browser
// BroadcastChannel otherwise, so a room still works offline or before sign-in.
// Every state change is written through ResilientStorage and queued in its
// outbox while the transport is down.

import { getFormatConfig } from './timers';
import { ResilientStorage, type StorageLike } from './resilientStorage';

export const CLUB_SCHEMA = 1;
export const ROOM_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export const ROOM_CODE_LENGTH = 6;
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
};

export type ClubPoi = {
  id: string;
  fromSeatId: string;
  fromLabel: string;
  toSegmentIndex: number;
  status: PoiStatus;
  offeredAtMs: number;
  resolvedAtMs: number | null;
};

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
  ballots: ClubBallot[];
  revision: number;
  updatedAtMs: number;
};

export type ClubEvent =
  | { type: 'join'; seat: ClubSeat }
  | { type: 'leave'; seatId: string }
  | { type: 'role'; seatId: string; role: ClubRole }
  | { type: 'motion'; motion: string }
  | { type: 'format'; formatId: ClubFormatId }
  | { type: 'phase'; phase: ClubPhase }
  | { type: 'timer'; action: 'start' | 'pause' | 'reset' | 'next' | 'previous'; atMs: number }
  | { type: 'poi-offer'; poi: ClubPoi }
  | { type: 'poi-resolve'; id: string; status: PoiStatus; atMs: number }
  | { type: 'flow-add'; node: ClubFlowNode }
  | { type: 'flow-status'; id: string; status: ClubFlowNode['status'] }
  | { type: 'flow-remove'; id: string }
  | { type: 'ballot'; ballot: ClubBallot };

export type ClubMessage =
  | { schema: number; roomCode: string; kind: 'event'; senderId: string; event: ClubEvent; sentAtMs: number }
  | { schema: number; roomCode: string; kind: 'snapshot'; senderId: string; state: ClubRoundState; sentAtMs: number };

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
    ballots: [],
    revision: 1,
    updatedAtMs: Date.now(),
  };
}

export function timerElapsed(timer: ClubTimer, nowMs: number): number {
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

/**
 * Apply one event. Illegal actions return the same state object, so callers can
 * compare identity to know whether anything changed.
 */
export function reduceClubEvent(state: ClubRoundState, event: ClubEvent, actorId: string): ClubRoundState {
  if (!state || state.schema !== CLUB_SCHEMA || !event || typeof event !== 'object') return state;
  const next = { ...state, participants: [...state.participants], pois: [...state.pois], flow: [...state.flow], ballots: [...state.ballots], timer: { ...state.timer } };
  const bump = () => { next.revision = state.revision + 1; next.updatedAtMs = Math.max(Date.now(), state.updatedAtMs + 1); return next; };
  switch (event.type) {
    case 'join': {
      const seat = event.seat;
      if (!seat || typeof seat.id !== 'string' || seat.id.length > 60) return state;
      const existing = next.participants.findIndex(entry => entry.id === seat.id);
      if (existing >= 0) next.participants[existing] = { ...next.participants[existing], ...seat, lastSeenAtMs: Math.max(next.participants[existing].lastSeenAtMs, seat.lastSeenAtMs) };
      else next.participants.push({ ...seat, name: clean(seat.name, 40) || 'Debater' });
      return bump();
    }
    case 'leave': {
      if (!next.participants.some(seat => seat.id === event.seatId)) return state;
      next.participants = next.participants.filter(seat => seat.id !== event.seatId);
      return bump();
    }
    case 'role': {
      if (!CLUB_ROLES.some(entry => entry.id === event.role)) return state;
      const index = next.participants.findIndex(seat => seat.id === event.seatId);
      if (index < 0) return state;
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
      if (event.action === 'start') {
        if (next.timer.running) return state;
        next.timer = { ...next.timer, running: true, startedAtMs: event.atMs };
      } else if (event.action === 'pause') {
        if (!next.timer.running) return state;
        next.timer = { ...next.timer, running: false, elapsedMs: timerElapsed(state.timer, event.atMs), startedAtMs: null };
      } else if (event.action === 'reset') {
        next.timer = { segmentIndex: 0, running: false, startedAtMs: null, elapsedMs: 0 };
      } else {
        const delta = event.action === 'next' ? 1 : -1;
        const segmentIndex = clamp(state.timer.segmentIndex + delta, 0, format.segments.length - 1);
        if (segmentIndex === state.timer.segmentIndex) return state;
        next.timer = { segmentIndex, running: false, startedAtMs: null, elapsedMs: 0 };
        next.pois = next.pois.map(poi => poi.status === 'pending' ? { ...poi, status: 'expired', resolvedAtMs: event.atMs } : poi);
      }
      return bump();
    }
    case 'poi-offer': {
      const poi = event.poi;
      if (!poi || state.phase !== 'live' || !seatById(state, actorId)) return state;
      if (next.pois.filter(entry => entry.status === 'pending').length >= 2) return state;
      if (next.pois.some(entry => entry.status === 'pending' && entry.fromSeatId === poi.fromSeatId)) return state;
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
      if (!['accepted', 'declined', 'withdrawn', 'expired'].includes(event.status)) return state;
      const index = next.pois.findIndex(poi => poi.id === event.id && poi.status === 'pending');
      if (index < 0) return state;
      next.pois[index] = { ...next.pois[index], status: event.status, resolvedAtMs: event.atMs };
      return bump();
    }
    case 'flow-add': {
      const node = event.node;
      if (!node || !seatById(state, actorId)) return state;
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
    case 'flow-status': {
      if (!seatById(state, actorId)) return state;
      const index = next.flow.findIndex(node => node.id === event.id);
      if (index < 0 || !['open', 'answered', 'dropped', 'extended'].includes(event.status)) return state;
      next.flow[index] = { ...next.flow[index], status: event.status };
      return bump();
    }
    case 'flow-remove': {
      if (!seatById(state, actorId)) return state;
      const filtered = next.flow.filter(node => node.id !== event.id);
      if (filtered.length === next.flow.length) return state;
      next.flow = filtered;
      return bump();
    }
    case 'ballot': {
      if (!canManage(state, actorId) && seatById(state, actorId)?.role !== 'chair') return state;
      const ballot = event.ballot;
      if (!ballot || !['proposition', 'opposition', 'tie'].includes(ballot.winner)) return state;
      const entry: ClubBallot = {
        ...ballot,
        id: clean(ballot.id, 60) || `ballot-${actorId}`,
        judgeSeatId: actorId,
        judgeLabel: clean(ballot.judgeLabel, 60) || seatById(state, actorId)?.name || 'Judge',
        margin: Number.isFinite(ballot.margin) ? Math.max(0, Math.round(ballot.margin * 1000) / 1000) : 0,
        rfd: clean(ballot.rfd, 4000),
        speakerScores: Array.isArray(ballot.speakerScores) ? ballot.speakerScores.slice(0, 20).map(score => ({
          segmentIndex: clamp(Math.round(Number(score.segmentIndex) || 0), 0, 40),
          speaker: clean(score.speaker, 80),
          points: clamp(Math.round(Number(score.points) || 0), 0, 100),
          scale: clean(score.scale, 20),
        })) : [],
        updatedAtMs: Math.max(0, Number(ballot.updatedAtMs) || Date.now()),
      };
      next.ballots = [...next.ballots.filter(existing => existing.judgeSeatId !== actorId), entry].slice(-12);
      return bump();
    }
    default:
      return state;
  }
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
    },
    pois: (Array.isArray(value.pois) ? value.pois : []).slice(-40).flatMap(poi => {
      if (!poi || typeof poi !== 'object' || !['pending', 'accepted', 'declined', 'withdrawn', 'expired'].includes(String(poi.status))) return [];
      return [{ id: clean(poi.id, 60), fromSeatId: clean(poi.fromSeatId, 60), fromLabel: clean(poi.fromLabel, 60), toSegmentIndex: clamp(Math.round(Number(poi.toSegmentIndex) || 0), 0, 40), status: poi.status as PoiStatus, offeredAtMs: Math.max(0, Number(poi.offeredAtMs) || 0), resolvedAtMs: Number.isFinite(Number(poi.resolvedAtMs)) ? Number(poi.resolvedAtMs) : null }];
    }).filter(poi => poi.id),
    flow: (Array.isArray(value.flow) ? value.flow : []).slice(0, 200).flatMap(node => {
      if (!node || typeof node !== 'object' || clean(node.claim, 400).length < 3) return [];
      return [{
        id: clean(node.id, 60), side: ['proposition', 'opposition', 'neutral'].includes(String(node.side)) ? node.side as ClubSide : 'neutral',
        kind: ['argument', 'rebuttal', 'extension', 'poi', 'weighing'].includes(String(node.kind)) ? node.kind as ClubFlowNode['kind'] : 'argument',
        claim: clean(node.claim, 400), warrant: clean(node.warrant, 600), impact: clean(node.impact, 400),
        status: ['open', 'answered', 'dropped', 'extended'].includes(String(node.status)) ? node.status as ClubFlowNode['status'] : 'open',
        segmentIndex: clamp(Math.round(Number(node.segmentIndex) || 0), 0, 40), authorSeatId: clean(node.authorSeatId, 60), createdAtMs: Math.max(0, Number(node.createdAtMs) || 0),
      }];
    }).filter(node => node.id),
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
  };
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
  return sanitizeClubState(clubStorage(storageOverride).read<unknown>(`room:${code}`, null).data);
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

// ---- Transports --------------------------------------------------------------

export type ClubTransportStatus = 'connecting' | 'connected' | 'offline';
export type ClubTransport = {
  kind: 'local' | 'supabase';
  send(message: ClubMessage): void;
  close(): void;
  status(): ClubTransportStatus;
};

const messageKey = (message: ClubMessage): string => `${message.kind}-${message.sentAtMs}-${message.senderId}-${message.kind === 'event' ? message.event.type : message.state.revision}`;

const parseMessage = (raw: unknown, roomCode: string): ClubMessage | null => {
  if (!raw || typeof raw !== 'object') return null;
  const value = raw as Partial<ClubMessage>;
  if (value.schema !== CLUB_SCHEMA || normalizeRoomCode(value.roomCode) !== roomCode || !value.senderId) return null;
  if (value.kind === 'snapshot') {
    const state = sanitizeClubState(value.state);
    return state ? { schema: CLUB_SCHEMA, roomCode, kind: 'snapshot', senderId: String(value.senderId), state, sentAtMs: Number(value.sentAtMs) || Date.now() } : null;
  }
  if (value.kind === 'event' && value.event && typeof value.event.type === 'string') {
    return { schema: CLUB_SCHEMA, roomCode, kind: 'event', senderId: String(value.senderId), event: value.event, sentAtMs: Number(value.sentAtMs) || Date.now() };
  }
  return null;
};

/**
 * Same-browser transport: BroadcastChannel between tabs, with a localStorage
 * storage-event fallback. Tests run the reducer directly; this keeps the room
 * alive in a browser that has no Supabase session.
 */
export function createLocalClubTransport(roomCode: string, onMessage: (message: ClubMessage) => void): ClubTransport {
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
  const onChannel = (event: MessageEvent) => deliver(event.data);
  if (channel) channel.addEventListener('message', onChannel);
  const wireKey = `verdict-club:${code}:wire`;
  const onStorage = (event: StorageEvent) => { if (event.key === wireKey && event.newValue) { try { deliver(JSON.parse(event.newValue)); } catch { /* ignore */ } } };
  if (typeof window !== 'undefined') window.addEventListener('storage', onStorage);
  return {
    kind: 'local',
    send(message) {
      const envelope = { ...message, schema: CLUB_SCHEMA, roomCode: code };
      try { channel?.postMessage(envelope); } catch { /* closed */ }
      try { localStorage.setItem(wireKey, JSON.stringify(envelope)); } catch { /* blocked */ }
      deliver(envelope);
    },
    close() {
      if (channel) { channel.removeEventListener('message', onChannel); channel.close(); channel = null; }
      if (typeof window !== 'undefined') window.removeEventListener('storage', onStorage);
    },
    status: () => 'connected',
  };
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
export function createSupabaseClubTransport(client: RealtimeClientLike, roomCode: string, onMessage: (message: ClubMessage) => void, onStatus: (status: ClubTransportStatus, presenceCount?: number) => void, senderId: string): ClubTransport {
  const code = normalizeRoomCode(roomCode);
  let status: ClubTransportStatus = 'connecting';
  let ready = false;
  const pending: ClubMessage[] = [];
  const channel = client.channel(`club-room:${code}`, { config: { broadcast: { self: false }, presence: { key: senderId } } });
  const wire = (message: ClubMessage) => {
    void channel.send({ type: 'broadcast', event: 'club-message', payload: { ...message, schema: CLUB_SCHEMA, roomCode: code } }).catch(() => { status = 'offline'; });
  };
  channel
    .on('broadcast', { event: 'club-message' }, payload => {
      const raw = payload && typeof payload === 'object' ? (payload as { payload?: unknown }).payload : null;
      const message = parseMessage(raw, code);
      if (message) onMessage(message);
    })
    .on('presence', { event: 'sync' }, () => onStatus(status, Object.keys(channel.presenceState()).length))
    .subscribe(nextStatus => {
      status = nextStatus === 'SUBSCRIBED' ? 'connected' : nextStatus === 'CLOSED' || nextStatus === 'CHANNEL_ERROR' || nextStatus === 'TIMED_OUT' ? 'offline' : 'connecting';
      if (status === 'connected') {
        ready = true;
        void channel.track?.({ seatId: senderId, onlineAt: Date.now() });
        for (const message of pending.splice(0)) wire(message);
      }
      onStatus(status);
    });
  return {
    kind: 'supabase',
    send(message) {
      // Sends before SUBSCRIBED are queued, not lost: the join + snapshot must
      // land once the socket is ready.
      if (!ready) { pending.push(message); return; }
      wire(message);
    },
    close() { void channel.unsubscribe(); },
    status: () => status,
  };
}
