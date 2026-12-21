import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  assignSides, blossomComplete, byeCost, minimumWeightMatching, pairCost, swissPair,
  type SwissEntrant,
} from '../src/lib/math/swissPairing.ts';

function bruteForceMinimum(cost: number[][], size: number): number {
  const memo = new Map<number, number>();
  const solve = (mask: number): number => {
    if (!mask) return 0;
    const cached = memo.get(mask);
    if (cached !== undefined) return cached;
    const first = 31 - Math.clz32(mask & -mask);
    let best = Infinity;
    for (let second = first + 1; second < size; second += 1) {
      if (!(mask & (1 << second))) continue;
      best = Math.min(best, cost[first][second] + solve(mask & ~(1 << first) & ~(1 << second)));
    }
    memo.set(mask, best);
    return best;
  };
  return solve((1 << size) - 1);
}

const everyoneOnce = (pairs: { prop: string; opp: string }[], field: string[]) => {
  const seen = pairs.flatMap(pair => [pair.prop, pair.opp]);
  assert.equal(seen.length, field.length);
  assert.deepEqual([...seen].sort(), [...field].sort());
  for (const pair of pairs) assert.notEqual(pair.prop, pair.opp);
};

test('an even field is paired exactly once with one side each', () => {
  const field: SwissEntrant[] = [
    { id: 'a', points: 3 }, { id: 'b', points: 3 }, { id: 'c', points: 2 }, { id: 'd', points: 2 },
    { id: 'e', points: 1 }, { id: 'f', points: 1 }, { id: 'g', points: 0 }, { id: 'h', points: 0 },
  ];
  const result = swissPair(field);
  assert.equal(result.bye, null);
  assert.equal(result.pairs.length, 4);
  assert.equal(result.optimal, true);
  assert.equal(result.method, 'exact');
  everyoneOnce(result.pairs, field.map(entrant => entrant.id));
});

test('equal brackets meet before cross-bracket pairings', () => {
  const field: SwissEntrant[] = [
    { id: 'a', points: 4 }, { id: 'b', points: 4 }, { id: 'c', points: 2 }, { id: 'd', points: 2 },
    { id: 'e', points: 0 }, { id: 'f', points: 0 },
  ];
  const result = swissPair(field);
  const points = new Map(field.map(entrant => [entrant.id, entrant.points]));
  for (const pair of result.pairs) assert.equal(points.get(pair.prop), points.get(pair.opp), `${pair.prop} vs ${pair.opp}`);
});

test('an odd field gives the bye to the weakest entrant without a previous bye', () => {
  const field: SwissEntrant[] = [
    { id: 'leader', points: 4 }, { id: 'second', points: 3 }, { id: 'third', points: 2 },
    { id: 'low-with-bye', points: 0, hadBye: true }, { id: 'low', points: 0 },
  ];
  const result = swissPair(field);
  assert.equal(result.bye, 'low');
  everyoneOnce(result.pairs, field.map(entrant => entrant.id).filter(id => id !== 'low'));
});

test('repeat matchups are avoided whenever an alternative exists', () => {
  const field: SwissEntrant[] = [
    { id: 'a', points: 2, pastOpponents: ['b'] }, { id: 'b', points: 2, pastOpponents: ['a'] },
    { id: 'c', points: 1, pastOpponents: ['d'] }, { id: 'd', points: 1, pastOpponents: ['c'] },
  ];
  const result = swissPair(field);
  const keys = result.pairs.map(pair => [pair.prop, pair.opp].sort().join('~'));
  assert.equal(keys.includes('a~b'), false);
  assert.equal(keys.includes('c~d'), false);
  assert.equal(result.pairs.length, 2);
});

test('unavoidable rematches are chosen softly and reported, never dropped', () => {
  const allMet = (id: string, others: string[]) => ({ id, points: 1, pastOpponents: others });
  const field: SwissEntrant[] = [allMet('a', ['b', 'c', 'd']), allMet('b', ['a', 'c', 'd']), allMet('c', ['a', 'b', 'd']), allMet('d', ['a', 'b', 'c'])];
  const result = swissPair(field);
  assert.equal(result.pairs.length, 2);
  assert.equal(result.bye, null);
  assert.ok(result.warnings.some(warning => /repeat/i.test(warning)));
});

test('side history decides who takes Proposition', () => {
  const propHeavy: SwissEntrant = { id: 'p', propCount: 3, oppCount: 0 };
  const oppHeavy: SwissEntrant = { id: 'o', propCount: 0, oppCount: 3 };
  const sides = assignSides(propHeavy, oppHeavy, 6);
  assert.equal(sides.prop, 'o');
  assert.equal(sides.opp, 'p');
  // Equal histories fall back to a deterministic id order.
  assert.equal(assignSides({ id: 'x' }, { id: 'y' }, 6).prop, 'x');
});

test('bye cost prefers fewer points and penalises a second bye', () => {
  assert.ok(byeCost({ id: 'low', points: 0 }) < byeCost({ id: 'high', points: 3 }));
  assert.ok(byeCost({ id: 'again', points: 0, hadBye: true }) > byeCost({ id: 'first', points: 0 }));
});

test('the exact solver matches brute force on every small cost matrix', () => {
  for (const size of [4, 6, 8]) {
    const cost = Array.from({ length: size }, (_, row) => Array.from({ length: size }, (_, column) => (
      row === column ? Infinity : ((row * 7 + column * 13) % 11) + Math.abs(row - column)
    )));
    const exact = minimumWeightMatching(size, (first, second) => cost[first][second]);
    assert.ok(exact);
    assert.equal(exact.total, bruteForceMinimum(cost, size));
    const covered = exact.pairs.flat();
    assert.deepEqual([...covered].sort((a, b) => a - b), Array.from({ length: size }, (_, index) => index));
  }
});

test('Edmonds blossom finds a perfect matching on paths and maximum on odd cycles', () => {
  const path = [[1], [0, 2], [1, 3], [2]];
  const perfect = blossomComplete(4, path);
  assert.equal(perfect.filter(partner => partner >= 0).length, 4);
  assert.equal(perfect[0], 1);
  assert.equal(perfect[2], 3);

  const cycle5 = [[1, 4], [0, 2], [1, 3], [2, 4], [3, 0]];
  const odd = blossomComplete(5, cycle5);
  assert.equal(odd.filter(partner => partner >= 0).length, 4);

  const star = [[1, 2, 3], [0], [0], [0]];
  assert.equal(blossomComplete(4, star).filter(partner => partner >= 0).length, 2);
});

test('a seeded greedy matching is repaired by blossom augmentation', () => {
  const path = [[1], [0, 2], [1, 3], [2]];
  const repaired = blossomComplete(4, path, [-1, 2, 1, -1]);
  assert.equal(repaired.filter(partner => partner >= 0).length, 4);
});

test('a larger field is paired by blossom + 2-opt deterministically', () => {
  const field: SwissEntrant[] = Array.from({ length: 24 }, (_, index) => ({
    id: `debater-${String(index).padStart(2, '0')}`,
    points: Math.floor(index / 4),
    propCount: index % 3,
    oppCount: (index + 1) % 3,
    pastOpponents: index % 5 === 0 ? [`debater-${String((index + 4) % 24).padStart(2, '0')}`] : [],
  }));
  const first = swissPair(field);
  const second = swissPair(field);
  assert.equal(first.pairs.length, 12);
  assert.equal(first.bye, null);
  assert.equal(first.method, 'blossom-2opt');
  assert.equal(first.optimal, false);
  everyoneOnce(first.pairs, field.map(entrant => entrant.id));
  assert.deepEqual(first, second);
  assert.ok(first.warnings.some(warning => /local optimum/i.test(warning)));
});

test('pair cost is symmetric and hard rematches are infinite', () => {
  const a: SwissEntrant = { id: 'a', points: 2, pastOpponents: ['b'] };
  const b: SwissEntrant = { id: 'b', points: 1 };
  assert.equal(pairCost(a, b), pairCost(b, a));
  assert.equal(pairCost(a, b, {}, true), Infinity);
  assert.ok(Number.isFinite(pairCost(a, b, {}, false)));
});

test('conflict-of-interest edges are never paired', () => {
  const field = ['a', 'b', 'c', 'd'].map(id => ({ id, points: 1 }));
  const result = swissPair(field, { conflicts: [['a', 'b'], ['c', 'd']] });
  const keys = result.pairs.map(pair => [pair.prop, pair.opp].sort().join('~'));
  assert.equal(keys.includes('a~b'), false);
  assert.equal(keys.includes('c~d'), false);
  assert.equal(result.pairs.length, 2);
  assert.deepEqual(result.unpaired, []);
});

test('an impossible COI field reports unpaired entrants instead of violating the constraint', () => {
  const field = ['a', 'b', 'c', 'd'].map(id => ({ id }));
  const result = swissPair(field, { conflicts: [['a', 'b'], ['a', 'c'], ['a', 'd']] });
  for (const pair of result.pairs) {
    const key = [pair.prop, pair.opp].sort().join('~');
    assert.ok(!['a~b', 'a~c', 'a~d'].includes(key), `COI violated: ${key}`);
  }
  assert.ok(result.unpaired.length >= 1);
  assert.ok(result.warnings.some(warning => /conflict-free/i.test(warning)));
});

test('degenerate fields stay calm', () => {
  assert.deepEqual(swissPair([]), { pairs: [], bye: null, unpaired: [], totalCost: 0, optimal: true, method: 'exact', warnings: [] });
  const solo = swissPair([{ id: 'solo', points: 1 }]);
  assert.equal(solo.bye, 'solo');
  assert.deepEqual(solo.pairs, []);
  const duplicates = swissPair([{ id: 'same' }, { id: 'same' }, { id: 'other' }]);
  assert.equal(duplicates.pairs.length, 1);
  assert.equal(duplicates.bye, null);
  assert.deepEqual([duplicates.pairs[0].prop, duplicates.pairs[0].opp].sort(), ['other', 'same']);
});
