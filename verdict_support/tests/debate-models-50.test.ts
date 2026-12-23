// Mathematical invariants for the 50-model debate-math kernel.
//
// Every model is exercised through the browser facade
// (src/lib/debateMath/models50) so the tests also prove the TypeScript
// surface re-exports the exact shared implementation the serverless layer
// runs - no second copy of the mathematics exists to drift.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as models from '../src/lib/debateMath/models50/index.ts';
import * as kernel from '../shared/debate-models-50.mjs';
import { matchRoute } from '../api/_lib/core.ts';
import { handleRequest } from '../api/_lib/routes.ts';
import type { ApiResponse } from '../api/_lib/core.ts';

const close = (actual: number, expected: number, epsilon = 1e-6, message = '') =>
  assert.ok(Math.abs(actual - expected) <= epsilon, message || `expected ${actual} ~= ${expected}`);
const total = (values: number[]) => values.reduce((sum, value) => sum + value, 0);
const permutations = <T,>(items: T[]): T[][] => {
  if (items.length <= 1) return [items];
  return items.flatMap((item, index) => permutations([...items.slice(0, index), ...items.slice(index + 1)]).map(tail => [item, ...tail]));
};

const chain = { nodes: [{ id: 'a' }, { id: 'b' }, { id: 'c' }], edges: [{ from: 'a', to: 'b', weight: 0.9 }, { from: 'b', to: 'c', weight: 0.8 }] };
const cycle = { nodes: [{ id: 'a' }, { id: 'b' }, { id: 'c' }], edges: [{ from: 'a', to: 'b', weight: 0.9 }, { from: 'b', to: 'c', weight: 0.8 }, { from: 'c', to: 'a', weight: 0.4 }] };

test('facade parity: every exported model is the same binding as the shared kernel', () => {
  const facade = models as unknown as Record<string, unknown>;
  const shared = kernel as unknown as Record<string, unknown>;
  for (const key of Object.keys(shared)) assert.equal(facade[key], shared[key], `facade export ${key}`);
  assert.equal(models.MODELS50_COUNT, 50);
});

// ---------------------------------------------------------------------------
// Pillar 1 - topology
// ---------------------------------------------------------------------------

test('model 1 - spectral centrality is a probability distribution and deterministic', () => {
  const result = models.spectralCentrality(cycle);
  close(total(Object.values(result.scores)), 1);
  assert.deepEqual(models.spectralCentrality(cycle), result);
  assert.deepEqual(models.spectralCentrality({ nodes: [], edges: [] }).scores, {});
});

test('model 2 - PageRank sums to one and collapses to uniform at damping 0', () => {
  const ranked = models.dampedPageRank(chain);
  close(total(Object.values(ranked.scores)), 1);
  assert.ok(ranked.scores.c > ranked.scores.b && ranked.scores.b > ranked.scores.a);
  const uniform = models.dampedPageRank(chain, 0);
  for (const value of Object.values(uniform.scores)) close(value, 1 / 3);
});

test('model 3 - Katz attenuation stays inside the convergence radius', () => {
  const result = models.katzAttenuation(chain);
  close(total(Object.values(result.scores)), 1);
  assert.ok(result.beta > 0 && result.beta < 1);
  assert.equal(result.converged, true);
});

test('model 4 - HITS separates framing hubs from impact authorities', () => {
  const star = { nodes: [{ id: 'a' }, { id: 'b' }, { id: 'c' }], edges: [{ from: 'a', to: 'b' }, { from: 'a', to: 'c' }] };
  const result = models.hitsDecomposition(star);
  assert.equal(result.classification.a, 'framing-hub');
  assert.equal(result.classification.b, 'impact-authority');
  assert.equal(result.classification.c, 'impact-authority');
  close(total(Object.values(result.hubs).map(value => value * value)), 1, 1e-6);
  close(total(Object.values(result.authorities).map(value => value * value)), 1, 1e-6);
});

test('model 5 - Tarjan finds the circular warrant and zeroes its internal edges', () => {
  const graph = { nodes: [{ id: 'a' }, { id: 'b' }, { id: 'c' }], edges: [{ from: 'a', to: 'b' }, { from: 'b', to: 'a' }, { from: 'c', to: 'a' }] };
  const result = models.tarjanStronglyConnected(graph);
  assert.deepEqual(result.cyclicNodeIds, ['a', 'b']);
  assert.equal(result.isAcyclic, false);
  const internal = result.adjustedEdges.filter(edge => edge.zeroed);
  assert.equal(internal.length, 2);
  assert.ok(internal.every(edge => edge.weight === 0 && edge.originalWeight === 1));
  assert.equal(result.adjustedEdges.filter(edge => !edge.zeroed).length, 1);
});

test('model 6 - max flow equals min cut and names the weakest frontier warrant', () => {
  const result = models.minCutBottleneck(chain, ['a'], ['c']);
  close(result.maxFlow, 0.8);
  close(result.minCutValue, 0.8);
  assert.equal(result.cutEdges.length, 1);
  assert.equal(result.bottleneckEdge?.from, 'b');
  assert.equal(result.bottleneckEdge?.to, 'c');
  assert.equal(result.connected, true);
  assert.deepEqual(models.minCutBottleneck(chain, ['c'], ['c']).cutEdges, []);
});

test('model 7 - Fiedler value is zero when disconnected and positive when connected', () => {
  const triangle = { nodes: [{ id: 'a' }, { id: 'b' }, { id: 'c' }], edges: [{ from: 'a', to: 'b' }, { from: 'b', to: 'c' }, { from: 'c', to: 'a' }] };
  close(models.laplacianCoherence(triangle).fiedlerValue, 3, 1e-4);
  const split = { nodes: [{ id: 'a' }, { id: 'b' }, { id: 'c' }, { id: 'd' }], edges: [{ from: 'a', to: 'b' }, { from: 'c', to: 'd' }] };
  const result = models.laplacianCoherence(split);
  assert.equal(result.fiedlerValue, 0);
  assert.equal(result.connected, false);
});

test('model 8 - clash entropy reacts to recency decay', () => {
  const events = [{ t: 0, weight: 1 }, { t: 10, weight: 1 }];
  const flat = models.clashEntropy(events, { decay: 0 });
  const sharp = models.clashEntropy(events, { decay: 5 });
  close(flat.normalizedEntropy, 1, 0.01);
  assert.ok(sharp.normalizedEntropy < flat.normalizedEntropy);
  assert.equal(models.clashEntropy([]).entropy, 0);
});

test('model 9 - rebuttal pressure lowers impact and gives negative elasticity', () => {
  const graph = {
    nodes: [{ id: 'a' }, { id: 'b' }, { id: 'c' }, { id: 'd' }],
    edges: [{ from: 'b', to: 'c', kind: 'supports' }, { from: 'a', to: 'b', kind: 'rebuts', weight: 0.8 }, { from: 'd', to: 'b', kind: 'supports', weight: 0.4 }],
  };
  const result = models.rebuttalElasticity(graph, 'b');
  assert.ok(result.impact < result.baselineImpact);
  assert.ok(result.elasticity < 0);
  // P = rebut .8 - 0.5 * support .4 = .6, elasticity = -kappa * P = -.45
  close(result.pressure, 0.6);
  close(result.elasticity, -0.45, 1e-9);
  const unsupported = models.rebuttalElasticity({ ...graph, edges: graph.edges.filter(edge => edge.kind !== 'supports' || edge.from === 'b') }, 'b');
  assert.ok(unsupported.elasticity < result.elasticity);
  assert.equal(models.rebuttalElasticity(graph, 'missing').known, false);
});

test('model 10 - counterfactual drop ranks the structural bottleneck first', () => {
  const graph = {
    nodes: [{ id: 'a' }, { id: 'b' }, { id: 'c' }, { id: 'd' }, { id: 'e' }],
    edges: [{ from: 'a', to: 'b' }, { from: 'b', to: 'c' }, { from: 'd', to: 'c' }, { from: 'c', to: 'e' }],
  };
  const result = models.counterfactualDrop(graph);
  assert.equal(result.mostCriticalNodeId, 'c');
  assert.deepEqual(result.drops.map(entry => entry.rank), [1, 2, 3, 4, 5]);
  for (let index = 1; index < result.drops.length; index += 1) assert.ok(result.drops[index - 1].drop >= result.drops[index].drop);
});

// ---------------------------------------------------------------------------
// Pillar 2 - game theory
// ---------------------------------------------------------------------------

test('model 11 - BP Nash search only reports valid rankings and is deterministic', () => {
  const scores = { og: { oo: 1, cg: 2, co: 1 }, oo: { og: -1, cg: 1, co: 0 }, cg: { og: -2, oo: -1, co: 1 }, co: { og: -1, oo: 0, cg: -1 } };
  const result = models.bpNashBestResponse(scores);
  for (const ranking of [result.finalRanking, ...result.equilibria]) assert.deepEqual([...ranking].sort(), [...models.BP_TEAMS].sort());
  assert.deepEqual(models.bpNashBestResponse(scores), result);
});

test('model 12 - QRE rows are probability distributions and lambda 0 is uniform', () => {
  const utilities = { og: [3, 1, 0, -1], oo: [1, 3, 0, -1], cg: [0, -1, 3, 1], co: [-1, 0, 1, 3] };
  const result = models.logitQRE(utilities, 2);
  for (const row of Object.values(result.probabilities)) close(total(row), 1, 1e-6);
  const uniform = models.logitQRE(utilities, 0);
  for (const row of Object.values(uniform.probabilities)) for (const value of row) close(value, 0.25);
});

test('model 13 - Shapley efficiency holds and a dummy player earns nothing', () => {
  const values: Record<number, number> = { 0: 0, 1: 2, 2: 3, 3: 5, 4: 6, 5: 8, 6: 9, 7: 12 };
  const result = models.shapleyValue(3, mask => values[mask]);
  close(result.total, values[7]);
  close(result.grandCoalition ?? 0, values[7]);
  const dummy = models.shapleyValue(3, mask => (mask & 1 ? 10 : 0));
  close(dummy.values[0], 10);
  close(dummy.values[1], 0);
  close(dummy.values[2], 0);
});

test('model 14 - Banzhaf is symmetric for equal weights and dictatorial for one giant', () => {
  const equal = models.banzhafPower([1, 1, 1]);
  for (const value of equal.normalized) close(value, 1 / 3);
  const dictator = models.banzhafPower([5, 0, 0]);
  assert.deepEqual(dictator.normalized, [1, 0, 0]);
  close(total(dictator.normalized), 1);
});

test('model 15 - POI acceptance is exactly positive expected surplus', () => {
  const good = models.poiSignalingThreshold({ expectedDisruption: 1, successProbability: 1, timeCostPerSecond: 0.05 });
  assert.equal(good.accept, true);
  assert.ok(good.surplus > 0);
  const bad = models.poiSignalingThreshold({ expectedDisruption: 0.1, successProbability: 0.1, timeCostPerSecond: 1 });
  assert.equal(bad.accept, false);
  const rattled = models.poiSignalingThreshold({ priorRattled: 0.9 });
  const calm = models.poiSignalingThreshold({ priorRattled: 0.1 });
  assert.ok(rattled.posteriorRattled > calm.posteriorRattled);
});

test('model 16 - squirrel detection is zero for identical definitions and flags divergence', () => {
  const identical = models.squirrelDivergence([1, 2, 0], [1, 2, 0]);
  close(identical.kl, 0, 1e-9);
  assert.equal(identical.flagged, false);
  const divergent = models.squirrelDivergence([1, 0, 0], [0, 1, 0]);
  assert.ok(divergent.kl > 0);
  assert.equal(divergent.flagged, true);
});

test('model 17 - convex time allocation exhausts the speech and rewards weight', () => {
  const result = models.convexTimeAllocation([3, 2, 1], 420);
  close(result.total, 420, 0.01);
  assert.ok(result.allocations[0] > result.allocations[1] && result.allocations[1] > result.allocations[2]);
  assert.ok(result.objective > 0);
  const zero = models.convexTimeAllocation([1, 1], 0);
  close(zero.total, 0);
});

test('model 18 - whip regret bound shrinks with more concessions', () => {
  const few = models.whipRegretBound([2, 5, 1, 3]);
  const many = models.whipRegretBound(Array.from({ length: 400 }, (_, index) => [2, 5, 1, 3][index % 4]));
  assert.ok(few.bound > many.bound);
  assert.equal(Math.min(...few.regrets), 0);
  assert.equal(few.bounded, true);
});

test('model 19 - Stackelberg commitment advantage over maximin', () => {
  const result = models.stackelbergAdvantage([[3, 0], [2, 1]], [[1, 2], [2, 1]]);
  assert.equal(result.leaderAction, 1);
  assert.equal(result.followerAction, 0);
  assert.equal(result.leaderPayoff, 2);
  assert.equal(result.advantage, 1);
});

test('model 20 - core stability detects blocking coalitions', () => {
  const payoffs = [3, 3, 2, 2];
  const additive = (mask: number) => payoffs.reduce((sum, value, index) => sum + (mask & (1 << index) ? value : 0), 0);
  const stable = models.coalitionCoreStability(payoffs, additive);
  assert.equal(stable.stable, true);
  assert.equal(stable.efficient, true);
  const contested = models.coalitionCoreStability(payoffs, mask => (mask === 3 ? 7 : additive(mask)));
  assert.equal(contested.stable, false);
  assert.equal(contested.blocking[0].mask, 3);
  close(contested.blocking[0].excess, 1);
});

// ---------------------------------------------------------------------------
// Pillar 3 - psychometrics and pairing
// ---------------------------------------------------------------------------

test('model 21 - Bradley-Terry-Davidson rewards winners and is deterministic', () => {
  const matches = [{ a: 'x', b: 'y', outcome: 'a' }, { a: 'x', b: 'y', outcome: 'a' }, { a: 'x', b: 'z', outcome: 'tie' }];
  const result = models.bradleyTerryDavidson(matches);
  assert.ok(result.ratings.x > result.ratings.y);
  assert.deepEqual(models.bradleyTerryDavidson(matches), result);
});

test('model 22 - judge IRT keeps discrimination positive and harshness ordered', () => {
  const responses = [
    { judgeId: 'harsh', teamId: 't1', score: 0 }, { judgeId: 'harsh', teamId: 't2', score: 0 },
    { judgeId: 'lenient', teamId: 't1', score: 1 }, { judgeId: 'lenient', teamId: 't2', score: 1 },
    { judgeId: 'harsh', teamId: 't1', score: 1 }, { judgeId: 'lenient', teamId: 't2', score: 0 },
  ];
  const result = models.judgeIrt2pl(responses);
  for (const value of Object.values(result.discrimination)) assert.ok(value > 0);
  assert.ok(result.harshness.harsh > result.harshness.lenient);
});

test('model 23 - Glicko-2 shrinks RD and rises on a win', () => {
  const result = models.glicko2Update({ rating: 1500, rd: 200, volatility: 0.06 }, [{ rating: 1500, rd: 100, score: 1 }]);
  assert.ok(result.rating > 1500);
  assert.ok(result.rd < 200);
  assert.ok(result.volatility > 0);
  const idle = models.glicko2Update({ rating: 1500, rd: 200, volatility: 0.06 }, []);
  assert.ok(idle.rd > 200);
});

test('model 24 - TrueSkill raises the winner and shrinks uncertainty', () => {
  const result = models.trueSkillDecomposition([{ teamA: ['a', 'b'], teamB: ['c', 'd'], score: 1 }]);
  assert.ok(result.speakers.a.mu > 25);
  assert.ok(result.speakers.c.mu < 25);
  for (const speaker of Object.values(result.speakers)) assert.ok(speaker.sigma < 25 / 3);
  assert.equal(result.matches, 1);
});

test('model 25 - panel drift is zero for identical distributions and symmetric in JS', () => {
  const identical = models.panelKlDivergence([70, 71, 69, 70], [70, 71, 69, 70]);
  close(identical.kl, 0, 1e-9);
  close(identical.js, 0, 1e-9);
  const forward = models.panelKlDivergence([60, 60, 60], [80, 80, 80]);
  const reverse = models.panelKlDivergence([80, 80, 80], [60, 60, 60]);
  close(forward.js, reverse.js, 1e-6);
});

test('model 26 - Kemeny-Young returns unanimous ballots unchanged', () => {
  const result = models.kemenyYoung([['a', 'b', 'c'], ['a', 'b', 'c'], ['a', 'c', 'b']]);
  assert.deepEqual(result.ranking, ['a', 'b', 'c']);
  assert.equal(result.tiedRankings, 1);
  assert.equal(models.kemenyYoung([['a']]).ranking?.length, 1);
});

test('model 27 - Spearman-Brown is concave and saturates', () => {
  close(models.spearmanBrownReliability(0.5, 1), 0.5);
  close(models.spearmanBrownReliability(0.5, 3), 0.75);
  assert.ok(models.spearmanBrownReliability(0.5, 7) < 1);
  assert.ok(models.spearmanBrownReliability(0.5, 7) > models.spearmanBrownReliability(0.5, 3));
  assert.equal(models.spearmanBrownReliability(0, 5), 0);
});

test('model 28 - Blossom matches odd cycles maximally', () => {
  const fiveCycle = models.blossomMaximumMatching(5, [{ a: 0, b: 1 }, { a: 1, b: 2 }, { a: 2, b: 3 }, { a: 3, b: 4 }, { a: 4, b: 0 }]);
  assert.equal(fiveCycle.cardinality, 2);
  assert.equal(fiveCycle.unmatched.length, 1);
  const sixCycle = models.blossomMaximumMatching(6, [{ a: 0, b: 1 }, { a: 1, b: 2 }, { a: 2, b: 3 }, { a: 3, b: 4 }, { a: 4, b: 5 }, { a: 5, b: 0 }]);
  assert.equal(sixCycle.cardinality, 3);
  const swiss = models.swissBlossomPairing([{ id: 'a', power: 100 }, { id: 'b', power: 90 }, { id: 'c', power: 50 }, { id: 'd', power: 40 }, { id: 'e', power: 10 }]);
  assert.equal(swiss.pairs.length, 2);
  assert.equal(swiss.bye, 'e');
  assert.equal(swiss.perfect, true);
});

test('model 29 - min-cost assignment agrees with brute force', () => {
  const matrix = [[3, 1, 4], [1, 5, 9], [2, 6, 5]];
  const brute = Math.min(...permutations([0, 1, 2]).map(order => order.reduce((sum, column, row) => sum + matrix[row][column], 0)));
  const result = models.minCostAssignment(matrix);
  close(result.totalCost, brute);
  assert.equal(result.flow, 3);
  assert.equal(new Set(result.assignment.map(entry => entry.column)).size, 3);
  const balance = models.balanceBpRooms([{ id: 'a', power: 100, club: 'X' }, { id: 'b', power: 90, club: 'X' }, { id: 'c', power: 80, club: 'Y' }, { id: 'd', power: 70, club: 'Y' }]);
  assert.equal(balance.assigned, 4);
  assert.equal(balance.unassigned.length, 0);
  assert.equal(balance.rooms.length, 1);
});

test('model 30 - Monte Carlo break probabilities conserve the break size', () => {
  const field = [{ id: 'a', points: 9, power: 1600 }, { id: 'b', points: 6, power: 1500 }, { id: 'c', points: 3, power: 1400 }, { id: 'd', points: 0, power: 1300 }];
  const first = models.monteCarloBreakBubble(field, { trials: 500, breakSize: 2, seed: 7 });
  const second = models.monteCarloBreakBubble(field, { trials: 500, breakSize: 2, seed: 7 });
  assert.deepEqual(first, second);
  close(total(first.teams.map(entry => entry.breakProbability)), 2, 1e-3);
  for (const entry of first.teams) assert.ok(entry.breakProbability >= 0 && entry.breakProbability <= 1);
  assert.ok(first.teams[0].breakProbability >= first.teams[first.teams.length - 1].breakProbability);
});

// ---------------------------------------------------------------------------
// Pillar 4 - rhetoric
// ---------------------------------------------------------------------------

test('model 31 - BM25 novelty is zero for a verbatim extension and one for new vocabulary', () => {
  const identical = models.bm25ExtensionNovelty('AI tutors widen access to specialists', ['AI tutors widen access to specialists', 'Rural districts bear the cost']);
  close(identical.novelty, 0, 1e-6);
  const fresh = models.bm25ExtensionNovelty('quantum basket weaving', ['AI tutors widen access']);
  close(fresh.novelty, 1);
});

test('model 32 - Sinkhorn plan has correct marginals and low EMD for aligned pairs', () => {
  const aligned = models.sinkhornClashAlignment([[1, 0, 0], [0, 1, 0]], [[1, 0, 0], [0, 1, 0]], { epsilon: 0.05 });
  for (const row of aligned.plan) close(total(row), 0.5, 1e-6);
  assert.ok(aligned.emd < 0.01);
  assert.equal(aligned.aligned, true);
  const misaligned = models.sinkhornClashAlignment([[1, 0, 0]], [[0, 1, 0]], { epsilon: 0.05 });
  assert.ok(misaligned.emd > 0.9);
  assert.equal(misaligned.aligned, false);
});

test('model 33 - HMM phases end on crystallization when the close crystallises', () => {
  const features = [
    { lexicalDensity: 0.5, clash: 0.05, weighing: 0.05, crystallization: 0.05, rebuttal: 0.05 },
    { lexicalDensity: 0.7, clash: 0.2, weighing: 0.1, crystallization: 0.05, rebuttal: 0.1 },
    { lexicalDensity: 0.6, clash: 0.8, weighing: 0.2, crystallization: 0.05, rebuttal: 0.8 },
    { lexicalDensity: 0.6, clash: 0.5, weighing: 0.8, crystallization: 0.2, rebuttal: 0.3 },
    { lexicalDensity: 0.5, clash: 0.3, weighing: 0.7, crystallization: 0.9, rebuttal: 0.2 },
  ];
  const result = models.hmmSpeechPhaseSegmentation(features);
  assert.equal(result.states.length, 5);
  assert.equal(result.states[4], 'crystallization');
  assert.equal(result.lateCrystallized, true);
  assert.ok(result.states.includes('rebuttal'));
  assert.deepEqual(models.hmmSpeechPhaseSegmentation([]).states, []);
});

test('model 34 - Hawkes intensity is stable and increases with events', () => {
  const quiet = models.hawkesBurstIntensity([], { mu: 0.1, alpha: 0.6, beta: 1.2 }, 3);
  const bursty = models.hawkesBurstIntensity([1, 2, 2.5], { mu: 0.1, alpha: 0.6, beta: 1.2 }, 3);
  close(quiet.intensity, 0.1);
  assert.ok(bursty.intensity > quiet.intensity);
  assert.ok(bursty.branchingRatio < 1);
  assert.equal(bursty.stable, true);
  const unstable = models.hawkesBurstIntensity([1], { alpha: 5, beta: 1 }, 2);
  assert.ok(unstable.branchingRatio < 1);
});

test('model 35 - pacing entropy is maximal for even pacing', () => {
  const even = models.pacingEntropy([2, 2, 2, 2]);
  close(even.normalizedEntropy, 1);
  close(even.clarityIndex, 1);
  const lumpy = models.pacingEntropy([0, 0, 0, 8]);
  assert.ok(lumpy.clarityIndex < even.clarityIndex);
});

test('model 36 - signposting coverage is one with every group and zero with none', () => {
  close(models.signpostingCoverage(['first', 'because', 'however', 'weigh', 'therefore']).score, 1);
  close(models.signpostingCoverage([]).score, 0);
  const partial = models.signpostingCoverage(['firstly']);
  assert.deepEqual(partial.coveredGroups, ['opening']);
  assert.ok(partial.missingGroups.includes('weighing'));
});

test('model 37 - Pareto frontier keeps non-dominated impacts only', () => {
  const result = models.paretoWeighingDominance([
    { id: 'a', magnitude: 10, probability: 0.9, reversibility: 0.1 },
    { id: 'b', magnitude: 5, probability: 0.5, reversibility: 0.5 },
    { id: 'c', magnitude: 10, probability: 0.95, reversibility: 0.05 },
  ]);
  assert.deepEqual(result.frontier, ['c']);
  assert.deepEqual(result.dominated.a, ['c']);
  assert.ok(result.dominated.b.includes('a') && result.dominated.b.includes('c'));
});

test('model 38 - strawman drift is zero for an exact quote and flags inversion', () => {
  close(models.strawmanDrift([1, 0, 0], [1, 0, 0]).drift, 0);
  const inverted = models.strawmanDrift([1, 0], [0, 1]);
  close(inverted.cosine, 0);
  close(inverted.drift, 1);
  assert.equal(inverted.flagged, true);
});

test('model 39 - late-matter hazard is monotone and zero outside restricted speeches', () => {
  const restricted = models.lateMatterHazard({ speechIndex: 4, newMatterEvents: [{ atSeconds: 200, weight: 2 }] });
  assert.equal(restricted.restricted, true);
  assert.equal(restricted.flagged, true);
  for (let index = 1; index < restricted.buckets.length; index += 1) {
    assert.ok(restricted.buckets[index].cumulativeRisk >= restricted.buckets[index - 1].cumulativeRisk);
  }
  const constructive = models.lateMatterHazard({ speechIndex: 0 });
  assert.equal(constructive.restricted, false);
  assert.equal(constructive.cumulativeRisk, 0);
});

test('model 40 - dead-air entropy rewards spread speech over clustered speech', () => {
  const clustered = models.claimDensityAndDeadAir([{ atSeconds: 100 }], 120);
  const spread = models.claimDensityAndDeadAir([{ atSeconds: 15 }, { atSeconds: 45 }, { atSeconds: 75 }, { atSeconds: 105 }], 120);
  assert.ok(spread.deadAirEntropy > clustered.deadAirEntropy);
  assert.ok(spread.deadAirRatio < clustered.deadAirRatio);
  assert.equal(models.claimDensityAndDeadAir([], 120).deadAirRatio, 1);
});

// ---------------------------------------------------------------------------
// Pillar 5 - resilience
// ---------------------------------------------------------------------------

test('model 41 - EWMA percentiles are ordered and empty input is zero', () => {
  const result = models.ewmaLatencyEstimator([10, 20, 30, 40, 50]);
  assert.ok(result.p50 <= result.p95 && result.p95 <= result.p99);
  assert.equal(result.samples, 5);
  assert.deepEqual(models.ewmaLatencyEstimator([]).mean, 0);
});

test('model 42 - token bucket allows a burst then enforces the refill rate', () => {
  const config = { capacity: 2, refillPerSecond: 1 };
  let state = { tokens: 2, lastRefillMs: 0 };
  state = models.tokenBucketRateLimiter(state, config, 0) as typeof state;
  assert.equal(state.tokens, 1);
  state = models.tokenBucketRateLimiter(state, config, 0) as typeof state;
  assert.equal(state.tokens, 0);
  const denied = models.tokenBucketRateLimiter(state, config, 0);
  assert.equal(denied.allowed, false);
  assert.equal(denied.retryAfterMs, 1000);
  const refilled = models.tokenBucketRateLimiter(denied, config, 1000);
  assert.equal(refilled.allowed, true);
  for (const result of [denied, refilled]) assert.ok(result.tokens >= 0 && result.tokens <= 2);
});

test('model 43 - circuit breaker opens, blocks, trials and closes', () => {
  const options = { failureThreshold: 3, halfOpenAfterMs: 1000, baseBackoffMs: 100 };
  let state = models.circuitBreaker({ status: 'closed', consecutiveFailures: 0 }, 'failure', options, 0);
  state = models.circuitBreaker(state, 'failure', options, 0);
  state = models.circuitBreaker(state, 'failure', options, 0);
  assert.equal(state.status, 'open');
  const blocked = models.circuitBreaker(state, 'success', options, 500);
  assert.equal(blocked.allowed, false);
  assert.equal(blocked.status, 'open');
  const trial = models.circuitBreaker(state, 'success', options, 1000);
  assert.equal(trial.status, 'closed');
  assert.equal(trial.consecutiveFailures, 0);
  const failedTrial = models.circuitBreaker({ status: 'open', consecutiveFailures: 3, openedAt: 0 }, 'failure', options, 1000);
  assert.equal(failedTrial.status, 'open');
});

test('model 44 - Merkle root is key-order invariant and cache hits on replay', () => {
  const entries = [{ id: 'a', value: { x: 1, y: 2 } }, { id: 'b', value: { x: 2 } }];
  const reordered = [{ id: 'b', value: { x: 2 } }, { id: 'a', value: { y: 2, x: 1 } }];
  const first = models.merkleSubtreeCache(entries);
  const second = models.merkleSubtreeCache(reordered);
  assert.equal(first.root, second.root);
  const cached = models.merkleSubtreeCache(entries, first.cache);
  assert.equal(cached.hits, 2);
  assert.equal(cached.misses, 0);
  const changed = models.merkleSubtreeCache([{ id: 'a', value: { x: 9, y: 2 } }, entries[1]]);
  assert.notEqual(changed.root, first.root);
});

test('model 45 - delta flow round-trips and only carries changed fields', () => {
  const previous = [{ id: 'a', text: 'old', keep: 1 }, { id: 'b', text: 'gone' }];
  const next = [{ id: 'a', text: 'new', keep: 1 }, { id: 'c', text: 'added' }];
  const delta = models.deltaFlowDiff(previous, next);
  assert.deepEqual(models.applyDeltaFlow(previous, delta.ops).sort((left, right) => String(left.id).localeCompare(String(right.id))), next);
  const replace = delta.ops.find(operation => operation.op === 'replace');
  if (!replace || replace.op !== 'replace') throw new Error('expected a replace operation');
  assert.deepEqual(Object.keys(replace.fields), ['text']);
  assert.equal(models.deltaFlowDiff(previous, previous).unchanged, true);
});

test('model 46 - Byzantine sanitiser returns an acyclic graph and counts every rejection', () => {
  const nodes = [{ id: 'a', speechIndex: 1 }, { id: 'b', speechIndex: 1 }, { id: 'c', speechIndex: 1 }];
  const edges = [
    { fromNodeId: 'a', toNodeId: 'b' },
    { fromNodeId: 'b', toNodeId: 'c' },
    { fromNodeId: 'c', toNodeId: 'a' },
    { fromNodeId: 'a', toNodeId: 'b' },
    { fromNodeId: 'a', toNodeId: 'ghost' },
    { fromNodeId: 'a', toNodeId: 'a' },
  ];
  const result = models.sanitizeFlowGraph(nodes, edges);
  assert.equal(result.isAcyclic, true);
  assert.equal(result.hadCycles, true);
  assert.equal(result.removed.cycle, 1);
  assert.equal(result.removed.duplicate, 1);
  assert.equal(result.removed.orphan, 1);
  assert.equal(result.removed.selfLoop, 1);
  assert.equal(result.edges.length, 2);
});

test('model 47 - adaptive precision never meets the 40 ms budget exactly', () => {
  const small = models.adaptivePrecisionBudget({ nodes: 40, edges: 80 });
  const large = models.adaptivePrecisionBudget({ nodes: 4000, edges: 8000 });
  assert.ok(small.estimatedMs < 40);
  assert.equal(small.withinBudget, true);
  assert.ok(large.iterations <= small.iterations);
  assert.ok(large.estimatedMs < 40);
  const impossible = models.adaptivePrecisionBudget({ nodes: 1, edges: 1 }, { fixedMs: 100 });
  assert.equal(impossible.withinBudget, false);
});

test('model 48 - Kalman clock sync shrinks covariance and tracks the offset', () => {
  const result = models.kalmanClockSync({ offset: 0, drift: 0, covariance: [[1, 0], [0, 0.1]] }, [5, 5, 5, 5, 5, 5]);
  assert.ok(result.traceHistory[result.traceHistory.length - 1] < result.traceHistory[0]);
  assert.ok(Math.abs(result.offset - 5) < 0.5);
  assert.equal(result.measurements, 6);
});

test('model 49 - ballot outlier guard is robust to one impossible score', () => {
  const clean = models.ballotOutlierGuard([70, 71, 69, 70]);
  assert.equal(clean.outliers.length, 0);
  const dirty = models.ballotOutlierGuard([70, 71, 69, 70, 98]);
  assert.equal(dirty.outliers.length, 1);
  assert.equal(dirty.outliers[0].index, 4);
  assert.equal(dirty.trimmedMean, 70);
  assert.equal(models.ballotOutlierGuard([]).outliers.length, 0);
});

test('model 50 - diagnostics snapshot is deterministic, complete and healthy by default', () => {
  assert.equal(models.MODELS50_MANIFEST.topology.length, 10);
  const snapshot = models.computeBackendDiagnostics({}, 1000);
  assert.equal(snapshot.pillars.total, 50);
  assert.equal(snapshot.version, 'models50-v1');
  assert.equal(snapshot.health, 'ok');
  assert.equal(snapshot.ok, true);
  assert.equal(JSON.stringify(models.computeBackendDiagnostics({}, 1000)), JSON.stringify(snapshot));
  const stressed = models.computeBackendDiagnostics({ breakerState: { status: 'open', openedAt: 1000, consecutiveFailures: 9 } }, 1000);
  assert.equal(stressed.health, 'critical');
  assert.equal(stressed.circuitBreaker.allowed, false);
});

test('the diagnostics route is registered on the serverless router', () => {
  assert.equal(matchRoute('GET', '/api/diagnostics/models')?.name, 'diagnostics-models');
  assert.equal(matchRoute('POST', '/api/diagnostics/models'), null);
});

test('the serverless handler serves the diagnostics snapshot as JSON', async () => {
  const state = { status: 0, body: null as unknown, headers: {} as Record<string, string> };
  const response: ApiResponse = {
    status(code) { state.status = code; return response; },
    json(value) { state.body = value; },
    setHeader(name, value) { state.headers[name.toLowerCase()] = value; },
    end() {},
  };
  await handleRequest({ method: 'GET', url: '/api/diagnostics/models', headers: {} }, response, {});
  assert.equal(state.status, 200);
  assert.equal(state.headers['content-type'], 'application/json; charset=utf-8');
  assert.equal(state.headers['cache-control'], 'no-store');
  const snapshot = state.body as { version: string; pillars: { total: number }; health: string };
  assert.equal(snapshot.version, 'models50-v1');
  assert.equal(snapshot.pillars.total, 50);
  assert.equal(snapshot.health, 'ok');
});
