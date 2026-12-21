import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildFairnessReceipt, shapleyValues } from '../src/lib/math/fairnessReceipt.ts';

test('Shapley values are efficient for an additive value function', () => {
  const weights: Record<string, number> = { a: 1, b: 2, c: 3 };
  const values = shapleyValues(['a', 'b', 'c'], subset => [...subset].reduce((total, id) => total + weights[id], 0));
  assert.equal(values.a, 1);
  assert.equal(values.b, 2);
  assert.equal(values.c, 3);
  const total = Object.values(values).reduce((left, right) => left + right, 0);
  assert.equal(total, 6);
});

test('Shapley honours symmetry and dummy players', () => {
  // a and b are interchangeable; c never changes the value.
  const values = shapleyValues(['a', 'b', 'c'], subset => (subset.has('a') ? 1 : 0) + (subset.has('b') ? 1 : 0));
  assert.equal(values.a, values.b);
  assert.equal(values.c, 0);
  assert.equal(values.a, 1);
});

test('a huge player set returns zeros instead of hanging', () => {
  const players = Array.from({ length: 18 }, (_, index) => `p${index}`);
  const values = shapleyValues(players, subset => subset.size, { maxPlayers: 10 });
  assert.ok(Object.values(values).every(value => value === 0));
});

test('the fairness receipt normalises severity and attributes every criterion', () => {
  const receipt = buildFairnessReceipt({
    criteria: [{ id: 'matter', raw: 80 }, { id: 'style', raw: 80 }],
    judgeSeverity: 1,
    winProbability: 0.5,
    outcome: 1,
  });
  assert.equal(receipt.rawShare, 0.8);
  assert.ok(receipt.calibratedShare < receipt.rawShare);
  assert.ok(receipt.severityDelta < 0);
  assert.ok(Math.abs(receipt.criteria.reduce((total, row) => total + row.share, 0) - 1) < 1e-9);
  assert.ok(Math.abs(receipt.criteria.reduce((total, row) => total + row.shapley, 0) - 0.8) < 1e-9);
  assert.equal(receipt.flipRisk, 1);
  assert.equal(receipt.swing, 0.5);
  assert.equal(receipt.coi.clean, true);
});

test('a lenient judge raises the calibrated share, a harsh one lowers it', () => {
  const base = { criteria: [{ id: 'only', raw: 60 }] };
  const harsh = buildFairnessReceipt({ ...base, judgeSeverity: 1.5 });
  const lenient = buildFairnessReceipt({ ...base, judgeSeverity: -1.5 });
  assert.ok(harsh.calibratedShare < harsh.rawShare);
  assert.ok(lenient.calibratedShare > lenient.rawShare);
  assert.ok(lenient.calibratedShare > harsh.calibratedShare);
});

test('conflict-of-interest violations are audited into the receipt', () => {
  const receipt = buildFairnessReceipt({
    criteria: [{ id: 'matter', raw: 70 }],
    conflicts: [
      { judge: 'judge-a', participants: ['student-1'], violated: false },
      { judge: 'judge-b', participants: ['student-2', 'student-3'], violated: true },
    ],
  });
  assert.equal(receipt.coi.checked, 2);
  assert.equal(receipt.coi.clean, false);
  assert.equal(receipt.coi.violations.length, 1);
  assert.match(receipt.coi.violations[0], /judge-b/);
  assert.ok(receipt.narrative.some(line => /flagged/i.test(line)));
});

test('a certain outcome has no flip risk and an empty rubric stays finite', () => {
  assert.equal(buildFairnessReceipt({ criteria: [], winProbability: 1 }).flipRisk, 0);
  const empty = buildFairnessReceipt({ criteria: [] });
  assert.equal(empty.rawShare, 0);
  assert.equal(empty.maxTotal, 0);
  assert.ok(Number.isFinite(empty.calibratedShare));
});
