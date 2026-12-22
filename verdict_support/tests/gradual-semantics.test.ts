import assert from 'node:assert/strict';
import { test } from 'node:test';
import { normalizeBipolarGraph, type BipolarGraphInput } from '../src/lib/math/argumentGraph.ts';
import {
  ebsSemantics, multiSemantics, qemSemantics, restrictGraph, semanticsOf, shapleyClashAttribution, shapleyFromTable,
} from '../src/lib/math/gradualSemantics.ts';
import { mulberry32 } from '../src/lib/math/prng.ts';

const KINDS = ['dfquad', 'qem', 'ebs'] as const;

test('all three semantics stay in [0,1] on 50 random cyclic graphs', () => {
  const random = mulberry32(424242);
  for (let trial = 0; trial < 50; trial += 1) {
    const size = 3 + Math.floor(random() * 6);
    const ids = Array.from({ length: size }, (_, index) => `a${index}`);
    const attacks: [string, string][] = [];
    const supports: [string, string][] = [];
    for (let first = 0; first < size; first += 1) {
      for (let second = 0; second < size; second += 1) {
        if (first === second) continue;
        const roll = random();
        if (roll < 0.2) attacks.push([ids[first], ids[second]]);
        else if (roll < 0.32) supports.push([ids[first], ids[second]]);
      }
    }
    const graph = normalizeBipolarGraph({ arguments: ids.map(id => ({ id, base: random() })), attacks, supports });
    for (const kind of KINDS) {
      const result = semanticsOf(graph, kind, { maxIterations: 400 });
      for (const [id, value] of Object.entries(result.strength)) {
        assert.ok(value >= 0 && value <= 1, `${kind} ${id} = ${value} in trial ${trial}`);
      }
    }
  }
});

test('QEM and EBS follow their closed forms on a single attacked node', () => {
  const graph = normalizeBipolarGraph({
    arguments: [{ id: 'target', base: 0.8 }, { id: 'attacker', base: 1 }, { id: 'supporter', base: 0.5 }],
    attacks: [['attacker', 'target']],
    supports: [['supporter', 'target']],
  });
  const qem = qemSemantics(graph);
  // 0.8 + 0.1 * 0.5 - 0.4 * 1
  assert.ok(Math.abs((qem.strength.target) - 0.45) < 1e-6, `qem ${qem.strength.target}`);
  const ebs = ebsSemantics(graph);
  const expected = 1 - (1 - 0.64) / (1 + 0.8 * Math.exp(0.5 - 1));
  assert.ok(Math.abs((ebs.strength.target) - expected) < 1e-6, `ebs ${ebs.strength.target} vs ${expected}`);
});

test('a fragile clash is flagged when the semantics disagree by more than 0.15', () => {
  const graph = normalizeBipolarGraph({
    arguments: [{ id: 'claim', base: 0.9 }, { id: 'rebuttal', base: 1 }],
    attacks: [['rebuttal', 'claim']],
  });
  const result = multiSemantics(graph);
  assert.ok(result.spread.claim > 0.15, `spread ${result.spread.claim}`);
  assert.ok(result.fragile.includes('claim'));
  assert.ok(result.agreement >= 0 && result.agreement <= 1);
});

test('exact Shapley values satisfy the efficiency axiom', () => {
  const graph = normalizeBipolarGraph({
    arguments: [{ id: 'claim', base: 0.8 }, { id: 'warrant', base: 0.7 }, { id: 'rebuttal', base: 0.9 }, { id: 'evidence', base: 0.6 }],
    attacks: [['rebuttal', 'claim'], ['rebuttal', 'warrant']],
    supports: [['warrant', 'claim'], ['evidence', 'warrant']],
  });
  const result = shapleyClashAttribution(graph, { roots: ['claim'] });
  assert.equal(result.exact, true);
  assert.ok(result.efficiencyError < 1e-9, `efficiency ${result.efficiencyError}`);
  const total = Object.values(result.values).reduce((left, right) => left + right, 0);
  assert.ok(Math.abs(total - (result.valueAll - result.valueEmpty)) < 1e-9);
});

test('a disconnected dummy argument has zero Shapley value', () => {
  const graph = normalizeBipolarGraph({
    arguments: [{ id: 'claim', base: 0.8 }, { id: 'attacker', base: 0.6 }, { id: 'dummy', base: 0.5 }],
    attacks: [['attacker', 'claim']],
  });
  const result = shapleyClashAttribution(graph, { roots: ['claim'] });
  assert.ok(Math.abs(result.values.dummy) < 1e-12, `dummy ${result.values.dummy}`);
});

test('Monte-Carlo Shapley is deterministic, efficient and bounded', () => {
  const graph = normalizeBipolarGraph({
    arguments: Array.from({ length: 6 }, (_, index) => ({ id: `n${index}`, base: 0.3 + index * 0.1 })),
    attacks: [['n1', 'n0'], ['n2', 'n1'], ['n3', 'n0']],
    supports: [['n4', 'n0'], ['n5', 'n4']],
  });
  const options = { roots: ['n0'], exactLimit: 3, samples: 256, seed: 7 };
  const first = shapleyClashAttribution(graph, options);
  const second = shapleyClashAttribution(graph, options);
  assert.equal(first.exact, false);
  assert.deepEqual(first.values, second.values);
  const total = Object.values(first.values).reduce((left, right) => left + right, 0);
  assert.ok(Math.abs(total - (first.valueAll - first.valueEmpty)) < 1e-6);
});

test('the Shapley table sweep matches the direct permutation formula', () => {
  // Three-player game with a known closed form: v(S) = |S|^2.
  const table = [0, 1, 1, 4, 1, 4, 4, 9];
  const phi = shapleyFromTable(table, 3);
  // Each player's marginal is symmetric: sum phi = v(A) - v(empty) = 9.
  assert.ok(Math.abs(phi.reduce((left, right) => left + right, 0) - 9) < 1e-12);
  assert.ok(phi.every(value => Math.abs(value - 3) < 1e-12));
});

test('restrictGraph keeps exactly the induced edges', () => {
  const graph = normalizeBipolarGraph({
    arguments: ['a', 'b', 'c'],
    attacks: [['a', 'b'], ['b', 'c']],
    supports: [['c', 'a']],
  });
  const restricted = restrictGraph(graph, 0b011);
  assert.deepEqual(restricted.ids, ['a', 'b']);
  assert.equal(restricted.attacks.length, 1);
  assert.equal(restricted.supports.length, 0);
});
