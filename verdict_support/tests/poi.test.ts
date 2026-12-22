import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  acceptPoi,
  advancePoiSegment,
  createPoiQueueState,
  declinePoi,
  expirePois,
  offerPoi,
  offeringSide,
  pendingPois,
  poiTelemetry,
  withdrawPoi,
} from '../src/lib/debate/poi.ts';

test('a POI needs an open window and the opposing bench', () => {
  const state = createPoiQueueState('proposition', 2);
  assert.equal(offeringSide(state), 'opposition');
  const closed = offerPoi(state, { fromSide: 'opposition', nowMs: 1_000, windowOpen: false });
  assert.equal(closed.ok, false);
  if (!closed.ok) assert.match(closed.reason, /window is closed/);
  const sameSide = offerPoi(state, { fromSide: 'proposition', nowMs: 1_000, windowOpen: true });
  assert.equal(sameSide.ok, false);
  if (!sameSide.ok) assert.match(sameSide.reason, /opposing bench/);
  const late = offerPoi(state, { fromSide: 'opposition', nowMs: 1_000, windowOpen: true, remainingMs: 5_000 });
  assert.equal(late.ok, false);
  if (!late.ok) assert.match(late.reason, /Too little speech time/);
  const ok = offerPoi(state, { fromSide: 'opposition', nowMs: 1_000, windowOpen: true, remainingMs: 120_000 });
  assert.equal(ok.ok, true);
  if (ok.ok) {
    assert.equal(ok.offer?.fromSide, 'opposition');
    assert.equal(ok.offer?.status, 'pending');
    assert.equal(ok.state.offers.length, 1);
  }
});

test('one pending offer per bench, then a cooldown', () => {
  let state = createPoiQueueState('proposition');
  const first = offerPoi(state, { fromSide: 'opposition', nowMs: 1_000, windowOpen: true });
  assert.equal(first.ok, true);
  if (!first.ok) return;
  state = first.state;
  const second = offerPoi(state, { fromSide: 'opposition', nowMs: 2_000, windowOpen: true });
  assert.equal(second.ok, false);
  if (!second.ok) assert.match(second.reason, /already has a POI waiting/);
  // The other bench may still offer while the first is pending.
  const other = offerPoi(state, { fromSide: 'proposition', nowMs: 2_000, windowOpen: true });
  assert.equal(other.ok, false, 'the current speaker is proposition, so proposition cannot offer');
});

test('accept, decline and withdraw resolve the queue', () => {
  const offered = offerPoi(createPoiQueueState('proposition'), { fromSide: 'opposition', nowMs: 1_000, windowOpen: true });
  assert.equal(offered.ok, true);
  if (!offered.ok || !offered.offer) return;
  const accepted = acceptPoi(offered.state, offered.offer.id, 4_000);
  assert.equal(accepted.ok, true);
  if (accepted.ok) {
    assert.equal(accepted.state.acceptedThisSpeech, 1);
    assert.equal(accepted.state.offers[0].status, 'accepted');
    assert.equal(accepted.state.offers[0].resolvedAtMs, 4_000);
  }
  const again = acceptPoi(accepted.state, offered.offer.id, 5_000);
  assert.equal(again.ok, false);
  if (!again.ok) assert.match(again.reason, /already accepted/);

  const secondOffer = offerPoi(accepted.state, { fromSide: 'opposition', nowMs: 30_000, windowOpen: true });
  assert.equal(secondOffer.ok, true);
  if (!secondOffer.ok || !secondOffer.offer) return;
  const declined = declinePoi(secondOffer.state, secondOffer.offer.id, 32_000);
  assert.equal(declined.ok, true);
  if (declined.ok) assert.equal(declined.state.declinedThisSpeech, 1);

  const thirdOffer = offerPoi(declined.state, { fromSide: 'opposition', nowMs: 60_000, windowOpen: true });
  assert.equal(thirdOffer.ok, true);
  if (!thirdOffer.ok || !thirdOffer.offer) return;
  const withdrawn = withdrawPoi(thirdOffer.state, thirdOffer.offer.id, 61_000);
  assert.equal(withdrawn.ok, true);
  if (withdrawn.ok) assert.equal(withdrawn.state.offers.at(-1)?.status, 'withdrawn');
});

test('the speaker can only take the configured number of POIs', () => {
  let state = createPoiQueueState('proposition');
  for (let index = 0; index < 3; index += 1) {
    const offered = offerPoi(state, { fromSide: 'opposition', nowMs: index * 30_000 + 1_000, windowOpen: true });
    if (!offered.ok || !offered.offer) break;
    const accepted = acceptPoi(offered.state, offered.offer.id, index * 30_000 + 2_000, { maxAcceptedPerSpeech: 2 });
    assert.equal(accepted.ok, true);
    if (accepted.ok) state = accepted.state;
  }
  assert.equal(state.acceptedThisSpeech, 2);
  const blocked = offerPoi(state, { fromSide: 'opposition', nowMs: 200_000, windowOpen: true });
  assert.equal(blocked.ok, false);
  if (!blocked.ok) assert.match(blocked.reason, /maximum number of POIs/);
});

test('pending offers expire and a new speech clears the queue', () => {
  const offered = offerPoi(createPoiQueueState('proposition'), { fromSide: 'opposition', nowMs: 1_000, windowOpen: true, rules: { offerTtlMs: 10_000 } });
  assert.equal(offered.ok, true);
  if (!offered.ok) return;
  const expired = expirePois(offered.state, 12_000, { offerTtlMs: 10_000 });
  assert.equal(expired.expired.length, 1);
  assert.equal(expired.state.offers[0].status, 'expired');
  assert.equal(pendingPois(expired.state).length, 0);

  const stillPending = offerPoi(createPoiQueueState('proposition'), { fromSide: 'opposition', nowMs: 1_000, windowOpen: true });
  if (!stillPending.ok) return;
  const advanced = advancePoiSegment(stillPending.state, 1, 'opposition', 5_000);
  assert.equal(advanced.segmentIndex, 1);
  assert.equal(advanced.speakerSide, 'opposition');
  assert.equal(advanced.offers[0].status, 'expired');
  assert.equal(advanced.acceptedThisSpeech, 0);
});

test('telemetry counts offers, outcomes, response time and per-speech activity', () => {
  let state = createPoiQueueState('proposition');
  const first = offerPoi(state, { fromSide: 'opposition', nowMs: 1_000, windowOpen: true });
  if (!first.ok || !first.offer) return;
  const accepted = acceptPoi(first.state, first.offer.id, 4_000);
  if (!accepted.ok) return;
  state = accepted.state;
  const second = offerPoi(state, { fromSide: 'opposition', nowMs: 30_000, windowOpen: true });
  if (!second.ok || !second.offer) return;
  const declined = declinePoi(second.state, second.offer.id, 33_000);
  if (!declined.ok) return;
  state = declined.state;
  const third = offerPoi(state, { fromSide: 'opposition', nowMs: 60_000, windowOpen: true });
  if (!third.ok || !third.offer) return;
  state = expirePois(third.state, 90_000).state;

  const telemetry = poiTelemetry(state);
  assert.equal(telemetry.offered, 3);
  assert.equal(telemetry.accepted, 1);
  assert.equal(telemetry.declined, 1);
  assert.equal(telemetry.expired, 1);
  assert.equal(telemetry.acceptanceRate, 0.333);
  assert.equal(telemetry.perSide.opposition.offered, 3);
  assert.equal(telemetry.averageResponseMs, 12_000);
  assert.equal(telemetry.fastestAcceptMs, 3_000);
  assert.deepEqual(telemetry.bySegment, [{ segmentIndex: 0, offered: 3, accepted: 1, declined: 1, expired: 1 }]);
});
