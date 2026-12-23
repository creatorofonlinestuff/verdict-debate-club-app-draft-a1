// Prep Studio physics and telemetry invariants.
//
// Barnes-Hut is an approximation, so its licence to exist is the error bound:
// at theta = 0.5 the mean relative force error against the exact O(N^2)
// summation must stay under 1%. The rest pins determinism, convergence,
// pinning, reduced motion and the sanitisation of hostile coordinates.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  barnesHutRepulsion, buildQuadtree, directRepulsion, kineticEnergy, layoutBarnesHut,
  sanitizePrepEdges, sanitizePrepNodes, stepBarnesHut,
} from '../src/lib/prep/barnesHutMindMap.ts';
import type { PrepEdge, PrepNode } from '../src/lib/prep/barnesHutMindMap.ts';
import { analyzePrepGraph, toMathLabFramework } from '../src/lib/prep/prepTelemetry.ts';

const lcg = (seed: number) => {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
};

const cloud = (count: number, seed = 42): PrepNode[] => {
  const random = lcg(seed);
  return Array.from({ length: count }, (_, index) => ({
    id: `n${index}`,
    kind: 'contention' as const,
    label: `node ${index}`,
    x: random() * 800 - 400,
    y: random() * 600 - 300,
    vx: 0,
    vy: 0,
  }));
};

const chainEdges = (count: number): PrepEdge[] => Array.from({ length: count - 1 }, (_, index) => ({
  id: `e${index}`,
  from: `n${index}`,
  to: `n${index + 1}`,
  kind: 'supports' as const,
}));

test('Barnes-Hut force error against exact summation stays under 1% at theta = 0.5', () => {
  const nodes = cloud(80);
  const approximate = barnesHutRepulsion(nodes, { theta: 0.5, repulsion: 6000 });
  const exact = directRepulsion(nodes, { theta: 0.5, repulsion: 6000 });
  const errors = approximate.map((force, index) => {
    const magnitude = Math.hypot(exact[index].fx, exact[index].fy);
    return Math.hypot(force.fx - exact[index].fx, force.fy - exact[index].fy) / Math.max(1e-9, magnitude);
  });
  const meanError = errors.reduce((sum, value) => sum + value, 0) / errors.length;
  assert.ok(meanError < 0.01, `mean relative error ${meanError}`);
  assert.ok(errors.every(value => Number.isFinite(value)));
});

test('the quadtree aggregates every node exactly once', () => {
  const nodes = cloud(32);
  const tree = buildQuadtree(nodes);
  assert.ok(tree);
  assert.equal(tree.mass, 32);
  assert.equal(buildQuadtree([]), null);
});

test('the layout is deterministic and converges to sleep', () => {
  const nodes = cloud(20);
  const edges = chainEdges(20);
  const first = layoutBarnesHut(nodes, edges, { maxIterations: 600 });
  const second = layoutBarnesHut(nodes, edges, { maxIterations: 600 });
  assert.deepEqual(first, second);
  assert.equal(first.asleep, true);
  assert.ok(first.iterations > 0 && first.iterations <= 600);
  assert.ok(first.kineticEnergy < 1e-4);
  for (const node of first.nodes) {
    assert.ok(Number.isFinite(node.x) && Number.isFinite(node.y));
    assert.ok(Math.abs(node.x) < 1e6 && Math.abs(node.y) < 1e6);
  }
});

test('reduced motion snaps to the converged equilibrium in one synchronous pass', () => {
  const result = layoutBarnesHut(cloud(16), chainEdges(16), { reducedMotion: true });
  assert.equal(result.asleep, true);
  assert.ok(result.iterations > 0);
});

test('pinned nodes never move and keep zero velocity', () => {
  const nodes = cloud(10);
  nodes[3] = { ...nodes[3], pinned: true, x: 123, y: -45, vx: 9, vy: 9 };
  const next = stepBarnesHut(nodes, chainEdges(10));
  assert.equal(next[3].x, 123);
  assert.equal(next[3].y, -45);
  assert.equal(next[3].vx, 0);
  assert.equal(next[3].vy, 0);
});

test('hostile coordinates and duplicate ids are sanitised', () => {
  const nodes = sanitizePrepNodes([
    { id: 'a', kind: 'warrant', label: 'ok', x: Number.NaN, y: Infinity, vx: 0, vy: 0 },
    { id: 'a', kind: 'warrant', label: 'duplicate', x: 1, y: 1, vx: 0, vy: 0 },
    { id: '', kind: 'warrant', label: 'nameless', x: 2, y: 2, vx: 0, vy: 0 },
    { id: 'b', kind: 'nonsense' as never, label: 'b', x: 3, y: 3, vx: 0, vy: 0 },
  ]);
  assert.equal(nodes.length, 2);
  for (const node of nodes) assert.ok(Number.isFinite(node.x) && Number.isFinite(node.y));
  assert.equal(nodes[1].kind, 'contention');
});

test('edges are sanitised against the known node set', () => {
  const nodes = sanitizePrepNodes(cloud(3));
  const edges = sanitizePrepEdges([
    { id: 'e1', from: 'n0', to: 'n1', kind: 'rebuts' },
    { id: 'e2', from: 'n0', to: 'n1', kind: 'supports' },
    { id: 'e3', from: 'n0', to: 'ghost' },
    { id: 'e4', from: 'n0', to: 'n0' },
  ], nodes);
  assert.equal(edges.length, 1);
  assert.equal(edges[0].kind, 'rebuts');
});

test('kinetic energy is zero for a still graph and positive after a step', () => {
  const nodes = cloud(10);
  assert.equal(kineticEnergy(nodes), 0);
  assert.ok(kineticEnergy(stepBarnesHut(nodes, chainEdges(10))) > 0);
});

test('an empty canvas is handled everywhere', () => {
  assert.deepEqual(barnesHutRepulsion([]), []);
  assert.deepEqual(layoutBarnesHut([], []).nodes, []);
  const telemetry = analyzePrepGraph({ nodes: [], edges: [] });
  assert.equal(telemetry.summary, 'Empty canvas.');
  assert.equal(telemetry.claimToWarrantRatio, 0);
});

// ---------------------------------------------------------------------------
// Prep telemetry
// ---------------------------------------------------------------------------

const prepNode = (id: string, kind: PrepNode['kind'], label = id): PrepNode => ({ id, kind, label, x: 0, y: 0, vx: 0, vy: 0 });

const balancedGraph = () => ({
  nodes: [
    prepNode('motion', 'motion', 'This House would ban predictive policing'),
    prepNode('contention-1', 'contention', 'Bias reduction'),
    prepNode('warrant-1', 'warrant', 'Feedback loops amplify patrol bias'),
    prepNode('evidence-1', 'evidence', 'Inspectorate audit 2024'),
    prepNode('rebuttal-1', 'rebuttal', 'Bias can be audited without a ban'),
    prepNode('contention-2', 'contention', 'Crime deterrence'),
    prepNode('warrant-2', 'warrant', 'Deterrence needs visible patrols'),
    prepNode('weighing-1', 'weighing', 'Rights outweigh marginal deterrence'),
  ],
  edges: [
    { id: 'e1', from: 'motion', to: 'contention-1', kind: 'supports' as const },
    { id: 'e2', from: 'contention-1', to: 'warrant-1', kind: 'supports' as const },
    { id: 'e3', from: 'warrant-1', to: 'evidence-1', kind: 'supports' as const },
    { id: 'e4', from: 'rebuttal-1', to: 'contention-1', kind: 'rebuts' as const },
    { id: 'e5', from: 'motion', to: 'contention-2', kind: 'supports' as const },
    { id: 'e6', from: 'contention-2', to: 'warrant-2', kind: 'supports' as const },
    { id: 'e7', from: 'weighing-1', to: 'contention-2', kind: 'weighs' as const },
  ],
});

test('prep telemetry derives deterministic structural metrics', () => {
  const first = analyzePrepGraph(balancedGraph());
  const second = analyzePrepGraph(balancedGraph());
  assert.deepEqual(first, second);
  assert.equal(first.claimToWarrantRatio, 1);
  assert.ok(first.clashCoverageSymmetry >= 0 && first.clashCoverageSymmetry <= 1);
  assert.ok(Math.abs(first.timeAllocation.total - 420) < 1e-9);
  assert.ok(Math.abs(first.timeShares.reduce((sum, share) => sum + share.seconds, 0) - 420) < 1e-6);
  assert.equal(first.timeShares.length, 2);
  assert.equal(first.structural.circularWarrants, 0);
  assert.ok(first.structural.criticalNodeId);
  assert.ok(first.summary.includes('7 links'));
});

test('prep telemetry flags unsupported breadth and one-sided clash', () => {
  const lopsided = {
    nodes: [
      prepNode('motion', 'motion'),
      prepNode('c1', 'contention'), prepNode('c2', 'contention'), prepNode('c3', 'contention'),
      prepNode('w1', 'warrant'),
      prepNode('r1', 'rebuttal'), prepNode('r2', 'rebuttal'), prepNode('r3', 'rebuttal'),
    ],
    edges: [
      { id: 'e1', from: 'motion', to: 'c1', kind: 'supports' as const },
      { id: 'e2', from: 'motion', to: 'c2', kind: 'supports' as const },
      { id: 'e3', from: 'motion', to: 'c3', kind: 'supports' as const },
      { id: 'e4', from: 'c1', to: 'w1', kind: 'supports' as const },
      { id: 'e5', from: 'r1', to: 'c1', kind: 'rebuts' as const },
      { id: 'e6', from: 'r2', to: 'c1', kind: 'rebuts' as const },
      { id: 'e7', from: 'r3', to: 'c1', kind: 'rebuts' as const },
    ],
  };
  const telemetry = analyzePrepGraph(lopsided);
  assert.ok(telemetry.claimToWarrantRatio > 1.5);
  assert.ok(telemetry.clashCoverageSymmetry < 0.6);
  assert.ok(telemetry.warnings.some(warning => warning.includes('Claims outnumber warrants')));
  assert.ok(telemetry.warnings.some(warning => warning.includes('Clash is one-sided')));
});

test('prep telemetry reports the min-cut bottleneck of a chain', () => {
  const chain = {
    nodes: [prepNode('a', 'motion'), prepNode('b', 'warrant'), prepNode('c', 'contention')],
    edges: [
      { id: 'e1', from: 'a', to: 'b', kind: 'supports' as const },
      { id: 'e2', from: 'b', to: 'c', kind: 'supports' as const },
    ],
  };
  const telemetry = analyzePrepGraph(chain);
  assert.ok(telemetry.bottleneck);
  assert.ok(telemetry.warnings.some(warning => warning.includes('bottleneck')));
});

test('the canvas graph converts into the 50-model lab framework', () => {
  const graph = balancedGraph();
  const framework = toMathLabFramework(graph);
  assert.equal(framework.arguments.length, graph.nodes.length);
  assert.equal(framework.attacks.length, graph.edges.length);
  assert.deepEqual(framework.attacks[0], ['motion', 'contention-1']);
});
