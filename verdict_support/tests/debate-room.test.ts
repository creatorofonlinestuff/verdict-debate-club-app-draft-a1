import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  applyRoomAction,
  createRoomTimerState,
  getFormatConfig,
  normalizeFormatId,
  parseRoomTimerState,
  timerSnapshot,
} from '../shared/debate-formats.js';

const T0 = 1_000_000;

function started(formatId = 'wsdc', at = T0) {
  return applyRoomAction(createRoomTimerState(formatId), 'start', at);
}

test('format aliases resolve to the official rulesets', () => {
  assert.equal(normalizeFormatId('WSDC'), 'wsdc');
  assert.equal(normalizeFormatId('World Schools'), 'wsdc');
  assert.equal(normalizeFormatId('British Parliamentary'), 'bp');
  assert.equal(normalizeFormatId('BP'), 'bp');
  assert.equal(normalizeFormatId('Public Forum'), 'pf');
  assert.equal(normalizeFormatId('Lincoln-Douglas'), 'ld');
  assert.equal(normalizeFormatId('something else'), 'classroom');
  assert.equal(getFormatConfig('World Schools').segments.length, 8);
  assert.equal(getFormatConfig('British Parliamentary').segments.length, 6);
  assert.equal(getFormatConfig('British Parliamentary').teams, 4);
  assert.equal(getFormatConfig('Public Forum').segments.length, 11);
});

test('POI window opens after protected time and closes before the end of the speech', () => {
  const state = started('wsdc');
  assert.equal(timerSnapshot(state, T0 + 30_000).poiWindowOpen, false);
  assert.equal(timerSnapshot(state, T0 + 60_000).poiWindowOpen, true);
  assert.equal(timerSnapshot(state, T0 + 90_000).poiWindowOpen, true);
  assert.equal(timerSnapshot(state, T0 + (480 - 60) * 1000).poiWindowOpen, false);
  const paused = applyRoomAction(state, 'pause', T0 + 90_000);
  assert.equal(timerSnapshot(paused, T0 + 90_000).poiWindowOpen, false);
});

test('reply speeches never accept points of information', () => {
  let state = started('wsdc');
  for (let index = 0; index < 6; index += 1) state = applyRoomAction(state, 'next', T0);
  state = applyRoomAction(state, 'start', T0);
  const snapshot = timerSnapshot(state, T0 + 120_000);
  assert.match(snapshot.segmentName, /Reply/);
  assert.equal(snapshot.poiAllowed, false);
  assert.equal(snapshot.poiWindowOpen, false);
});

test('timer transitions are deterministic and reject illegal state changes', () => {
  const idle = createRoomTimerState('bp');
  assert.throws(() => applyRoomAction(idle, 'pause', T0), (error: Error & { status?: number }) => error.status === 409);
  assert.throws(() => applyRoomAction(idle, 'resume', T0), (error: Error & { status?: number }) => error.status === 409);
  assert.throws(() => applyRoomAction(idle, 'previous', T0), (error: Error & { status?: number }) => error.status === 409);
  assert.throws(() => applyRoomAction(idle, 'hack', T0), (error: Error & { status?: number }) => error.status === 400);

  const running = applyRoomAction(idle, 'start', T0);
  assert.equal(timerSnapshot(running, T0 + 61_000).elapsedMs, 61_000);
  const paused = applyRoomAction(running, 'pause', T0 + 61_000);
  assert.equal(timerSnapshot(paused, T0 + 500_000).elapsedMs, 61_000);
  const resumed = applyRoomAction(paused, 'resume', T0 + 500_000);
  assert.equal(timerSnapshot(resumed, T0 + 505_000).elapsedMs, 66_000);

  const next = applyRoomAction(resumed, 'next', T0 + 505_000);
  assert.equal(next.segmentIndex, 1);
  assert.equal(next.timer.phase, 'idle');
  assert.equal(timerSnapshot(next, T0 + 505_000).elapsedMs, 0);
  const previous = applyRoomAction(next, 'previous', T0 + 505_000);
  assert.equal(previous.segmentIndex, 0);

  const finished = applyRoomAction(resumed, 'finish', T0 + 505_000);
  assert.equal(finished.timer.phase, 'finished');
  assert.throws(() => applyRoomAction(finished, 'start', T0 + 505_000), (error: Error & { status?: number }) => error.status === 409);
});

test('the last speech cannot be advanced past and reset clears prep', () => {
  let state = started('classroom');
  state = applyRoomAction(state, 'next', T0);
  state = applyRoomAction(state, 'next', T0);
  assert.throws(() => applyRoomAction(state, 'next', T0), (error: Error & { status?: number }) => error.status === 409);
  state = applyRoomAction(state, 'prep-start', T0);
  const reset = applyRoomAction(state, 'reset', T0);
  assert.equal(reset.segmentIndex, 0);
  assert.equal(reset.prep.phase, 'idle');
  assert.equal(reset.prep.elapsedMs, 0);
});

test('prep countdown pauses, resumes and clamps at zero', () => {
  const startedPrep = applyRoomAction(createRoomTimerState('wsdc'), 'prep-start', T0);
  assert.equal(timerSnapshot(startedPrep, T0 + 60_000).prep.remainingMs, 540_000);
  const paused = applyRoomAction(startedPrep, 'prep-pause', T0 + 60_000);
  assert.equal(timerSnapshot(paused, T0 + 300_000).prep.remainingMs, 540_000);
  const resumed = applyRoomAction(paused, 'prep-resume', T0 + 300_000);
  const expired = timerSnapshot(resumed, T0 + 900_000).prep;
  assert.equal(expired.remainingMs, 0);
  assert.equal(expired.overtimeMs, 60_000);
  assert.equal(timerSnapshot(applyRoomAction(resumed, 'prep-reset', T0), T0).prep.remainingMs, 600_000);
  assert.equal(timerSnapshot(createRoomTimerState('bp'), T0).prep.remainingMs, 900_000);
});

test('persisted state is validated defensively', () => {
  const valid = applyRoomAction(started('bp'), 'pause', T0 + 10_000);
  assert.deepEqual(parseRoomTimerState(JSON.stringify(valid), 'bp'), valid);
  assert.deepEqual(parseRoomTimerState('not json', 'bp'), createRoomTimerState('bp'));
  assert.deepEqual(parseRoomTimerState(JSON.stringify(valid), 'wsdc'), createRoomTimerState('wsdc'));
  assert.deepEqual(parseRoomTimerState(JSON.stringify({ ...valid, segmentIndex: 99 }), 'bp'), createRoomTimerState('bp'));
  assert.deepEqual(parseRoomTimerState(JSON.stringify({ ...valid, timer: { ...valid.timer, runningSince: 'x' } }), 'bp'), createRoomTimerState('bp'));
});

test('snapshots derive entirely from server time so clients cannot drift', () => {
  const state = started('wsdc');
  const first = timerSnapshot(state, T0 + 50_000);
  const second = timerSnapshot(state, T0 + 50_001);
  assert.equal(first.remainingMs, 480_000 - 50_000);
  assert.equal(second.remainingMs, first.remainingMs - 1);
  assert.deepEqual(timerSnapshot(state, T0 + 50_000), first);
  assert.equal(first.serverTime, T0 + 50_000);
});
