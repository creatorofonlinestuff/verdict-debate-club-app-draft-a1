import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  btdRanking, btdUncertainty, fitBradleyTerryDavidson, spectralSeed, type BtdMatch,
} from '../src/lib/math/bradleyTerryMCMC.ts';

const latent: Record<string, number> = { A: 1.2, B: 0.4, C: -0.3, D: -1.3 };
const teams = Object.keys(latent);

function roundRobin(): BtdMatch[] {
  const matches: BtdMatch[] = [];
  for (let first = 0; first < teams.length; first += 1) {
    for (let second = first + 1; second < teams.length; second += 1) {
      for (let rep = 0; rep < 4; rep += 1) {
        const prop = rep % 2 ? teams[first] : teams[second];
        const opp = rep % 2 ? teams[second] : teams[first];
        const stronger = latent[teams[first]] >= latent[teams[second]] ? teams[first] : teams[second];
        matches.push({ prop, opp, outcome: stronger === prop ? 'prop' : 'opp' });
      }
    }
  }
  return matches;
}

test('the MM objective never decreases and theta stays centred', () => {
  const estimate = fitBradleyTerryDavidson(roundRobin());
  assert.ok(estimate.objectiveHistory.length > 3);
  estimate.objectiveHistory.forEach((value, index) => {
    if (index > 0) assert.ok(value >= estimate.objectiveHistory[index - 1] - 1e-9, `iteration ${index}: ${estimate.objectiveHistory[index - 1]} -> ${value}`);
  });
  const total = Object.values(estimate.theta).reduce((left, right) => left + right, 0);
  assert.ok(Math.abs(total) < 1e-9, `sum theta = ${total}`);
  assert.equal(estimate.converged, true);
});

test('the ranking recovers the latent strength order', () => {
  const estimate = fitBradleyTerryDavidson(roundRobin());
  const ranking = btdRanking(estimate).map(row => row.team);
  assert.deepEqual(ranking, [...teams].sort((left, right) => latent[right] - latent[left]));
});

test('symmetric teams with equal wins are equal and split 50/50', () => {
  const matches: BtdMatch[] = [
    { prop: 'A', opp: 'B', outcome: 'prop' },
    { prop: 'B', opp: 'A', outcome: 'prop' },
    { prop: 'A', opp: 'B', outcome: 'opp' },
    { prop: 'B', opp: 'A', outcome: 'opp' },
  ];
  const estimate = fitBradleyTerryDavidson(matches);
  assert.ok(Math.abs(estimate.theta.A - estimate.theta.B) < 1e-6);
  assert.ok(Math.abs(estimate.alpha) < 1e-3, `alpha ${estimate.alpha}`);
  const uncertainty = btdUncertainty(estimate, matches);
  assert.ok(Math.abs(uncertainty.neutralWinProbability.A.B - 0.5) < 1e-6);
  assert.ok(Math.abs(uncertainty.overlap.A.B - 1) < 1e-6);
});

test('the Laplace Hessian is positive definite on a connected field', () => {
  const matches = roundRobin();
  const estimate = fitBradleyTerryDavidson(matches);
  const uncertainty = btdUncertainty(estimate, matches);
  assert.equal(uncertainty.positiveDefinite, true);
  for (const team of teams) {
    assert.ok(uncertainty.thetaSd[team] > 0, team);
    assert.ok(uncertainty.ci95[team][0] <= uncertainty.ci95[team][1], team);
  }
  assert.ok(uncertainty.winProbability.A.D > 0.5);
  assert.ok(uncertainty.winProbability.D.A < 0.5);
});

test('a Proposition run is detected as side advantage', () => {
  const matches: BtdMatch[] = [];
  for (let index = 0; index < 30; index += 1) matches.push({ prop: 'P', opp: 'O', outcome: 'prop' });
  for (let index = 0; index < 10; index += 1) matches.push({ prop: 'O', opp: 'P', outcome: 'prop' });
  const estimate = fitBradleyTerryDavidson(matches);
  assert.ok(estimate.alpha > 0.2, `alpha ${estimate.alpha}`);
});

test('draws estimate a positive nu', () => {
  const matches: BtdMatch[] = [
    { prop: 'A', opp: 'B', outcome: 'draw' }, { prop: 'B', opp: 'A', outcome: 'draw' },
    { prop: 'A', opp: 'B', outcome: 'draw' }, { prop: 'B', opp: 'A', outcome: 'draw' },
    { prop: 'A', opp: 'B', outcome: 'prop' }, { prop: 'B', opp: 'A', outcome: 'opp' },
  ];
  const estimate = fitBradleyTerryDavidson(matches);
  assert.ok(estimate.nu > 0.1, `nu ${estimate.nu}`);
});

test('the spectral seed is centred and finite on disconnected input', () => {
  const seed = spectralSeed([
    { prop: 'A', opp: 'B', outcome: 'prop' },
    { prop: 'C', opp: 'D', outcome: 'opp' },
  ]);
  const values = Object.values(seed);
  assert.equal(values.length, 4);
  assert.ok(values.every(Number.isFinite));
  assert.ok(Math.abs(values.reduce((left, right) => left + right, 0)) < 1e-9);
});

test('an empty field is total, not a crash', () => {
  const estimate = fitBradleyTerryDavidson([]);
  assert.deepEqual(estimate.teams, []);
  assert.equal(estimate.converged, true);
  const uncertainty = btdUncertainty(estimate, []);
  assert.deepEqual(uncertainty.thetaSd, {});
});
