import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  ARENA_FORMAT_IDS, arenaStandings, bellsBetween, formatClock, generateRoomCode, getArenaFormat, isProtectedWindow,
  normalizeSpeakerScore, protectedSecondsLeft, roomCodeFromPath, updateArenaRatings, type ArenaFormat, type ArenaResult,
} from '../src/lib/arena.ts';
import { newGlickoRating } from '../src/lib/tournament.ts';

test('clock formatting handles overtime', () => {
  assert.equal(formatClock(480), '8:00');
  assert.equal(formatClock(59), '0:59');
  assert.equal(formatClock(0), '0:00');
  assert.equal(formatClock(-30), '-0:30');
});

test('all six arena formats are available with segments', () => {
  for (const id of ARENA_FORMAT_IDS) {
    const format = getArenaFormat(id);
    assert.equal(format.id, id);
    assert.ok(format.segments.length > 0, `${id} has no segments`);
    for (const segment of format.segments) assert.ok(segment.durationSeconds > 0);
  }
});

test('protected time counts down only inside the opening window', () => {
  const segment = { name: 'Speech', durationSeconds: 480, protectedTimeSeconds: 60, poiAllowed: true, poiCloseBeforeEndSeconds: 60 };
  assert.equal(protectedSecondsLeft(segment, 480), 60);
  assert.equal(protectedSecondsLeft(segment, 450), 30);
  assert.equal(protectedSecondsLeft(segment, 420), 0);
  assert.equal(isProtectedWindow(segment, 430), true);
  assert.equal(isProtectedWindow(segment, 400), false);
});

test('bell cues fire exactly once when thresholds are crossed', () => {
  const segment: ArenaFormat['segments'][number] = { name: 'Speech', durationSeconds: 480, protectedTimeSeconds: 60, poiAllowed: true, poiCloseBeforeEndSeconds: 60 };
  assert.deepEqual(bellsBetween(segment, 421, 419), ['protected-end']);
  assert.deepEqual(bellsBetween(segment, 61, 59), ['one-minute']);
  assert.deepEqual(bellsBetween(segment, 1, -1), ['time']);
  assert.deepEqual(bellsBetween(segment, -29, -31), ['grace']);
  assert.deepEqual(bellsBetween(segment, 100, 99), []);
});

test('room codes round-trip through the arena route', () => {
  assert.equal(roomCodeFromPath('/arena/ab12cd'), 'AB12CD');
  assert.equal(roomCodeFromPath('/arena/AB-12/'), 'AB-12');
  assert.equal(roomCodeFromPath('/arena/'), null);
  assert.equal(roomCodeFromPath('/workspace'), null);
  const code = generateRoomCode(() => 0.42);
  assert.match(code, /^[A-Z0-9]{6}$/);
});

test('Glicko-2 ratings move in the expected direction', () => {
  const start = { alpha: newGlickoRating(), beta: newGlickoRating() };
  const results: ArenaResult[] = [{ round: 1, teamA: 'alpha', teamB: 'beta', winner: 'A' }];
  const next = updateArenaRatings(start, results);
  assert.ok(next.alpha.rating > 1500, 'winner rises');
  assert.ok(next.beta.rating < 1500, 'loser falls');
  assert.ok(next.alpha.deviation < 350, 'deviation shrinks with evidence');
});

test('standings sort by points then rating', () => {
  const teams = [{ id: 'alpha', name: 'Alpha' }, { id: 'beta', name: 'Beta' }, { id: 'gamma', name: 'Gamma' }];
  const results: ArenaResult[] = [
    { round: 1, teamA: 'alpha', teamB: 'beta', winner: 'A' },
    { round: 2, teamA: 'beta', teamB: 'gamma', winner: 'B' },
    { round: 3, teamA: 'alpha', teamB: 'gamma', winner: 'draw' },
  ];
  const ratings = updateArenaRatings({}, results);
  const standings = arenaStandings(teams, results, ratings);
  assert.equal(standings[0].team, 'alpha');
  assert.equal(standings.find(row => row.team === 'gamma')!.wins, 1);
  assert.equal(standings.find(row => row.team === 'gamma')!.draws, 1);
  assert.equal(standings.reduce((sum, row) => sum + row.played, 0), 6);
});

test('speaker scores stay inside the 60-100 band', () => {
  assert.equal(normalizeSpeakerScore(75), 75);
  assert.equal(normalizeSpeakerScore(120), 100);
  assert.equal(normalizeSpeakerScore(-5), 60);
  assert.equal(normalizeSpeakerScore('not a number'), 75);
});
