import assert from 'node:assert/strict';
import { test } from 'node:test';
import { anchorClock, correctedNow, driftMs, formatRemaining, overrunMs, remainingMs } from '../src/lib/monotonic.ts';

test('a wall-clock jump does not move the speech clock', () => {
  const anchor = anchorClock(61_000, 1_000, 50);
  // One real second later the wall clock jumped forward five seconds.
  const epoch = 6_000;
  const mono = 1_050;
  assert.equal(correctedNow(anchor, epoch, mono), 2_000);
  assert.equal(remainingMs(anchor, epoch, mono), 59_000);
  assert.equal(driftMs(anchor, epoch, mono), 4_000);
});

test('a backward wall-clock step does not extend the speech', () => {
  const anchor = anchorClock(61_000, 1_000, 50);
  const epoch = 500;
  const mono = 1_050;
  assert.equal(remainingMs(anchor, epoch, mono), 59_000);
  assert.equal(driftMs(anchor, epoch, mono), -1_500);
});

test('remaining time is non-increasing as the monotonic clock advances, whatever the wall clock does', () => {
  const anchor = anchorClock(10_000, 0, 0);
  let previous = Infinity;
  const wall = [0, 5_000, 2_000, 8_000, 1_000, 12_000];
  for (let index = 0; index < wall.length; index += 1) {
    const remaining = remainingMs(anchor, wall[index], index * 1_000);
    assert.ok(remaining <= previous, `${remaining} > ${previous}`);
    previous = remaining;
  }
});

test('overrun starts only after the deadline', () => {
  const anchor = anchorClock(1_000, 0, 0);
  assert.equal(overrunMs(anchor, 999, 999), 0);
  assert.equal(overrunMs(anchor, 0, 1_500), 500);
});

test('formatRemaining renders mm:ss', () => {
  assert.equal(formatRemaining(0), '00:00');
  assert.equal(formatRemaining(65_000), '01:05');
  assert.equal(formatRemaining(480_000), '08:00');
});
