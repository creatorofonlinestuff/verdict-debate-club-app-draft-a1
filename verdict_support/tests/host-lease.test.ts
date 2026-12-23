import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  HOST_LEASE_TIMEOUT_MS, applyClubOperation, createClubRound, createSeat, eligibleHostClaimants,
  reduceClubEvent, sanitizeClubState, type ClubEvent, type ClubOperation, type ClubRoundState,
} from '../src/lib/liveClub.ts';
import { clubStateDigest, digestHeartbeat, heartbeatMismatch } from '../src/lib/club/snapshotHeartbeat.ts';

const chair = () => createSeat({ id: 'seat-a', name: 'Chair', role: 'chair', nowMs: 1 });
const wing = () => createSeat({ id: 'seat-b', name: 'Wing', role: 'wing', nowMs: 2 });
const prop = () => createSeat({ id: 'seat-c', name: 'Prop', role: 'prop', nowMs: 3 });
const spectator = () => createSeat({ id: 'seat-d', name: 'Spec', role: 'spectator', nowMs: 4 });

const room = (): ClubRoundState => {
  let state = createClubRound({ roomCode: 'ABC234', motion: 'This House would fence the host', formatId: 'bp', host: chair() });
  state = reduceClubEvent(state, { type: 'join', seat: wing() }, 'seat-b');
  state = reduceClubEvent(state, { type: 'join', seat: prop() }, 'seat-c');
  state = reduceClubEvent(state, { type: 'join', seat: spectator() }, 'seat-d');
  return state;
};

/** The chair has gone silent; the wing is the freshest seated member. */
const chairGone = (state: ClubRoundState): ClubRoundState => ({
  ...state,
  participants: state.participants.map(entry => entry.id === 'seat-a'
    ? { ...entry, lastSeenAtMs: 1 }
    : entry.id === 'seat-b' ? { ...entry, lastSeenAtMs: Date.now() } : entry),
});

const transfer = (state: ClubRoundState, actor: string, nextEpoch: number, monoMs: number, reason: 'lease-expired' | 'chair-left' | 'explicit' = 'lease-expired'): ClubRoundState =>
  reduceClubEvent(state, { type: 'host-transfer', newHostSeatId: actor, nextEpoch, reason }, actor, monoMs);

const operation = (event: ClubEvent, overrides: Partial<ClubOperation> = {}): ClubOperation => ({
  opId: `op-${event.type}-${Math.random().toString(36).slice(2, 8)}`,
  clientId: 'seat-a', seq: 1, lamport: 10, hostEpoch: 0, event, ...overrides,
});

test('a silent host is replaced after the monotonic lease expires', () => {
  const state = chairGone({ ...room(), lastHostHeartbeatMonoMs: 1_000 });
  assert.deepEqual(eligibleHostClaimants(state, Date.now(), HOST_LEASE_TIMEOUT_MS).slice(0, 1), ['seat-b']);
  const next = transfer(state, 'seat-b', 1, 1_000 + HOST_LEASE_TIMEOUT_MS + 1);
  assert.equal(next.hostSeatId, 'seat-b');
  assert.equal(next.hostEpoch, 1);
  assert.equal(next.lastHostHeartbeatMonoMs, 1_000 + HOST_LEASE_TIMEOUT_MS + 1);
  assert.equal(next.revision, state.revision + 1);
});

test('a live lease rejects the same takeover one millisecond early', () => {
  const state = chairGone({ ...room(), lastHostHeartbeatMonoMs: 1_000 });
  const unchanged = transfer(state, 'seat-b', 1, 1_000 + HOST_LEASE_TIMEOUT_MS - 1);
  assert.equal(unchanged, state, 'the reducer returns the same object when nothing changed');
});

test('the chair outranks the lowest seat while it is active', () => {
  const base = room();
  const state = {
    ...base,
    lastHostHeartbeatMonoMs: 1_000,
    participants: base.participants.map(entry => ({ ...entry, lastSeenAtMs: Date.now() })),
  };
  assert.deepEqual(eligibleHostClaimants(state, Date.now(), HOST_LEASE_TIMEOUT_MS).slice(0, 1), ['seat-a']);
  const rejected = transfer(state, 'seat-b', 1, 1_000 + HOST_LEASE_TIMEOUT_MS + 1);
  assert.equal(rejected, state);
});

test('a stale host heartbeat cannot rewind the epoch or move the lease', () => {
  let state = chairGone({ ...room(), lastHostHeartbeatMonoMs: 1_000 });
  state = transfer(state, 'seat-b', 1, 8_000);
  const fence = state.lastHostHeartbeatMonoMs;
  const stale = reduceClubEvent(state, {
    type: 'heartbeat', hostSeatId: 'seat-a', hostEpoch: 0, seq: 99,
    merkleRoot: 'deadbeef', bucketHashes: { cards: 'x', speakers: 'x', timer: 'x', ballotsMeta: 'x' }, sentAtMs: 9_000,
  }, 'seat-a', 9_000);
  assert.equal(stale, state);
  assert.equal(stale.hostSeatId, 'seat-b');
  assert.equal(stale.hostEpoch, 1);
  assert.equal(stale.lastHostHeartbeatMonoMs, fence);
});

test('the canonical host heartbeat refreshes the lease without bumping the revision', () => {
  let state = transfer(chairGone({ ...room(), lastHostHeartbeatMonoMs: 1_000 }), 'seat-b', 1, 8_000);
  const revision = state.revision;
  state = reduceClubEvent(state, {
    type: 'heartbeat', hostSeatId: 'seat-b', hostEpoch: 1, seq: 7,
    merkleRoot: 'beef', bucketHashes: { cards: 'a', speakers: 'b', timer: 'c', ballotsMeta: 'd' }, sentAtMs: 8_500,
  }, 'seat-b', 9_500);
  assert.equal(state.lastHostHeartbeatMonoMs, 9_500);
  assert.equal(state.revision, revision, 'liveness is local bookkeeping, not a shared mutation');
});

test('spectators and non-seated clients can never claim the host lease', () => {
  const state = chairGone({ ...room(), lastHostHeartbeatMonoMs: 1_000 });
  const later = 1_000 + HOST_LEASE_TIMEOUT_MS + 1;
  assert.equal(transfer(state, 'seat-d', 1, later), state, 'spectator');
  assert.equal(transfer(state, 'seat-ghost', 1, later), state, 'unknown seat');
});

test('the next epoch must be exactly one greater than the current epoch', () => {
  const state = chairGone({ ...room(), lastHostHeartbeatMonoMs: 1_000 });
  const later = 1_000 + HOST_LEASE_TIMEOUT_MS + 1;
  assert.equal(transfer(state, 'seat-b', 2, later), state);
  assert.equal(transfer(state, 'seat-b', 0, later), state);
});

test('a mutation stamped with the old epoch is rejected after the handoff', () => {
  const state = transfer(chairGone({ ...room(), lastHostHeartbeatMonoMs: 1_000 }), 'seat-b', 1, 8_000);
  const staleHost = applyClubOperation(state, operation({ type: 'timer', action: 'start', atMs: 9_000 }), 9_000);
  assert.equal(staleHost.applied, false);
  assert.equal(staleHost.reason, 'stale-host');
});

test('epoch fencing only blocks host-owned state, never a debater card', () => {
  const state = transfer(chairGone({ ...room(), lastHostHeartbeatMonoMs: 1_000 }), 'seat-b', 1, 8_000);
  const card = applyClubOperation(state, operation({
    type: 'flow-add',
    node: { id: 'flow-1', side: 'proposition', kind: 'argument', claim: 'An offline card survives the handoff', warrant: '', impact: '', status: 'open', segmentIndex: 0, authorSeatId: 'seat-c', createdAtMs: 1 },
  }, { clientId: 'seat-c' }), 9_000);
  assert.equal(card.applied, true);
  assert.equal(card.state.flow.length, 1);
});

test('the current host may hand the round to another seated member explicitly', () => {
  const state = room();
  const handed = reduceClubEvent(state, { type: 'host-transfer', newHostSeatId: 'seat-b', nextEpoch: 1, reason: 'explicit' }, 'seat-a', 10);
  assert.equal(handed.hostSeatId, 'seat-b');
  assert.equal(handed.hostEpoch, 1);
});

test('a departed host lets the next seat claim without waiting for the lease', () => {
  let state = room();
  state = reduceClubEvent(state, { type: 'leave', seatId: 'seat-a' }, 'seat-a');
  const claimed = transfer(state, 'seat-b', 1, 5, 'chair-left');
  assert.equal(claimed.hostSeatId, 'seat-b');
  assert.equal(claimed.hostEpoch, 1);
});

test('a snapshot never imports another device monotonic lease reading', () => {
  const state = transfer(chairGone({ ...room(), lastHostHeartbeatMonoMs: 1_000 }), 'seat-b', 1, 8_000);
  const cleaned = sanitizeClubState({ ...state, lastHostHeartbeatMonoMs: 123_456, hostEpoch: 4 });
  assert.ok(cleaned);
  assert.equal(cleaned.hostEpoch, 4);
  assert.equal(cleaned.lastHostHeartbeatMonoMs, 0);
});

test('after a partition the heartbeat names only the diverging bucket and heals', () => {
  const base = room();
  const node = { id: 'flow-1', side: 'proposition' as const, kind: 'argument' as const, claim: 'A partitioned card', warrant: 'Because the socket dropped', impact: 'Peers must converge', status: 'open' as const, segmentIndex: 0, authorSeatId: 'seat-c', createdAtMs: 1 };
  const remoteState = reduceClubEvent(base, { type: 'flow-add', node }, 'seat-c');
  const local = digestHeartbeat(base, 0, 1);
  const remote = digestHeartbeat(remoteState, 0, 1);
  assert.deepEqual(heartbeatMismatch(local, remote), ['cards']);
  const healed = reduceClubEvent(base, { type: 'flow-add', node }, 'seat-c');
  assert.equal(clubStateDigest(healed).merkleRoot, clubStateDigest(remoteState).merkleRoot);
});
