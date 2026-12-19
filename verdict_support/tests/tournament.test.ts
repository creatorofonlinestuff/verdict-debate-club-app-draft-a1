import assert from 'node:assert/strict';
import { test } from 'node:test';
import { computeStandings, hasMet, parseBallotLines, powerPair, seedBracket, type TournamentTeam } from '../src/lib/tournament.ts';

const teams: TournamentTeam[] = [
  { id: 'alpha', name: 'Alpha' }, { id: 'beta', name: 'Beta' },
  { id: 'gamma', name: 'Gamma' }, { id: 'delta', name: 'Delta' }, { id: 'epsilon', name: 'Epsilon' },
];

test('standings use wins, speaker points, rank sum, then name', () => {
  const standings = computeStandings(teams, [
    { ranks: ['alpha', 'beta'], speakerPoints: { alpha: 75, beta: 74 } },
    { ranks: ['beta', 'alpha'], speakerPoints: { alpha: 76.5, beta: 76 } },
    { ranks: ['gamma', 'delta'], speakerPoints: { gamma: 70, delta: 69 } },
  ]);
  assert.equal(standings[0].team, 'alpha');
  assert.equal(standings[0].wins, 1);
  assert.equal(standings[0].points, 151.5);
  assert.equal(standings[0].rankSum, 3);
  assert.deepEqual(standings.find(row => row.team === 'alpha')?.opponents, ['beta']);
  assert.deepEqual(computeStandings(teams, []).map(row => row.wins), [0, 0, 0, 0, 0], 'teams without ballots are included');
});

test('power pairing matches equal records and dodges an immediate rematch', () => {
  const standings = computeStandings(['a', 'b', 'c', 'd'].map(id => ({ id, name: id.toUpperCase() })), [
    { ranks: ['a', 'b'], speakerPoints: { a: 80, b: 70 } },
    { ranks: ['c', 'd'], speakerPoints: { c: 79, d: 69 } },
  ]);
  assert.deepEqual(standings.map(row => row.team), ['a', 'c', 'b', 'd']);
  const result = powerPair(standings);
  assert.equal(result.pairings.length, 2);
  assert.equal(result.bye, null);
  assert.equal(hasMet(standings, result.pairings[0].government, result.pairings[0].opposition), false);
  assert.equal(result.pairings[0].government, 'a');
  assert.equal(result.pairings[0].opposition, 'c');
});

test('an odd field gives the bye to a team that has not had one', () => {
  const standings = computeStandings(teams, []);
  const lowest = standings[standings.length - 1].team;
  const nextLowest = standings[standings.length - 2].team;
  const first = powerPair(standings);
  assert.equal(first.bye, lowest);
  assert.equal(first.pairings.length, 2);
  const second = powerPair(standings, { byesTaken: [lowest] });
  assert.equal(second.bye, nextLowest);
});

test('pasted ballots parse one judge per line', () => {
  const ballots = parseBallotLines('alpha, beta, gamma\ndelta > epsilon\nnot enough\n\ncharlie; bravo');
  assert.deepEqual(ballots.map(ballot => ballot.ranks), [['alpha', 'beta', 'gamma'], ['delta', 'epsilon'], ['charlie', 'bravo']]);
  assert.deepEqual(parseBallotLines(''), []);
});

test('the bracket seeds 1 vs n and labels the final', () => {
  const bracket = seedBracket(['a', 'b', 'c', 'd']);
  assert.equal(bracket.length, 2);
  assert.deepEqual(bracket[0].matches, [{ a: 'a', b: 'd' }, { a: 'b', b: 'c' }]);
  assert.equal(bracket[1].label, 'Final');
  assert.equal(seedBracket(['a']).length, 0);
});
