import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  applyClubOperation, createClubRound, createSeat, poiRemainingMs, reduceClubEvent,
  type ClubEvent, type ClubFlowNode, type ClubOperation, type ClubRoundState,
} from '../src/lib/liveClub.ts';
import { clubStateDigest } from '../src/lib/club/snapshotHeartbeat.ts';

const chair = () => createSeat({ id: 'seat-chair', name: 'Chair', role: 'chair', nowMs: 1 });
const wing = () => createSeat({ id: 'seat-wing', name: 'Wing', role: 'wing', nowMs: 2 });
const prop = () => createSeat({ id: 'seat-prop', name: 'Prop', role: 'prop', nowMs: 3 });
const opp = () => createSeat({ id: 'seat-opp', name: 'Opp', role: 'opp', nowMs: 3 });
const spectator = () => createSeat({ id: 'seat-spec', name: 'Spec', role: 'spectator', nowMs: 4 });

const room = (): ClubRoundState => {
  let state = createClubRound({ roomCode: 'ABC234', motion: 'This House would test flow sync', formatId: 'bp', host: chair() });
  state = reduceClubEvent(state, { type: 'join', seat: wing() }, 'seat-wing');
  state = reduceClubEvent(state, { type: 'join', seat: prop() }, 'seat-prop');
  state = reduceClubEvent(state, { type: 'join', seat: opp() }, 'seat-opp');
  state = reduceClubEvent(state, { type: 'join', seat: spectator() }, 'seat-spec');
  state = reduceClubEvent(state, { type: 'phase', phase: 'live' }, 'seat-chair');
  return state;
};

const node = (id: string, claim: string): ClubFlowNode => ({
  id, side: 'proposition', kind: 'argument', claim, warrant: '', impact: '', status: 'open', segmentIndex: 0, authorSeatId: 'forged', createdAtMs: 1,
});

const op = (event: ClubEvent, clientId = 'seat-prop', seq = 1): ClubOperation => ({
  opId: `op-${event.type}-${seq}-${Math.random().toString(36).slice(2, 6)}`, clientId, seq, lamport: 5, hostEpoch: 0, event,
});

test('flow-node-upsert merges by id and a replay changes nothing', () => {
  const first = reduceClubEvent(room(), { type: 'flow-node-upsert', node: node('sf-1', 'AI tutors widen access') }, 'seat-prop');
  assert.equal(first.flow.length, 1);
  assert.equal(first.flow[0].authorSeatId, 'seat-prop', 'the reducer stamps the real author');
  const replayed = reduceClubEvent(first, { type: 'flow-node-upsert', node: node('sf-1', 'AI tutors widen access') }, 'seat-prop');
  assert.equal(replayed, first, 'an identical upsert is a no-op');
  const enriched = reduceClubEvent(first, { type: 'flow-node-upsert', node: { ...node('sf-1', 'AI tutors widen access'), warrant: 'Because teachers are scarce', confidence: 0.8 } }, 'seat-prop');
  assert.equal(enriched.flow.length, 1);
  assert.equal(enriched.flow[0].warrant, 'Because teachers are scarce');
  assert.equal(enriched.flow[0].confidence, 0.8);
});

test('another debater cannot rewrite a card, but a judge can lock it', () => {
  const first = reduceClubEvent(room(), { type: 'flow-node-upsert', node: node('sf-1', 'Original claim') }, 'seat-prop');
  const hijack = reduceClubEvent(first, { type: 'flow-node-upsert', node: node('sf-1', 'Hijacked claim') }, 'seat-opp');
  assert.equal(hijack, first);
  const locked = reduceClubEvent(first, { type: 'flow-node-upsert', node: { ...node('sf-1', 'Judge wording'), locked: true } }, 'seat-chair');
  assert.equal(locked.flow[0].locked, true);
  assert.equal(locked.flow[0].claim, 'Judge wording');
  const afterLock = reduceClubEvent(locked, { type: 'flow-node-upsert', node: node('sf-1', 'Debater edit') }, 'seat-prop');
  assert.equal(afterLock, locked, 'a locked official card is judge-only');
});

test('spectators cannot upsert flow nodes or link edges', () => {
  const state = room();
  assert.equal(reduceClubEvent(state, { type: 'flow-node-upsert', node: node('sf-1', 'Spectator claim') }, 'seat-spec'), state);
});

test('flow edges need both endpoints, dedupe by id and change the cards digest', () => {
  let state = reduceClubEvent(room(), { type: 'flow-node-upsert', node: node('sf-1', 'Claim one') }, 'seat-prop');
  state = reduceClubEvent(state, { type: 'flow-node-upsert', node: node('sf-2', 'Claim two') }, 'seat-prop');
  const before = clubStateDigest(state).buckets.cards;
  const linked = reduceClubEvent(state, { type: 'flow-edge-link', edge: { id: 'edge-1', from: 'sf-1', to: 'sf-2', kind: 'rebuts' } }, 'seat-prop');
  assert.equal(linked.flowEdges.length, 1);
  assert.notEqual(clubStateDigest(linked).buckets.cards, before, 'edges are part of the shared digest');
  assert.equal(reduceClubEvent(linked, { type: 'flow-edge-link', edge: { id: 'edge-1', from: 'sf-1', to: 'sf-2', kind: 'rebuts' } }, 'seat-prop'), linked);
  assert.equal(reduceClubEvent(linked, { type: 'flow-edge-link', edge: { id: 'edge-2', from: 'sf-1', to: 'missing', kind: 'supports' } }, 'seat-prop'), linked);
});

test('a replayed upsert operation is deduplicated by opId, not applied twice', () => {
  const state = room();
  const operation = op({ type: 'flow-node-upsert', node: node('sf-1', 'One card') });
  const first = applyClubOperation(state, operation);
  assert.equal(first.applied, true);
  const second = applyClubOperation(first.state, operation);
  assert.equal(second.applied, false);
  assert.equal(second.reason, 'duplicate');
  assert.equal(first.state.flow.length, 1);
});

test('an anchored POI is refused during protected time and accepted in the window', () => {
  const server = 1_700_000_000_000;
  let state = reduceClubEvent(room(), { type: 'timer', action: 'start', atMs: server, serverNowMs: server, speakerId: 'seat-prop', maxSeconds: 420 }, 'seat-chair', 0);
  const offer = (atMs: number) => ({ type: 'poi-offer' as const, poi: { id: `poi-${atMs}`, fromSeatId: 'seat-prop', fromLabel: 'Prop', toSegmentIndex: 0, status: 'pending' as const, offeredAtMs: atMs, resolvedAtMs: null } });
  assert.equal(reduceClubEvent(state, offer(server + 10_000), 'seat-prop'), state, 'first minute is protected');
  state = reduceClubEvent(state, offer(server + 90_000), 'seat-prop');
  assert.equal(state.pois.length, 1);
  assert.equal(state.pois[0].status, 'pending');
});

test('accepting a POI starts a bounded fifteen-second sub-timer', () => {
  const server = 1_700_000_000_000;
  let state = reduceClubEvent(room(), { type: 'poi-offer', poi: { id: 'poi-1', fromSeatId: 'seat-prop', fromLabel: 'Prop', toSegmentIndex: 0, status: 'pending', offeredAtMs: 5, resolvedAtMs: null } }, 'seat-prop');
  assert.equal(state.pois.length, 1, 'legacy timers keep the permissive window');
  state = reduceClubEvent(state, { type: 'poi-resolve', id: 'poi-1', status: 'accepted', atMs: server }, 'seat-chair');
  assert.equal(state.pois[0].expiresAtMs, server + 15_000);
  assert.equal(poiRemainingMs(state.pois[0], server + 5_000), 10_000);
  assert.equal(poiRemainingMs(state.pois[0], server + 20_000), 0);
  assert.equal(poiRemainingMs({ ...state.pois[0], status: 'declined' }, server), 0);
});

test('only a judge can tag new matter in a whip, against the anchored clock', () => {
  const server = 1_700_000_000_000;
  const base = room();
  const whip: ClubRoundState = {
    ...base,
    phase: 'live',
    timer: {
      segmentIndex: 4, running: true, startedAtMs: server, elapsedMs: 0,
      anchor: { anchorServerMs: server, elapsedAtAnchorMs: 120_000, running: true, speakerId: 'seat-prop', maxSeconds: 420 },
    },
  };
  const flag = { type: 'new-matter-flag' as const, atMs: server + 130_000, note: 'A brand-new extension' };
  assert.equal(reduceClubEvent(whip, flag, 'seat-prop'), whip, 'a debater cannot tag');
  const constructive: ClubRoundState = { ...whip, timer: { ...whip.timer, segmentIndex: 0 } };
  assert.equal(reduceClubEvent(constructive, flag, 'seat-chair'), constructive, 'not in a constructive');
  const tagged = reduceClubEvent(whip, flag, 'seat-chair');
  assert.equal(tagged.newMatterFlags.length, 1);
  assert.equal(tagged.newMatterFlags[0].elapsedMs, 250_000);
  assert.equal(tagged.newMatterFlags[0].taggedBySeatId, 'seat-chair');
  assert.equal(reduceClubEvent(tagged, flag, 'seat-chair'), tagged, 'the same tag is idempotent');
});
