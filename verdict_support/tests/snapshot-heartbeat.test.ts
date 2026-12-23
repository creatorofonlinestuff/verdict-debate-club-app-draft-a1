import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createClubRound, createSeat, reduceClubEvent, type ClubRoundState } from '../src/lib/liveClub.ts';
import { clubStateDigest, digestHeartbeat, electCanonicalHost, fnv1a, heartbeatMismatch, preferHostEpoch } from '../src/lib/club/snapshotHeartbeat.ts';

const host = () => createSeat({ id: 'seat-chair', name: 'Chair', role: 'chair', nowMs: 1 });

const room = (): ClubRoundState => {
  let state = createClubRound({ roomCode: 'ABC234', motion: 'This House would test digests', formatId: 'bp', host: host() });
  state = reduceClubEvent(state, { type: 'join', seat: createSeat({ id: 'seat-wing', name: 'Wing', role: 'wing', nowMs: 2 }) }, 'seat-wing');
  state = reduceClubEvent(state, { type: 'join', seat: createSeat({ id: 'seat-prop', name: 'Prop', role: 'prop', nowMs: 3 }) }, 'seat-prop');
  state = reduceClubEvent(state, { type: 'phase', phase: 'live' }, 'seat-chair');
  state = reduceClubEvent(state, {
    type: 'flow-add',
    node: { id: 'flow-1', side: 'proposition', kind: 'argument', claim: 'Digests converge', warrant: 'Because keys are sorted', impact: 'Peers agree', status: 'open', segmentIndex: 0, authorSeatId: 'seat-prop', createdAtMs: 4 },
  }, 'seat-prop');
  return state;
};

test('canonical host election prefers the chair, then the lowest active id', () => {
  assert.equal(electCanonicalHost([]), null);
  assert.equal(electCanonicalHost([{ id: 'b', role: 'wing' }, { id: 'a', role: 'prop' }, { id: 'z', role: 'chair' }]), 'z');
  assert.equal(electCanonicalHost([{ id: 'b', role: 'wing' }, { id: 'a', role: 'prop' }]), 'a');
  // A stale chair is skipped when freshness is enforced.
  const now = 10_000;
  assert.equal(electCanonicalHost([{ id: 'z', role: 'chair', lastSeenAtMs: 1 }, { id: 'b', role: 'wing', lastSeenAtMs: now }], now, 5_000), 'b');
  // With no fresh seat the field is still total.
  assert.equal(electCanonicalHost([{ id: 'z', role: 'chair', lastSeenAtMs: 1 }], now, 5_000), 'z');
});

test('host epochs fence a split brain deterministically', () => {
  assert.equal(preferHostEpoch({ hostEpoch: 2, id: 'z' }, { hostEpoch: 1, id: 'a' }), true);
  assert.equal(preferHostEpoch({ hostEpoch: 1, id: 'a' }, { hostEpoch: 2, id: 'z' }), false);
  assert.equal(preferHostEpoch({ hostEpoch: 2, id: 'a' }, { hostEpoch: 2, id: 'z' }), true);
  assert.equal(preferHostEpoch({ hostEpoch: 2, id: 'z' }, { hostEpoch: 2, id: 'a' }), false);
});

test('the digest is commutative over array order and ignores wall-clock bookkeeping', () => {
  const state = room();
  const shuffled: ClubRoundState = {
    ...state,
    participants: [...state.participants].reverse(),
    flow: [...state.flow].reverse(),
    ballots: [...state.ballots].reverse(),
    revision: state.revision + 99,
    updatedAtMs: state.updatedAtMs + 10_000,
    lastActivityMs: state.lastActivityMs + 10_000,
  };
  assert.equal(clubStateDigest(shuffled).merkleRoot, clubStateDigest(state).merkleRoot);
  assert.equal(clubStateDigest(shuffled).stateHash, clubStateDigest(state).stateHash);
});

test('the digest changes with real state and never with a sealed draft', () => {
  const state = room();
  const before = clubStateDigest(state);
  const withDraft: ClubRoundState = {
    ...state,
    ballots: [...state.ballots, { id: 'ballot-wing', judgeSeatId: 'seat-wing', judgeLabel: 'Wing', winner: 'opposition', margin: 2, rfd: 'SECRET DRAFT', speakerScores: [], updatedAtMs: 5, released: false }],
  };
  assert.equal(clubStateDigest(withDraft).merkleRoot, before.merkleRoot, 'an unreleased draft is not part of the shared digest');
  assert.equal(JSON.stringify(clubStateDigest(withDraft)).includes('SECRET DRAFT'), false);

  const released: ClubRoundState = { ...withDraft, ballots: withDraft.ballots.map(ballot => ({ ...ballot, released: true, releasedAtMs: 6 })) };
  assert.notEqual(clubStateDigest(released).merkleRoot, before.merkleRoot);
  assert.notEqual(clubStateDigest(released).buckets.ballotsMeta, before.buckets.ballotsMeta);

  const extraCard = reduceClubEvent(state, {
    type: 'flow-add',
    node: { id: 'flow-2', side: 'opposition', kind: 'rebuttal', claim: 'A second card', warrant: '', impact: '', status: 'open', segmentIndex: 1, authorSeatId: 'seat-wing', createdAtMs: 7 },
  }, 'seat-wing');
  assert.notEqual(clubStateDigest(extraCard).buckets.cards, before.buckets.cards);
  assert.equal(clubStateDigest(extraCard).buckets.speakers, before.buckets.speakers);
});

test('a heartbeat mismatch names only the diverging buckets', () => {
  const state = room();
  const local = digestHeartbeat(state, 3, 100);
  assert.deepEqual(heartbeatMismatch(local, local), []);
  assert.deepEqual(heartbeatMismatch(local, { ...local, seq: local.seq + 1 }), ['cards', 'speakers', 'timer', 'ballotsMeta']);
  assert.equal(heartbeatMismatch(local, { ...local, seq: local.seq - 1 }), 'stale');
  assert.equal(heartbeatMismatch(local, { ...local, roomCode: 'ZZZ999' }), 'stale');
  const changedCards = { ...local, bucketHashes: { ...local.bucketHashes, cards: 'deadbeef' }, merkleRoot: 'deadbeef' };
  assert.deepEqual(heartbeatMismatch(local, changedCards), ['cards']);
});

test('the hash primitive is stable and the heartbeat carries no private payload', () => {
  assert.equal(fnv1a(''), '811c9dc5');
  assert.equal(fnv1a('verdict'), fnv1a('verdict'));
  const frame = JSON.stringify(digestHeartbeat(room(), 4, 123));
  assert.doesNotMatch(frame, /SECRET|panel|rfd|notes/i);
  assert.match(frame, /"hostEpoch":4/);
});
