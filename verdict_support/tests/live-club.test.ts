import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  CLUB_SCHEMA, clubTimerSnapshot, createClubRound, createRoomCode, createSeat, createSupabaseClubTransport,
  drainClubEvents, loadClubRound, normalizeRoomCode, queueClubEvent, reconnectDelay, reduceClubEvent,
  sanitizeClubState, saveClubRound, timerElapsed, type ClubEvent, type ClubMessage, type ClubRoundState,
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
