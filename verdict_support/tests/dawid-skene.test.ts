import assert from 'node:assert/strict';
import { test } from 'node:test';
import { dawidSkene, robustPanelAggregate, type JudgeLabel } from '../src/lib/math/dawidSkene.ts';

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6D2B79F5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

test('Dawid-Skene recovers true verdicts and demotes an adversarial judge', () => {
  const random = mulberry32(7);
  const truth = Array.from({ length: 14 }, (_, index) => index % 2);
  const labels: JudgeLabel[] = [];
  truth.forEach((actual, item) => {
    for (const judge of ['j0', 'j1', 'j2']) {
      const observed = random() < 0.9 ? actual : 1 - actual;
      labels.push({ judge, item: `i${item}`, label: observed });
    }
    labels.push({ judge: 'adversary', item: `i${item}`, label: 1 - actual });
  });
  const result = dawidSkene(labels, { classes: 2 });
  assert.equal(result.items.length, 14);
  const correct = result.items.filter(item => item.consensus === truth[Number(item.item.slice(1))]).length;
  assert.ok(correct >= 12, `expected at least 12/14 recovered verdicts, got ${correct}`);
  const reliability = Object.fromEntries(result.judges.map(judge => [judge.judge, judge.reliability]));
  assert.ok(reliability.adversary < Math.min(reliability.j0, reliability.j1, reliability.j2));
  for (const judge of result.judges) {
    assert.ok(judge.reliability <= 1);
    for (const row of judge.confusion) {
      assert.ok(Math.abs(row.reduce((left, right) => left + right, 0) - 1) < 1e-9);
    }
  }
  assert.ok(Math.abs(result.prevalence.reduce((left, right) => left + right, 0) - 1) < 1e-9);
});

test('out-of-range labels are clamped and duplicate judge-item votes keep the first', () => {
  const result = dawidSkene([
    { judge: 'j', item: 'a', label: 7 },
    { judge: 'j', item: 'a', label: 0 },
    { judge: 'j', item: 'b', label: -3 },
  ], { classes: 2 });
  assert.equal(result.items.length, 2);
  assert.equal(result.judges[0].labels, 2);
  assert.equal(result.items.find(item => item.item === 'a')?.probabilities.length, 2);
});

test('an empty label set returns a neutral result', () => {
  const result = dawidSkene([], { classes: 3 });
  assert.deepEqual(result.items, []);
  assert.deepEqual(result.judges, []);
  assert.equal(result.prevalence.length, 3);
  assert.equal(result.converged, true);
});

test('Huber aggregation resists one wild ballot', () => {
  const aggregate = robustPanelAggregate([70, 71, 70, 72, 20]);
  assert.ok(aggregate.outliers.includes(4));
  assert.ok(aggregate.weights[4] < 0.1);
  assert.ok(aggregate.consensus > 70 && aggregate.consensus < 72);
  const plainMean = [70, 71, 70, 72, 20].reduce((left, right) => left + right, 0) / 5;
  assert.ok(aggregate.consensus > 70);
  assert.ok(aggregate.consensus > plainMean + 8);
});

test('a unanimous panel keeps every weight and an empty panel is calm', () => {
  const unanimous = robustPanelAggregate([5, 5, 5]);
  assert.deepEqual(unanimous.weights, [1, 1, 1]);
  assert.deepEqual(unanimous.outliers, []);
  assert.equal(unanimous.consensus, 5);
  assert.deepEqual(robustPanelAggregate([]), { consensus: 0, weights: [], outliers: [], median: 0, scale: 0 });
});
