// Numerical hardening and adversarial security properties.
//
// These are the brutal cases: empty and singleton graphs, nilpotent DAGs,
// dangling PageRank mass, lambda = 100 QRE, 25-player coalition games,
// epsilon = 0.01 optimal transport, Joseph-form Kalman covariance, real
// wall-clock budget truncation, malformed percent-encoded room paths, role
// escalation and uniform neutral 404s.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as models from '../src/lib/debateMath/models50/index.ts';
import * as links from '../src/lib/security/polymorphicRoomLink.ts';

const SECRET = 'hardening-secret-with-32-characters';
const NOW = 1_800_000_000_000;

const finiteEverywhere = (value: unknown): boolean => {
  if (typeof value === 'number') return Number.isFinite(value);
  if (Array.isArray(value)) return value.every(finiteEverywhere);
  if (value && typeof value === 'object') return Object.values(value).every(finiteEverywhere);
  return true;
};

const total = (values: number[]) => values.reduce((sum, value) => sum + value, 0);

const permutations = <T,>(items: T[]): T[][] => {
  if (items.length <= 1) return [items];
  return items.flatMap((item, index) => permutations([...items.slice(0, index), ...items.slice(index + 1)]).map(tail => [item, ...tail]));
};

// ---------------------------------------------------------------------------
// Pillar 1 - degenerate topologies
// ---------------------------------------------------------------------------

test('hardening: topology models stay finite on N=0 and N=1 graphs', () => {
  const fixtures = [{ nodes: [], edges: [] }, { nodes: [{ id: 'only' }], edges: [] }];
  for (const graph of fixtures) {
    for (const fn of [models.spectralCentrality, models.dampedPageRank, models.katzAttenuation, models.hitsDecomposition, models.tarjanStronglyConnected, models.laplacianCoherence, models.counterfactualDrop]) {
      assert.ok(finiteEverywhere(fn(graph)), `${fn.name} produced a non-finite number`);
    }
    assert.ok(finiteEverywhere(models.minCutBottleneck(graph, ['only'], ['only'])));
    assert.ok(finiteEverywhere(models.clashEntropy([])));
  }
  assert.equal(models.spectralCentrality({ nodes: [{ id: 'only' }], edges: [] }).scores.only, 1);
});

test('hardening: a nilpotent DAG falls back to in-degree centrality', () => {
  const dag = { nodes: [{ id: 'a' }, { id: 'b' }, { id: 'c' }], edges: [{ from: 'a', to: 'b' }, { from: 'a', to: 'c' }, { from: 'b', to: 'c' }] };
  const result = models.spectralCentrality(dag);
  assert.equal(result.basis, 'in-degree');
  assert.ok(result.scores.c > result.scores.b);
  assert.ok(result.scores.b > result.scores.a);
  assert.equal(Number.isFinite(result.scores.c), true);
});

test('hardening: PageRank conserves probability mass with dangling nodes to 1e-12', () => {
  const graph = { nodes: [{ id: 'a' }, { id: 'b' }, { id: 'c' }], edges: [{ from: 'a', to: 'b' }] };
  const result = models.dampedPageRank(graph);
  assert.ok(result.residual < 1e-12, `residual ${result.residual}`);
  const empty = models.dampedPageRank({ nodes: [], edges: [] });
  assert.equal(empty.residual, 0);
});

test('hardening: Katz never leaves the convergence radius even for an absurd request', () => {
  const cycle = { nodes: [{ id: 'a' }, { id: 'b' }, { id: 'c' }], edges: [{ from: 'a', to: 'b' }, { from: 'b', to: 'c' }, { from: 'c', to: 'a' }] };
  const result = models.katzAttenuation(cycle, 500);
  assert.ok(result.beta < 1, `beta ${result.beta}`);
  assert.equal(result.converged, true);
  assert.ok(Math.abs(total(Object.values(result.scores)) - 1) < 1e-5);
});

test('hardening: min-cut capacity equals max flow on every fixture', () => {
  const fixtures = [
    { graph: { nodes: [{ id: 'a' }, { id: 'b' }, { id: 'c' }], edges: [{ from: 'a', to: 'b', weight: 0.9 }, { from: 'b', to: 'c', weight: 0.8 }] }, sources: ['a'], sinks: ['c'] },
    { graph: { nodes: [{ id: 'a' }, { id: 'b' }, { id: 'c' }, { id: 'd' }], edges: [{ from: 'a', to: 'c', weight: 0.5 }, { from: 'b', to: 'c', weight: 0.7 }, { from: 'c', to: 'd', weight: 0.6 }, { from: 'a', to: 'd', weight: 0.2 }] }, sources: ['a', 'b'], sinks: ['d'] },
    { graph: { nodes: [{ id: 'a' }, { id: 'b' }, { id: 'c' }], edges: [{ from: 'a', to: 'b', weight: 0.3 }, { from: 'b', to: 'a', weight: 0.4 }, { from: 'b', to: 'c', weight: 0.2 }] }, sources: ['a'], sinks: ['c'] },
  ];
  for (const { graph, sources, sinks } of fixtures) {
    const result = models.minCutBottleneck(graph, sources, sinks);
    assert.ok(Math.abs(result.maxFlow - result.minCutValue) < 1e-9, `${result.maxFlow} vs ${result.minCutValue}`);
    assert.ok(result.maxFlow > 0);
  }
});

test('hardening: NaN, Infinity, negative and zero edge weights are rejected', () => {
  const graph = { nodes: [{ id: 'a' }, { id: 'b' }], edges: [
    { from: 'a', to: 'b', weight: Number.NaN },
    { from: 'a', to: 'b', weight: Number.POSITIVE_INFINITY },
    { from: 'a', to: 'b', weight: -3 },
    { from: 'a', to: 'b', weight: 0 },
  ] };
  assert.equal(models.spectralCentrality(graph).basis, 'uniform');
  assert.equal(models.dampedPageRank(graph).scores.a, 0.5);
  assert.equal(models.minCutBottleneck(graph, ['a'], ['b']).maxFlow, 0);
});

// ---------------------------------------------------------------------------
// Pillar 2 - bounded rationality, coalition guards, KKT
// ---------------------------------------------------------------------------

test('hardening: QRE at lambda = 100 stays a finite distribution', () => {
  const result = models.logitQRE({ og: [3, 1, 0, -1], oo: [1, 3, 0, -1], cg: [0, -1, 3, 1], co: [-1, 0, 1, 3] }, 100);
  for (const row of Object.values(result.probabilities)) {
    assert.ok(row.every(value => Number.isFinite(value)));
    assert.ok(Math.abs(total(row) - 1) < 1e-9);
  }
});

test('hardening: 25-player Shapley uses the seeded Owen approximation and is exact for additive games', () => {
  const weights = Array.from({ length: 25 }, (_, index) => (index % 5) + 1);
  const valueFn = (mask: number) => {
    let totalValue = 0;
    for (let player = 0; player < 25; player += 1) if (mask & (1 << player)) totalValue += weights[player];
    return totalValue;
  };
  const first = models.shapleyValue(25, valueFn, { samples: 256, seed: 7 });
  const second = models.shapleyValue(25, valueFn, { samples: 256, seed: 7 });
  assert.equal(first.exact, false);
  assert.equal(first.samples, 256);
  assert.deepEqual(first, second);
  first.values.forEach((value, index) => assert.ok(Math.abs(value - weights[index]) < 1e-9));
  assert.ok(Math.abs(first.total - total(weights)) < 1e-6);
  assert.equal(models.shapleyValue(16, mask => (mask & 1 ? 1 : 0)).exact, true);
});

test('hardening: 24-player Banzhaf is deterministic and normalised', () => {
  const weights = new Array(24).fill(1);
  const first = models.banzhafPower(weights, undefined, { samples: 512, seed: 9 });
  const second = models.banzhafPower(weights, undefined, { samples: 512, seed: 9 });
  assert.equal(first.exact, false);
  assert.deepEqual(first, second);
  assert.ok(Math.abs(total(first.normalized) - 1) < 1e-4);
  assert.ok(first.normalized.every(value => value > 0 && value < 0.15));
});

test('hardening: KL is non-negative and Jensen-Shannon is symmetric and bounded by ln 2', () => {
  const forward = models.panelKlDivergence([60, 60, 60], [80, 80, 80]);
  const reverse = models.panelKlDivergence([80, 80, 80], [60, 60, 60]);
  assert.ok(forward.kl >= 0);
  assert.ok(Math.abs(forward.js - reverse.js) < 1e-12);
  assert.ok(forward.js <= Math.LN2 + 1e-12);
  assert.ok(models.squirrelDivergence([1, 0, 0], [0, 1, 0]).kl >= 0);
});

test('hardening: convex time allocation satisfies KKT residual < 1e-9', () => {
  const allocation = models.convexTimeAllocation([3, 2, 1], 420);
  assert.ok(allocation.kktResidual < 1e-9, `residual ${allocation.kktResidual}`);
  assert.ok(Math.abs(allocation.total - 420) < 1e-9);
  const floored = models.convexTimeAllocation([3, 2, 1], 420, { minSeconds: 30 });
  assert.ok(floored.allocations.every(value => value >= 30 - 1e-9));
  assert.ok(floored.kktResidual < 1e-9);
  const infeasible = models.convexTimeAllocation([3, 2, 1], 60, { minSeconds: 30 });
  assert.equal(infeasible.feasible, false);
});

// ---------------------------------------------------------------------------
// Pillar 3 - psychometric clamps and pairing guards
// ---------------------------------------------------------------------------

test('hardening: Bradley-Terry-Davidson is monotone and clamps log-abilities', () => {
  const matches = Array.from({ length: 30 }, (_, index) => ({ a: 'x', b: `y${index % 3}`, outcome: index % 5 === 0 ? 'tie' : 'a' }));
  const result = models.bradleyTerryDavidson(matches);
  assert.equal(result.monotone, true);
  for (const rating of Object.values(result.ratings)) assert.ok(rating <= Math.exp(10) + 1e-6);
  assert.ok(Object.values(result.ratings).every(value => Number.isFinite(value) && value > 0));
});

test('hardening: 2PL IRT keeps discrimination in [0.05, 8] and is monotone', () => {
  const responses = [
    { judgeId: 'j1', teamId: 't1', score: 0 }, { judgeId: 'j1', teamId: 't2', score: 0 },
    { judgeId: 'j1', teamId: 't3', score: 0 }, { judgeId: 'j2', teamId: 't1', score: 1 },
    { judgeId: 'j2', teamId: 't2', score: 1 }, { judgeId: 'j2', teamId: 't3', score: 1 },
    { judgeId: 'j3', teamId: 't1', score: 1 }, { judgeId: 'j3', teamId: 't2', score: 0 },
  ];
  const result = models.judgeIrt2pl(responses);
  assert.equal(result.monotone, true);
  for (const value of Object.values(result.discrimination)) assert.ok(value >= 0.05 && value <= 8.0000001, `discrimination ${value}`);
  for (const value of Object.values(result.ability)) assert.ok(Math.abs(value) <= 10);
});

test('hardening: Glicko-2 stays finite with near-zero RD and volatility', () => {
  const result = models.glicko2Update({ rating: 1500, rd: 0.0001, volatility: 1e-12 }, [
    { rating: 3000, rd: 0.0001, score: 1 }, { rating: 0, rd: 0.0001, score: 0 },
  ]);
  assert.ok(Number.isFinite(result.rating) && Number.isFinite(result.rd) && Number.isFinite(result.volatility));
  assert.ok(result.rd >= 0);
  assert.ok(result.volatility > 0);
});

test('hardening: TrueSkill never drives sigma to zero', () => {
  const result = models.trueSkillDecomposition([{ teamA: ['a'], teamB: ['b'], score: 1 }], { iterations: 20 });
  assert.ok(result.speakers.a.sigma > 0);
  assert.ok(result.speakers.b.sigma > 0);
});

test('hardening: Kemeny-Young refuses more than 7 candidates instead of hanging', () => {
  const result = models.kemenyYoung([Array.from({ length: 8 }, (_, index) => `c${index}`)]);
  assert.equal(result.ranking, null);
  assert.equal(result.reason, 'too_many_candidates');
});

test('hardening: Swiss pairing avoids repeat pairs and repeat byes when feasible', () => {
  const teams = [{ id: 'a', power: 100 }, { id: 'b', power: 90 }, { id: 'c', power: 80 }, { id: 'd', power: 70 }];
  const avoided = models.swissBlossomPairing(teams, { previousPairs: [['a', 'b']] });
  assert.equal(avoided.pairs.length, 2);
  assert.equal(avoided.repeatPairings, 0);
  const five = [...teams, { id: 'e', power: 60 }];
  const bye = models.swissBlossomPairing(five, { previousByes: ['e'] });
  assert.notEqual(bye.bye, 'e');
  assert.equal(bye.pairs.length, 2);
});

test('hardening: min-cost assignment matches brute force on a 4x4 matrix', () => {
  const matrix = [[9, 2, 7, 8], [6, 4, 3, 7], [5, 8, 1, 8], [7, 6, 9, 4]];
  const brute = Math.min(...permutations([0, 1, 2, 3]).map(order => order.reduce((sum, column, row) => sum + matrix[row][column], 0)));
  const result = models.minCostAssignment(matrix);
  assert.equal(result.totalCost, brute);
  assert.equal(result.flow, 4);
  assert.equal(new Set(result.assignment.map(entry => entry.column)).size, 4);
});

// ---------------------------------------------------------------------------
// Pillar 4 - optimal transport underflow and log-space HMM
// ---------------------------------------------------------------------------

test('hardening: log-domain Sinkhorn keeps marginals at epsilon = 0.01', () => {
  const result = models.sinkhornClashAlignment([[1, 0, 0], [0, 1, 0]], [[1, 0, 0], [0, 1, 0]], { epsilon: 0.01, iterations: 500 });
  assert.ok(finiteEverywhere(result.plan));
  for (const row of result.plan) assert.ok(Math.abs(total(row) - 0.5) < 1e-6, `row sum ${total(row)}`);
  assert.ok(result.emd < 0.01);
});

test('hardening: Viterbi stays finite on a featureless speech', () => {
  const result = models.hmmSpeechPhaseSegmentation(Array.from({ length: 10 }, () => ({})));
  assert.equal(result.states.length, 10);
  assert.ok(result.states.every(state => typeof state === 'string' && state.length > 0));
  assert.ok(Number.isFinite(result.logLikelihood));
});

test('hardening: Hawkes branching ratio is clamped below 1', () => {
  const result = models.hawkesBurstIntensity([1, 2, 3], { alpha: 100, beta: 1 }, 4);
  assert.ok(result.branchingRatio < 0.999);
  assert.equal(result.stable, true);
  assert.ok(Number.isFinite(result.intensity));
});

// ---------------------------------------------------------------------------
// Pillar 5 - wall-clock budget and Joseph-form covariance
// ---------------------------------------------------------------------------

test('hardening: the precision runner truncates at the last feasible iterate', () => {
  let time = 0;
  const truncated = models.runWithPrecisionBudget(100, index => { time += 5; return index; }, { budgetMs: 40, softLimitMs: 38, now: () => time });
  assert.equal(truncated.budgetExceeded, true);
  assert.equal(truncated.completed, 8);
  assert.equal(truncated.lastFeasibleIterate, 7);
  const complete = models.runWithPrecisionBudget(10, index => index, { budgetMs: 40, softLimitMs: 38, now: () => 0 });
  assert.equal(complete.budgetExceeded, false);
  assert.equal(complete.completed, 10);
  assert.equal(complete.lastFeasibleIterate, 9);
});

test('hardening: Kalman Joseph covariance stays symmetric positive-definite', () => {
  const result = models.kalmanClockSync({ offset: 0, drift: 0, covariance: [[1, 0], [0, 0.1]] }, [5, 5, 5, 5, 5, 5]);
  const [[p00, p01], [p10, p11]] = result.covariance;
  assert.equal(p01, p10);
  assert.ok(p00 > 0 && p11 > 0);
  assert.ok(p00 * p11 - p01 * p01 >= -1e-9);
  assert.ok(result.covarianceTrace < 1.1);
});

test('hardening: diagnostics expose the budget flag and stay under 40 ms', () => {
  const snapshot = models.computeBackendDiagnostics({}, 42);
  assert.equal(snapshot.budget.budgetExceeded, false);
  assert.equal(snapshot.budget.withinBudget, true);
  assert.ok(snapshot.budget.estimatedMs < 40);
  const dense = models.adaptivePrecisionBudget({ nodes: 100_000, edges: 500_000 });
  assert.ok(dense.estimatedMs < 40);
});

// ---------------------------------------------------------------------------
// Adversarial capability links
// ---------------------------------------------------------------------------

test('hardening: malformed percent-encoding and traversal never throw', () => {
  for (const path of ['/room/%E0%A4%A', '/room/%ZZ', '/room/%00', '/room/%252e%252e', '/room/..%2fadmin', '/room/../../etc/passwd', '/room/%C0%AF']) {
    assert.equal(links.resolvePolymorphicRoomPath(path, SECRET, NOW), null, path);
  }
  assert.equal(links.safeDecodeURIComponent('%E0%A4%A'), null);
  assert.equal(links.safeDecodeURIComponent('%ZZ'), null);
  assert.equal(links.safeDecodeURIComponent('%00'), null);
  assert.equal(links.safeDecodeURIComponent('room%2042'), 'room 42');
  assert.equal(links.resolvePolymorphicRoomPath('/room/room-42', SECRET, NOW)?.roomId, 'room-42');
});

test('hardening: role capabilities are strictly isolated', () => {
  assert.equal(links.capabilityAllowsRole('og', 'judge'), false);
  assert.equal(links.capabilityAllowsRole('judge-chair', 'debater'), false);
  assert.equal(links.capabilityAllowsRole('judge-wing', 'chair'), false);
  assert.equal(links.capabilityAllowsRole('spectator', 'judge'), false);
  assert.equal(links.capabilityAllowsRole('spectator', 'debater'), false);
  assert.equal(links.capabilityAllowsRole('judge-chair', 'judge'), true);
  assert.equal(links.capabilityAllowsRole('judge-chair', 'chair'), true);
  assert.equal(links.capabilityAllowsRole('tab', 'tab'), true);
  assert.equal(links.capabilityAllowsRole('og', 'spectator'), true);
  assert.equal(links.capabilityAllowsRole('emperor', 'spectator'), false);
});

test('hardening: rejected capabilities share one uniform neutral 404', () => {
  const response = links.neutralCapabilityResponse();
  assert.equal(response.status, 404);
  assert.deepEqual(response.body, { error: 'Not found' });
  assert.equal(response.headers['Cache-Control'], 'no-store, no-cache, must-revalidate');
  assert.equal(response.headers['Referrer-Policy'], 'no-referrer');
  assert.equal(response.headers['X-Robots-Tag'], 'noindex, nofollow');
  const capability = links.createRoomCapability({ roomId: 'room-1', role: 'spectator', secret: SECRET, now: NOW, expiresAt: NOW + 60_000 });
  assert.deepEqual(capability.headers, response.headers);
});

test('hardening: constant-time comparison rejects prefix and length differences', () => {
  assert.equal(links.constantTimeEqual('a'.repeat(64), 'a'.repeat(64)), true);
  assert.equal(links.constantTimeEqual('a'.repeat(64), `${'a'.repeat(63)}b`), false);
  assert.equal(links.constantTimeEqual('a'.repeat(64), 'a'.repeat(63)), false);
  assert.equal(links.constantTimeEqual('', 'a'), false);
});
