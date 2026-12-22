import assert from 'node:assert/strict';
import { test } from 'node:test';
import { hodgeDecompose, hodgeRanking, type BallotComparison } from '../src/lib/math/hodgeRankBallots.ts';

const transitive: BallotComparison[] = [
  // Y_ij = s_j - s_i for s = [0, 1, 2, 3]: a perfectly gradient flow.
  { i: 'a', j: 'b', margin: 1 }, { i: 'a', j: 'c', margin: 2 }, { i: 'a', j: 'd', margin: 3 },
  { i: 'b', j: 'c', margin: 1 }, { i: 'b', j: 'd', margin: 2 }, { i: 'c', j: 'd', margin: 1 },
];

const cycle: BallotComparison[] = [
  // a beats b, b beats c, c beats a: margin of the first over the second.
  { i: 'a', j: 'b', margin: 1 }, { i: 'b', j: 'c', margin: 1 }, { i: 'c', j: 'a', margin: 1 },
];

test('a pure transitive flow has zero cycle energy', () => {
  const result = hodgeDecompose({ comparisons: transitive });
  assert.ok(result.etaCycle < 1e-9, `eta ${result.etaCycle}`);
  assert.ok(result.norms.curl < 1e-9);
  assert.ok(result.norms.harmonic < 1e-9);
  assert.equal(result.condorcetCycle, false);
});

test('a pure 3-cycle is almost entirely curl/harmonic', () => {
  const result = hodgeDecompose({ comparisons: cycle });
  assert.ok(result.etaCycle > 0.99, `eta ${result.etaCycle}`);
  assert.ok(result.norms.total > 0);
});

test('the three components are pairwise orthogonal and conserve the norm', () => {
  const noisy: BallotComparison[] = [
    ...transitive,
    { i: 'd', j: 'a', margin: 2.5 },
    { i: 'c', j: 'b', margin: 0.4 },
    { i: 'b', j: 'a', margin: 0.2 },
  ];
  const result = hodgeDecompose({ comparisons: noisy });
  assert.ok(Math.abs(result.orthogonality.gradientCurl) < 1e-9, `gc ${result.orthogonality.gradientCurl}`);
  assert.ok(Math.abs(result.orthogonality.gradientHarmonic) < 1e-9, `gh ${result.orthogonality.gradientHarmonic}`);
  assert.ok(Math.abs(result.orthogonality.curlHarmonic) < 1e-9, `ch ${result.orthogonality.curlHarmonic}`);
  assert.ok(result.pythagoreanError < 1e-9, `pythagorean ${result.pythagoreanError}`);
  assert.ok(result.etaCycle >= 0 && result.etaCycle <= 1);
});

test('the Hodge rating follows a transitive tournament', () => {
  const result = hodgeDecompose({ comparisons: transitive });
  // Margins are "i over j", so the gradient potential is the negative rating:
  // the rating is -potential and a is the strongest.
  const ranking = hodgeRanking(result).map(row => row.node);
  assert.deepEqual(ranking, ['a', 'b', 'c', 'd']);
});

test('weighted ballots are aggregated and weighted triangles are ranked', () => {
  const result = hodgeDecompose({
    comparisons: [
      { i: 'a', j: 'b', margin: 2, weight: 5 },
      { i: 'b', j: 'c', margin: 2, weight: 5 },
      { i: 'a', j: 'c', margin: -2, weight: 5 },
    ],
    triangleWeights: { 'a~b~c': 3 },
  });
  assert.equal(result.edges.length, 3);
  assert.equal(result.triangles.length, 1);
  assert.equal(result.triangles[0].weight, 3);
  assert.equal(result.triangles[0].curl, 6);
  assert.ok(result.topCurlTriangles[0].energy > 0);
});

test('no edges is total: zero energy, no cycle', () => {
  const result = hodgeDecompose({ comparisons: [] });
  assert.equal(result.etaCycle, 0);
  assert.equal(result.norms.total, 0);
  assert.equal(result.condorcetCycle, false);
});
