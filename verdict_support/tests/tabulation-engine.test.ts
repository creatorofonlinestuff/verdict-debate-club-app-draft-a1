import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  FORMAT_RULES, buildBreakBracket, compareStandings, computeStandings, createTournament, formatRules,
  normalizeFormat, pairNextRound, playRound, pointsFor, recordRoom, seedTournament, validateRound,
} from '../shared/tabulation-engine.mjs';

const teams = (count: number) => Array.from({ length: count }, (_, index) => ({ id: `t${index + 1}`, name: `Team ${index + 1}`, institution: `School ${index % 3}`, seed: index }));

test('format rules cover the four club formats and normalise aliases', () => {
  assert.deepEqual(Object.keys(FORMAT_RULES).sort(), ['bp', 'ld', 'pf', 'wsdc']);
  assert.equal(normalizeFormat('British Parliamentary'), 'bp');
  assert.equal(normalizeFormat('public forum'), 'pf');
  assert.equal(normalizeFormat('lincoln-douglas'), 'ld');
  assert.equal(normalizeFormat('invented'), 'wsdc');
  assert.equal(formatRules('bp').teamsPerRoom, 4);
  assert.equal(formatRules('ld').speakersPerTeam, 1);
});

test('BP points follow the position and 2-team formats award 1/0', () => {
  assert.deepEqual(['OG', 'OO', 'CG', 'CO'].map(position => pointsFor('bp', position)), [3, 2, 1, 0]);
  assert.equal(pointsFor('wsdc', 'Prop'), 1);
  assert.equal(pointsFor('wsdc', 'Opp'), 0);
  assert.equal(pointsFor('pf', 'Con'), 0);
  // A BP result rank is independent of seat: the 4th seat can still win.
  assert.equal(pointsFor('bp', 'CO', 0), 3);
  assert.equal(pointsFor('bp', 'OG', 3), 0);
  assert.equal(pointsFor('wsdc', 'Opp', 0), 1);
});

test('a room is validated before it can change standings', () => {
  const tournament = createTournament({ formatId: 'bp', teams: teams(8) });
  const short = recordRoom(tournament, { round: 1, teams: [{ teamId: 't1', position: 'OG' }] });
  assert.equal(short.ok, false);
  const ghost = recordRoom(tournament, { round: 1, teams: ['OG', 'OO', 'CG', 'CO'].map(position => ({ teamId: 'ghost', position })) });
  assert.equal(ghost.ok, false);
  const duplicatePosition = recordRoom(tournament, { round: 1, teams: ['OG', 'OG', 'CG', 'CO'].map((position, index) => ({ teamId: `t${index + 1}`, position })) });
  assert.equal(duplicatePosition.ok, false);
});

test('speaker points are clamped to the format band when recorded', () => {
  const tournament = createTournament({ formatId: 'bp', teams: teams(4) });
  const result = recordRoom(tournament, {
    round: 1,
    teams: [
      { teamId: 't1', position: 'OG', speakerPoints: [105, 12] },
      { teamId: 't2', position: 'OO', speakerPoints: [75, 76] },
      { teamId: 't3', position: 'CG', speakerPoints: [70, 71] },
      { teamId: 't4', position: 'CO', speakerPoints: [65, 66] },
    ],
  });
  assert.equal(result.ok, true);
  assert.deepEqual(result.room?.teams.find(entry => entry.teamId === 't1')?.speakerPoints, [100, 50]);
});

test('standings apply the tie-breakers in strict precedence order', () => {
  let tournament = createTournament({ formatId: 'wsdc', teams: teams(4) });
  // Two teams on 1 point; t1 has the better adjusted speaker total.
  tournament = recordRoom(tournament, { round: 1, teams: [{ teamId: 't1', position: 'Prop', speakerPoints: [78, 78, 78] }, { teamId: 't2', position: 'Opp', speakerPoints: [70, 70, 70] }] }).tournament;
  tournament = recordRoom(tournament, { round: 1, teams: [{ teamId: 't3', position: 'Prop', speakerPoints: [72, 72, 72] }, { teamId: 't4', position: 'Opp', speakerPoints: [74, 74, 74] }] }).tournament;
  const standings = computeStandings(tournament);
  assert.deepEqual(standings.map(row => row.teamId), ['t1', 't3', 't4', 't2']);
  assert.ok(compareStandings(standings[0], standings[1]) < 0);
  assert.notEqual(compareStandings(standings[0], standings[1]), 0);
});

test('dropped speaker points start at round five and are configurable', () => {
  let tournament = createTournament({ formatId: 'wsdc', teams: teams(2) });
  for (let round = 1; round <= 5; round += 1) {
    tournament = recordRoom(tournament, {
      round,
      teams: round % 2
        ? [{ teamId: 't1', position: 'Prop', speakerPoints: round === 1 ? [60, 60, 60] : [80, 80, 80] }, { teamId: 't2', position: 'Opp', speakerPoints: [70, 70, 70] }]
        : [{ teamId: 't1', position: 'Opp', speakerPoints: round === 1 ? [60, 60, 60] : [80, 80, 80] }, { teamId: 't2', position: 'Prop', speakerPoints: [70, 70, 70] }],
    }).tournament;
  }
  const dropped = computeStandings(tournament).find(row => row.teamId === 't1')!;
  const raw = computeStandings(tournament, { dropSpeakerPoints: false }).find(row => row.teamId === 't1')!;
  assert.ok(dropped.speakerAdjusted < raw.speakerAdjusted);
  assert.equal(dropped.speakerTotal, raw.speakerTotal);
});

test('pairing avoids repeats when mathematically avoidable and balances positions', () => {
  let { tournament, random } = seedTournament(8, 'wsdc', 7);
  for (let round = 1; round <= 3; round += 1) {
    const pairing = pairNextRound(tournament);
    assert.deepEqual(validateRound(tournament, pairing), []);
    tournament = playRound(tournament, pairing, random);
  }
  const pairs = new Set<string>();
  let repeats = 0;
  for (const round of tournament.rounds) for (const room of round.rooms) {
    const key = room.teams.map(entry => entry.teamId).sort().join('|');
    if (pairs.has(key)) repeats += 1;
    pairs.add(key);
  }
  assert.equal(repeats, 0);
  const standings = computeStandings(tournament);
  const positions = new Map(standings.map(row => [row.teamId, row.positions]));
  for (const [, list] of positions) {
    const prop = list.filter(position => position === 'Prop').length;
    const opp = list.filter(position => position === 'Opp').length;
    assert.ok(Math.abs(prop - opp) <= 1, `side imbalance ${prop}/${opp}`);
  }
});

test('the break bracket folds seeds 1 vs N and 2 vs N-1', () => {
  const standings = Array.from({ length: 8 }, (_, index) => ({ rank: index + 1, teamId: `t${index + 1}`, team: `Team ${index + 1}` })) as never[];
  const bracket = buildBreakBracket(standings, 8);
  assert.equal(bracket.qualified.length, 8);
  assert.deepEqual(bracket.rounds[0].matches[0].teamA.teamId, 't1');
  assert.deepEqual(bracket.rounds[0].matches[0].teamB.teamId, 't8');
  assert.equal(bracket.rounds[0].matches[1].teamA.teamId, 't2');
  assert.equal(bracket.rounds[0].matches[1].teamB.teamId, 't7');
});

test('60 simulated tournaments keep every tabulation invariant', () => {
  const formats = ['bp', 'wsdc', 'pf', 'ld'];
  for (let simulation = 0; simulation < 60; simulation += 1) {
    const formatId = formats[simulation % formats.length];
    const teamCount = formatId === 'bp' ? 8 + (simulation % 4) * 4 : 6 + (simulation % 5) * 2;
    const seeded = seedTournament(teamCount, formatId, simulation + 11);
    let tournament = seeded.tournament;
    const random = seeded.random;
    for (let round = 1; round <= 5; round += 1) {
      const pairing = pairNextRound(tournament);
      assert.deepEqual(validateRound(tournament, pairing), [], `sim ${simulation} round ${round}`);
      tournament = playRound(tournament, pairing, random);
    }
    // No team appears twice in one round.
    for (const round of tournament.rounds) {
      const ids = round.rooms.flatMap(room => room.teams.map(entry => entry.teamId));
      assert.equal(new Set(ids).size, ids.length, `sim ${simulation}: duplicate team in round ${round.round}`);
    }
    const standings = computeStandings(tournament);
    assert.equal(standings.length, tournament.teams.length);
    assert.equal(new Set(standings.map(row => row.teamId)).size, standings.length);
    for (let index = 1; index < standings.length; index += 1) {
      assert.ok(compareStandings(standings[index - 1], standings[index]) < 0, `sim ${simulation}: standings not strictly ordered`);
    }
    // Deterministic across input order.
    const shuffled = { ...tournament, teams: [...tournament.teams].reverse() };
    assert.deepEqual(computeStandings(shuffled).map(row => row.teamId), standings.map(row => row.teamId));
    // Team points never decrease as more rounds are released.
    let previous = new Map(tournament.teams.map(team => [team.id, 0]));
    for (let round = 1; round <= tournament.rounds.length; round += 1) {
      const partial = { ...tournament, rounds: tournament.rounds.slice(0, round) };
      const table = computeStandings(partial);
      for (const row of table) {
        assert.ok(row.teamPoints >= (previous.get(row.teamId) ?? 0), `sim ${simulation}: points decreased`);
        previous.set(row.teamId, row.teamPoints);
      }
    }
  }
});
