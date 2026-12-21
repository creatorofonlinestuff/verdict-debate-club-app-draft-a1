import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  GRACE_SECONDS, addTime, createTimer, formatClock, goToSegment, nextSegment, pauseTimer,
  snapshot, startTimer, tick,
} from '../src/lib/timer.ts';

const segment = { name: 'Speech', durationSeconds: 480, protectedTimeSeconds: 60, poiAllowed: true, poiCloseBeforeEndSeconds: 60 };
const make = () => createTimer([segment, { ...segment, name: 'Reply', durationSeconds: 240, poiAllowed: false }]);

test('a fresh timer starts paused at the first segment', () => {
  const timer = make();
  const view = snapshot(timer, 0);
  assert.equal(view.remainingSeconds, 480);
  assert.equal(view.phase, 'protected');
  assert.equal(view.poiWindow, 'closed');
  assert.equal(timer.running, false);
});

test('the clock is wall-clock based: it catches up after a long gap', () => {
  const start = 1_000_000;
  const timer = startTimer(make(), start);
  const view = snapshot(timer, start + 65_000);
  assert.equal(view.remainingSeconds, 415);
  assert.equal(view.poiWindow, 'open');
});

test('bells are edge-triggered exactly once', () => {
  const start = 0;
  let timer = startTimer(make(), start);
  const protectedEnd = tick(timer, 61_000);
  assert.deepEqual(protectedEnd.bells, ['protected-end', 'poi-open']);
  timer = protectedEnd.state;
  const again = tick(timer, 62_000);
  assert.deepEqual(again.bells, []);
  const oneMinute = tick(again.state, 421_000);
  assert.deepEqual(oneMinute.bells, ['one-minute', 'poi-closed']);
  const time = tick(oneMinute.state, 481_000);
  assert.deepEqual(time.bells, ['time']);
  const grace = tick(time.state, 481_000 + GRACE_SECONDS * 1000);
  assert.deepEqual(grace.bells, ['grace']);
  assert.equal(grace.state.running, false, 'grace expiry stops the clock');
});

test('pause freezes the remaining time and addTime shifts it', () => {
  const start = 0;
  const running = startTimer(make(), start);
  const paused = pauseTimer(running, 60_000);
  assert.equal(paused.running, false);
  assert.equal(snapshot(paused, 999_999).remainingSeconds, 420);
  const more = addTime(paused, 30, 999_999);
  assert.equal(snapshot(more, 999_999).remainingSeconds, 450);
});

test('segment navigation resets the clock and the bell ledger', () => {
  const timer = nextSegment(startTimer(make(), 0), 1_000);
  assert.equal(timer.segmentIndex, 1);
  assert.equal(timer.remainingSeconds, 240);
  assert.deepEqual(timer.rung, []);
  const back = goToSegment(timer, 0);
  assert.equal(back.remainingSeconds, 480);
});

test('state survives a JSON round trip (offline persistence)', () => {
  const timer = startTimer(make(), 0);
  const restored = JSON.parse(JSON.stringify(timer)) as typeof timer;
  assert.deepEqual(snapshot(restored, 30_000), snapshot(timer, 30_000));
});

test('formatClock renders mm:ss and overrun', () => {
  assert.equal(formatClock(135), '02:15');
  assert.equal(formatClock(0, 7), '+00:07');
  assert.equal(formatClock(59.6), '01:00');
});
