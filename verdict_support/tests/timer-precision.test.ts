import assert from 'node:assert/strict';
import { test } from 'node:test';
import { applyRoomAction, createRoomTimerState, timerSnapshot } from '../shared/debate-formats.js';
import { timekeeperCue } from '../src/lib/speech/live.ts';

test('a backgrounded tab cannot accumulate timer drift: elapsed is anchored to timestamps', () => {
  let state = createRoomTimerState('bp');
  state = applyRoomAction(state, 'start', 1_000);
  // The tab was throttled for 90 seconds: one late snapshot must still read 90s,
  // not the number of interval ticks that happened to fire.
  assert.equal(timerSnapshot(state, 91_000).elapsedMs, 90_000);
  // Resume after a pause keeps the accumulated total.
  state = applyRoomAction(state, 'pause', 91_000);
  state = applyRoomAction(state, 'resume', 120_000);
  assert.equal(timerSnapshot(state, 150_000).elapsedMs, 120_000);
  assert.ok(Math.abs(timerSnapshot(state, 150_000).elapsedMs - 120_000) < 150);
});

test('BP bell checkpoints fall at protected time, one minute and time', () => {
  let state = createRoomTimerState('bp');
  state = applyRoomAction(state, 'start', 0);
  const at = seconds => timerSnapshot(state, seconds * 1_000);
  assert.equal(at(59).protectedRemainingMs > 0, true);
  assert.equal(at(60).protectedRemainingMs, 0);
  assert.equal(at(360).remainingMs, 60_000);
  assert.equal(at(420).remainingMs, 0);
  assert.equal(at(435).overtimeMs, 15_000);
  assert.match(timekeeperCue('protected-end'), /open/i);
  assert.match(timekeeperCue('one-minute'), /One minute/);
  assert.match(timekeeperCue('time'), /Time/);
  assert.match(timekeeperCue('grace', 15), /15 seconds/);
});
