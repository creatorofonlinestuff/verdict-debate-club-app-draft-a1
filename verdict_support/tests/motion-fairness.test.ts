import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  applySideAwareGlicko, biasForMotion, bradleyTerryLogit, estimateSideBias,
  fairnessMultiplier, sideAdjustedExpectation,
  type DebateSideResult,
} from '../src/lib/math/motionFairness.ts';
import { glickoUpdate, newGlickoRating } from '../src/lib/tournament.ts';

const debate = (motionId: string, winner: 'prop' | 'opp' | 'tie', index = 0): DebateSideResult => ({
  motionId,
  propId: `prop-${index}`,
  oppId: `opp-${index}`,
  winner,
});

test('side bias groups results per motion and counts ties as half wins', () => {
  const results = [
    debate('m-1', 'prop', 0), debate('m-1', 'prop', 1), debate('m-1', 'opp', 2), debate('m-1', 'tie', 3),
    debate('m-2', 'opp', 4), debate('m-2', 'opp', 5), debate('m-2', 'opp', 6), debate('m-2', 'opp', 7),
  ];
  const biases = estimateSideBias(results);
  assert.deepEqual(biases.map(bias => bias.motionId), ['m-1', 'm-2']);
  const first = biases[0];
  assert.equal(first.debates, 4);
  assert.equal(first.propWins, 2);
  assert.equal(first.oppWins, 1);
  assert.equal(first.ties, 1);
  assert.ok(first.betaProp > 0);
  assert.ok(first.propWinProbability > 0.5);
  assert.ok(biases[1].betaProp < 0);
  assert.ok(biases[1].oppositionDifficulty < 0.5);
});

test('a thin sample is shrunk toward neutral, a large one is trusted more', () => {
  const thin = estimateSideBias([debate('m', 'prop', 0), debate('m', 'prop', 1)])[0];
  const thick = estimateSideBias(Array.from({ length: 30 }, (_, index) => debate('thick', 'prop', index)))[0];
  const raw = bradleyTerryLogit(2, 0);
  assert.ok(thin.betaProp > 0 && thin.betaProp < raw);
  assert.ok(thin.confidence < 0.5);
  assert.ok(thick.confidence > 0.85);
  assert.ok(thick.betaProp > thin.betaProp);
});

test('beta is clamped and malformed entries are ignored', () => {
  const extreme = estimateSideBias(Array.from({ length: 200 }, (_, index) => debate('m', 'prop', index)), { maxBeta: 0.8 })[0];
  assert.equal(extreme.betaProp, 0.8);
  const filtered = estimateSideBias([{ motionId: '', propId: 'a', oppId: 'b', winner: 'prop' }, debate('kept', 'tie')]);
  assert.deepEqual(filtered.map(bias => bias.motionId), ['kept']);
  assert.equal(filtered[0].betaProp, 0);
});

test('an unknown motion is neutral', () => {
  const neutral = biasForMotion(estimateSideBias([debate('m', 'prop')]), 'missing');
  assert.equal(neutral.betaProp, 0);
  assert.equal(neutral.propWinProbability, 0.5);
  assert.equal(neutral.confidence, 0);
});

test('side-adjusted expectations are complementary between Proposition and Opposition', () => {
  const prop = sideAdjustedExpectation({ baseExpectation: 0.5, side: 'prop', betaProp: 0.9 });
  const opp = sideAdjustedExpectation({ baseExpectation: 0.5, side: 'opp', betaProp: 0.9 });
  assert.ok(prop > 0.5 && opp < 0.5);
  assert.ok(Math.abs(prop + opp - 1) < 1e-9);
  // With a player-edge baked into the base expectation, the sides still mirror.
  const strongProp = sideAdjustedExpectation({ baseExpectation: 0.7, side: 'prop', betaProp: 0.9 });
  const weakOpp = sideAdjustedExpectation({ baseExpectation: 0.3, side: 'opp', betaProp: 0.9 });
  assert.ok(strongProp > 0.7);
  assert.ok(weakOpp < 0.3);
});

test('fairness multiplier rewards beating the favoured side and softens hard-side losses', () => {
  const hardSideWin = fairnessMultiplier({ baseExpectation: 0.5, side: 'opp', score: 1, betaProp: 0.9 });
  const favouredSideWin = fairnessMultiplier({ baseExpectation: 0.5, side: 'prop', score: 1, betaProp: 0.9 });
  const hardSideLoss = fairnessMultiplier({ baseExpectation: 0.5, side: 'opp', score: 0, betaProp: 0.9 });
  const favouredSideLoss = fairnessMultiplier({ baseExpectation: 0.5, side: 'prop', score: 0, betaProp: 0.9 });
  assert.ok(hardSideWin > 1);
  assert.ok(favouredSideWin < 1);
  assert.ok(hardSideLoss < 1);
  assert.ok(favouredSideLoss > 1);
  assert.equal(fairnessMultiplier({ baseExpectation: 0.5, side: 'prop', score: 1, betaProp: 0 }), 1);
  // Never runaway: the clamp holds even for extreme bias.
  assert.ok(fairnessMultiplier({ baseExpectation: 0.5, side: 'opp', score: 1, betaProp: 8 }) <= 1.75);
});

test('side-aware Glicko keeps the canonical deviation but raises a hard-side win', () => {
  const player = { rating: 1600, deviation: 120, volatility: 0.06 };
  const opponent = { rating: 1580, deviation: 140, volatility: 0.06 };
  const canonical = glickoUpdate(player, [{ opponent, score: 1 }]);
  const neutral = applySideAwareGlicko({ player, results: [{ opponent, score: 1, side: 'opp', betaProp: 0 }] });
  const hard = applySideAwareGlicko({ player, results: [{ opponent, score: 1, side: 'opp', betaProp: 0.9 }] });
  const favoured = applySideAwareGlicko({ player, results: [{ opponent, score: 1, side: 'prop', betaProp: 0.9 }] });
  assert.equal(hard.rating.deviation, canonical.deviation);
  assert.equal(hard.rating.volatility, canonical.volatility);
  assert.ok(hard.rating.rating > neutral.rating.rating);
  assert.ok(hard.rating.rating > favoured.rating.rating);
  assert.ok(favoured.rating.rating < neutral.rating.rating);
  assert.equal(hard.adjustments.length, 1);
});

test('a hard-side loss costs less than a favoured-side loss', () => {
  const player = { rating: 1500, deviation: 200, volatility: 0.06 };
  const opponent = { rating: 1500, deviation: 200, volatility: 0.06 };
  const hard = applySideAwareGlicko({ player, results: [{ opponent, score: 0, side: 'opp', betaProp: 0.9 }] });
  const favoured = applySideAwareGlicko({ player, results: [{ opponent, score: 0, side: 'prop', betaProp: 0.9 }] });
  assert.ok(hard.rating.rating > favoured.rating.rating);
  assert.ok(hard.sideDelta > hard.baseDelta); // less negative than canonical
  assert.ok(favoured.sideDelta < favoured.baseDelta);
});

test('no results leave the rating untouched', () => {
  const player = newGlickoRating();
  const result = applySideAwareGlicko({ player, results: [] });
  assert.equal(result.rating.rating, player.rating);
  assert.equal(result.sideDelta, 0);
  assert.deepEqual(result.adjustments, []);
});
