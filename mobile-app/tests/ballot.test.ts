import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ballotTotal, ballotValid, createBallot, moveRanking, setRubricScore, setSpeakerPoint } from '../src/lib/ballot.ts';

test('a new ballot ranks every alias and starts with a full rubric', () => {
  const ballot = createBallot('R1', 'Judge A', ['Debater-A1', 'Debater-B2']);
  assert.deepEqual(ballot.rankings, ['Debater-A1', 'Debater-B2']);
  assert.equal(ballotTotal(ballot), 63);
  assert.equal(ballotValid(ballot).ok, true);
});

test('ranking moves swap neighbours and clamp at the ends', () => {
  const ballot = createBallot('R1', 'Judge A', ['A', 'B', 'C']);
  assert.deepEqual(moveRanking(ballot, 'C', -1).rankings, ['A', 'C', 'B']);
  assert.deepEqual(moveRanking(ballot, 'A', -1).rankings, ['A', 'B', 'C']);
  assert.deepEqual(moveRanking(ballot, 'C', 1).rankings, ['A', 'B', 'C']);
});

test('speaker points and rubric scores clamp to their ranges', () => {
  const ballot = createBallot('R1', 'Judge A', ['A']);
  assert.equal(setSpeakerPoint(ballot, 'A', 120).speakerPoints.A, 100);
  assert.equal(setSpeakerPoint(ballot, 'A', -5).speakerPoints.A, 0);
  assert.equal(setSpeakerPoint(ballot, 'A', 77.3).speakerPoints.A, 77.5);
  assert.equal(setRubricScore(ballot, 'matter', 99).rubric.matter, 30);
  assert.equal(setRubricScore(ballot, 'method', -2).rubric.method, 0);
});

test('a submitted ballot cannot be submitted twice', () => {
  const ballot = { ...createBallot('R1', 'Judge A', ['A']), submittedAt: '2026-01-01T00:00:00Z' };
  const validity = ballotValid(ballot);
  assert.equal(validity.ok, false);
  assert.match(validity.errors.join(' '), /already locked/i);
});
