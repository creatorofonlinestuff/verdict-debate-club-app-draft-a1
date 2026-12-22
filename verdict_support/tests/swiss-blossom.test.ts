import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  byeSpeakerPoints, minWeightMaxMatching, powerPair, powerPairCost, scoreBrackets, verifySideBalance,
  type PowerEntrant,
} from '../src/lib/math/swissBlossom.ts';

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

function bruteForce(size: number, cost: (first: number, second: number) => number): number {
  const memo = new Map<number, number>();
  const solve = (mask: number): number => {
    if (!mask) return 0;
    const cached = memo.get(mask);
    if (cached !== undefined) return cached;
    const first = 31 - Math.clz32(mask & -mask);
    let best = Infinity;
    for (let second = first + 1; second < size; second += 1) {
      if (!(mask & (1 << second))) continue;
      best = Math.min(best, cost(first, second) + solve(mask & ~(1 << first) & ~(1 << second)));
    }
    memo.set(mask, best);
    return best;
  };
  return solve((1 << size) - 1);
}

const fieldIds = (pairs: { prop: string; opp: string }[], field: string[]): void => {
  const seen = pairs.flatMap(pair => [pair.prop, pair.opp]);
  assert.equal(seen.length, field.length);
  assert.deepEqual([...seen].sort(), [...field].sort());
  for (const pair of pairs) assert.notEqual(pair.prop, pair.opp);
};

test('an even field is paired exactly once and every bracket stays monotone', () => {
  const field: PowerEntrant[] = [
    { id: 'a', points: 3, mu: 40, propCount: 1, club: 'North' },
    { id: 'b', points: 3, mu: 38, oppCount: 1, club: 'South' },
    { id: 'c', points: 2, mu: 30, propCount: 1, club: 'North' },
    { id: 'd', points: 2, mu: 29, club: 'East' },
    { id: 'e', points: 1, mu: 20, oppCount: 1, club: 'South' },
    { id: 'f', points: 1, mu: 19, club: 'East' },
    { id: 'g', points: 0, mu: 10, club: 'North' },
    { id: 'h', points: 0, mu: 9, club: 'South' },
  ];
  const result = powerPair(field);
  assert.equal(result.bye, null);
  assert.equal(result.pairs.length, 4);
  assert.equal(result.optimal, true);
  assert.equal(result.method, 'exact');
  assert.equal(result.bracketMonotone, true);
  fieldIds(result.pairs, field.map(entrant => entrant.id));
});

test('the exact solver equals brute force on random small fields', () => {
  const random = mulberry32(77);
  for (let trial = 0; trial < 6; trial += 1) {
    const size = 8;
    const matrix = Array.from({ length: size }, () => new Array<number>(size).fill(Infinity));
    for (let first = 0; first < size; first += 1) {
      for (let second = first + 1; second < size; second += 1) {
        const value = Math.round(random() * 100) / 10;
        matrix[first][second] = value;
        matrix[second][first] = value;
      }
    }
    const cost = (first: number, second: number): number => matrix[first][second];
    const solved = minWeightMaxMatching(size, cost, { exactLimit: 12 });
    assert.ok(solved);
    assert.equal(solved.method, 'exact');
    assert.ok(Math.abs(solved.total - bruteForce(size, cost)) < 1e-9, `trial ${trial}`);
  }
});

test('repeat matchups are a hard constraint while a repeat-free pairing exists', () => {
  const field: PowerEntrant[] = [
    { id: 'a', points: 2, pastOpponents: ['b'] },
    { id: 'b', points: 2, pastOpponents: ['a'] },
    { id: 'c', points: 2 },
    { id: 'd', points: 2 },
  ];
  const result = powerPair(field);
  assert.equal(result.rematches, 0);
  const pairKey = (first: string, second: string): string => [first, second].sort().join('~');
  const keys = new Set(result.pairs.map(pair => pairKey(pair.prop, pair.opp)));
  assert.equal(keys.has('a~b'), false);
});

test('an odd field pairs everyone but one and gives the bye to the weakest entrant', () => {
  const field: PowerEntrant[] = [
    { id: 'leader', points: 4, mu: 50 },
    { id: 'second', points: 3, mu: 40 },
    { id: 'third', points: 2, mu: 30 },
    { id: 'fourth', points: 1, mu: 20 },
    { id: 'low', points: 0, mu: 10 },
  ];
  const result = powerPair(field);
  assert.equal(result.bye, 'low');
  assert.equal(result.pairs.length, 2);
  assert.deepEqual(result.unpaired, []);
});

test('the side invariant |Prop - Opp| <= 1 holds after a round', () => {
  const field: PowerEntrant[] = [
    { id: 'a', points: 3, propCount: 2, oppCount: 1 },
    { id: 'b', points: 3, propCount: 0, oppCount: 2 },
    { id: 'c', points: 3, propCount: 1, oppCount: 1 },
    { id: 'd', points: 3, propCount: 1, oppCount: 0 },
    { id: 'e', points: 2, propCount: 0, oppCount: 1 },
    { id: 'f', points: 2, propCount: 1, oppCount: 1 },
  ];
  const result = powerPair(field);
  assert.equal(result.sideBalanced, true);
  assert.ok(result.maxSideImbalance <= 1);
  const verified = verifySideBalance(field, result.pairs);
  assert.equal(verified.balanced, true);
  assert.ok(verified.worst <= 1);
});

test('a same-club pairing is priced when a cross-club pairing is available', () => {
  const field: PowerEntrant[] = [
    { id: 'n1', points: 2, mu: 30, club: 'North' },
    { id: 'n2', points: 2, mu: 29, club: 'North' },
    { id: 's1', points: 2, mu: 28, club: 'South' },
    { id: 's2', points: 2, mu: 27, club: 'South' },
  ];
  const result = powerPair(field, { skillWeight: 0.001 });
  assert.equal(result.clubClashes, 0);
});

test('hard conflicts are never paired', () => {
  const field: PowerEntrant[] = ['a', 'b', 'c', 'd'].map(id => ({ id, points: 1 }));
  const result = powerPair(field, { conflicts: [['a', 'b'], ['c', 'd']] });
  const keys = new Set(result.pairs.map(pair => [pair.prop, pair.opp].sort().join('~')));
  assert.equal(keys.has('a~b'), false);
  assert.equal(keys.has('c~d'), false);
});

test('score brackets merge an odd group into the next one', () => {
  const even: PowerEntrant[] = [
    { id: 'a', points: 3 }, { id: 'b', points: 3 },
    { id: 'c', points: 2 }, { id: 'd', points: 2 },
    { id: 'e', points: 1 }, { id: 'f', points: 1 },
  ];
  assert.deepEqual(scoreBrackets(even).map(bracket => bracket.entrants.length), [2, 2, 2]);
  assert.equal(scoreBrackets(even).some(bracket => bracket.merged), false);

  const oddHead: PowerEntrant[] = [
    { id: 'a', points: 3 }, { id: 'b', points: 3 }, { id: 'c', points: 3 },
    { id: 'd', points: 2 }, { id: 'e', points: 2 },
    { id: 'f', points: 1 }, { id: 'g', points: 1 }, { id: 'h', points: 1 },
  ];
  const merged = scoreBrackets(oddHead);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].merged, true);
  assert.equal(merged[0].entrants.length, 8);
});

test('an odd field never repeats a bye and bye speaker points use the field average', () => {
  const field: PowerEntrant[] = [
    { id: 'a', points: 3, speakerPoints: 85 },
    { id: 'b', points: 3, speakerPoints: 80 },
    { id: 'c', points: 2, speakerPoints: 70 },
    { id: 'd', points: 1, speakerPoints: 60 },
    { id: 'e', points: 0, speakerPoints: 50 },
  ];
  const first = powerPair(field);
  assert.equal(first.bye, 'e');
  const repeatField = field.map(entrant => entrant.id === 'e' ? { ...entrant, hadBye: true } : entrant);
  const second = powerPair(repeatField);
  assert.notEqual(second.bye, 'e');
  assert.equal(second.bye, 'd');
  assert.equal(byeSpeakerPoints(field, 'e'), 69);
  assert.equal(byeSpeakerPoints(field, 'a', { mode: 'own' }), 85);
  assert.equal(byeSpeakerPoints([], 'x'), 0);
});

test('speaker points order equal-win brackets before pairing', () => {
  const brackets = scoreBrackets([
    { id: 'low', points: 2, speakerPoints: 70 },
    { id: 'high', points: 2, speakerPoints: 90 },
    { id: 'mid', points: 2, speakerPoints: 80 },
  ]);
  assert.equal(brackets.length, 1);
  assert.deepEqual(brackets[0].entrants, ['high', 'mid', 'low']);
});

test('BTD overlap steers pairing away from uninformative pairs', () => {
  const field: PowerEntrant[] = ['a', 'b', 'c', 'd'].map(id => ({ id, points: 1, mu: 25 }));
  const result = powerPair(field, {
    skillWeight: 0,
    rematchWeight: 0,
    sideWeight: 0,
    clubWeight: 0,
    btd: { strength: { a: 0, b: 0, c: 0, d: 0 }, overlap: { a: { b: 0 } } },
    btdOverlapWeight: 100,
  });
  assert.equal(result.pairs.length, 2);
  assert.equal(result.pairs.some(pair => [pair.prop, pair.opp].sort().join('~') === 'a~b'), false);
});

test('a same-club conflict forces a pull-down instead of an illegal pair', () => {
  const field: PowerEntrant[] = [
    { id: 'a', points: 2, club: 'North' },
    { id: 'b', points: 2, club: 'North' },
    { id: 'c', points: 1, club: 'South' },
    { id: 'd', points: 1, club: 'East' },
  ];
  const result = powerPair(field, { conflicts: [['a', 'b']] });
  assert.equal(result.pairs.length, 2);
  assert.equal(result.pairs.some(pair => [pair.prop, pair.opp].sort().join('~') === 'a~b'), false);
  assert.ok(result.warnings.some(warning => /no legal pairing/.test(warning)));
});

test('BTD mode prices scaled theta and low posterior overlap', () => {
  const first: PowerEntrant = { id: 'a' };
  const second: PowerEntrant = { id: 'b' };
  const plain = powerPairCost(first, second, { skillWeight: 1 });
  assert.equal(plain.terms.overlap, 0);
  const btd = powerPairCost(first, second, {
    skillWeight: 1,
    sideWeight: 0,
    btd: { strength: { a: 3, b: 1 }, overlap: { a: { b: 0.25 } } },
    btdSkillScale: 10,
    btdOverlapWeight: 40,
  });
  assert.equal(btd.terms.skill, 400);
  assert.equal(btd.terms.overlap, 30);
  assert.equal(btd.cost, 430);
  const mirrored = powerPairCost(first, second, {
    skillWeight: 1,
    btd: { strength: { a: 3, b: 1 }, overlap: { b: { a: 1 } } },
    btdSkillScale: 10,
    btdOverlapWeight: 40,
  });
  assert.equal(mirrored.terms.overlap, 0, 'overlap reads in either direction');
});

test('the cost decomposes into the four documented terms', () => {
  const first: PowerEntrant = { id: 'a', mu: 30, propCount: 2, oppCount: 0, club: 'North', pastOpponents: ['b'] };
  const second: PowerEntrant = { id: 'b', mu: 25, propCount: 0, oppCount: 1, club: 'North' };
  const { cost, terms } = powerPairCost(first, second, { skillWeight: 1, rematchWeight: 10, sideWeight: 1, clubWeight: 10 });
  assert.equal(terms.skill, 25);
  assert.equal(terms.rematch, 10);
  assert.equal(terms.club, 10);
  // min(|2+1| + |-1-1|, |2-1| + |-1+1|) = min(5, 1)
  assert.equal(terms.side, 1);
  assert.equal(cost, 25 + 10 + 10 + 1);
});
