import assert from 'node:assert/strict';
import { test } from 'node:test';
import { condorcetWinner, pairwiseMatrix, schulzeRank, topCycle } from '../src/lib/math/socialChoice.ts';

test('pairwise victories count one vote per ballot per pair', () => {
  const matrix = pairwiseMatrix([['A', 'B', 'C'], ['B', 'A', 'C'], ['C', 'A', 'B']]);
  const index = (name: string) => matrix.candidates.indexOf(name);
  assert.equal(matrix.victories[index('A')][index('B')], 2);
  assert.equal(matrix.victories[index('B')][index('A')], 1);
  assert.equal(matrix.victories[index('A')][index('C')], 2);
  assert.equal(matrix.victories[index('C')][index('A')], 1);
});

test('a Condorcet winner is elected even when plurality would not pick them', () => {
  const ballots = [
    ['B', 'A', 'C'], ['B', 'A', 'C'],
    ['C', 'A', 'B'], ['C', 'A', 'B'],
    ['A', 'B', 'C'],
  ];
  const result = schulzeRank(ballots);
  assert.equal(result.condorcetWinner, 'A');
  assert.equal(result.ranking[0], 'A');
  // Plurality would tie B and C at 2 while A has 1.
  const plurality = Object.fromEntries(['A', 'B', 'C'].map(name => [name, ballots.filter(ballot => ballot[0] === name).length]));
  assert.equal(plurality.A, 1);
});

test('a Condorcet cycle is detected without dropping anyone', () => {
  const result = schulzeRank([['A', 'B', 'C'], ['B', 'C', 'A'], ['C', 'A', 'B']]);
  assert.equal(result.condorcetWinner, null);
  assert.deepEqual([...result.topCycle].sort(), ['A', 'B', 'C']);
  assert.equal(result.ranking.length, 3);
  // Every pair has a 2-1 direct win, so no pair is a true tie even though the
  // beatpaths equalise.
  assert.equal(result.tied.length, 0);
  assert.equal(schulzeRank([['A', 'B'], ['B', 'A']]).tied.length, 1);
});

test('beatpaths can defeat a candidate who lost the direct pairwise count', () => {
  // A beats B 3-0, B beats C 3-0, but C beats A 2-1 directly.
  const ballots = [
    ['A', 'B', 'C'], ['A', 'B', 'C'], ['A', 'B', 'C'],
    ['B', 'C', 'A'], ['B', 'C', 'A'], ['B', 'C', 'A'],
    ['C', 'A', 'B'], ['C', 'A', 'B'],
  ];
  const result = schulzeRank(ballots);
  const index = (name: string) => result.candidates.indexOf(name);
  assert.ok(result.victories[index('C')][index('A')] > result.victories[index('A')][index('C')]);
  assert.equal(result.strongestPaths[index('A')][index('C')], 5); // A→B→C: min(5, 6)
});

test('unranked candidates sit below every ranked one and duplicates keep the first rank', () => {
  const matrix = pairwiseMatrix([['A', 'A', 'B']], ['A', 'B', 'C']);
  const index = (name: string) => matrix.candidates.indexOf(name);
  assert.equal(matrix.victories[index('A')][index('B')], 1);
  assert.equal(matrix.victories[index('A')][index('C')], 1);
  assert.equal(matrix.victories[index('B')][index('A')], 0);
  assert.equal(matrix.victories[index('B')][index('C')], 1); // ranked above unranked
});

test('the top cycle is the source component of the majority graph', () => {
  // With a Condorcet winner the top cycle collapses to that winner...
  const transitive = schulzeRank([['A', 'B', 'C'], ['A', 'B', 'C'], ['B', 'C', 'A']]);
  assert.deepEqual(transitive.topCycle, ['A']);
  assert.equal(condorcetWinner(pairwiseMatrix([['A', 'B', 'C'], ['A', 'B', 'C']])), 'A');
  // ...while a Condorcet cycle keeps every member.
  const cycleOnly = schulzeRank([['A', 'B', 'C'], ['B', 'C', 'A'], ['C', 'A', 'B']]);
  assert.deepEqual(cycleOnly.topCycle, ['A', 'B', 'C']);
  assert.deepEqual(topCycle(pairwiseMatrix([['A', 'B', 'C'], ['B', 'C', 'A'], ['C', 'A', 'B']])), cycleOnly.topCycle);
});
