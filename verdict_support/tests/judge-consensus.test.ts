import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  bradleyTerryProbability, fitBradleyTerry, forecastWinProbability, fromGlicko2, glickoGFactor,
  invertMatrix, judgeConsensus, mahalanobisDistance, median, newGlicko2State, regularizedCovariance,
  toGlicko2, trimmedMean, trimmedMedianConsensus, updateCategoryRatings, updateGlicko2, winProbability,
} from '../src/lib/math/judgeConsensus.ts';
import { newGlickoRating } from '../src/lib/tournament.ts';

test('median handles odd and even samples without mutating the input', () => {
  const values = [5, 1, 3];
  assert.equal(median(values), 3);
  assert.equal(median([4, 1, 3, 2]), 2.5);
  assert.equal(median([]), 0);
  assert.deepEqual(values, [5, 1, 3]);
});

test('the trimmed mean drops both tails', () => {
  assert.equal(trimmedMean([1, 2, 3, 4, 100], 0.2), 3);
  assert.equal(trimmedMean([1, 2, 3], 0.2), 2);
  assert.equal(trimmedMean([]), 0);
});

test('trimmed-median consensus works column by column', () => {
  assert.deepEqual(trimmedMedianConsensus([[1, 5], [3, 5], [2, 5]]), [2, 5]);
});

test('matrix inversion is exact on a diagonal and rejects a singular matrix', () => {
  assert.deepEqual(invertMatrix([[2, 0], [0, 4]]), [[0.5, 0], [0, 0.25]]);
  const inverse = invertMatrix([[4, 7], [2, 6]]);
  assert.ok(inverse);
  assert.ok(Math.abs(inverse[0][0] - 0.6) < 1e-12);
  assert.equal(invertMatrix([[1, 1], [1, 1]]), null);
  assert.equal(invertMatrix([[0]]), null);
});

test('Mahalanobis distance equals Euclidean distance under the identity', () => {
  assert.equal(mahalanobisDistance([3, 4], [0, 0], [[1, 0], [0, 1]]), 5);
  assert.equal(mahalanobisDistance([1, 1], [1, 1], [[1, 0], [0, 1]]), 0);
});

test('the ridge keeps a covariance invertible when judges are fewer than criteria', () => {
  const vectors = [[1, 2, 3], [2, 1, 4]];
  const covariance = regularizedCovariance(vectors, [1.5, 1.5, 3.5], 1e-3);
  assert.ok(invertMatrix(covariance), 'the ridge removes the singularity');
});

test('aligned judges produce a consensus close to their mean', () => {
  const result = judgeConsensus([
    { judge: 'logic', persona: 'Logic', scores: [4, 3, 5] },
    { judge: 'evidence', persona: 'Evidence', scores: [4.2, 3.1, 4.8] },
    { judge: 'rhetoric', persona: 'Rhetoric', scores: [3.8, 2.9, 5.2] },
  ]);
  assert.equal(result.method, 'huber-mahalanobis');
  assert.ok(Math.abs(result.consensus[0] - 4) < 0.2);
  assert.ok(Math.abs(result.consensus[1] - 3) < 0.2);
  assert.ok(Math.abs(result.consensus[2] - 5) < 0.2);
  assert.ok(result.judges.every(judge => judge.outlier === false));
  assert.ok(result.agreement > 0.6);
});

test('a hallucinated judge is detected and down-weighted', () => {
  const result = judgeConsensus([
    { judge: 'logic', scores: [4, 3, 5] },
    { judge: 'evidence', scores: [4.1, 3.1, 4.9] },
    { judge: 'hallucinator', scores: [1, 0.5, 1] },
  ]);
  const outlier = result.judges.find(judge => judge.judge === 'hallucinator')!;
  assert.equal(outlier.outlier, true);
  assert.ok(outlier.weight < 0.5, `weight ${outlier.weight}`);
  assert.ok(outlier.distance > 2.5);
  assert.ok(result.consensus[0] > 3.8, 'the consensus stays near the two honest judges');
  assert.ok(result.weights[2] < result.weights[0]);
});

test('agreement falls when the panel disagrees', () => {
  const aligned = judgeConsensus([{ judge: 'a', scores: [4, 4] }, { judge: 'b', scores: [4.1, 4] }, { judge: 'c', scores: [3.9, 4.1] }]);
  const split = judgeConsensus([{ judge: 'a', scores: [4, 4] }, { judge: 'b', scores: [4.1, 4] }, { judge: 'c', scores: [1, 0] }]);
  assert.ok(aligned.agreement > split.agreement);
});

test('dispersion is small for an aligned panel', () => {
  const result = judgeConsensus([{ judge: 'a', scores: [3, 3] }, { judge: 'b', scores: [3.05, 3] }, { judge: 'c', scores: [2.95, 3] }]);
  assert.ok(result.dispersion.every(value => value < 0.1));
});

test('two judges fall back to a trimmed median', () => {
  const result = judgeConsensus([{ judge: 'a', scores: [4, 2] }, { judge: 'b', scores: [2, 4] }]);
  assert.equal(result.method, 'trimmed-median');
  assert.deepEqual(result.consensus, [3, 3]);
});

test('an empty panel is a safe identity', () => {
  const result = judgeConsensus([]);
  assert.deepEqual(result.consensus, []);
  assert.equal(result.agreement, 1);
});

test('judge consensus is deterministic', () => {
  const judges = [{ judge: 'a', scores: [1, 2, 3] }, { judge: 'b', scores: [1.1, 2.1, 3.1] }, { judge: 'c', scores: [0.9, 1.9, 2.9] }];
  assert.deepEqual(judgeConsensus(judges), judgeConsensus(judges));
});

test('Glicko-2 display conversion round-trips', () => {
  const display = newGlickoRating();
  const state = toGlicko2(display);
  assert.equal(state.mu, 0);
  assert.ok(Math.abs(state.phi - 350 / 173.7178) < 1e-12);
  const back = fromGlicko2(state);
  assert.equal(back.rating, display.rating);
  assert.ok(Math.abs(back.deviation - display.deviation) < 1e-9);
  assert.equal(back.volatility, display.volatility);
});

test('a Glicko-2 win raises mu and a loss lowers it, shrinking phi', () => {
  const player = newGlicko2State();
  const opponent = newGlicko2State();
  const winner = updateGlicko2(player, [{ opponent, score: 1 }]);
  const loser = updateGlicko2(player, [{ opponent, score: 0 }]);
  assert.ok(winner.mu > 0);
  assert.ok(loser.mu < 0);
  assert.ok(winner.phi < player.phi);
  assert.ok(loser.phi < player.phi);
  const draw = updateGlicko2(player, [{ opponent, score: 0.5 }]);
  assert.ok(Math.abs(draw.mu) < 1e-9);
});

test('win forecasts are bounded, symmetric and monotone in strength', () => {
  const base = newGlicko2State();
  assert.equal(forecastWinProbability(base, base), 0.5);
  const strong = { ...base, mu: 1 };
  assert.ok(forecastWinProbability(strong, base) > 0.5);
  assert.ok(forecastWinProbability(base, strong) < 0.5);
  assert.ok(Math.abs(forecastWinProbability(strong, base) + forecastWinProbability(base, strong) - 1) <= 0.002);
  assert.ok(glickoGFactor(0) === 1);
  assert.ok(glickoGFactor(3) < 1);
});

test('uncertain opponents move the forecast toward even', () => {
  const player = { ...newGlicko2State(), mu: 1 };
  const certain = { ...newGlicko2State(), phi: 0.3 };
  const uncertain = { ...newGlicko2State(), phi: 3 };
  assert.ok(forecastWinProbability(player, uncertain) < forecastWinProbability(player, certain));
});

test('Elo-style win probability is 0.5 at equal ratings', () => {
  assert.equal(winProbability(1500, 1500), 0.5);
  assert.ok(winProbability(1600, 1500) > 0.5);
  assert.equal(winProbability(1600, 1500) + winProbability(1500, 1600), 1);
});

test('per-category ratings update independently and report the forecast', () => {
  const first = updateCategoryRatings({}, 'education', newGlicko2State(), 1);
  assert.ok(first.ratings.education);
  assert.equal(first.forecast, 0.5);
  assert.ok(first.updated.mu > 0);
  const second = updateCategoryRatings(first.ratings, 'economy', newGlicko2State(), 0);
  assert.ok(second.ratings.economy);
  assert.deepEqual(second.ratings.education, first.ratings.education);
  assert.ok(second.ratings.economy.mu < 0);
});

test('Bradley-Terry strengths order winners above losers', () => {
  const strengths = fitBradleyTerry([
    { winner: 'A', loser: 'B' }, { winner: 'A', loser: 'B' }, { winner: 'B', loser: 'A' },
  ]);
  assert.ok(strengths.A > strengths.B);
  assert.ok(bradleyTerryProbability(strengths.A, strengths.B) > 0.5);
});

test('symmetric results give equal Bradley-Terry strengths', () => {
  const strengths = fitBradleyTerry([{ winner: 'A', loser: 'B' }, { winner: 'B', loser: 'A' }]);
  assert.ok(Math.abs(strengths.A - strengths.B) < 1e-6);
  assert.equal(bradleyTerryProbability(strengths.A, strengths.B), 0.5);
});

test('Bradley-Terry handles an empty record and zero strengths', () => {
  assert.deepEqual(fitBradleyTerry([]), {});
  assert.equal(bradleyTerryProbability(0, 0), 0.5);
  assert.equal(bradleyTerryProbability(3, 0), 1);
});
