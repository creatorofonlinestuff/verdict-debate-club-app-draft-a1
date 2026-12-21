import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  dfQuadCombine, dfQuadSemantics, droppedArgumentImpact, normalizeBipolarGraph, summarizeClash,
  type BipolarGraphInput,
} from '../src/lib/math/argumentGraph.ts';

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

const chain: BipolarGraphInput = {
  arguments: ['a', 'b', 'c'],
  attacks: [['a', 'b'], ['b', 'c']],
};

test('DF-QuAD strengths stay in [0, 1] on every graph, including cyclic ones', () => {
  const random = mulberry32(2026);
  for (let trial = 0; trial < 30; trial += 1) {
    const size = 3 + Math.floor(random() * 6);
    const ids = Array.from({ length: size }, (_, index) => `x${index}`);
    const attacks: [string, string][] = [];
    const supports: [string, string][] = [];
    for (let first = 0; first < size; first += 1) {
      for (let second = 0; second < size; second += 1) {
        if (first === second) continue;
        const roll = random();
        if (roll < 0.18) attacks.push([ids[first], ids[second]]);
        else if (roll < 0.26) supports.push([ids[first], ids[second]]);
      }
    }
    const graph = normalizeBipolarGraph({
      arguments: ids.map(id => ({ id, base: random() })),
      attacks,
      supports,
    });
    const result = dfQuadSemantics(graph, { maxIterations: 400 });
    for (const value of Object.values(result.strength)) {
      assert.ok(value >= 0 && value <= 1, `${value} outside [0,1]`);
    }
  }
});

test('an attacker suppresses its target and a supporter restores it', () => {
  const attacked = dfQuadSemantics(normalizeBipolarGraph({
    arguments: [{ id: 'a', base: 1 }, { id: 'b', base: 1 }],
    attacks: [['a', 'b']],
  }));
  assert.equal(attacked.strength.a, 1);
  assert.equal(attacked.strength.b, 0);

  const supported = dfQuadSemantics(normalizeBipolarGraph({
    arguments: [{ id: 'a', base: 1 }, { id: 'b', base: 0.5 }],
    supports: [['a', 'b']],
  }));
  assert.equal(supported.strength.b, 1);
});

test('the DF-QuAD combination matches the closed form in both branches', () => {
  assert.ok(Math.abs(dfQuadCombine(0.8, 0.6, 0.4) - 0.64) < 1e-12);
  assert.ok(Math.abs(dfQuadCombine(0.2, 0.1, 0.5) - (0.2 + 0.8 * 0.4)) < 1e-12);
  assert.equal(dfQuadCombine(0.5, 0.5, 0.5), 0.5);
  for (const base of [0, 0.25, 0.5, 1]) {
    for (const attack of [0, 0.3, 1]) {
      for (const support of [0, 0.7, 1]) {
        const value = dfQuadCombine(base, attack, support);
        assert.ok(value >= 0 && value <= 1);
      }
    }
  }
});

test('edge weights scale how much an attacker can suppress', () => {
  const full = dfQuadSemantics(normalizeBipolarGraph({ arguments: ['a', 'b'], attacks: [['a', 'b']] }));
  const half = dfQuadSemantics(normalizeBipolarGraph({ arguments: ['a', 'b'], attacks: [{ from: 'a', to: 'b', weight: 0.5 }] }));
  assert.equal(full.strength.b, 0);
  assert.equal(half.strength.b, 0.5);
});

test('dropped-argument impact finds the load-bearing argument', () => {
  const graph = normalizeBipolarGraph(chain);
  const impact = droppedArgumentImpact(graph);
  assert.equal(impact[0].argument, 'a');
  const byName = new Map(impact.map(row => [row.argument, row]));
  assert.ok(Math.abs((byName.get('a')?.deltas.b ?? 0) - 1) < 1e-9);
  assert.ok(Math.abs((byName.get('a')?.deltas.c ?? 0) + 1) < 1e-9);
  assert.equal(byName.get('a')?.maxAffected, 'b');
});

test('normalisation de-duplicates arguments and drops self-loops', () => {
  const graph = normalizeBipolarGraph({
    arguments: ['a', 'a', { id: 'b' }, ''],
    attacks: [['a', 'b'], ['a', 'b'], ['a', 'a']],
  });
  assert.deepEqual(graph.ids, ['a', 'b']);
  assert.equal(graph.attacks.length, 1);
  assert.equal(graph.attacks[0].from, 0);
  assert.equal(graph.attacks[0].to, 1);
});

test('the clash summary surfaces contested arguments and a fixed point', () => {
  const graph = normalizeBipolarGraph({
    arguments: [{ id: 'claim', base: 0.7 }, { id: 'warrant', base: 0.8 }, { id: 'rebuttal', base: 0.9 }],
    attacks: [['rebuttal', 'claim'], ['rebuttal', 'warrant']],
    supports: [['warrant', 'claim']],
  });
  const summary = summarizeClash(graph);
  assert.equal(summary.arguments, 3);
  assert.equal(summary.attacks, 2);
  assert.equal(summary.supports, 1);
  assert.deepEqual(summary.contested, ['claim']);
  assert.equal(summary.converged, true);
  assert.ok(summary.loadBearing.length > 0);
  for (const row of summary.strongest) assert.ok(row.strength >= 0 && row.strength <= 1);
});
