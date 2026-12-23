import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { supabase } from '../lib/supabase';
import { buildBallot, type Ballot } from '../lib/adjudicator/ballot';
import type { FlowCard } from '../lib/flow';
import {
  CLUB_ROLES, CLUB_SCHEMA, HOST_LEASE_TIMEOUT_MS, HEARTBEAT_ACTIVE_MS, HEARTBEAT_IDLE_MS, applyClubOperation, clubTimerSnapshot, consumeRateLimit, createClubRound,
  createLocalClubTransport, createRoomCode, createSeat, createSupabaseClubTransport, drainClubOperations, eligibleHostClaimants, monotonicNow, poiRemainingMs,
  acknowledgeInflightOperations, addInflightOperation, loadClubRound, mergeInflightIntoSnapshot, normalizeRoomCode, preferSnapshot, pruneExpiredRooms, queueClubOperation, readInflightOperations, realtimeChannelStats, reduceClubEvent, saveClubRound,
  type ClubEvent, type ClubFlowNode, type ClubFormatId, type ClubMessage, type ClubOperation,
  type ClubPanelBallot, type ClubPanelMessage, type ClubRole, type ClubRoundState, type ClubSeat, type ClubTransport,
  type ClubTransportStatus,
} from '../lib/liveClub';
import { onOutboxFlush } from '../lib/offline/swRegister';
import { clearOfflineOperation, loadOfflineOperations, loadOfflineRoom, saveOfflineOperation, saveOfflineRoom } from '../lib/club/offlineRoomStore';
import { clubStatusLabel } from '../lib/club/statusLabels';
import { digestHeartbeat, heartbeatMismatch } from '../lib/club/snapshotHeartbeat';
import { computeElapsedMs, computeRemainingSeconds, estimateServerOffset, type ClockSample } from '../lib/club/timerSync';
import { extractFlowUnits, type SpeechFlowUnit } from '../lib/speechToFlow';
import {
  createSeatNotesState, promoteSeatNoteToSharedFlow, selectNotesForSeat, upsertPrivateSeatNote,
  type PrivateSeatNote, type SeatNotesStoreState,
} from '../lib/debateMath/seatNotesSlice';
import type { FlowUnitKind } from '../lib/debateMath/types';
import { evaluateDebateRound, RUBRIC_PRESETS } from '../lib/debateMath/argumentGraphScoring';
import { RfdDrawer } from './RfdDrawer';
import { ClubTabulation } from './ClubTabulation';
import { Badge } from './ui';

// Analytics and its stylesheet live in an async chunk so the room's initial
// CSS/JS budget is untouched.
const PostRoundAnalytics = lazy(() => import('./PostRoundAnalytics').then(module => ({ default: module.PostRoundAnalytics })));

const FORMATS: { id: ClubFormatId; label: string }[] = [
  { id: 'bp', label: 'British Parliamentary' },
  { id: 'wsdc', label: 'World Schools' },
  { id: 'pf', label: 'Public Forum' },
  { id: 'ld', label: 'Lincoln-Douglas' },
];

const SEAT_KEY = 'verdict-club-seat';

/** Release ACKed operations from memory and from the IndexedDB mirror. */
function releaseInflight(roomCode: string, acknowledged: Iterable<string>): void {
  for (const operation of acknowledgeInflightOperations(roomCode, acknowledged)) void clearOfflineOperation(roomCode, operation.opId);
}

// Seat identity is per tab (sessionStorage), so two tabs are two debaters and
// a refresh keeps the same seat. The room itself is shared through localStorage.
function readSeat(): ClubSeat {
  try {
    const saved = JSON.parse(sessionStorage.getItem(SEAT_KEY) ?? 'null') as Partial<ClubSeat> | null;
    if (saved?.id) return createSeat({ id: String(saved.id), name: String(saved.name ?? ''), role: saved.role });
  } catch { /* first visit */ }
  const id = typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : `seat-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  return createSeat({ id, name: '' });
}

function persistSeat(seat: ClubSeat): void {
  try { sessionStorage.setItem(SEAT_KEY, JSON.stringify({ id: seat.id, name: seat.name, role: seat.role })); } catch { /* blocked */ }
}

const codeFromPath = (): string => normalizeRoomCode(window.location.pathname.split('/').filter(Boolean)[1] ?? '');

const clock = (milliseconds: number): string => {
  const total = Math.max(0, Math.ceil(milliseconds / 1000));
  return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
};

const flowCardOf = (node: ClubFlowNode): FlowCard => ({
  id: node.id, segmentIndex: node.segmentIndex, side: node.side, kind: node.kind,
  claim: node.claim, warrant: node.warrant, impact: node.impact, source: '',
  status: node.status, createdAt: new Date(node.createdAtMs || Date.now()).toISOString(),
});

const flowUnitKindOf = (kind: ClubFlowNode['kind']): FlowUnitKind =>
  kind === 'rebuttal' ? 'rebuttal' : kind === 'weighing' ? 'weighing' : kind === 'poi' ? 'poi' : 'claim';

const clubKindOf = (kind: FlowUnitKind): ClubFlowNode['kind'] =>
  kind === 'rebuttal' ? 'rebuttal' : kind === 'weighing' ? 'weighing' : kind === 'poi' ? 'poi' : 'argument';

type FlowRefineNode = { id: string; seatId: string; teamId: string; side: 'proposition' | 'opposition'; speechIndex: number; kind: FlowUnitKind; text: string; confidence: number };
type FlowRefineEdge = { id: string; fromNodeId: string; toNodeId: string; kind: 'rebuts' | 'weighs_against' | 'concedes' | 'supports'; weight?: number };

export function ClubRoom() {
  const initialCode = useRef(codeFromPath()).current;
  const [seat, setSeat] = useState<ClubSeat>(readSeat);
  const [nameDraft, setNameDraft] = useState(seat.name);
  const [roleDraft, setRoleDraft] = useState<ClubRole>(seat.role);
  const [formatDraft, setFormatDraft] = useState<ClubFormatId>('bp');
  const [motionDraft, setMotionDraft] = useState('This House would make AI tutoring compulsory in public schools');
  const [codeInput, setCodeInput] = useState(initialCode);
  const [joinError, setJoinError] = useState('');
  const [round, setRound] = useState<ClubRoundState | null>(() => initialCode ? loadClubRound(initialCode) : null);
  const [status, setStatus] = useState<ClubTransportStatus>('offline');
  const [presence, setPresence] = useState(1);
  const [session, setSession] = useState<{ id: string; email: string } | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [monoNow, setMonoNow] = useState(() => monotonicNow());
  // Monotonic -> server mapping for the anchored clock. The offset comes from
  // RTT-compensated /api/health samples; monoAtSample keeps the mapping stable
  // across system clock jumps for the lifetime of this page.
  const [clockSync, setClockSync] = useState(() => ({ monoAtSample: monotonicNow(), serverAtSample: Date.now(), offsetMs: 0 }));
  const [hostNotice, setHostNotice] = useState('');
  const [copied, setCopied] = useState(false);
  const [composer, setComposer] = useState({ claim: '', warrant: '', impact: '', side: 'proposition' as ClubFlowNode['side'], kind: 'argument' as ClubFlowNode['kind'] });
  const [speechDraft, setSpeechDraft] = useState('');
  const [seatNotes, setSeatNotes] = useState<SeatNotesStoreState>(createSeatNotesState);
  const [noteDraft, setNoteDraft] = useState<{ text: string; kind: FlowUnitKind }>({ text: '', kind: 'claim' });
  const [aiRefineNote, setAiRefineNote] = useState('');
  const [ballot, setBallot] = useState<Ballot | null>(null);
  const [panelDrafts, setPanelDrafts] = useState<Record<string, ClubPanelBallot>>({});
  const [panelBlocked, setPanelBlocked] = useState('');
  const [online, setOnline] = useState(() => typeof navigator === 'undefined' || navigator.onLine !== false);
  const roundRef = useRef(round);
  const hostSeatRef = useRef(round?.hostSeatId ?? '');
  const transportRef = useRef<ClubTransport | null>(null);
  const opRef = useRef({ seq: 0, lamport: 1 });

  // Browser connectivity drives the calm status pill even when the transport
  // (a same-browser BroadcastChannel) keeps working offline.
  useEffect(() => {
    const up = () => setOnline(true);
    const down = () => setOnline(false);
    window.addEventListener('online', up);
    window.addEventListener('offline', down);
    return () => {
      window.removeEventListener('online', up);
      window.removeEventListener('offline', down);
    };
  }, []);

  // Sample server time a few times at mount, then once a minute. `?time=1`
  // bypasses the edge cache, so the estimate never reads a stale body.
  useEffect(() => {
    let active = true;
    const samples: ClockSample[] = [];
    const sample = async (): Promise<void> => {
      const sentAtMs = Date.now();
      try {
        const response = await fetch('/api/health?time=1', { cache: 'no-store', headers: { accept: 'application/json' } });
        const receivedAtMs = Date.now();
        if (!response.ok) return;
        const header = Number(response.headers.get('x-server-time'));
        let serverMs = header;
        if (!Number.isFinite(serverMs)) {
          const body = await response.json().catch(() => null) as { serverTime?: number } | null;
          serverMs = Number(body?.serverTime);
        }
        if (!active || !Number.isFinite(serverMs)) return;
        samples.push({ sentAtMs, receivedAtMs, serverMs });
        while (samples.length > 8) samples.shift();
        const { offsetMs } = estimateServerOffset(samples);
        setClockSync({ monoAtSample: monotonicNow(), serverAtSample: Date.now() + offsetMs, offsetMs });
      } catch { /* offline: keep the neutral offset */ }
    };
    void (async () => { await sample(); await sample(); await sample(); })();
    const id = window.setInterval(() => { void sample(); }, 60_000);
    return () => { active = false; window.clearInterval(id); };
  }, []);

  // A calm, one-line notice when the round changes hands. No epoch, no lease.
  useEffect(() => {
    const currentHost = round?.hostSeatId ?? '';
    const previousHost = hostSeatRef.current;
    hostSeatRef.current = currentHost;
    if (!previousHost || !currentHost || previousHost === currentHost) return;
    const name = round?.participants.find(entry => entry.id === currentHost)?.name ?? 'another seat';
    setHostNotice(`Host transferred to ${name}`);
    const id = window.setTimeout(() => setHostNotice(''), 4000);
    return () => window.clearTimeout(id);
  }, [round?.hostSeatId, round?.participants]);

  // Hydrate from the IndexedDB mirror when local storage has nothing, then
  // replay the operations it kept from the last session.
  useEffect(() => {
    const code = roundRef.current?.roomCode ?? initialCode;
    if (!code) return;
    let active = true;
    void (async () => {
      if (!roundRef.current) {
        const saved = await loadOfflineRoom(code);
        if (active && saved && !roundRef.current) {
          roundRef.current = saved;
          setRound(saved);
          setCodeInput(saved.roomCode);
        }
      }
      const operations = await loadOfflineOperations(code);
      if (active) for (const operation of operations) queueClubOperation(code, operation);
    })();
    return () => { active = false; };
  }, [initialCode]);

  // Mirror every materialised state so a hard reload can rebuild it.
  useEffect(() => {
    if (round) void saveOfflineRoom(round);
  }, [round]);

  // Private seat notes are local-only: keyed by room, filtered by seat, and
  // never written into the shared room state or a broadcast.
  const notesStorageKey = round ? `verdict-club-notes:${round.roomCode}` : '';
  useEffect(() => {
    if (!notesStorageKey) return;
    try {
      const raw = localStorage.getItem(notesStorageKey);
      const parsed = raw ? JSON.parse(raw) as Partial<SeatNotesStoreState> : null;
      setSeatNotes(parsed && parsed.notesBySeatId && typeof parsed.notesBySeatId === 'object' ? { notesBySeatId: parsed.notesBySeatId } : createSeatNotesState());
    } catch {
      setSeatNotes(createSeatNotesState());
    }
  }, [notesStorageKey]);

  // Local-only diagnostics for the reconnection audit (channel counts, no payloads).
  useEffect(() => {
    const target = window as Window & { __verdictRealtimeStats?: typeof realtimeChannelStats };
    target.__verdictRealtimeStats = realtimeChannelStats;
    return () => { delete target.__verdictRealtimeStats; };
  }, []);

  const mySeat = round?.participants.find(entry => entry.id === seat.id) ?? null;
  const isPanel = mySeat?.role === 'chair' || mySeat?.role === 'wing';
  const isChair = mySeat?.role === 'chair' || round?.hostSeatId === seat.id;

  useEffect(() => { roundRef.current = round; }, [round]);
  useEffect(() => { persistSeat(seat); }, [seat]);
  useEffect(() => { pruneExpiredRooms(); }, []);

  useEffect(() => {
    if (!supabase) return;
    let active = true;
    void supabase.auth.getSession().then(({ data }) => {
      if (active) setSession(data.session?.user ? { id: data.session.user.id, email: data.session.user.email ?? '' } : null);
    });
    const { data } = supabase.auth.onAuthStateChange((_event, next) => {
      setSession(next?.user ? { id: next.user.id, email: next.user.email ?? '' } : null);
    });
    return () => { active = false; data.subscription.unsubscribe(); };
  }, []);

  useEffect(() => {
    if (!round?.timer.running) return;
    const id = window.setInterval(() => { setNow(Date.now()); setMonoNow(monotonicNow()); }, 500);
    return () => window.clearInterval(id);
  }, [round?.timer.running]);

  // One channel per active round. The cleanup unsubscribes, so navigating away
  // can never leave a socket or a BroadcastChannel listener behind. Judges open
  // one extra panel channel; debaters and spectators never do.
  useEffect(() => {
    if (!round) return;
    const roomCode = round.roomCode;
    const handle = (message: ClubMessage) => {
      if (message.senderId === seat.id) return;
      const current = roundRef.current;
      if (!current) return;
      if (message.kind === 'ack') {
        releaseInflight(current.roomCode, message.opIds);
        return;
      }
      if (message.kind === 'sync-request') {
        // Only the canonical host answers; the requester adopts the reply.
        if (current.hostSeatId === seat.id) {
          transportRef.current?.send({ schema: CLUB_SCHEMA, roomCode: current.roomCode, senderId: seat.id, kind: 'snapshot', state: current, sentAtMs: Date.now() });
        }
        return;
      }
      if (message.kind === 'heartbeat') {
        const frame = message.heartbeat;
        if (!frame || frame.roomCode !== current.roomCode) return;
        // A frame from an older epoch is a stale host: never let it move the lease.
        if (frame.hostEpoch < (current.hostEpoch ?? 0)) return;
        if (frame.hostEpoch > (current.hostEpoch ?? 0)) {
          // A handoff happened while we were partitioned: pull the fenced snapshot.
          transportRef.current?.send({ schema: CLUB_SCHEMA, roomCode: current.roomCode, senderId: seat.id, kind: 'sync-request', reason: 'epoch', sentAtMs: Date.now() });
          return;
        }
        if (message.senderId !== current.hostSeatId) return;
        const leased = reduceClubEvent(current, {
          type: 'heartbeat', hostSeatId: message.senderId, hostEpoch: frame.hostEpoch,
          seq: frame.seq, merkleRoot: frame.merkleRoot, bucketHashes: frame.bucketHashes, sentAtMs: frame.sentAtMs,
        }, message.senderId, monotonicNow());
        if (leased !== current) { roundRef.current = leased; setRound(leased); }
        const mismatch = heartbeatMismatch(digestHeartbeat(leased, leased.hostEpoch ?? 0, Date.now()), frame);
        if (mismatch !== 'stale' && mismatch.length) {
          transportRef.current?.send({ schema: CLUB_SCHEMA, roomCode: current.roomCode, senderId: seat.id, kind: 'sync-request', reason: 'digest', sentAtMs: Date.now() });
        }
        return;
      }
      if (message.kind === 'snapshot') {
        // The canonical host is authoritative even when a client's local
        // revision counter is higher: revisions are per-client, not global.
        const fromKnownHost = message.senderId === message.state.hostSeatId
          && message.senderId !== seat.id
          && (!current.hostSeatId || current.hostSeatId === message.state.hostSeatId);
        // One epoch forward, sent by the seat claiming it, and that seat is real.
        const epochFenced = (message.state.hostEpoch ?? 0) === (current.hostEpoch ?? 0) + 1
          && message.senderId === message.state.hostSeatId
          && message.state.participants.some(entry => entry.id === message.state.hostSeatId && entry.role !== 'spectator');
        if (fromKnownHost || epochFenced || preferSnapshot(current, message.state)) {
          // Never lose an operation we already sent: merge the unacknowledged
          // ones back into the authoritative snapshot, then release the ACKed.
          const merged = mergeInflightIntoSnapshot(message.state, readInflightOperations(message.state.roomCode));
          releaseInflight(merged.state.roomCode, merged.acknowledged);
          // A snapshot has no monotonic lease (it is per page). Keep ours when
          // the same host and epoch are still in charge, or every periodic
          // snapshot would look like an expired lease.
          const sameAuthority = merged.state.hostSeatId === current.hostSeatId
            && (merged.state.hostEpoch ?? 0) === (current.hostEpoch ?? 0);
          const adopted = sameAuthority ? { ...merged.state, lastHostHeartbeatMonoMs: current.lastHostHeartbeatMonoMs } : merged.state;
          roundRef.current = adopted;
          setRound(adopted);
          saveClubRound(adopted);
        }
        return;
      }
      if (message.kind === 'operation') {
        const result = applyClubOperation(current, message.operation);
        // Duplicate and superseded operations are still acknowledged: the
        // sender must stop retrying them.
        if (!result.applied && result.reason !== 'duplicate' && result.reason !== 'stale-seq') return;
        transportRef.current?.send({ schema: CLUB_SCHEMA, roomCode: current.roomCode, senderId: seat.id, kind: 'ack', opIds: [message.operation.opId], sentAtMs: Date.now() });
        if (!result.applied) return;
        releaseInflight(result.state.roomCode, result.state.seenOps);
        roundRef.current = result.state;
        setRound(result.state);
        saveClubRound(result.state);
        return;
      }
      // Legacy event frame (older clients): still validated by the reducer.
      const next = reduceClubEvent(current, message.event, message.senderId);
      if (next === current) return;
      releaseInflight(next.roomCode, next.seenOps);
      roundRef.current = next;
      setRound(next);
      saveClubRound(next);
    };
    let wasDisconnected = false;
    const onStatus = (next: ClubTransportStatus, count?: number) => {
      setStatus(next);
      if (count !== undefined) setPresence(Math.max(1, count));
      if (next !== 'connected') { wasDisconnected = true; return; }
      // Reconnect: resend unacknowledged ops, then announce our snapshot so
      // the host can answer with anything we missed while offline.
      if (!wasDisconnected) return;
      wasDisconnected = false;
      const current = roundRef.current;
      const active = transportRef.current;
      if (!current || !active) return;
      const envelope = { schema: CLUB_SCHEMA, roomCode: current.roomCode, senderId: seat.id, sentAtMs: Date.now() };
      for (const operation of readInflightOperations(current.roomCode)) active.send({ ...envelope, kind: 'operation', operation });
      active.send({ ...envelope, kind: 'sync-request', reason: 'reconnect' });
    };
    const transport = supabase && session
      ? createSupabaseClubTransport(supabase as unknown as Parameters<typeof createSupabaseClubTransport>[0], roomCode, handle, onStatus, seat.id, { panel: isPanel, onPanel: receivePanelBallot, onPanelBlocked: setPanelBlocked })
      : createLocalClubTransport(roomCode, handle, { panel: isPanel, onPanel: receivePanelBallot });
    transportRef.current = transport;
    setStatus(transport.status());
    const envelope = { schema: CLUB_SCHEMA, roomCode, senderId: seat.id, sentAtMs: Date.now() };
    const joinOp = makeOperation({ type: 'join', seat });
    const joined = applyClubOperation(round, joinOp);
    if (joined.applied) {
      roundRef.current = joined.state;
      setRound(joined.state);
      saveClubRound(joined.state);
    }
    transport.send({ ...envelope, kind: 'operation', operation: joinOp });
    transport.send({ ...envelope, kind: 'snapshot', state: joined.applied ? joined.state : round });
    transport.send({ ...envelope, kind: 'sync-request', reason: 'join' });
    // A reload may have left unacknowledged operations behind: retry them now.
    for (const operation of readInflightOperations(roomCode)) transport.send({ ...envelope, kind: 'operation', operation, sentAtMs: Date.now() });
    void drainClubOperations(async (operation, code) => {
      if (code !== roomCode) return false;
      addInflightOperation(code, operation);
      transport.send({ ...envelope, kind: 'operation', operation, sentAtMs: Date.now() });
      return true;
    });
    return () => { transport.close(); transportRef.current = null; };
  }, [round?.roomCode, session?.id, seat.id, isPanel]);

  // Replay operations queued while the channel was offline as soon as it returns.
  useEffect(() => {
    const current = roundRef.current;
    const transport = transportRef.current;
    if (status !== 'connected' || !current || !transport) return;
    void drainClubOperations(async (operation, code) => {
      if (code !== current.roomCode) return false;
      addInflightOperation(code, operation);
      transport.send({ schema: CLUB_SCHEMA, roomCode: code, kind: 'operation', senderId: seat.id, operation, sentAtMs: Date.now() });
      return true;
    });
  }, [status, seat.id]);

  // A short partition may not surface as a Realtime status change, so the
  // browser's own recovery signals also request a catch-up snapshot.
  useEffect(() => {
    const requestSync = () => {
      const current = roundRef.current;
      const transport = transportRef.current;
      if (!current || !transport) return;
      transport.send({ schema: CLUB_SCHEMA, roomCode: current.roomCode, senderId: seat.id, kind: 'sync-request', reason: 'online', sentAtMs: Date.now() });
    };
    const onVisible = () => { if (document.visibilityState === 'visible') requestSync(); };
    window.addEventListener('online', requestSync);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.removeEventListener('online', requestSync);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [seat.id]);

  // The host is the reconciliation source: a periodic snapshot heals clients
  // that silently stopped receiving frames, without trusting their clocks.
  useEffect(() => {
    if (status !== 'connected' || !round || round.hostSeatId !== seat.id) return;
    const id = window.setInterval(() => {
      const current = roundRef.current;
      const transport = transportRef.current;
      if (!current || !transport) return;
      transport.send({ schema: CLUB_SCHEMA, roomCode: current.roomCode, senderId: seat.id, kind: 'snapshot', state: current, sentAtMs: Date.now() });
    }, 5000);
    return () => window.clearInterval(id);
  }, [status, round?.hostSeatId, seat.id]);

  // Compact digest heartbeat: the canonical host proves it is alive without
  // shipping a snapshot. Active rounds beat faster, but every period stays
  // below the lease so a healthy host is never mistaken for a silent one.
  useEffect(() => {
    if (status !== 'connected' || !round || round.hostSeatId !== seat.id) return;
    const period = round.phase === 'live' && round.timer.running ? HEARTBEAT_ACTIVE_MS : HEARTBEAT_IDLE_MS;
    const beat = () => {
      const current = roundRef.current;
      const transport = transportRef.current;
      if (!current || !transport || current.hostSeatId !== seat.id || transport.status() !== 'connected') return;
      const sentAtMs = Date.now();
      const frame = digestHeartbeat(current, current.hostEpoch ?? 0, sentAtMs);
      transport.send({
        schema: CLUB_SCHEMA, roomCode: current.roomCode, senderId: seat.id, kind: 'heartbeat',
        heartbeat: frame, sentAtMs,
      });
      // Broadcast is self:false, so the host never receives its own frame:
      // refresh the local lease explicitly or it would look silent to itself.
      const leased = reduceClubEvent(current, {
        type: 'heartbeat', hostSeatId: seat.id, hostEpoch: frame.hostEpoch,
        seq: frame.seq, merkleRoot: frame.merkleRoot, bucketHashes: frame.bucketHashes, sentAtMs,
      }, seat.id, monotonicNow());
      if (leased !== current) { roundRef.current = leased; setRound(leased); }
    };
    beat();
    const id = window.setInterval(beat, period);
    return () => window.clearInterval(id);
  }, [status, round?.hostSeatId, round?.hostEpoch, round?.phase, round?.timer.running, seat.id]);

  // Lease watchdog: after a silent host, exactly the canonical claimant (chair
  // first, then lowest active seat) proposes the next epoch. The reducer revalidates
  // the claim, so a spectator or a stale host can never take the round.
  useEffect(() => {
    if (!online || status !== 'connected' || !round) return;
    const id = window.setInterval(() => {
      const current = roundRef.current;
      if (!current || current.hostSeatId === seat.id) return;
      if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
      const mine = current.participants.find(entry => entry.id === seat.id);
      if (!mine || mine.role === 'spectator') return;
      if (monotonicNow() - (current.lastHostHeartbeatMonoMs || 0) <= HOST_LEASE_TIMEOUT_MS) return;
      const claimView = {
        ...current,
        participants: current.participants.map(entry => entry.id === seat.id ? { ...entry, lastSeenAtMs: Date.now() } : entry),
      };
      if (eligibleHostClaimants(claimView, Date.now(), HOST_LEASE_TIMEOUT_MS)[0] !== seat.id) return;
      dispatch({ type: 'host-transfer', newHostSeatId: seat.id, nextEpoch: (current.hostEpoch ?? 0) + 1, reason: 'lease-expired' });
    }, 1000);
    return () => window.clearInterval(id);
  }, [online, status, round?.roomCode, seat.id]);

  // Retry unacknowledged operations until a snapshot or a peer ACKs them.
  // Duplicates are harmless: the reducer dedupes by opId.
  useEffect(() => {
    if (status !== 'connected') return;
    const id = window.setInterval(() => {
      const current = roundRef.current;
      const transport = transportRef.current;
      if (!current || !transport) return;
      for (const operation of readInflightOperations(current.roomCode)) {
        transport.send({ schema: CLUB_SCHEMA, roomCode: current.roomCode, senderId: seat.id, kind: 'operation', operation, sentAtMs: Date.now() });
      }
      // Reconciliation heartbeat: a lost frame or a silent partition is
      // repaired by the host's snapshot within one tick.
      transport.send({ schema: CLUB_SCHEMA, roomCode: current.roomCode, senderId: seat.id, kind: 'sync-request', reason: 'reconcile', sentAtMs: Date.now() });
    }, 5000);
    return () => window.clearInterval(id);
  }, [status, seat.id]);

  // A service-worker sync wake-up flushes the outbox and retries in-flight ops
  // without waiting for the next reconnect.
  useEffect(() => onOutboxFlush(() => {
    const current = roundRef.current;
    const transport = transportRef.current;
    if (!current || !transport) return;
    void drainClubOperations(async (operation, code) => {
      if (code !== current.roomCode) return false;
      addInflightOperation(code, operation);
      transport.send({ schema: CLUB_SCHEMA, roomCode: code, senderId: seat.id, kind: 'operation', operation, sentAtMs: Date.now() });
      return true;
    });
    for (const operation of readInflightOperations(current.roomCode)) {
      transport.send({ schema: CLUB_SCHEMA, roomCode: current.roomCode, senderId: seat.id, kind: 'operation', operation, sentAtMs: Date.now() });
    }
  }), [seat.id]);

  const monoToServerOffsetMs = clockSync.serverAtSample - clockSync.monoAtSample;
  const serverNowMs = monoNow + monoToServerOffsetMs;
  const snapshot = useMemo(() => {
    if (!round) return null;
    // Anchored timers read server time; legacy timers keep their wall-clock path.
    return clubTimerSnapshot(round, round.timer.anchor ? serverNowMs : now);
  }, [round, now, serverNowMs]);
  // The headline countdown comes from the replicated anchor + monotonic clock,
  // so two tabs with skewed system clocks still agree to the second.
  const anchoredRemainingMs = round?.timer.anchor ? computeRemainingSeconds(round.timer.anchor, monoNow, monoToServerOffsetMs) * 1000 : null;
  const anchoredElapsedMs = round?.timer.anchor ? computeElapsedMs(round.timer.anchor, monoNow, monoToServerOffsetMs) : null;

  // Quantitative clash-survival projection over the same shared flow graph.
  const adjudicationMath = useMemo(() => {
    if (!round || !round.flow.length) return null;
    const nodes = round.flow.map(node => ({
      id: node.id, seatId: node.authorSeatId, teamId: node.side,
      side: node.side === 'opposition' ? 'opposition' as const : 'proposition' as const,
      speechIndex: node.segmentIndex,
      kind: flowUnitKindOf(node.kind),
      text: `${node.claim} ${node.warrant} ${node.impact}`.trim(),
      confidence: node.confidence ?? 0.6,
      isJudgeTaggedNewMatter: (round.newMatterFlags ?? []).some(flag => flag.segmentIndex === node.segmentIndex),
      poiAccepted: (round.pois ?? []).some(poi => poi.status === 'accepted' && poi.toSegmentIndex === node.segmentIndex),
    }));
    const edges = (round.flowEdges ?? []).map(edge => ({
      id: edge.id, fromNodeId: edge.from, toNodeId: edge.to,
      kind: edge.kind === 'weighs' ? 'weighs_against' as const : edge.kind === 'concedes' ? 'concedes' as const : edge.kind === 'supports' ? 'supports' as const : 'rebuts' as const,
      weight: 1,
    }));
    return evaluateDebateRound(nodes, edges, RUBRIC_PRESETS.bp);
  }, [round]);

  function makeOperation(event: ClubEvent): ClubOperation {
    const current = roundRef.current;
    const seq = (current?.clientSeqs[seat.id] ?? 0) + 1;
    const lamport = Math.max(current?.lamport ?? 1, opRef.current.lamport) + 1;
    opRef.current = { seq, lamport };
    return { opId: `${seat.id}-${seq}-${lamport}-${Math.random().toString(36).slice(2, 8)}`, clientId: seat.id, seq, lamport, hostEpoch: current?.hostEpoch ?? 0, event };
  }

  function receivePanelBallot(message: ClubPanelMessage): void {
    setPanelDrafts(current => ({ ...current, [message.ballot.submittedBy || message.senderId]: message.ballot }));
  }

  function submitPanelBallot(): void {
    if (!round || !isPanel) return;
    const cards = round.flow.map(flowCardOf);
    if (!cards.length) return;
    const next = buildBallot({ motion: round.motion, formatId: round.formatId, cards });
    const draft: ClubPanelBallot = {
      id: `panel-${seat.id}`, judgeSeatId: seat.id, judgeLabel: seat.name,
      winner: next.winner, margin: next.decisionMargin, rfd: next.rfd,
      speakerScores: next.speakerScores.map(score => ({ segmentIndex: score.segmentIndex, speaker: score.speaker, points: score.points, scale: score.scale })),
      updatedAtMs: Date.now(), status: 'submitted', submittedBy: seat.id,
    };
    transportRef.current?.sendPanel?.({ kind: 'panel-ballot', roomCode: round.roomCode, senderId: seat.id, ballot: draft, sentAtMs: Date.now() });
    setPanelDrafts(current => ({ ...current, [seat.id]: draft }));
  }

  function releasePanelBallot(draft: ClubPanelBallot): void {
    if (!isChair) return;
    dispatch({ type: 'ballot-release', ballot: draft });
    setPanelDrafts(current => {
      const next = { ...current };
      delete next[draft.submittedBy || draft.judgeSeatId];
      return next;
    });
  }

  function guardRate(kind: 'create' | 'join'): boolean {
    const key = `verdict-club-rate:${kind}`;
    let bucket = null;
    try { bucket = JSON.parse(sessionStorage.getItem(key) ?? 'null'); } catch { /* blocked */ }
    const result = consumeRateLimit(bucket, kind === 'create' ? 5 : 20, 60_000, Date.now());
    try { sessionStorage.setItem(key, JSON.stringify(result.bucket)); } catch { /* blocked */ }
    if (!result.allowed) {
      setJoinError(`Too many ${kind} attempts. Try again in ${Math.ceil(result.retryAfterMs / 1000)}s.`);
      return false;
    }
    return true;
  }

  function commit(next: ClubRoundState, seatUpdate = seat): void {
    const joined = reduceClubEvent(next, { type: 'join', seat: seatUpdate }, seatUpdate.id);
    roundRef.current = joined;
    setRound(joined);
    saveClubRound(joined);
    setCodeInput(joined.roomCode);
    window.history.replaceState(null, '', `/club/${joined.roomCode}`);
  }

  function dispatch(event: ClubEvent): void {
    const current = roundRef.current;
    if (!current) return;
    const operation = makeOperation(event);
    const result = applyClubOperation(current, operation, monotonicNow());
    if (!result.applied) return;
    roundRef.current = result.state;
    setRound(result.state);
    saveClubRound(result.state);
    const transport = transportRef.current;
    if (transport && transport.status() === 'connected') {
      transport.send({ schema: CLUB_SCHEMA, roomCode: current.roomCode, kind: 'operation', senderId: seat.id, operation, sentAtMs: Date.now() });
    } else {
      queueClubOperation(current.roomCode, operation);
      // Keep it in the ACK-retained list too: the 5s retry loop resends it even
      // when a silent partition never flips the transport status to offline.
      addInflightOperation(current.roomCode, operation);
      void saveOfflineOperation(current.roomCode, operation);
    }
  }

  function dispatchTimer(action: 'start' | 'pause' | 'reset' | 'next' | 'previous'): void {
    dispatch({
      type: 'timer', action, atMs: Date.now(), serverNowMs: Date.now() + clockSync.offsetMs,
      speakerId: seat.id, maxSeconds: snapshot?.segment.durationSeconds,
    });
  }

  function updateProfile(nextName: string, nextRole: ClubRole): void {
    const nextSeat = createSeat({ ...seat, name: nextName, role: nextRole, nowMs: Date.now() });
    setSeat(nextSeat);
    setNameDraft(nextSeat.name);
    setRoleDraft(nextSeat.role);
    dispatch({ type: 'join', seat: nextSeat });
  }

  function createRoom(): void {
    if (!guardRate('create')) return;
    const host = createSeat({ ...seat, name: nameDraft, role: roleDraft, nowMs: Date.now() });
    setSeat(host);
    const created = createClubRound({ roomCode: createRoomCode(), motion: motionDraft, formatId: formatDraft, host });
    setRound(created);
    roundRef.current = created;
    saveClubRound(created);
    setCodeInput(created.roomCode);
    window.history.replaceState(null, '', `/club/${created.roomCode}`);
  }

  function joinRoom(): void {
    const code = normalizeRoomCode(codeInput);
    if (!code) { setJoinError('Enter the 6-character room code.'); return; }
    if (!guardRate('join')) return;
    setJoinError('');
    const player = createSeat({ ...seat, name: nameDraft, role: roleDraft, nowMs: Date.now() });
    setSeat(player);
    const existing = loadClubRound(code);
    // A cold joiner has no local room. Start provisional (no host, revision 0)
    // so the real room's snapshot always wins instead of forking the code.
    const next = existing ?? { ...createClubRound({ roomCode: code, motion: motionDraft, formatId: formatDraft, host: player }), hostSeatId: '', revision: 0 };
    commit(next, player);
  }

  function copyCode(): void {
    if (!round) return;
    void navigator.clipboard?.writeText(round.roomCode).then(() => { setCopied(true); window.setTimeout(() => setCopied(false), 1500); }).catch(() => {});
  }

  function addFlow(): void {
    if (!round) return;
    const segmentIndex = snapshot?.segmentIndex ?? 0;
    dispatch({
      type: 'flow-add',
      node: {
        id: `flow-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        side: composer.side, kind: composer.kind,
        claim: composer.claim, warrant: composer.warrant, impact: composer.impact,
        status: 'open', segmentIndex, authorSeatId: seat.id, createdAtMs: Date.now(),
      },
    });
    setComposer(current => ({ ...current, claim: '', warrant: '', impact: '' }));
  }

  // Deterministic transcript -> flow kernel. Each unit is upserted by its
  // content-addressed id, so pasting the same speech twice changes nothing.
  function extractSpeech(): void {
    const current = roundRef.current;
    if (!current || !speechDraft.trim()) return;
    const priorUnits: SpeechFlowUnit[] = current.flow.flatMap(node => node.sourceUnitId ? [{
      id: node.sourceUnitId,
      kind: node.kind === 'rebuttal' ? 'rebuttal' as const : node.kind === 'weighing' ? 'weighing' as const : node.kind === 'poi' ? 'poi' as const : 'claim' as const,
      side: node.side,
      seatId: node.authorSeatId,
      text: node.claim,
      sentenceIndex: 0,
      atMs: 0,
      confidence: node.confidence ?? 0.5,
      parentId: null,
      targets: [],
      status: node.status === 'dropped' ? 'dropped' as const : node.status === 'answered' ? 'answered' as const : 'open' as const,
    }] : []);
    const extraction = extractFlowUnits(speechDraft, {
      seatId: seat.id,
      side: mySeat?.side ?? 'neutral',
      priorUnits,
      isSummary: mySeat?.role === 'chair' || mySeat?.role === 'wing',
    });
    const segmentIndex = snapshot?.segmentIndex ?? 0;
    for (const unit of extraction.units) {
      dispatch({
        type: 'flow-node-upsert',
        node: {
          id: unit.id, side: unit.side,
          kind: unit.kind === 'rebuttal' ? 'rebuttal' : unit.kind === 'weighing' ? 'weighing' : unit.kind === 'poi' ? 'poi' : 'argument',
          claim: unit.text,
          warrant: unit.kind === 'warrant' ? unit.text : '',
          impact: unit.kind === 'impact' ? unit.text : '',
          status: unit.status === 'conceded' ? 'answered' : unit.status === 'answered' ? 'answered' : unit.status === 'dropped' ? 'dropped' : 'open',
          segmentIndex, authorSeatId: seat.id, createdAtMs: Date.now(),
          confidence: unit.confidence, sourceUnitId: unit.id,
        },
      });
    }
    for (const edge of extraction.edges) {
      dispatch({ type: 'flow-edge-link', edge: { id: edge.id, from: edge.from, to: edge.to, kind: edge.kind } });
    }
    setSpeechDraft('');
  }

  function commitSeatNotes(next: SeatNotesStoreState): void {
    setSeatNotes(next);
    if (!notesStorageKey) return;
    try { localStorage.setItem(notesStorageKey, JSON.stringify(next)); } catch { /* blocked */ }
  }

  function addSeatNote(): void {
    if (!round || !mySeat || !noteDraft.text.trim()) return;
    const note: PrivateSeatNote = {
      noteId: `note-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      roomId: round.roomCode,
      seatId: seat.id,
      teamId: mySeat.side === 'opposition' ? 'opposition' : 'proposition',
      side: mySeat.side === 'opposition' ? 'opposition' : 'proposition',
      speechIndex: snapshot?.segmentIndex ?? 0,
      draftKind: noteDraft.kind,
      text: noteDraft.text,
      updatedAtMs: Date.now(),
    };
    commitSeatNotes(upsertPrivateSeatNote(seatNotes, note));
    setNoteDraft(current => ({ ...current, text: '' }));
  }

  function promoteSeatNote(noteId: string): void {
    if (!round) return;
    const minted = `flow-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const { nextState, sharedNode } = promoteSeatNoteToSharedFlow(seatNotes, seat.id, noteId, minted);
    if (!sharedNode) return;
    commitSeatNotes(nextState);
    dispatch({
      type: 'flow-node-upsert',
      node: {
        id: sharedNode.id, side: sharedNode.side,
        kind: clubKindOf(sharedNode.kind),
        claim: sharedNode.text,
        warrant: sharedNode.kind === 'warrant' ? sharedNode.text : '',
        impact: sharedNode.kind === 'impact' ? sharedNode.text : '',
        status: 'open', segmentIndex: sharedNode.speechIndex, authorSeatId: seat.id,
        createdAtMs: Date.now(), confidence: 1, sourceUnitId: noteId,
      },
    });
  }

  /**
   * Optional bounded AI pass over the shared flow. The endpoint always returns
   * a complete graph: on any failure it echoes the deterministic baseline, so a
   * click can never lose a card.
   */
  async function refineFlowWithAi(): Promise<void> {
    const current = roundRef.current;
    if (!current) return;
    const baselineNodes: FlowRefineNode[] = current.flow.map(node => ({
      id: node.id,
      seatId: node.authorSeatId,
      teamId: node.side === 'neutral' ? 'neutral' : node.side,
      side: node.side === 'opposition' ? 'opposition' : 'proposition',
      speechIndex: node.segmentIndex,
      kind: flowUnitKindOf(node.kind),
      text: node.claim,
      confidence: node.confidence ?? 0.5,
    }));
    const baselineEdges: FlowRefineEdge[] = (current.flowEdges ?? []).map(edge => ({
      id: edge.id, fromNodeId: edge.from, toNodeId: edge.to,
      kind: edge.kind === 'weighs' ? 'weighs_against' : edge.kind === 'supports' ? 'supports' : edge.kind === 'concedes' ? 'concedes' : 'rebuts',
      weight: 1,
    }));
    setAiRefineNote('Refining…');
    try {
      const response = await fetch('/api/flow/refine', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ motion: current.motion, baselineNodes, baselineEdges }),
        signal: AbortSignal.timeout(4000),
      });
      if (!response.ok) throw new Error('unavailable');
      const result = await response.json() as { source?: string; provider?: string; nodes?: FlowRefineNode[]; edges?: FlowRefineEdge[] };
      for (const node of result.nodes ?? []) {
        dispatch({
          type: 'flow-node-upsert',
          node: {
            id: node.id, side: node.side, kind: clubKindOf(node.kind), claim: node.text,
            warrant: node.kind === 'warrant' ? node.text : '', impact: node.kind === 'impact' ? node.text : '',
            status: 'open', segmentIndex: node.speechIndex, authorSeatId: node.seatId,
            createdAtMs: Date.now(), confidence: node.confidence,
          },
        });
      }
      for (const edge of result.edges ?? []) {
        dispatch({
          type: 'flow-edge-link',
          edge: { id: edge.id, from: edge.fromNodeId, to: edge.toNodeId, kind: edge.kind === 'weighs_against' ? 'weighs' : edge.kind },
        });
      }
      setAiRefineNote(result.source === 'ai-refined' ? `Refined by ${result.provider ?? 'AI'}` : 'Kept the deterministic flow');
    } catch {
      setAiRefineNote('AI refinement is unavailable; the deterministic flow stays.');
    }
  }

  function generateBallot(): void {
    if (!round) return;
    const cards = round.flow.map(flowCardOf);
    if (!cards.length) return;
    const next = buildBallot({ motion: round.motion, formatId: round.formatId, cards });
    setBallot(next);
    dispatch({
      type: 'ballot',
      ballot: {
        id: `ballot-${seat.id}`, judgeSeatId: seat.id, judgeLabel: seat.name,
        winner: next.winner, margin: next.decisionMargin, rfd: next.rfd,
        speakerScores: next.speakerScores.map(score => ({ segmentIndex: score.segmentIndex, speaker: score.speaker, points: score.points, scale: score.scale })),
        updatedAtMs: Date.now(),
      },
    });
  }

  const canManage = Boolean(round && (round.hostSeatId === seat.id || mySeat?.role === 'chair' || mySeat?.role === 'wing'));
  const pendingPois = round?.pois.filter(poi => poi.status === 'pending') ?? [];
  const myNotes = round ? selectNotesForSeat(seatNotes, round.roomCode, seat.id) : [];
  // Plain-English states only: transport and sync internals stay out of the UI.
  const transportLabel = clubStatusLabel({ online, status });

  return <div className="club-shell">
    <header className="club-header">
      <a className="club-brand" href="/"><span className="mini-glyph">V</span><span>Verdict <small>CLUB ROOM</small></span></a>
      <div className="club-header-actions">
        {round && <button type="button" className="club-code" onClick={copyCode} aria-label={`${round.roomCode} ${copied ? 'copied' : 'copy'} room code`}>{round.roomCode}{' '}<small>{copied ? 'copied' : 'copy'}</small></button>}
        <Badge tone={status === 'connected' ? 'success' : status === 'connecting' ? 'warning' : 'danger'}>{transportLabel}</Badge>
        {hostNotice && <span className="club-note" role="status">{hostNotice}</span>}
        <span className="club-presence" title="Participants visible in this room">● {supabase && session ? presence : round?.participants.length ?? 1}</span>
        <a className="button secondary" href="/">Home</a>
      </div>
    </header>

    <main className="club-main">
      {!round && <section className="club-landing">
        <div className="club-landing-copy">
          <p className="eyebrow">LIVE MULTIPLAYER CLUB ROUNDS</p>
          <h1>One code. Every flow, POI and ballot in sync.</h1>
          <p>Run a BP, World Schools, Public Forum or Lincoln-Douglas round. Timers, POIs, flow cards and judge RFDs broadcast to every seat. No account needed for a local room; sign in for Supabase Realtime across devices.</p>
          <div className="club-landing-fields">
            <label className="field">Your name<input value={nameDraft} onChange={event => setNameDraft(event.target.value)} maxLength={40} placeholder="How the room sees you" /></label>
            <label className="field">Your role<select value={roleDraft} onChange={event => setRoleDraft(event.target.value as ClubRole)}>{CLUB_ROLES.map(role => <option key={role.id} value={role.id}>{role.label}</option>)}</select></label>
          </div>
        </div>
        <div className="club-landing-panels">
          <article className="club-block">
            <p className="eyebrow">START A ROUND</p>
            <h2>Host a new room</h2>
            <label className="field">Motion<input value={motionDraft} onChange={event => setMotionDraft(event.target.value)} maxLength={300} /></label>
            <label className="field">Format<select value={formatDraft} onChange={event => setFormatDraft(event.target.value as ClubFormatId)}>{FORMATS.map(format => <option key={format.id} value={format.id}>{format.label}</option>)}</select></label>
            <button type="button" className="button primary full" onClick={createRoom}>Create room &amp; get a code</button>
          </article>
          <article className="club-block">
            <p className="eyebrow">JOIN A ROUND</p>
            <h2>I have a code</h2>
            <label className="field">6-character room code<input value={codeInput} onChange={event => setCodeInput(event.target.value.toUpperCase())} maxLength={8} placeholder="ABC234" autoCapitalize="characters" /></label>
            {joinError && <p className="live-error" role="alert">{joinError}</p>}
            <button type="button" className="button secondary full" onClick={joinRoom}>Join with code</button>
            <p className="club-note">The code is the room: it never contains a name or a personal id.</p>
          </article>
        </div>
      </section>}

      {round && <section className="club-room">
        <div className="club-room-head">
          <div>
            <p className="eyebrow">{FORMATS.find(format => format.id === round.formatId)?.label ?? round.formatId} · {round.phase.toUpperCase()}</p>
            <h1>{round.motion}</h1>
          </div>
          <div className="club-room-seats">
            {round.participants.map(participant => <span key={participant.id} className={`club-seat ${participant.role}`} title={participant.role}>{participant.name}{participant.id === round.hostSeatId ? ' ★' : ''}</span>)}
          </div>
        </div>

        {round.phase === 'lobby' && <div className="club-lobby">
          <article className="club-block">
            <p className="eyebrow">YOUR SEAT</p>
            <div className="club-lobby-fields">
              <label className="field">Name<input value={nameDraft} onChange={event => setNameDraft(event.target.value)} maxLength={40} /></label>
              <label className="field">Role<select value={roleDraft} onChange={event => setRoleDraft(event.target.value as ClubRole)}>{CLUB_ROLES.map(role => <option key={role.id} value={role.id}>{role.label}</option>)}</select></label>
              <button type="button" className="button secondary" onClick={() => updateProfile(nameDraft, roleDraft)}>Update seat</button>
            </div>
          </article>
          <article className="club-block">
            <p className="eyebrow">ROOM CONTROLS {canManage ? '' : '· host or judge only'}</p>
            <label className="field">Motion<input value={round.motion} onChange={event => dispatch({ type: 'motion', motion: event.target.value })} maxLength={300} disabled={!canManage} /></label>
            <label className="field">Format<select value={round.formatId} onChange={event => dispatch({ type: 'format', formatId: event.target.value as ClubFormatId })} disabled={!canManage}>{FORMATS.map(format => <option key={format.id} value={format.id}>{format.label}</option>)}</select></label>
            <button type="button" className="button primary" onClick={() => dispatch({ type: 'phase', phase: 'live' })} disabled={!canManage}>Start live round →</button>
            <p className="club-note">Share the code <b>{round.roomCode}</b>. Everyone who joins sees the same flow, timer and POI queue.</p>
          </article>
        </div>}

        {round.phase !== 'lobby' && snapshot && <>
          <div className="club-console">
            <article className="club-block club-timer">
              <header><span>SPEECH {snapshot.segmentIndex + 1} / {snapshot.segmentCount}</span><b>{snapshot.segment.name}</b></header>
              <div className="club-clock"><b>{clock(anchoredRemainingMs ?? snapshot.remainingMs)}</b><span>{clock(anchoredElapsedMs ?? snapshot.elapsedMs)} spoken · {snapshot.overtimeMs ? `+${clock(snapshot.overtimeMs)} over` : snapshot.poiWindowOpen ? 'POI window open' : 'POI window closed'}</span></div>
              <div className="live-progress" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={snapshot.progress} aria-label="Speech progress"><i style={{ width: `${snapshot.progress}%` }} /></div>
              <div className="club-actions">
                <button type="button" className="button primary" onClick={() => dispatchTimer(round.timer.running ? 'pause' : 'start')} disabled={!canManage}>{round.timer.running ? 'Pause' : 'Start'}</button>
                <button type="button" className="button" onClick={() => dispatchTimer('previous')} disabled={!canManage || snapshot.segmentIndex === 0}>← Previous</button>
                <button type="button" className="button" onClick={() => dispatchTimer('next')} disabled={!canManage || snapshot.segmentIndex >= snapshot.segmentCount - 1}>Next →</button>
                <button type="button" className="quiet-link" onClick={() => dispatchTimer('reset')} disabled={!canManage}>Reset</button>
                {isPanel && /whip|summary|reply/i.test(snapshot.segment.name) && <button type="button" className="quiet-link" onClick={() => dispatch({ type: 'new-matter-flag', atMs: serverNowMs, note: '' })} disabled={!round.timer.anchor}>Flag new matter</button>}
              </div>
              {round.newMatterFlags.length > 0 && <p className="club-note">{round.newMatterFlags.length} new-matter flag{round.newMatterFlags.length === 1 ? '' : 's'} · last at {clock(round.newMatterFlags[round.newMatterFlags.length - 1].elapsedMs)}</p>}
            </article>

            <article className="club-block club-poi">
              <header><span>POI QUEUE</span><b>{pendingPois.length} waiting</b></header>
              {round.pois.filter(poi => poi.status === 'accepted').map(poi => <p key={poi.id} className="club-note" role="timer">POI in progress · {Math.ceil(poiRemainingMs(poi, serverNowMs) / 1000)}s left</p>)}
              <button type="button" className="button primary full" onClick={() => dispatch({ type: 'poi-offer', poi: { id: `poi-${Date.now()}`, fromSeatId: seat.id, fromLabel: seat.name, toSegmentIndex: snapshot.segmentIndex, status: 'pending', offeredAtMs: Date.now() + clockSync.offsetMs, resolvedAtMs: null } })} disabled={!snapshot.poiWindowOpen || !['prop', 'opp'].includes(mySeat?.role ?? '')}>Offer a point of information</button>
              <p className="club-note">{snapshot.segment.poiAllowed ? snapshot.poiWindowOpen ? 'The floor is open: offer a short question or concession.' : `POIs open after ${snapshot.segment.protectedTimeSeconds}s and close ${snapshot.segment.poiCloseBeforeEndSeconds}s before time.` : 'This speech does not take POIs.'}</p>
              <ul className="club-poi-list">
                {pendingPois.map(poi => <li key={poi.id}>
                  <div><b>{poi.fromLabel}</b><small>speech {poi.toSegmentIndex + 1}</small></div>
                  <div><button type="button" onClick={() => dispatch({ type: 'poi-resolve', id: poi.id, status: 'accepted', atMs: Date.now() + clockSync.offsetMs })} disabled={!canManage && !['prop', 'opp'].includes(mySeat?.role ?? '')}>Accept</button><button type="button" onClick={() => dispatch({ type: 'poi-resolve', id: poi.id, status: 'declined', atMs: Date.now() + clockSync.offsetMs })} disabled={!canManage && !['prop', 'opp'].includes(mySeat?.role ?? '')}>Decline</button><button type="button" onClick={() => dispatch({ type: 'poi-resolve', id: poi.id, status: 'withdrawn', atMs: Date.now() + clockSync.offsetMs })} disabled={!canManage && !['prop', 'opp'].includes(mySeat?.role ?? '')}>Withdraw</button></div>
                </li>)}
                {!pendingPois.length && <li className="empty">No offers waiting. The speaker decides; the clock decides when.</li>}
              </ul>
            </article>
          </div>

          <div className="club-console">
            <article className="club-block club-flow">
              <header><span>LIVE FLOW · {round.flow.length} CARDS</span><b>{round.flow.filter(node => node.status === 'dropped').length} dropped</b></header>
              <details className="club-speech-flow">
                <summary>Paste a speech → flow nodes</summary>
                <label className="field">Transcript<textarea value={speechDraft} onChange={event => setSpeechDraft(event.target.value)} rows={4} maxLength={20_000} placeholder="[00:00] They said... Because... This means..." /></label>
                <div className="club-actions">
                  <button type="button" className="button secondary" onClick={extractSpeech} disabled={!mySeat || mySeat.role === 'spectator' || speechDraft.trim().length < 12}>Extract flow nodes</button>
                  <button type="button" className="button secondary" onClick={() => void refineFlowWithAi()} disabled={!online || !round.flow.length}>Refine with AI</button>
                </div>
                {aiRefineNote && <p className="club-note" role="status">{aiRefineNote}</p>}
              </details>
              <details className="club-private-notes">
                <summary>Private notes · only you</summary>
                <div className="club-composer-row">
                  <label className="field">Note<textarea value={noteDraft.text} onChange={event => setNoteDraft(current => ({ ...current, text: event.target.value }))} rows={2} maxLength={600} placeholder="A rebuttal idea, a POI question, a whip extension…" /></label>
                  <label className="field">Type<select value={noteDraft.kind} onChange={event => setNoteDraft(current => ({ ...current, kind: event.target.value as FlowUnitKind }))}><option value="claim">Claim</option><option value="warrant">Warrant</option><option value="impact">Impact</option><option value="rebuttal">Rebuttal</option><option value="weighing">Weighing</option><option value="poi">POI</option></select></label>
                  <button type="button" className="button secondary" onClick={addSeatNote} disabled={!mySeat || !noteDraft.text.trim()}>Save note</button>
                </div>
                <ul className="club-poi-list">
                  {myNotes.map(note => <li key={note.noteId}>
                    <div><b>{note.draftKind}</b><small>{note.text.slice(0, 110)}</small></div>
                    <div><button type="button" onClick={() => promoteSeatNote(note.noteId)} disabled={Boolean(note.promotedToNodeId)}>{note.promotedToNodeId ? 'Shared' : 'Promote to shared flow'}</button></div>
                  </li>)}
                  {!myNotes.length && <li className="empty">Prep, POI questions and whip extensions stay on this device until you promote them.</li>}
                </ul>
              </details>
              <div className="club-composer">
                <label className="field">Claim<input value={composer.claim} onChange={event => setComposer(current => ({ ...current, claim: event.target.value }))} maxLength={400} placeholder="One sentence" /></label>
                <label className="field">Warrant<input value={composer.warrant} onChange={event => setComposer(current => ({ ...current, warrant: event.target.value }))} maxLength={600} placeholder="Mechanism" /></label>
                <label className="field">Impact<input value={composer.impact} onChange={event => setComposer(current => ({ ...current, impact: event.target.value }))} maxLength={400} placeholder="So what, who, how much" /></label>
                <div className="club-composer-row">
                  <label className="field">Bench<select value={composer.side} onChange={event => setComposer(current => ({ ...current, side: event.target.value as ClubFlowNode['side'] }))}><option value="proposition">Proposition</option><option value="opposition">Opposition</option><option value="neutral">Neutral</option></select></label>
                  <label className="field">Type<select value={composer.kind} onChange={event => setComposer(current => ({ ...current, kind: event.target.value as ClubFlowNode['kind'] }))}><option value="argument">Argument</option><option value="rebuttal">Rebuttal</option><option value="extension">Extension</option><option value="poi">POI</option><option value="weighing">Weighing</option></select></label>
                  <button type="button" className="button primary" onClick={addFlow} disabled={!mySeat || mySeat.role === 'spectator' || composer.claim.trim().length < 3}>Add card</button>
                </div>
              </div>
              <div className="club-flow-list">
                {round.flow.map(node => <article key={node.id} className={`club-flow-card ${node.side} ${node.status}`}>
                  <header><span>{node.side} · {node.kind}</span><select value={node.status} onChange={event => dispatch({ type: 'flow-status', id: node.id, status: event.target.value as ClubFlowNode['status'] })} disabled={!mySeat || mySeat.role === 'spectator'} aria-label={`Status of ${node.claim}`}><option value="open">Open</option><option value="answered">Answered</option><option value="dropped">Dropped</option><option value="extended">Extended</option></select></header>
                  <b>{node.claim}</b>
                  {node.warrant && <p><em>W</em>{node.warrant}</p>}
                  {node.impact && <p><em>I</em>{node.impact}</p>}
                  <footer><small>speech {node.segmentIndex + 1}</small><button type="button" className="quiet-link" onClick={() => dispatch({ type: 'flow-remove', id: node.id })} disabled={!mySeat || mySeat.role === 'spectator'}>Remove</button></footer>
                </article>)}
                {!round.flow.length && <p className="arena-empty">No cards yet. The first speaker adds the opening argument.</p>}
              </div>
            </article>

            <article className="club-block club-ballot">
              <header><span>JUDGE BALLOT</span><b>{round.ballots.length} released</b></header>
              {adjudicationMath && <div className="club-note">
                <b>Clash survival</b> · {adjudicationMath.speakerScorecards.length} speakers · {Object.values(adjudicationMath.nodeEvaluations).filter(entry => entry.isDropped).length} dropped
                <ul className="club-poi-list">{adjudicationMath.speakerScorecards.slice(0, 4).map(card => <li key={card.seatId}>
                  <div><b>{card.seatId.slice(0, 8)}</b><small>{card.total} pts · clash {card.clashAndWeighing} · novelty {card.averageNovelty}</small></div>
                </li>)}</ul>
              </div>}
              {isChair && <button type="button" className="button primary full" onClick={generateBallot} disabled={!round.flow.length}>Generate &amp; release chair RFD</button>}
              {isPanel && !isChair && <button type="button" className="button primary full" onClick={submitPanelBallot} disabled={!round.flow.length}>Submit private ballot to panel</button>}
              {!isPanel && <p className="club-note">Ballots are sealed until the chair releases them. Wing drafts never reach this room feed.</p>}
              {isPanel && <div className="club-panel-drafts">
                <p className="eyebrow">PANEL ONLY · NOT VISIBLE TO DEBATERS</p>
                {panelBlocked && <p className="club-note" role="status">Panel sync is limited: {panelBlocked} Drafts stay on this device.</p>}
                {Object.values(panelDrafts).length ? Object.values(panelDrafts).map(draft => <article key={draft.id}>
                  <b>{draft.judgeLabel}</b><span>{draft.winner} · {draft.margin.toFixed(2)}</span>
                  <p>{draft.rfd.slice(0, 160)}…</p>
                  {isChair && draft.submittedBy !== seat.id && <button type="button" className="button secondary" onClick={() => releasePanelBallot(draft)}>Release to room</button>}
                </article>) : <p className="club-note">No wing drafts yet.</p>}
              </div>}
              {ballot && <div className="club-ballot-preview">
                <b>{ballot.winner === 'tie' ? 'Draw' : ballot.winner === 'proposition' ? 'Proposition wins' : 'Opposition wins'}</b>
                <span>margin {ballot.decisionMargin.toFixed(2)} · {ballot.clash.dropped.length} drops</span>
                <p>{ballot.rfdParagraphs[0]}</p>
                <RfdDrawer ballot={ballot} />
              </div>}
              {round.ballots.length > 0 && <ul className="club-ballot-list">{round.ballots.map(entry => <li key={entry.id}><b>{entry.judgeLabel}</b><span>{entry.winner} · {entry.margin.toFixed(2)}</span><p>{entry.rfd.slice(0, 160)}…</p></li>)}</ul>}
              {round.flow.length > 0 && online && <Suspense fallback={<p className="club-note">Loading post-round analytics…</p>}>
                <PostRoundAnalytics
                  cards={round.flow.map(node => ({ id: node.id, segmentIndex: node.segmentIndex, side: node.side, status: node.status }))}
                  panelBallots={round.ballots.map(entry => {
                    const points: Record<string, number> = {};
                    const ranks: Record<string, number> = {};
                    const ordered = [...entry.speakerScores].sort((a, b) => b.points - a.points);
                    ordered.forEach((score, index) => {
                      const key = `Speech ${score.segmentIndex + 1}`;
                      points[key] = score.points;
                      ranks[key] = ranks[key] ?? index + 1;
                    });
                    return { judgeLabel: entry.judgeLabel, role: entry.authorRole === 'chair' ? 'chair' as const : 'wing' as const, ranks, points, released: entry.released !== false };
                  })}
                />
              </Suspense>}
              {round.flow.length > 0 && !online && <p className="club-note">Analytics will return when you are back online.</p>}
            </article>
          </div>

          <ClubTabulation round={round} seat={seat} isChair={isChair} />

          <div className="club-room-footer">
            {round.phase === 'live' && <button type="button" className="button secondary" onClick={() => dispatch({ type: 'phase', phase: 'completed' })} disabled={!canManage}>End round</button>}
            {round.phase === 'completed' && <span className="club-note">Round complete. The flow and ballots stay saved in this browser.</span>}
            <button type="button" className="quiet-link" onClick={() => { setRound(null); window.history.replaceState(null, '', '/club'); }}>Leave room</button>
          </div>
        </>}
      </section>}
    </main>
  </div>;
}
