import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  bpPowerPair, bpTeamPoints, computeBpStandings, computeTwoTeamStandings,
  stableHash, teamSeed, twoTeamPowerPair,
  type BpRoomResult, type BpStanding, type TwoTeamResult, type TwoTeamStanding,
} from '../src/lib/tournamentEngine.ts';

const room = (round: number, seats: [string, number, number[]?][]): BpRoomResult => ({
  round,
  teams: seats.map(([team, rank, speakerPoints]) => ({ team, rank, speakerPoints })),
});

const bpRow = (team: string, teamPoints: number, overrides: Partial<BpStanding> = {}): BpStanding => ({
  team, teamPoints, rounds: 1, speakerTotal: 0, trimmedMean: 0,
  firsts: 0, seconds: 0, thirds: 0, fourths: 0, opponents: [], seed: teamSeed(team), rank: 0,
  ...overrides,
});

const twoRow = (team: string, prop: number, opp: number, overrides: Partial<TwoTeamStanding> = {}): TwoTeamStanding => ({
  team, wins: 0, ballots: prop + opp, speakerTotal: 0, adjustedSpeaker: 0, buchholz: 0,
  sideBalance: { prop, opp }, opponents: [], seed: teamSeed(team), ...overrides,
});

test('BP team points follow the room rank', () => {
  assert.deepEqual([1, 2, 3, 4].map(bpTeamPoints), [3, 2, 1, 0]);
  assert.equal(bpTeamPoints(Number.NaN), 0);
  assert.equal(bpTeamPoints(-1), 0);
  assert.equal(bpTeamPoints(99), 0);
});

test('trimmed mean drops one high and one low only at four or more scores', () => {
  const three = computeBpStandings([
    room(1, [['A', 1, [70]]]), room(2, [['A', 2, [80]]]), room(3, [['A', 3, [90]]]),
  ]).find(row => row.team === 'A')!;
  assert.equal(three.trimmedMean, 80);
  assert.equal(three.speakerTotal, 240);

  const four = computeBpStandings([
    room(1, [['A', 1, [70]]]), room(2, [['A', 2, [80]]]),
    room(3, [['A', 3, [90]]]), room(4, [['A', 4, [100]]]),
  ]).find(row => row.team === 'A')!;
  assert.equal(four.trimmedMean, 85);
  assert.equal(four.speakerTotal, 340);
});

test('head-to-head separates teams tied on points, mean and speaker total', () => {
  const candidates = ['a', 'b', 'c', 'd', 'e'];
  let winner = '';
  let loser = '';
  for (const first of candidates) {
    for (const second of candidates) {
      if (first !== second && !winner && teamSeed(first) > teamSeed(second)) { winner = first; loser = second; }
    }
  }
  assert.ok(winner && loser);
  const standings = computeBpStandings([
    room(1, [[winner, 1, [70]], [loser, 2, [70]], ['f1', 3, [60]], ['f2', 4, [50]]]),
    room(2, [[loser, 1, [70]], ['f3', 2, [60]], ['f4', 3, [50]], ['f5', 4, [40]]]),
    room(3, [['f6', 1, [60]], [winner, 2, [70]], ['f7', 3, [50]], ['f8', 4, [40]]]),
  ]);
  const order = standings.map(row => row.team);
  // The head-to-head winner has the worse seed, so only the meeting can explain the order.
  assert.ok(teamSeed(winner) > teamSeed(loser));
  assert.ok(order.indexOf(winner) < order.indexOf(loser), `${winner} should beat ${loser}`);
});

test('seeds are stable across calls and the optional salt changes them', () => {
  const results = [room(1, [['a', 1, [70]], ['b', 2, [70]], ['c', 3, [70]], ['d', 4, [70]]])];
  assert.deepEqual(computeBpStandings(results), computeBpStandings(results));
  const plain = computeBpStandings(results);
  const salted = computeBpStandings(results, { seed: 9 });
  assert.deepEqual(plain.map(row => row.team).sort(), salted.map(row => row.team).sort());
  for (const row of plain) assert.equal(row.seed, teamSeed(row.team));
  assert.ok(plain.some(row => row.seed !== salted.find(other => other.team === row.team)!.seed));
  assert.equal(stableHash('same'), stableHash('same'));
  assert.notEqual(stableHash('same'), stableHash('other'));
});

test('BP pairing avoids a rematch and deals every position once per room', () => {
  const standings: BpStanding[] = [
    bpRow('a', 9, { opponents: ['b'], seed: 1 }),
    bpRow('b', 9, { seed: 2 }),
    bpRow('c', 9, { seed: 3 }),
    bpRow('d', 9, { seed: 4 }),
    bpRow('e', 9, { seed: 5 }),
    bpRow('f', 9, { seed: 6 }),
    bpRow('g', 9, { seed: 7 }),
    bpRow('h', 9, { seed: 8 }),
  ];
  const met = (first: string, second: string) => Boolean(
    standings.find(row => row.team === first)?.opponents.includes(second)
    || standings.find(row => row.team === second)?.opponents.includes(first),
  );
  const result = bpPowerPair(standings);
  assert.equal(result.rooms.length, 2);
  assert.deepEqual(result.sittingOut, []);
  for (const room of result.rooms) {
    assert.equal(room.teams.length, 4);
    assert.deepEqual(room.teams.map(entry => entry.position).sort(), ['CG', 'CO', 'OG', 'OO']);
    assert.equal(new Set(room.teams.map(entry => entry.team)).size, 4);
    for (let first = 0; first < room.teams.length; first += 1) {
      for (let second = first + 1; second < room.teams.length; second += 1) {
        assert.equal(met(room.teams[first].team, room.teams[second].team), false);
      }
    }
  }
  // Position history is respected: a is already heavy on OG.
  const balanced = bpPowerPair(standings, { positionCounts: { a: { OG: 5 } } });
  const a = balanced.rooms.flatMap(room => room.teams).find(entry => entry.team === 'a')!;
  assert.notEqual(a.position, 'OG');
});

test('two-team standings break a full tie on Buchholz', () => {
  const results: TwoTeamResult[] = [
    { round: 1, team: 'a', opponent: 'x', side: 'prop', won: true, speakerPoints: 10 },
    { round: 1, team: 'b', opponent: 'y', side: 'prop', won: true, speakerPoints: 10 },
    { round: 1, team: 'x', opponent: 'a', side: 'opp', won: false, speakerPoints: 10 },
    { round: 1, team: 'y', opponent: 'b', side: 'opp', won: false, speakerPoints: 10 },
    { round: 2, team: 'x', opponent: 'z', side: 'prop', won: true, speakerPoints: 10 },
    { round: 2, team: 'z', opponent: 'x', side: 'opp', won: false, speakerPoints: 10 },
  ];
  const table = computeTwoTeamStandings(['a', 'b', 'x', 'y', 'z'], results);
  const a = table.find(row => row.team === 'a')!;
  const b = table.find(row => row.team === 'b')!;
  assert.equal(a.wins, b.wins);
  assert.equal(a.ballots, b.ballots);
  assert.equal(a.speakerTotal, b.speakerTotal);
  assert.equal(a.adjustedSpeaker, b.adjustedSpeaker);
  assert.ok(a.buchholz > b.buchholz);
  assert.ok(table.indexOf(a) < table.indexOf(b));
});

test('adjusted speaker subtracts the average opponent total and clamps at zero', () => {
  const table = computeTwoTeamStandings(['a', 'b', 'x', 'y', 'z'], [
    { round: 1, team: 'a', opponent: 'x', side: 'prop', won: true, speakerPoints: 20 },
    { round: 1, team: 'x', opponent: 'a', side: 'opp', won: false, speakerPoints: 20 },
    { round: 2, team: 'a', opponent: 'y', side: 'opp', won: false, speakerPoints: 10 },
    { round: 2, team: 'y', opponent: 'a', side: 'prop', won: true, speakerPoints: 40 },
    { round: 1, team: 'b', opponent: 'z', side: 'prop', won: true, speakerPoints: 30 },
    { round: 1, team: 'z', opponent: 'b', side: 'opp', won: false, speakerPoints: 10 },
  ]);
  assert.equal(table.find(row => row.team === 'a')!.adjustedSpeaker, 0);
  assert.equal(table.find(row => row.team === 'b')!.adjustedSpeaker, 20);
});

test('two-team pairing gives Proposition to the side-light team', () => {
  const standings = [
    twoRow('a', 0, 2), twoRow('b', 2, 0),
    twoRow('c', 1, 1, { seed: 1 }), twoRow('d', 1, 1, { seed: 2 }),
  ];
  const result = twoTeamPowerPair(standings);
  assert.equal(result.bye, null);
  assert.deepEqual(result.pairings[0], { room: 1, prop: 'a', opp: 'b' });
  // Equal Proposition counts fall back to the lower seed.
  assert.deepEqual(result.pairings[1], { room: 2, prop: 'c', opp: 'd' });
});

test('two-team pairing breaks an immediate rematch with one swap', () => {
  const standings = [
    twoRow('a', 0, 0, { opponents: ['b'], seed: 1 }),
    twoRow('b', 0, 0, { opponents: ['a'], seed: 2 }),
    twoRow('c', 0, 0, { seed: 3 }),
    twoRow('d', 0, 0, { seed: 4 }),
  ];
  const result = twoTeamPowerPair(standings);
  const keys = result.pairings.map(pair => [pair.prop, pair.opp].sort().join('~'));
  assert.equal(keys.includes('a~b'), false);
  assert.equal(result.pairings.length, 2);
});

test('an odd two-team field gives the bye to the lowest team without one', () => {
  const standings = ['t1', 't2', 't3', 't4', 't5'].map((team, index) => twoRow(team, 0, 0, { seed: index + 1 }));
  const first = twoTeamPowerPair(standings);
  assert.equal(first.bye, 't5');
  assert.equal(first.pairings.length, 2);
  const second = twoTeamPowerPair(standings, { byesTaken: ['t5'] });
  assert.equal(second.bye, 't4');
  const third = twoTeamPowerPair(standings, { byesTaken: ['t1', 't2', 't3', 't4', 't5'] });
  assert.equal(third.bye, 't5');
  for (const pairing of [...second.pairings, ...third.pairings]) {
    assert.notEqual(pairing.prop, pairing.opp);
  }
});

test('junk input stays total and bounded', () => {
  assert.deepEqual(computeBpStandings([]), []);
  assert.deepEqual(bpPowerPair([]), { round: 1, rooms: [], sittingOut: [] });
  assert.deepEqual(computeTwoTeamStandings([], []), []);
  assert.deepEqual(twoTeamPowerPair([]), { round: 1, pairings: [], bye: null });

  const bp = computeBpStandings([{ round: Number.NaN, teams: [{ team: 'junk', rank: Number.NaN, speakerPoints: [Number.NaN, -5] }] }]);
  assert.equal(bp.length, 1);
  assert.equal(bp[0].teamPoints, 0);
  assert.equal(bp[0].speakerTotal, 0);
  assert.ok(Number.isFinite(bp[0].trimmedMean));
  assert.ok(Number.isFinite(bp[0].seed));

  const two = computeTwoTeamStandings(['junk'], [
    { round: Number.NaN, team: 'junk', opponent: '', side: 'prop', won: false, speakerPoints: Number.NaN },
  ]);
  assert.equal(two[0].ballots, 1);
  assert.equal(two[0].speakerTotal, 0);
  assert.ok(Number.isFinite(two[0].adjustedSpeaker));
});
