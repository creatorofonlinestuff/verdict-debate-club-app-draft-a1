import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  conservativeTrueSkill2, decayTrueSkill2, newTrueSkill2Rating, predictTrueSkill2Ranking,
  rateTrueSkill2Match, trueSkill2DrawMargin, trueSkill2MatchQuality, type TrueSkill2TeamInput,
} from '../src/lib/math/trueskill2.ts';

const team = (id: string, players: string[], extra: Partial<TrueSkill2TeamInput> = {}): TrueSkill2TeamInput => ({ id, players, ...extra });

test('EP converges on a four-team British Parliamentary room', () => {
  const result = rateTrueSkill2Match({
    teams: [team('OG', ['a1', 'a2']), team('OO', ['b1', 'b2']), team('CG', ['c1', 'c2']), team('CO', ['d1', 'd2'])],
    ranks: [1, 2, 3, 4],
  });
  assert.equal(result.converged, true);
  assert.ok(result.iterations <= 30);
  assert.equal(Object.keys(result.ratings).length, 8);
  for (const rating of Object.values(result.ratings)) {
    assert.ok(Number.isFinite(rating.mu) && Number.isFinite(rating.sigma));
    assert.ok(rating.sigma > 0 && rating.sigma < 25 / 3, 'every player must gain certainty');
  }
  assert.ok(result.teams[0].performanceMean > result.teams[3].performanceMean);
  assert.ok(result.matchQuality >= 0 && result.matchQuality <= 1);
});

test('a symmetric 1v1 win is zero-sum in mu and shrinks both sigmas', () => {
  const result = rateTrueSkill2Match({ teams: [team('A', ['alice']), team('B', ['bob'])], ranks: [1, 2] });
  const alice = result.ratings.alice;
  const bob = result.ratings.bob;
  assert.ok(Math.abs(alice.mu + bob.mu - 50) < 1e-6, `mu must be conserved, got ${alice.mu + bob.mu}`);
  assert.ok(alice.mu > 25 && bob.mu < 25);
  assert.ok(alice.sigma < 25 / 3 && bob.sigma < 25 / 3);
  assert.ok(Math.abs(alice.sigma - bob.sigma) < 1e-6, 'equal priors stay symmetric');
});

test('a draw barely moves means but still reduces uncertainty', () => {
  const result = rateTrueSkill2Match({ teams: [team('A', ['alice']), team('B', ['bob'])], ranks: [1, 1] });
  assert.ok(Math.abs(result.ratings.alice.mu - 25) < 1e-6);
  assert.ok(Math.abs(result.ratings.bob.mu - 25) < 1e-6);
  assert.ok(result.ratings.alice.sigma < 25 / 3);
});

test('time decay re-opens variance by tau^2 per elapsed round', () => {
  const rating = newTrueSkill2Rating('a');
  const decayed = decayTrueSkill2(rating, 4, { tau: 0.5 });
  assert.ok(Math.abs(decayed.sigma ** 2 - (rating.sigma ** 2 + 4 * 0.25)) < 1e-9);
  assert.equal(decayed.mu, rating.mu);
  assert.equal(decayTrueSkill2(rating, 0).sigma, rating.sigma);
});

test('match quality falls as the field becomes lopsided', () => {
  const even = trueSkill2MatchQuality([team('A', ['a']), team('B', ['b'])]);
  const lopsided = trueSkill2MatchQuality([
    { id: 'A', players: [{ id: 'a', mu: 40, sigma: 8 }] },
    { id: 'B', players: [{ id: 'b', mu: 10, sigma: 8 }] },
  ]);
  assert.ok(even > lopsided);
  assert.ok(even <= 1 && lopsided >= 0);
});

test('positive squad synergy widens the team uncertainty (lower match quality)', () => {
  const base = [team('A', ['a1', 'a2']), team('B', ['b1', 'b2'])];
  const correlated = trueSkill2MatchQuality(base.map(row => ({ ...row, synergy: [[1, 0.8], [0.8, 1]] })));
  const anti = trueSkill2MatchQuality(base.map(row => ({ ...row, synergy: [[1, -0.8], [-0.8, 1]] })));
  assert.ok(correlated < anti, `expected correlated ${correlated} < anti-correlated ${anti}`);
});

test('ratings are deterministic and the draw margin follows the declared probability', () => {
  const input = { teams: [team('A', ['a']), team('B', ['b'])], ranks: [1, 2] };
  assert.deepEqual(rateTrueSkill2Match(input), rateTrueSkill2Match(input));
  assert.ok(trueSkill2DrawMargin(0.3) > trueSkill2DrawMargin(0.05));
});

test('a stronger speaker keeps the higher posterior inside a team', () => {
  const result = rateTrueSkill2Match({
    teams: [
      { id: 'A', players: [{ id: 'strong', mu: 32, sigma: 5 }, { id: 'weak', mu: 18, sigma: 5 }] },
      { id: 'B', players: [{ id: 'other', mu: 25, sigma: 5 }] },
    ],
    ranks: [1, 2],
  });
  assert.ok(result.ratings.strong.mu > result.ratings.weak.mu);
  assert.ok(result.ratings.strong.mu > 32);
});

test('ranking predictions order by expected wins and conservative ratings stay below mu', () => {
  const predictions = predictTrueSkill2Ranking([
    { id: 'top', mu: 30, sigma: 4 }, { id: 'mid', mu: 25, sigma: 4 }, { id: 'low', mu: 18, sigma: 4 },
  ]);
  assert.deepEqual(predictions.map(row => row.id), ['top', 'mid', 'low']);
  assert.ok(Math.abs(predictions.reduce((sum, row) => sum + row.winProbability, 0) - 1) < 0.01);
  assert.ok(conservativeTrueSkill2({ id: 'x', mu: 25, sigma: 5 }) < 25);
});

test('a single-team match is total, not an exception', () => {
  const result = rateTrueSkill2Match({ teams: [team('A', ['a'])] });
  assert.equal(result.converged, true);
  assert.equal(result.teams.length, 1);
  assert.equal(result.teams[0].winProbability, 1);
});
