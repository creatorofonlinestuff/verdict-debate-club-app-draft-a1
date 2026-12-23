// The Math & Strategy Lab projection: deterministic view model, human-readable
// coaching insights and a hard 40 ms solver budget.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { labGraphFromFramework, projectMathLab } from '../src/lib/debateMath/models50/labProjection.ts';

const total = (values: number[]) => values.reduce((sum, value) => sum + value, 0);

test('an empty framework projects to an empty, connected-by-convention lab', () => {
  const projection = projectMathLab({ framework: { arguments: [], attacks: [] } });
  assert.equal(projection.graph.nodeCount, 0);
  assert.equal(projection.graph.edgeCount, 0);
  assert.deepEqual(projection.topClaims, []);
  assert.deepEqual(projection.breakBubble, []);
  assert.equal(projection.bottleneck, null);
  assert.ok(projection.budget.estimatedMs < 40);
});

test('a premise-to-impact chain reports flow and one load-bearing claim', () => {
  const projection = projectMathLab({ framework: { arguments: ['a', 'b', 'c'], attacks: [['a', 'b'], ['b', 'c']] } });
  assert.equal(projection.graph.nodeCount, 3);
  assert.equal(projection.graph.edgeCount, 2);
  assert.equal(projection.graph.connected, true);
  assert.equal(projection.maxFlow, 1);
  assert.ok(projection.bottleneck);
  assert.equal(projection.critical.normalizedDrop, 1);
  assert.ok(projection.insights.length >= 1);
});

test('circular warrants are detected and reported without raw matrices', () => {
  const projection = projectMathLab({ framework: { arguments: ['a', 'b'], attacks: [['a', 'b'], ['b', 'a']] } });
  assert.equal(projection.circularWarrants, 1);
  assert.ok(projection.insights.some(insight => insight.includes('circular warrant')));
});

test('disconnected cases surface a cohesion insight', () => {
  const projection = projectMathLab({ framework: { arguments: ['a', 'b', 'c', 'd'], attacks: [['a', 'b'], ['c', 'd']] } });
  assert.equal(projection.graph.connected, false);
  assert.equal(projection.graph.cohesion, 0);
  assert.ok(projection.insights.some(insight => insight.includes('disconnected clusters')));
});

test('break probabilities conserve the break size and are deterministic', () => {
  const input = {
    framework: { arguments: ['a', 'b'], attacks: [['a', 'b']] },
    standings: [
      { team: 't1', name: 'Alpha', points: 9, rating: 1600 },
      { team: 't2', name: 'Bravo', points: 6, rating: 1500 },
      { team: 't3', name: 'Charlie', points: 3, rating: 1400 },
      { team: 't4', name: 'Delta', points: 0, rating: 1300 },
    ],
    breakSize: 2,
  };
  const first = projectMathLab(input);
  const second = projectMathLab(input);
  assert.deepEqual(first, second);
  assert.equal(first.breakBubble.length, 4);
  assert.ok(Math.abs(total(first.breakBubble.map(entry => entry.breakProbability)) - 2) < 1e-3);
  assert.ok(first.breakBubble[0].breakProbability >= first.breakBubble[first.breakBubble.length - 1].breakProbability);
});

test('the lab graph drops self-attacks and unknown arguments', () => {
  const graph = labGraphFromFramework({ arguments: ['a', 'b'], attacks: [['a', 'a'], ['a', 'ghost'], ['a', 'b']] });
  assert.equal(graph.nodes?.length, 2);
  assert.equal(graph.edges?.length, 1);
});

test('the adaptive budget keeps the projection under the serverless cap', () => {
  const dense = {
    arguments: Array.from({ length: 60 }, (_, index) => `arg-${index}`),
    attacks: Array.from({ length: 60 }, (_, index) => [`arg-${index}`, `arg-${(index + 1) % 60}`] as [string, string]),
  };
  const projection = projectMathLab({ framework: dense });
  assert.ok(projection.budget.estimatedMs < 40);
  assert.equal(projection.budget.withinBudget, true);
});
