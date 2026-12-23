import assert from 'node:assert/strict';
import { test } from 'node:test';
import { computeStandings, glickoUpdate, hasMet, newGlickoRating, parseBallotLines, perfectMatching, powerPair, seedBracket, speakerPointDistribution, type TournamentTeam } from '../src/lib/tournament.ts';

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

test('Glicko-2 moves ratings by result and shrinks uncertainty with evidence', () => {
  const start = newGlickoRating();
  const opponent = newGlickoRating();
  const won = glickoUpdate(start, [{ opponent, score: 1 }]);
  const lost = glickoUpdate(start, [{ opponent, score: 0 }]);
  assert.ok(won.rating > 1500, `a win should raise the rating, got ${won.rating}`);
  assert.ok(lost.rating < 1500, `a loss should lower the rating, got ${lost.rating}`);
  assert.ok(won.deviation < start.deviation, 'deviation shrinks after a game');
  assert.ok(won.volatility > 0 && won.volatility < 1);
  const settled = { rating: 1600, deviation: 120, volatility: 0.06 };
  const idle = glickoUpdate(settled, []);
  assert.ok(idle.deviation >= settled.deviation, 'inactivity never shrinks uncertainty');
  assert.equal(idle.rating, settled.rating, 'an idle period does not move the rating');
  assert.ok(idle.deviation <= 350);
});

test('perfect matching avoids rematches and handles odd fields', () => {
  const impossible = perfectMatching(['a', 'b', 'c', 'd'], [['a', 'b'], ['a', 'c'], ['a', 'd']]);
  assert.equal(impossible.matches.length, 0, 'no perfect matching exists when one team has no legal opponent');
  assert.equal(impossible.unmatched.length, 4);
  const avoidable = perfectMatching(['a', 'b', 'c', 'd'], [['a', 'b']]);
  assert.equal(avoidable.matches.length, 2);
  assert.ok(!avoidable.matches.some(pair => pair.includes('a') && pair.includes('b')));
  const odd = perfectMatching(['a', 'b', 'c', 'd', 'e']);
  assert.equal(odd.matches.length, 2);
  assert.equal(odd.unmatched.length, 1);
  assert.deepEqual(perfectMatching(['a', 'b']) , { matches: [['a', 'b']], unmatched: [] });
});

test('speaker-point bands summarise the scale honestly', () => {
  const bands = speakerPointDistribution([
    { ranks: ['alpha', 'beta'], speakerPoints: { alpha: 75, beta: 74 } },
    { ranks: ['beta', 'alpha'], speakerPoints: { alpha: 76, beta: 72 } },
  ]);
  assert.deepEqual(bands.map(band => band.label), ['72-74', '74-76', '76-78']);
  assert.equal(bands.reduce((sum, band) => sum + band.count, 0), 4);
  assert.equal(bands.find(band => band.label === '74-76')?.count, 2);
  assert.deepEqual(speakerPointDistribution([]), []);
  assert.deepEqual(speakerPointDistribution([{ ranks: ['alpha', 'beta'] }]), []);
});

test('ballot lines carry optional speaker points without changing ranks', () => {
  const ballots = parseBallotLines('alpha:76, beta (74), gamma\ncharlie; bravo');
  assert.deepEqual(ballots[0].ranks, ['alpha', 'beta', 'gamma']);
  assert.deepEqual(ballots[0].speakerPoints, { alpha: 76, beta: 74 });
  assert.equal(ballots[1].speakerPoints, undefined);
});

// ---- Round pairing engine: metadata, byes, judges, side balance and a ------
// ---- deterministic 250-tournament property sweep ---------------------------
// (Appended below the original suite on purpose: the existing tests are kept
// byte-for-byte and the new import sits with the new tests.)

import {
  judgeConflict, pairRound, positionDelta, recordPositions, ROOM_SIZE,
  type DebateFormat, type JudgeProfile, type PositionCounts, type TournamentBallot,
} from '../src/lib/tournament.ts';

test('standings carry team metadata without changing the tab order', () => {
  const roster: TournamentTeam[] = [
    { id: 'a', name: 'Alpha', institution: 'North', ironPerson: true },
    { id: 'b', name: 'Beta', club: 'South', swing: true },
    { id: 'c', name: 'Gamma', dropped: true },
    { id: 'd', name: 'Delta', lateEntry: true },
  ];
  const standings = computeStandings(roster, [{ ranks: ['b', 'a'], speakerPoints: { a: 75, b: 70 } }]);
  assert.deepEqual(standings.map(row => row.team).slice(0, 2), ['b', 'a']);
  assert.equal(standings.find(row => row.team === 'a')?.institution, 'North');
  assert.equal(standings.find(row => row.team === 'a')?.ironPerson, true);
  assert.equal(standings.find(row => row.team === 'b')?.swing, true);
  assert.equal(standings.find(row => row.team === 'c')?.dropped, true);
  assert.equal(standings.find(row => row.team === 'd')?.lateEntry, true);
  // No metadata means no extra keys at all - the historical row shape is exact.
  assert.deepEqual(computeStandings([{ id: 'x', name: 'X' }], []), [
    { team: 'x', name: 'X', wins: 0, points: 0, rankSum: 0, ballots: 0, opponents: [] },
  ]);
});

test('pairRound rotates the bye, records its round and never counts it as a win', () => {
  const roster: TournamentTeam[] = ['a', 'b', 'c', 'd', 'e'].map(id => ({ id, name: id.toUpperCase() }));
  const standings = computeStandings(roster, []);
  const first = pairRound(standings, { round: 1 });
  assert.equal(first.bye, 'e', 'the lowest-ranked team takes the first bye');
  assert.deepEqual(first.byes, [{ team: 'e', round: 1 }]);
  assert.deepEqual(first.byeHistory, { e: [1] });
  assert.equal(first.byeCountsAsWin, false);
  assert.equal(first.pairings.length, 2);
  assert.ok(!first.field.includes('e'), 'the bye is excluded from pairing');

  const sequence: string[] = [];
  let byes: Record<string, number[]> = {};
  for (let round = 1; round <= 6; round += 1) {
    const result = pairRound(standings, { round, byes });
    sequence.push(result.bye ?? '');
    byes = result.byeHistory;
  }
  assert.deepEqual(sequence, ['e', 'd', 'c', 'b', 'a', 'e'], 'every team gets a bye before any repeat');
});

test('swing teams fill missing seats, never take the bye, and can opt out', () => {
  const base: TournamentTeam[] = ['a', 'b', 'c', 'd', 'e'].map(id => ({ id, name: id.toUpperCase() }));
  const swing: TournamentTeam = { id: 'swing', name: 'Swing', swing: true };
  const filled = pairRound(computeStandings([...base, swing], []), { round: 1 });
  assert.equal(filled.bye, null);
  assert.equal(filled.pairings.length, 3);
  assert.ok(filled.field.includes('swing'));

  const noPullUp = pairRound(computeStandings([...base, swing], []), { round: 1, pullUp: false });
  assert.equal(noPullUp.bye, 'e');
  assert.ok(!noPullUp.field.includes('swing'));

  // An even field has no missing seat, so the swing stays out of the draw.
  const even = pairRound(computeStandings([...base.slice(0, 4), swing], []), { round: 1 });
  assert.equal(even.bye, null);
  assert.ok(!even.field.includes('swing'));
});

test('dropped teams are excluded and late entries join from the bottom', () => {
  const roster: TournamentTeam[] = [
    { id: 'a', name: 'Alpha' }, { id: 'b', name: 'Beta' }, { id: 'c', name: 'Gamma', dropped: true },
    { id: 'd', name: 'Delta' }, { id: 'late', name: 'Late', lateEntry: true },
  ];
  const result = pairRound(computeStandings(roster, []), { round: 3 });
  const seated = result.pairings.flatMap(room => room.teams);
  assert.equal(result.pairings.length, 2);
  assert.ok(!seated.includes('c'), 'a dropped team is never paired');
  assert.ok(!result.byes.some(bye => bye.team === 'c'));
  assert.ok(seated.includes('late'), 'a late entry is paired');
  assert.ok(result.pairings[result.pairings.length - 1].teams.includes('late'), 'late entries are paired from the bottom');
});

test('judges are seated only without a conflict and a room stays null when none is legal', () => {
  const roster: TournamentTeam[] = [
    { id: 'a', name: 'A', institution: 'North' }, { id: 'b', name: 'B', institution: 'North' },
    { id: 'c', name: 'C', institution: 'South' }, { id: 'd', name: 'D', institution: 'South' },
  ];
  const judges: JudgeProfile[] = [
    { id: 'j1', institution: 'North' },
    { id: 'j2', institution: 'South' },
    { id: 'j3', institution: 'East' },
    { id: 'j4', institution: 'East', judgedTeams: ['d'] },
  ];
  const result = pairRound(computeStandings(roster, []), { round: 1, judges });
  assert.equal(result.pairings.length, 2);
  for (const room of result.pairings) {
    if (room.judge === null) continue;
    const profile = judges.find(judge => judge.id === room.judge) as JudgeProfile;
    const roomTeams = room.teams.map(id => roster.find(team => team.id === id) as TournamentTeam);
    assert.equal(judgeConflict(profile, roomTeams), null);
  }
  const seated = result.pairings.map(room => room.judge).filter(Boolean);
  assert.equal(new Set(seated).size, seated.length, 'one panel per judge');

  const blocked = pairRound(computeStandings(roster.slice(0, 2), []), { round: 1, judges: [{ id: 'only', institution: 'North' }] });
  assert.deepEqual(blocked.pairings[0].judges, [null]);
  assert.equal(blocked.pairings[0].judge, null);
});

test('two-team side assignment keeps |Government - Opposition| <= 1', () => {
  const roster: TournamentTeam[] = ['a', 'b', 'c', 'd', 'e', 'f'].map(id => ({ id, name: id.toUpperCase() }));
  const standings = computeStandings(roster, []);
  let positions: Record<string, PositionCounts> = {};
  for (let round = 1; round <= 8; round += 1) {
    const result = pairRound(standings, { round, format: 'wsdc', positions });
    assert.equal(result.sideBalanced, true, `round ${round}: ${JSON.stringify(result.pairings)}`);
    for (const room of result.pairings) {
      assert.deepEqual(room.positions, ['Government', 'Opposition']);
      for (let index = 0; index < room.teams.length; index += 1) {
        const team = room.teams[index];
        positions[team] = recordPositions(positions[team], [room.positions[index]]);
      }
    }
  }
});

test('BP rooms seat OG/OO/CG/CO and balance each team\'s government delta', () => {
  const roster: TournamentTeam[] = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'].map(id => ({ id, name: id.toUpperCase() }));
  const standings = computeStandings(roster, []);
  let positions: Record<string, PositionCounts> = {};
  for (let round = 1; round <= 6; round += 1) {
    const result = pairRound(standings, { round, format: 'bp', positions });
    assert.equal(result.pairings.length, 2);
    for (const room of result.pairings) {
      assert.equal(room.teams.length, 4);
      assert.deepEqual([...room.positions].sort(), ['CG', 'CO', 'OG', 'OO']);
    }
    assert.equal(result.sideBalanced, true, `round ${round}`);
    for (const room of result.pairings) {
      for (let index = 0; index < room.teams.length; index += 1) {
        const team = room.teams[index];
        positions[team] = recordPositions(positions[team], [room.positions[index]]);
      }
    }
  }
  const odd = pairRound(computeStandings(roster.slice(0, 5), []), { round: 1, format: 'bp' });
  assert.equal(odd.byes.length, 1);
  assert.equal(odd.pairings.length, 1);
  assert.equal(odd.pairings[0].teams.length, 4);
});

test('the break bracket labels Octos -> Quarters -> Semis -> Finals as the field allows', () => {
  const ids = Array.from({ length: 16 }, (_, index) => `s${index + 1}`);
  assert.deepEqual(seedBracket(ids).map(round => round.label), ['Octo-finals', 'Quarter-finals', 'Semi-finals', 'Final']);
  assert.deepEqual(seedBracket(ids.slice(0, 8)).map(round => round.label), ['Quarter-finals', 'Semi-finals', 'Final']);
  assert.deepEqual(seedBracket(ids.slice(0, 4)).map(round => round.label), ['Semi-finals', 'Final']);
  assert.deepEqual(seedBracket(ids.slice(0, 2)).map(round => round.label), ['Final']);
});

/** Deterministic PRNG for the property sweep - never Math.random. */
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

test('property: 250 seeded tournaments keep every pairing invariant', () => {
  const random = mulberry32(0x51eed);
  const int = (minimum: number, maximum: number): number => minimum + Math.floor(random() * (maximum - minimum + 1));
  const pick = <T,>(items: readonly T[]): T => items[Math.floor(random() * items.length) % items.length];
  const shuffled = <T,>(items: readonly T[]): T[] => {
    const copy = [...items];
    for (let index = copy.length - 1; index > 0; index -= 1) {
      const swap = Math.floor(random() * (index + 1));
      [copy[index], copy[swap]] = [copy[swap], copy[index]];
    }
    return copy;
  };
  const formats: DebateFormat[] = ['bp', 'wsdc', 'pf', 'ld'];
  let repeatFreeChecked = 0;

  for (let iteration = 0; iteration < 250; iteration += 1) {
    const format = formats[iteration % formats.length];
    const roomSize = ROOM_SIZE[format];
    const teamCount = int(5, 64);
    const rounds = int(3, 7);
    const institutions = ['North', 'South', 'East', 'West'];
    const roster: TournamentTeam[] = Array.from({ length: teamCount }, (_, index) => {
      const team: TournamentTeam = { id: `t${index + 1}`, name: `Team ${index + 1}`, institution: pick(institutions) };
      if (index > 0 && random() < 0.08) team.ironPerson = true;
      if (index > 0 && random() < 0.05) team.swing = true;
      return team;
    });
    const lateJoinRound = new Map<string, number>();
    const dropRound = new Map<string, number>();
    for (const team of roster) {
      if (team.swing) continue;
      if (random() < 0.12) lateJoinRound.set(team.id, int(2, Math.max(2, rounds)));
      if (random() < 0.1) dropRound.set(team.id, int(2, Math.max(2, rounds)));
    }
    const entered = new Set(roster.filter(team => !lateJoinRound.has(team.id)).map(team => team.id));
    const dropped = new Set<string>();
    const judgePool: JudgeProfile[] = Array.from({ length: Math.max(6, Math.ceil(teamCount / roomSize) * 3) }, (_, index) => {
      const judge: JudgeProfile = { id: `j${index + 1}`, institution: index % 5 === 4 ? 'Neutral' : institutions[index % 4] };
      if (index % 11 === 7) judge.available = false;
      if (index % 6 === 5) judge.conflicts = [roster[index % roster.length].id];
      return judge;
    });

    let byes: Record<string, number[]> = {};
    let positions: Record<string, PositionCounts> = {};
    const ballots: TournamentBallot[] = [];
    const seenPairs = new Set<string>();
    const cumulativePoints = new Map<string, number>();
    const cumulativeWins = new Map<string, number>();
    let repeats = 0;
    let minimumActive = teamCount;

    for (let round = 1; round <= rounds; round += 1) {
      for (const [id, joinRound] of lateJoinRound) if (joinRound === round) entered.add(id);
      for (const [id, leaveRound] of dropRound) if (leaveRound === round) dropped.add(id);
      const active = roster.filter(team => entered.has(team.id) && !dropped.has(team.id));
      minimumActive = Math.min(minimumActive, active.length);
      const standings = computeStandings(roster, ballots).filter(row => entered.has(row.team));
      const teams = roster.map(team => ({ ...team, dropped: dropped.has(team.id), lateEntry: lateJoinRound.has(team.id) }));
      const result = pairRound(standings, { round, format, teams, positions, byes, judges: judgePool });

      // Shape, drops, judges and uniqueness.
      const seated = result.pairings.flatMap(room => room.teams);
      assert.equal(new Set(seated).size, seated.length, `${format} round ${round}: a team was paired twice`);
      for (const room of result.pairings) {
        assert.equal(room.teams.length, roomSize, `${format} round ${round}: room ${room.room} is not full`);
        for (const id of room.teams) assert.ok(!dropped.has(id), `${format} round ${round}: dropped team ${id} was paired`);
        for (const id of room.judges) {
          if (id === null) continue;
          const judge = judgePool.find(item => item.id === id) as JudgeProfile;
          const roomTeams = room.teams.map(team => roster.find(item => item.id === team) ?? { id: team, name: team });
          assert.equal(judgeConflict(judge, roomTeams), null, `${format} round ${round}: conflicted judge ${id}`);
        }
      }
      const seatedJudges = result.pairings.flatMap(room => room.judges).filter((id): id is string => id !== null);
      assert.equal(new Set(seatedJudges).size, seatedJudges.length, `${format} round ${round}: a judge sat twice`);

      // Byes: recorded, never a swing, never a dropped team, rotated.
      for (const record of result.byes) {
        assert.equal(record.round, round);
        assert.ok(!dropped.has(record.team), `${format} round ${round}: dropped team got a bye`);
        assert.ok(!roster.find(team => team.id === record.team)?.swing, `${format} round ${round}: swing got a bye`);
      }
      const candidates = roster.filter(team => entered.has(team.id) && !dropped.has(team.id) && !team.swing);
      const freshCandidates = candidates.filter(team => (byes[team.id]?.length ?? 0) === 0).length;
      const repeatedByes = result.byes.filter(record => (byes[record.team]?.length ?? 0) > 0).length;
      assert.ok(repeatedByes <= Math.max(0, result.byes.length - freshCandidates), `${format} round ${round}: a bye repeated while a fresh team existed`);

      // Seats and side balance.
      for (const room of result.pairings) {
        if (format === 'bp') assert.deepEqual([...room.positions].sort(), ['CG', 'CO', 'OG', 'OO']);
        else assert.deepEqual(room.positions, ['Government', 'Opposition']);
      }
      const nextPositions: Record<string, PositionCounts> = { ...positions };
      for (const room of result.pairings) {
        for (let index = 0; index < room.teams.length; index += 1) {
          const team = room.teams[index];
          nextPositions[team] = recordPositions(nextPositions[team], [room.positions[index]]);
        }
      }
      // A mid-tournament drop takes its side history with it, so the remaining
      // field can be mathematically unable to balance (more teams needing one
      // bench than there are seats for it). Assert full balance whenever the
      // field makes it possible, and a bounded worst case always.
      const fieldSigns = result.field.map(id => Math.sign(positionDelta(positions[id] ?? {})));
      const plusCount = fieldSigns.filter(sign => sign > 0).length;
      const minusCount = fieldSigns.filter(sign => sign < 0).length;
      const sideFeasible = plusCount <= result.field.length / 2 && minusCount <= result.field.length / 2;
      for (const [id, counts] of Object.entries(nextPositions)) {
        const delta = positionDelta(counts);
        if (sideFeasible) assert.ok(Math.abs(delta) <= 1, `iteration ${iteration}, ${format} round ${round}: ${id} has side delta ${delta}`);
        assert.ok(Math.abs(delta) <= 2, `iteration ${iteration}, ${format} round ${round}: ${id} has side delta ${delta}`);
      }
      positions = nextPositions;
      byes = result.byeHistory;

      // Ballots: random ranks and speaker points with deliberate ties.
      for (const room of result.pairings) {
        const ranks = shuffled(room.teams);
        const speakerPoints: Record<string, number> = {};
        for (const team of room.teams) speakerPoints[team] = Math.round((55 + random() * 30) * 2) / 2;
        if (room.teams.length > 1 && random() < 0.3) speakerPoints[room.teams[1]] = speakerPoints[room.teams[0]];
        ballots.push({ ranks, speakerPoints, round, room: room.room, judge: room.judge ?? undefined });
      }

      // Cumulative points and wins only ever grow.
      const tab = computeStandings(roster, ballots);
      for (const row of tab) {
        assert.ok(row.points + 1e-9 >= (cumulativePoints.get(row.team) ?? 0), `${format} round ${round}: speaker points decreased for ${row.team}`);
        assert.ok(row.wins >= (cumulativeWins.get(row.team) ?? 0), `${format} round ${round}: wins decreased for ${row.team}`);
        cumulativePoints.set(row.team, row.points);
        cumulativeWins.set(row.team, row.wins);
      }

      // Repeat matchups (iron-person and swing pairs are exempt by design).
      for (const room of result.pairings) {
        for (let first = 0; first < room.teams.length; first += 1) {
          for (let second = first + 1; second < room.teams.length; second += 1) {
            const a = room.teams[first];
            const b = room.teams[second];
            const key = [a, b].sort().join('~');
            const exempt = [a, b].some(id => {
              const team = roster.find(item => item.id === id);
              return team?.ironPerson === true || team?.swing === true;
            });
            if (seenPairs.has(key)) {
              if (!exempt) repeats += 1;
            } else {
              seenPairs.add(key);
            }
          }
        }
      }
    }

    // Zero repeat matchups when the field has honest slack: a greedy draw can
    // still paint itself into a corner in a tiny field (a global round-robin
    // schedule would be needed), so the check demands room to breathe.
    if (rounds * (roomSize - 1) * 2 <= Math.max(1, minimumActive - 1)) {
      repeatFreeChecked += 1;
      assert.equal(repeats, 0, `${iteration}: ${format}, ${teamCount} teams, ${rounds} rounds: ${repeats} repeat matchup(s)`);
    }

    // Power-paired break bracket labels.
    const activeAtEnd = roster.filter(team => entered.has(team.id) && !dropped.has(team.id)).length;
    if (activeAtEnd >= 2) {
      const breakSize = Math.min(16, 2 ** Math.floor(Math.log2(activeAtEnd)));
      const finalTab = computeStandings(roster, ballots).filter(row => !dropped.has(row.team));
      const bracket = seedBracket(finalTab.map(row => row.team).slice(0, breakSize));
      const expected = breakSize === 16 ? ['Octo-finals', 'Quarter-finals', 'Semi-finals', 'Final']
        : breakSize === 8 ? ['Quarter-finals', 'Semi-finals', 'Final']
          : breakSize === 4 ? ['Semi-finals', 'Final']
            : ['Final'];
      assert.deepEqual(bracket.map(item => item.label), expected);
    }
  }
  assert.ok(repeatFreeChecked > 50, `repeat-free feasibility was only checked in ${repeatFreeChecked} tournaments`);
});
