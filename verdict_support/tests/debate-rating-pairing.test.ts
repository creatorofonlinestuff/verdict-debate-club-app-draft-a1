import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  createInitialTeamRating, pairBpPowerRound, predictBpRoomExpectations,
  solveHungarianAssignment, updateBpRoomRatings, updateTwoTeamRating,
  type TeamRatingState,
} from '../src/lib/debateMath/debateRatingAndPairing.ts';

const team = (id: string, overrides: Partial<TeamRatingState> = {}): TeamRatingState => ({
  ...createInitialTeamRating(id),
  ...overrides,
});

const ratingsOf = (teams: TeamRatingState[]): Map<string, TeamRatingState> => new Map(teams.map(entry => [entry.teamId, entry]));

test('BP room expectations normalise and order by strength', () => {
  const room = [
    team('strong', { mu: 1750 }), team('upper', { mu: 1600 }),
    team('lower', { mu: 1400 }), team('weak', { mu: 1250 }),
  ];
  const odds = predictBpRoomExpectations(room);
  const order = ['strong', 'upper', 'lower', 'weak'];
  const firstMass = order.reduce((sum, id) => sum + odds[id].firstPlaceProb, 0);
  const pointMass = order.reduce((sum, id) => sum + odds[id].expectedPoints, 0);
  assert.ok(Math.abs(firstMass - 1) < 1e-9, `first-place mass ${firstMass}`);
  assert.ok(Math.abs(pointMass - 6) < 1e-9, `points mass ${pointMass}`);
  for (let index = 1; index < order.length; index += 1) {
    assert.ok(odds[order[index - 1]].firstPlaceProb > odds[order[index]].firstPlaceProb);
    assert.ok(odds[order[index - 1]].expectedPoints > odds[order[index]].expectedPoints);
  }

  const even = predictBpRoomExpectations(['a', 'b', 'c', 'd'].map(id => team(id)));
  for (const id of ['a', 'b', 'c', 'd']) {
    assert.ok(Math.abs(even[id].firstPlaceProb - 0.25) < 1e-12);
    assert.ok(Math.abs(even[id].expectedPoints - 1.5) < 1e-12);
  }
  assert.deepEqual(predictBpRoomExpectations([team('a'), team('b'), team('c')]), {});
});

test('BP update rewards the winner, punishes the last and records history', () => {
  const ratings = ratingsOf(['a', 'b', 'c', 'd'].map(id => team(id)));
  const updated = updateBpRoomRatings(
    ratings,
    { ranking: ['a', 'b', 'c', 'd'] },
    { a: 'OG', b: 'OO', c: 'CG', d: 'CO' },
  );
  const top = updated.get('a') as TeamRatingState;
  const last = updated.get('d') as TeamRatingState;
  assert.ok(top.mu > 1500, `winner mu ${top.mu}`);
  assert.ok(last.mu < 1500, `last mu ${last.mu}`);
  assert.ok(top.sigma < 250 && last.sigma < 250, 'both sigmas must shrink');
  assert.ok(top.sigma >= 45 && last.sigma >= 45, 'sigma floor');
  assert.equal(top.roundsPlayed, 1);
  assert.deepEqual(top.bpPositionCounts, { OG: 1, OO: 0, CG: 0, CO: 0 });
  assert.deepEqual(last.bpPositionCounts, { OG: 0, OO: 0, CG: 0, CO: 1 });
  assert.deepEqual(top.pastOpponentIds, ['b', 'c', 'd']);
  assert.equal((ratings.get('a') as TeamRatingState).mu, 1500, 'input map must not mutate');
  for (const state of updated.values()) {
    assert.ok(Number.isFinite(state.mu) && Number.isFinite(state.sigma));
  }
});

test('BP update ignores unknown ids without producing NaN', () => {
  const ratings = ratingsOf([team('a'), team('b')]);
  const updated = updateBpRoomRatings(ratings, { ranking: ['ghost', 'a', 'b', 'a'] });
  assert.equal(updated.size, 2);
  assert.equal((updated.get('a') as TeamRatingState).roundsPlayed, 1);
  assert.deepEqual((updated.get('a') as TeamRatingState).pastOpponentIds, ['b']);
  for (const state of updated.values()) {
    assert.ok(Number.isFinite(state.mu) && Number.isFinite(state.sigma));
  }
});

test('BP sigma never falls below the floor', () => {
  let ratings = ratingsOf(['a', 'b', 'c', 'd'].map(id => team(id)));
  for (let index = 0; index < 200; index += 1) {
    ratings = updateBpRoomRatings(ratings, { ranking: ['a', 'b', 'c', 'd'] });
  }
  for (const state of ratings.values()) assert.ok(state.sigma >= 45, `sigma ${state.sigma}`);
});

test('two-team update moves the winner up and the loser down', () => {
  const ratings = ratingsOf([team('a'), team('b')]);
  const after = updateTwoTeamRating(ratings, { teamAId: 'a', teamBId: 'b' });
  assert.ok((after.get('a') as TeamRatingState).mu > 1500);
  assert.ok((after.get('b') as TeamRatingState).mu < 1500);
  assert.ok((after.get('a') as TeamRatingState).sigma < 250);
  assert.ok((after.get('b') as TeamRatingState).sigma < 250);
  assert.deepEqual((after.get('a') as TeamRatingState).pastOpponentIds, ['b']);

  const drawn = updateTwoTeamRating(ratings, { teamAId: 'a', teamBId: 'b', outcome: 'draw' });
  assert.ok(Math.abs((drawn.get('a') as TeamRatingState).mu - 1500) < 1e-9);
  assert.ok((drawn.get('a') as TeamRatingState).sigma < 250);

  const lopsided = ratingsOf([team('a', { mu: 1700 }), team('b')]);
  const draw = updateTwoTeamRating(lopsided, { teamAId: 'a', teamBId: 'b', outcome: 'draw' });
  assert.ok((draw.get('a') as TeamRatingState).mu < 1700);
  assert.ok((draw.get('b') as TeamRatingState).mu > 1500);
});

test('Hungarian solver finds the known optimal 4x4 assignment', () => {
  const matrix = [
    [9, 2, 7, 8],
    [6, 4, 3, 7],
    [5, 8, 1, 8],
    [7, 6, 9, 4],
  ];
  const assignment = solveHungarianAssignment(matrix);
  assert.deepEqual(assignment, [1, 0, 2, 3]);
  const total = assignment.reduce((sum, column, row) => sum + matrix[row][column], 0);
  assert.equal(total, 13);
  assert.deepEqual(solveHungarianAssignment([]), []);
  assert.deepEqual(solveHungarianAssignment([[1, 2], [3]]), [1, 0]);
});

test('pairing avoids a same-club and a repeat-opponent collision', () => {
  const field = [
    team('t1', { clubId: 'alpha' }), team('t2', { clubId: 'alpha' }),
    team('t3', { clubId: 'c3' }), team('t4', { clubId: 'c4', pastOpponentIds: ['t3'] }),
    team('t5', { clubId: 'c5' }), team('t6', { clubId: 'c6' }),
    team('t7', { clubId: 'c7' }), team('t8', { clubId: 'c8' }),
  ];
  const points = { t1: 8, t2: 7, t3: 6, t4: 5, t5: 4, t6: 3, t7: 2, t8: 1 };
  const rooms = pairBpPowerRound(field, points);
  assert.equal(rooms.length, 2);
  const byId = new Map(field.map(entry => [entry.teamId, entry]));
  for (const room of rooms) {
    const ids = Object.keys(room.positions);
    assert.equal(ids.length, 4);
    for (let first = 0; first < ids.length; first += 1) {
      for (let second = first + 1; second < ids.length; second += 1) {
        const left = byId.get(ids[first]) as TeamRatingState;
        const right = byId.get(ids[second]) as TeamRatingState;
        assert.notEqual(left.clubId, right.clubId, `${left.teamId}/${right.teamId} share a club`);
        assert.ok(
          !left.pastOpponentIds.includes(right.teamId) && !right.pastOpponentIds.includes(left.teamId),
          `${left.teamId}/${right.teamId} already met`,
        );
      }
    }
  }
});

test('a team that has spoken OG twice is not seated OG again', () => {
  const field = [
    team('veteran', { bpPositionCounts: { OG: 2, OO: 0, CG: 0, CO: 0 } }),
    team('b'), team('c'), team('d'),
  ];
  const rooms = pairBpPowerRound(field, {});
  assert.equal(rooms.length, 1);
  assert.notEqual(rooms[0].positions.veteran, 'OG');
  assert.equal(new Set(Object.values(rooms[0].positions)).size, 4);
});

test('pairing is deterministic under input shuffles', () => {
  const field = [
    team('t1', { clubId: 'alpha' }), team('t2', { clubId: 'alpha' }),
    team('t3', { clubId: 'c3' }), team('t4', { clubId: 'c4', pastOpponentIds: ['t3'] }),
    team('t5', { clubId: 'beta' }), team('t6', { clubId: 'beta' }),
    team('t7', { clubId: 'c7' }), team('t8', { clubId: 'c8' }),
  ];
  const points = { t1: 8, t2: 7, t3: 6, t4: 5, t5: 4, t6: 3, t7: 2, t8: 1 };
  const baseline = pairBpPowerRound(field, points);
  const shuffled = [field[4], field[2], field[7], field[0], field[5], field[3], field[1], field[6]];
  assert.deepEqual(pairBpPowerRound(shuffled, points), baseline);
  assert.deepEqual(pairBpPowerRound(field, points), baseline);
});

test('a field that is not a positive multiple of four returns no rooms', () => {
  assert.deepEqual(pairBpPowerRound(['a', 'b', 'c', 'd', 'e', 'f'].map(id => team(id)), {}), []);
  assert.deepEqual(pairBpPowerRound([], {}), []);
});
