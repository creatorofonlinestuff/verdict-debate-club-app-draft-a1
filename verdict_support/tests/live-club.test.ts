import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  CLUB_SCHEMA, applyClubOperation, clubTimerSnapshot, consumeRateLimit, createClubRound, createLocalClubTransport,
  createRoomCode, createSeat, createSupabaseClubTransport, drainClubEvents, drainClubOperations, isRoomExpired,
  loadClubRound, normalizeRoomCode, parsePanelMessage, pruneExpiredRooms, queueClubEvent, queueClubOperation,
  acknowledgeInflightOperations, addInflightOperation, mergeInflightIntoSnapshot, preferSnapshot, readInflightOperations, realtimeChannelStats, reconnectDelay, redactClubStateFor, reduceClubEvent, roomCapacity, sanitizeClubState, saveClubRound, timerElapsed,
  type ClubEvent, type ClubMessage, type ClubOperation, type ClubPanelBallot, type ClubRoundState,
} from '../src/lib/liveClub.ts';
import { ResilientStorage, type StorageLike } from '../src/lib/resilientStorage.ts';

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

const host = () => createSeat({ id: 'seat-host', name: 'Aarav', role: 'prop', nowMs: 1000 });
const other = () => createSeat({ id: 'seat-other', name: 'Mira', role: 'opp', nowMs: 2000 });

const round = (): ClubRoundState => createClubRound({ roomCode: 'ABC234', motion: 'This House would test live rooms', formatId: 'bp', host: host() });

const apply = (state: ClubRoundState, event: ClubEvent, actor = 'seat-host'): ClubRoundState => reduceClubEvent(state, event, actor);

test('room codes are six unambiguous characters and normalise safely', () => {
  const sequence = [0, 0.1, 0.2, 0.3, 0.4, 0.9];
  const code = createRoomCode(() => sequence.shift() ?? 0);
  assert.match(code, /^[A-HJ-NP-Z2-9]{6}$/);
  assert.equal(normalizeRoomCode(code.toLowerCase()), code);
  assert.equal(normalizeRoomCode('ABC'), '');
  assert.equal(normalizeRoomCode('ABC01O'), '');
});

test('a round starts with the host seated and a valid format', () => {
  const state = round();
  assert.equal(state.roomCode, 'ABC234');
  assert.equal(state.participants.length, 1);
  assert.equal(state.participants[0].role, 'prop');
  assert.equal(state.participants[0].side, 'proposition');
  assert.equal(state.phase, 'lobby');
  assert.equal(clubTimerSnapshot(state, 0).segmentCount, 6);
});

test('seats join, change role and only managers change the motion', () => {
  let state = round();
  state = apply(state, { type: 'join', seat: other() }, 'seat-other');
  assert.equal(state.participants.length, 2);
  state = apply(state, { type: 'role', seatId: 'seat-other', role: 'chair' }, 'seat-other');
  assert.equal(state.participants[1].role, 'chair');
  assert.equal(state.participants[1].side, 'neutral');
  const unchanged = apply(state, { type: 'motion', motion: 'Hijacked motion' }, 'seat-prop-unknown');
  assert.equal(unchanged, state);
  state = apply(state, { type: 'motion', motion: 'A better motion for the room' }, 'seat-host');
  assert.equal(state.motion, 'A better motion for the room');
});

test('the shared timer accumulates elapsed time and expires pending POIs on speaker change', () => {
  let state = round();
  state = apply(state, { type: 'phase', phase: 'live' });
  state = apply(state, { type: 'timer', action: 'start', atMs: 10_000 });
  assert.equal(timerElapsed(state.timer, 12_500), 2_500);
  state = apply(state, { type: 'poi-offer', poi: { id: 'poi-1', fromSeatId: 'seat-host', fromLabel: 'Aarav', toSegmentIndex: 0, status: 'pending', offeredAtMs: 11_000, resolvedAtMs: null } });
  assert.equal(state.pois.filter(poi => poi.status === 'pending').length, 1);
  state = apply(state, { type: 'timer', action: 'pause', atMs: 15_000 });
  assert.equal(state.timer.elapsedMs, 5_000);
  state = apply(state, { type: 'timer', action: 'next', atMs: 16_000 });
  assert.equal(state.timer.segmentIndex, 1);
  assert.equal(state.pois[0].status, 'expired');
});

test('POIs are capped and cannot be duplicated by one seat', () => {
  let state = round();
  state = apply(state, { type: 'phase', phase: 'live' });
  state = apply(state, { type: 'poi-offer', poi: { id: 'poi-1', fromSeatId: 'seat-host', fromLabel: 'Aarav', toSegmentIndex: 0, status: 'pending', offeredAtMs: 1, resolvedAtMs: null } });
  const duplicate = apply(state, { type: 'poi-offer', poi: { id: 'poi-2', fromSeatId: 'seat-host', fromLabel: 'Aarav', toSegmentIndex: 0, status: 'pending', offeredAtMs: 2, resolvedAtMs: null } });
  assert.equal(duplicate, state);
  state = apply(state, { type: 'poi-resolve', id: 'poi-1', status: 'accepted', atMs: 3 });
  assert.equal(state.pois[0].status, 'accepted');
});

test('flow cards are added, statused and removed by seated members only', () => {
  let state = round();
  const node = { id: 'flow-1', side: 'proposition' as const, kind: 'argument' as const, claim: 'AI tutors widen access', warrant: 'Because specialist teachers are scarce', impact: 'Rural students lose subjects', status: 'open' as const, segmentIndex: 0, authorSeatId: 'forged', createdAtMs: 1 };
  const denied = apply(state, { type: 'flow-add', node }, 'ghost');
  assert.equal(denied, state);
  state = apply(state, { type: 'flow-add', node });
  assert.equal(state.flow.length, 1);
  assert.equal(state.flow[0].authorSeatId, 'seat-host');
  state = apply(state, { type: 'flow-status', id: 'flow-1', status: 'dropped' });
  assert.equal(state.flow[0].status, 'dropped');
  state = apply(state, { type: 'flow-remove', id: 'flow-1' });
  assert.equal(state.flow.length, 0);
});

test('ballots require a judge or host and are replaced per judge', () => {
  let state = round();
  const ballot = { id: 'ballot-1', judgeSeatId: 'forged', judgeLabel: 'Aarav', winner: 'proposition' as const, margin: 1.2, rfd: 'Because the proposition survived.', speakerScores: [{ segmentIndex: 0, speaker: 'Aarav', points: 75, scale: 'wsdc' }], updatedAtMs: 1 };
  state = apply(state, { type: 'ballot', ballot }, 'seat-stranger');
  assert.equal(state.ballots.length, 0);
  state = apply(state, { type: 'ballot', ballot });
  assert.equal(state.ballots.length, 1);
  assert.equal(state.ballots[0].judgeSeatId, 'seat-host');
  state = apply(state, { type: 'ballot', ballot: { ...ballot, id: 'ballot-2', winner: 'opposition' } });
  assert.equal(state.ballots.length, 1);
  assert.equal(state.ballots[0].winner, 'opposition');
});

test('incoming state is sanitised: bad codes and seats are rejected, arrays capped', () => {
  assert.equal(sanitizeClubState({ schema: CLUB_SCHEMA, roomCode: 'NOPE', participants: [] }), null);
  assert.equal(sanitizeClubState({ schema: CLUB_SCHEMA, roomCode: 'ABC234', participants: [] }), null);
  const state = round();
  state.flow = Array.from({ length: 300 }, (_, index) => ({ id: `n-${index}`, side: 'proposition' as const, kind: 'argument' as const, claim: `Claim ${index}`, warrant: '', impact: '', status: 'open' as const, segmentIndex: 0, authorSeatId: 'seat-host', createdAtMs: index }));
  state.participants = Array.from({ length: 80 }, (_, index) => createSeat({ id: `seat-${index}`, name: `Seat ${index}` }));
  const clean = sanitizeClubState(JSON.parse(JSON.stringify(state)));
  assert.ok(clean);
  assert.equal(clean.flow.length, 200);
  assert.equal(clean.participants.length, 60);
});

test('reconnect backoff is bounded and jittered', () => {
  const low = reconnectDelay(0, () => 0);
  const high = reconnectDelay(0, () => 1);
  assert.ok(low >= 375 && low <= 500);
  assert.ok(high >= 500 && high <= 750);
  assert.ok(reconnectDelay(20, () => 1) <= 15_000);
});

test('the Supabase transport queues sends until subscribed and unsubscribes on close', () => {
  const sent: unknown[] = [];
  let statusCallback: ((status: string) => void) | null = null;
  let unsubscribed = false;
  let tracked = false;
  const channel = {
    on() { return channel; },
    subscribe(callback?: (status: string) => void) { statusCallback = callback ?? null; return channel; },
    send(payload: unknown) { sent.push(payload); return Promise.resolve(); },
    unsubscribe() { unsubscribed = true; return Promise.resolve(); },
    presenceState() { return { 'seat-1': [{}] }; },
    track() { tracked = true; return Promise.resolve(); },
  };
  const transport = createSupabaseClubTransport({ channel: () => channel }, 'ABC234', () => {}, () => {}, 'seat-1');
  const message: ClubMessage = { schema: CLUB_SCHEMA, roomCode: 'ABC234', kind: 'event', senderId: 'seat-1', event: { type: 'phase', phase: 'live' }, sentAtMs: 1 };
  transport.send(message);
  assert.equal(sent.length, 0, 'nothing is sent before the channel is subscribed');
  assert.ok(statusCallback);
  (statusCallback as (status: string) => void)('SUBSCRIBED');
  assert.equal(sent.length, 1);
  assert.equal(tracked, true);
  transport.close();
  assert.equal(unsubscribed, true);
});

const operation = (overrides: Partial<ClubOperation> = {}): ClubOperation => ({
  opId: 'op-1', clientId: 'seat-host', seq: 1, lamport: 2,
  event: { type: 'motion', motion: 'A motion changed by operation' }, ...overrides,
});

test('operations are deduplicated and stale seq/lamport packets are rejected', () => {
  let state = round();
  const first = applyClubOperation(state, operation());
  assert.equal(first.applied, true);
  assert.equal(first.state.motion, 'A motion changed by operation');
  assert.ok(first.state.seenOps.includes('op-1'));
  state = first.state;

  assert.equal(applyClubOperation(state, operation()).reason, 'duplicate');
  assert.equal(applyClubOperation(state, operation({ opId: 'op-2', seq: 1, lamport: 9 })).reason, 'stale-seq');
  assert.equal(applyClubOperation(state, operation({ opId: 'op-3', seq: 3, lamport: 1, event: { type: 'motion', motion: 'An older motion write' } })).reason, 'stale-lamport');
  const newer = applyClubOperation(state, operation({ opId: 'op-4', seq: 4, lamport: 10, event: { type: 'phase', phase: 'live' } }));
  assert.equal(newer.applied, true);
  assert.equal(newer.state.phase, 'live');
});

test('a replayed opId cannot duplicate a flow node after an outbox drain', () => {
  let state = round();
  const node = { id: 'flow-op', side: 'proposition' as const, kind: 'argument' as const, claim: 'A durable point', warrant: 'Because it is queued', impact: 'Nothing is lost', status: 'open' as const, segmentIndex: 0, authorSeatId: 'seat-host', createdAtMs: 1 };
  const op = operation({ opId: 'flow-op-1', seq: 1, lamport: 2, event: { type: 'flow-add', node } });
  state = applyClubOperation(state, op).state;
  const replay = applyClubOperation(state, op);
  assert.equal(replay.applied, false);
  assert.equal(replay.state.flow.length, 1);
});

test('spectators cannot mutate flow, POIs, the timer or ballots', () => {
  let state = round();
  state = apply(state, { type: 'join', seat: createSeat({ id: 'seat-spec', name: 'Sam', role: 'spectator' }) }, 'seat-spec');
  state = apply(state, { type: 'phase', phase: 'live' });
  const before = state;
  assert.equal(apply(state, { type: 'flow-add', node: { id: 'f1', side: 'proposition', kind: 'argument', claim: 'Spectator point', warrant: '', impact: '', status: 'open', segmentIndex: 0, authorSeatId: 'seat-spec', createdAtMs: 1 } }, 'seat-spec'), before);
  assert.equal(apply(state, { type: 'poi-offer', poi: { id: 'p1', fromSeatId: 'seat-spec', fromLabel: 'Sam', toSegmentIndex: 0, status: 'pending', offeredAtMs: 1, resolvedAtMs: null } }, 'seat-spec'), before);
  assert.equal(apply(state, { type: 'timer', action: 'start', atMs: 1 }, 'seat-spec'), before);
  assert.equal(apply(state, { type: 'ballot', ballot: { id: 'b1', judgeSeatId: 'seat-spec', judgeLabel: 'Sam', winner: 'proposition', margin: 1, rfd: 'x', speakerScores: [], updatedAtMs: 1 } }, 'seat-spec'), before);
});

test('wing ballots stay off the shared state; only the chair can release', () => {
  let state = round();
  state = apply(state, { type: 'join', seat: createSeat({ id: 'seat-wing', name: 'Wing', role: 'wing' }) }, 'seat-wing');
  const ballot = { id: 'b-wing', judgeSeatId: 'seat-wing', judgeLabel: 'Wing', winner: 'opposition' as const, margin: 2, rfd: 'Private draft', speakerScores: [], updatedAtMs: 1 };
  assert.equal(apply(state, { type: 'ballot', ballot }, 'seat-wing'), state);
  const chairRelease = apply(state, { type: 'ballot-release', ballot: { ...ballot, judgeLabel: 'Chair' } }, 'seat-host');
  assert.equal(chairRelease.ballots.length, 1);
  assert.equal(chairRelease.ballots[0].released, true);

  const panel: ClubPanelBallot = { ...ballot, status: 'submitted', submittedBy: 'seat-wing' };
  const message = parsePanelMessage({ kind: 'panel-ballot', roomCode: 'ABC234', senderId: 'seat-wing', ballot: panel, sentAtMs: 1 }, 'ABC234');
  assert.ok(message);
  assert.equal(message.ballot.rfd, 'Private draft');
  assert.equal(parsePanelMessage({ kind: 'panel-ballot', roomCode: 'OTHER1', ballot: panel }, 'ABC234'), null);

  const leaked = { ...state, ballots: [{ ...ballot, released: false }] };
  assert.equal(redactClubStateFor(leaked, 'prop').ballots.length, 0);
  assert.equal(redactClubStateFor(leaked, 'spectator').ballots.length, 0);
  assert.equal(redactClubStateFor(leaked, 'chair').ballots.length, 1);
});

test('seat caps follow the format', () => {
  assert.equal(roomCapacity('bp').speakers, 8);
  assert.equal(roomCapacity('wsdc').speakers, 6);
  assert.equal(roomCapacity('pf').speakers, 4);
  assert.equal(roomCapacity('ld').speakers, 2);
  let state = createClubRound({ roomCode: 'ABC234', motion: 'Cap test motion', formatId: 'ld', host: host() });
  state = apply(state, { type: 'join', seat: createSeat({ id: 'seat-opp', name: 'Opp', role: 'opp' }) }, 'seat-opp');
  const third = apply(state, { type: 'join', seat: createSeat({ id: 'seat-third', name: 'Third', role: 'prop' }) }, 'seat-third');
  assert.equal(third, state, 'a third LD speaker is over the cap');
  const judge = apply(state, { type: 'join', seat: createSeat({ id: 'seat-judge', name: 'Judge', role: 'chair' }) }, 'seat-judge');
  assert.equal(judge.participants.length, 3);
});

test('inactive rooms expire and are pruned from storage', () => {
  const storage = memoryStorage();
  const state = { ...round(), lastActivityMs: 1_000, updatedAtMs: 1_000 };
  saveClubRound(state, storage);
  assert.equal(isRoomExpired(state, 1_000 + 5 * 60 * 60 * 1000), true);
  assert.equal(loadClubRound('ABC234', storage), null, 'an expired room is removed on read');

  saveClubRound(state, storage);
  const removed = pruneExpiredRooms(storage, 1_000 + 5 * 60 * 60 * 1000);
  assert.deepEqual(removed, ['ABC234']);
  assert.equal(loadClubRound('ABC234', storage), null);
});

test('room create/join rate limiting is a sliding window', () => {
  let bucket = null;
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const result = consumeRateLimit(bucket, 5, 60_000, 1_000);
    assert.equal(result.allowed, true);
    bucket = result.bucket;
  }
  const blocked = consumeRateLimit(bucket, 5, 60_000, 1_500);
  assert.equal(blocked.allowed, false);
  assert.ok(blocked.retryAfterMs > 0);
  assert.equal(consumeRateLimit(blocked.bucket, 5, 60_000, 61_500).allowed, true);
});

test('queuing the same operation twice drains it exactly once', async () => {
  const storage = memoryStorage();
  const op = operation({ opId: 'op-dedupe' });
  queueClubOperation('ABC234', op, storage);
  queueClubOperation('ABC234', op, storage);
  const sent: string[] = [];
  const result = await drainClubOperations(async (operation, code) => { sent.push(`${code}:${operation.opId}`); return true; }, storage);
  assert.deepEqual(result, { sent: 1, failed: 0, remaining: 0 });
  assert.deepEqual(sent, ['ABC234:op-dedupe']);
});

test('panel ballots travel on the private judge channel, never the room feed', () => {
  const roundId = '11111111-1111-4111-8111-111111111111';
  const sent: { channel: string; payload: unknown }[] = [];
  const handlers: Record<string, ((payload: unknown) => void)[]> = {};
  const created: { name: string; private: boolean }[] = [];
  const makeChannel = (name: string, options?: Record<string, unknown>) => {
    created.push({ name, private: (options as { config?: { private?: boolean } } | undefined)?.config?.private === true });
    const channel = {
      on(_type: string, filter: Record<string, unknown>, callback: (payload: unknown) => void) { (handlers[`${name}:${String(filter.event)}`] ??= []).push(callback); return channel; },
      subscribe(callback?: (status: string) => void) { callback?.('SUBSCRIBED'); return channel; },
      send(payload: unknown) { sent.push({ channel: name, payload }); return Promise.resolve(); },
      unsubscribe() { return Promise.resolve(); },
      presenceState() { return {}; },
      track() { return Promise.resolve(); },
    };
    return channel;
  };
  const received: ClubPanelBallot[] = [];
  const transport = createSupabaseClubTransport({ channel: makeChannel }, 'PANEL2', () => {}, () => {}, 'seat-chair', { panel: true, roundId, onPanel: message => received.push(message.ballot) });
  const ballot: ClubPanelBallot = { id: 'p-1', judgeSeatId: 'seat-wing', judgeLabel: 'Wing', winner: 'opposition', margin: 1, rfd: 'Private', speakerScores: [], updatedAtMs: 1, status: 'submitted', submittedBy: 'seat-wing' };
  transport.sendPanel?.({ kind: 'panel-ballot', roomCode: 'PANEL2', senderId: 'seat-wing', ballot, sentAtMs: 1 });
  assert.equal(sent.length, 1);
  assert.equal(sent[0].channel, `club-panel:${roundId}`);
  assert.equal(created.find(entry => entry.name === `club-panel:${roundId}`)?.private, true, 'the judge channel is a private Realtime channel');
  assert.equal(sent.some(entry => entry.channel === 'club-room:PANEL2'), false, 'the room feed carries no ballot');
  handlers[`club-panel:${roundId}:club-panel`]?.[0]?.({ payload: { kind: 'panel-ballot', roomCode: 'PANEL2', senderId: 'seat-wing', ballot, sentAtMs: 2 } });
  assert.equal(received.length, 1);
  assert.equal(received[0].rfd, 'Private');
  transport.close();
});

test('a panel without a database round fails closed instead of using a public topic', () => {
  const created: string[] = [];
  const blocked: string[] = [];
  const makeChannel = (name: string) => {
    void name;
    const channel = {
      on() { return channel; },
      subscribe() { return channel; },
      send() { return Promise.resolve(); },
      unsubscribe() { return Promise.resolve(); },
      presenceState() { return {}; },
      track() { return Promise.resolve(); },
    };
    return channel;
  };
  const transport = createSupabaseClubTransport({ channel: name => { created.push(name); return makeChannel(name); } }, 'PANEL3', () => {}, () => {}, 'seat-chair', { panel: true, onPanelBlocked: reason => blocked.push(reason) });
  const ballot: ClubPanelBallot = { id: 'p-2', judgeSeatId: 'seat-wing', judgeLabel: 'Wing', winner: 'tie', margin: 0, rfd: 'Private', speakerScores: [], updatedAtMs: 1, status: 'draft', submittedBy: 'seat-wing' };
  transport.sendPanel?.({ kind: 'panel-ballot', roomCode: 'PANEL3', senderId: 'seat-wing', ballot, sentAtMs: 1 });
  assert.equal(created.some(name => name.includes('panel')), false, 'no panel channel is opened without an authorizable topic');
  assert.ok(blocked.length >= 1);
  assert.match(blocked[0], /private judge channel|No private judge channel/i);
  transport.close();
});

test('sent operations stay in flight until an ACK releases them', () => {
  const storage = memoryStorage();
  const op = operation({ opId: 'op-inflight' });
  addInflightOperation('ABC234', op, storage);
  addInflightOperation('ABC234', op, storage);
  assert.equal(readInflightOperations('ABC234', storage).length, 1, 'the same opId is retained once');
  const dropped = acknowledgeInflightOperations('ABC234', ['op-inflight', 'unknown'], storage);
  assert.deepEqual(dropped.map(entry => entry.opId), ['op-inflight']);
  assert.deepEqual(readInflightOperations('ABC234', storage), []);
});

test('adopting a snapshot re-applies unacknowledged ops instead of losing them', () => {
  let snapshot = round();
  const first = applyClubOperation(snapshot, operation({ opId: 'op-1', seq: 1, event: { type: 'motion', motion: 'Already on the server' } }));
  assert.equal(first.applied, true);
  snapshot = first.state;
  const pending = operation({ opId: 'op-2', seq: 2, lamport: 3, event: { type: 'motion', motion: 'In flight' } });
  const stale = operation({ opId: 'op-stale', seq: 1, lamport: 1, event: { type: 'motion', motion: 'Superseded' } });
  const merged = mergeInflightIntoSnapshot(snapshot, [pending, operation({ opId: 'op-1', seq: 1 }), stale]);
  assert.equal(merged.state.motion, 'In flight');
  assert.ok(merged.state.seenOps.includes('op-2'));
  assert.ok(merged.acknowledged.includes('op-1'));
  assert.ok(merged.acknowledged.includes('op-stale'));
  assert.equal(merged.acknowledged.includes('op-2'), false);
  assert.equal(applyClubOperation(merged.state, pending).reason, 'duplicate', 'the merge is idempotent');
});

test('ack frames are bounded, validated and delivered', () => {
  const handlers: Record<string, ((payload: unknown) => void)[]> = {};
  const makeChannel = () => {
    const channel = {
      on(_type: string, filter: Record<string, unknown>, callback: (payload: unknown) => void) { (handlers[`club-room:ACK001:${String(filter.event)}`] ??= []).push(callback); return channel; },
      subscribe(callback?: (status: string) => void) { callback?.('SUBSCRIBED'); return channel; },
      send() { return Promise.resolve(); },
      unsubscribe() { return Promise.resolve(); },
      presenceState() { return {}; },
      track() { return Promise.resolve(); },
    };
    return channel;
  };
  const messages: ClubMessage[] = [];
  const transport = createSupabaseClubTransport({ channel: makeChannel }, 'ACK001', message => messages.push(message), () => {}, 'seat-host');
  const deliver = (opIds: unknown) => handlers['club-room:ACK001:club-message']?.[0]?.({ payload: { schema: CLUB_SCHEMA, roomCode: 'ACK001', senderId: 'seat-wing', kind: 'ack', opIds, sentAtMs: 1 } });
  deliver(['op-9']);
  deliver(Array.from({ length: 100 }, (_, index) => `op-${index}`));
  deliver([]);
  deliver(['x'.repeat(200), 42]);
  assert.equal(messages.length, 2, 'an empty or invalid ack is dropped');
  assert.deepEqual(messages[0].kind === 'ack' ? messages[0].opIds : [], ['op-9']);
  assert.equal(messages[1].kind === 'ack' ? messages[1].opIds.length : 0, 50, 'opIds are capped');
  handlers['club-room:ACK001:club-message']?.[0]?.({ payload: { schema: CLUB_SCHEMA, roomCode: 'ACK001', senderId: 'seat-wing', kind: 'sync-request', reason: 'reconnect', sentAtMs: 2 } });
  assert.equal(messages[2].kind, 'sync-request');
  assert.equal(messages[2].kind === 'sync-request' ? messages[2].reason : '', 'reconnect');
  transport.close();
});

test('snapshot precedence never lets a cold fork replace a real room', () => {
  const base = round();
  const hostId = base.hostSeatId;
  const older = { ...base, revision: base.revision + 1 };
  const newer = { ...base, revision: base.revision + 2 };
  assert.equal(preferSnapshot(older, newer), true);
  assert.equal(preferSnapshot(newer, older), false);
  // Equal revision: the room with more seated participants wins.
  const crowded = { ...older, participants: [...older.participants, { ...older.participants[0], id: 'seat-extra' }] };
  assert.equal(preferSnapshot(older, crowded), true);
  assert.equal(preferSnapshot(crowded, older), false);
  // Equal revision and field: the fresher snapshot wins.
  assert.equal(preferSnapshot(older, { ...older, updatedAtMs: older.updatedAtMs + 1 }), true);
  // A provisional cold join has no host and always yields to a real room.
  const fork = { ...base, revision: 0, hostSeatId: '' };
  assert.equal(preferSnapshot(fork, { ...base, hostSeatId: hostId }), true);
  assert.equal(preferSnapshot({ ...base, hostSeatId: hostId }, fork), false);
});

test('a dead Supabase channel is replaced with bounded backoff and no registry leak', async () => {
  const statuses: ((status: string) => void)[] = [];
  let created = 0;
  const makeChannel = () => {
    created += 1;
    const channel = {
      on() { return channel; },
      subscribe(callback?: (status: string) => void) { if (callback) statuses.push(callback); return channel; },
      send() { return Promise.resolve(); },
      unsubscribe() { return Promise.resolve(); },
      presenceState() { return {}; },
      track() { return Promise.resolve(); },
    };
    return channel;
  };
  const before = realtimeChannelStats().active;
  const transport = createSupabaseClubTransport({ channel: makeChannel }, 'DROP01', () => {}, () => {}, 'seat-1');
  assert.equal(created, 1);
  statuses[0]('CHANNEL_ERROR');
  await new Promise(resolve => setTimeout(resolve, 1_000));
  assert.ok(created >= 2, 'the dead channel is replaced');
  assert.equal(realtimeChannelStats().active, before + 1, 'the registry is keyed by topic, not by socket');
  statuses.at(-1)?.('SUBSCRIBED');
  transport.close();
  assert.equal(realtimeChannelStats().active, before);
});

test('closing a transport removes every channel it registered', () => {
  const roundId = '22222222-2222-4222-8222-222222222222';
  const makeChannel = () => {
    const channel = {
      on() { return channel; },
      subscribe() { return channel; },
      send() { return Promise.resolve(); },
      unsubscribe() { return Promise.resolve(); },
      presenceState() { return {}; },
      track() { return Promise.resolve(); },
    };
    return channel;
  };
  const before = realtimeChannelStats().active;
  const transport = createSupabaseClubTransport({ channel: makeChannel }, 'LEAK01', () => {}, () => {}, 'seat-chair', { panel: true, roundId });
  assert.equal(realtimeChannelStats().active, before + 2);
  assert.ok(realtimeChannelStats().topics.includes(`club-panel:${roundId}`));
  transport.close();
  assert.equal(realtimeChannelStats().active, before);
});

test('room state persists and queued events drain when the transport returns', async () => {
  const storage = memoryStorage();
  const state = round();
  assert.equal(saveClubRound(state, storage), true);
  assert.equal(loadClubRound('abc234', storage)?.roomCode, 'ABC234');
  assert.equal(loadClubRound('ZZZ999', storage), null);

  queueClubEvent('ABC234', { type: 'poi-offer', poi: { id: 'poi-q', fromSeatId: 'seat-host', fromLabel: 'Aarav', toSegmentIndex: 0, status: 'pending', offeredAtMs: 1, resolvedAtMs: null } }, storage);
  queueClubEvent('ABC234', { type: 'phase', phase: 'live' }, storage);
  const sent: ClubEvent[] = [];
  const result = await drainClubEvents(async event => { sent.push(event); return true; }, storage);
  assert.deepEqual(result, { sent: 2, failed: 0, remaining: 0 });
  assert.deepEqual(sent.map(event => event.type), ['poi-offer', 'phase']);
  const outbox = new ResilientStorage({ namespace: 'verdict-club', schemaVersion: 1, storage }).outbox();
  assert.equal(outbox.length, 0);
});
