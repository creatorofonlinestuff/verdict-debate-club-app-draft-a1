import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  computeElapsedMs, computeRemainingSeconds, displaySecond, elapsedWithMonotonic, estimateServerOffset, isPoiOpen, pauseTimer, poiWindow, rebase, remainingWithMonotonic,
  resumeTimer, serverTimeAt, startTimer,
} from '../src/lib/club/timerSync.ts';

const SERVER = 1_700_000_000_000;

test('elapsed time advances on the monotonic clock and never goes backwards', () => {
  const timer = startTimer({ serverNowMs: SERVER, speakerId: 'seat-prop', maxSeconds: 420, monotonicNowMs: 1_000 });
  assert.equal(elapsedWithMonotonic(timer, 1_000), 0);
  assert.equal(elapsedWithMonotonic(timer, 5_000), 4_000);
  assert.equal(elapsedWithMonotonic(timer, 500), 0, 'a backwards reading cannot rewind the timer');
  assert.equal(remainingWithMonotonic(timer, 5_000), 416_000);
});

test('pause banks the elapsed time and resume continues from it', () => {
  let timer = startTimer({ serverNowMs: SERVER, speakerId: 'seat-prop', maxSeconds: 420, monotonicNowMs: 0 });
  timer = { ...timer, monoAtAnchorMs: 0 };
  assert.equal(elapsedWithMonotonic(timer, 4_000), 4_000);
  const paused = pauseTimer(timer, 4_000, SERVER + 4_000);
  assert.equal(paused.anchor.running, false);
  assert.equal(paused.anchor.elapsedAtAnchorMs, 4_000);
  assert.equal(elapsedWithMonotonic(paused, 9_000), 4_000, 'a paused clock ignores monotonic time');
  const resumed = resumeTimer(paused, 9_000, SERVER + 9_000);
  assert.equal(resumed.anchor.running, true);
  assert.equal(elapsedWithMonotonic(resumed, 10_000), 5_000);
});

test('rebase clamps hostile anchors instead of producing a negative clock', () => {
  const timer = startTimer({ serverNowMs: SERVER, speakerId: 'seat-prop', maxSeconds: 420, monotonicNowMs: 0 });
  const rebased = rebase(timer, { ...timer.anchor, elapsedAtAnchorMs: -5_000 }, -100);
  assert.equal(rebased.anchor.elapsedAtAnchorMs, 0);
  assert.equal(rebased.monoAtAnchorMs, 0);
  assert.equal(elapsedWithMonotonic(rebased, 1_000), 1_000);
});

test('the offset estimate favours the lowest-RTT sample and tolerates junk', () => {
  assert.deepEqual(estimateServerOffset([]), { offsetMs: 0, rttMs: 0 });
  const one = estimateServerOffset([{ sentAtMs: 1_000, receivedAtMs: 1_200, serverMs: 5_000 }]);
  assert.deepEqual(one, { offsetMs: 3_900, rttMs: 200 });
  const skewed = estimateServerOffset([
    { sentAtMs: 1_000, receivedAtMs: 3_000, serverMs: 9_000 }, // 2s RTT, distorted
    { sentAtMs: 1_000, receivedAtMs: 1_100, serverMs: 5_000 }, // 100ms RTT, trustworthy
  ]);
  assert.deepEqual(skewed, { offsetMs: 3_950, rttMs: 100 });
  const junk = estimateServerOffset([{ sentAtMs: Number.NaN, receivedAtMs: 1, serverMs: 2 }]);
  assert.deepEqual(junk, { offsetMs: 0, rttMs: 0 });
});

test('two devices with a 5s wall-clock skew agree within 50ms', () => {
  const rtt = 120;
  const serverAtPing = SERVER + 60;
  const device = (skewMs: number) => {
    const sent = SERVER + skewMs;
    const received = sent + rtt;
    const { offsetMs } = estimateServerOffset([{ sentAtMs: sent, receivedAtMs: received, serverMs: serverAtPing }]);
    const anchorServer = sent + offsetMs; // what the device believes "now" is
    return serverTimeAt(0, 0, anchorServer);
  };
  assert.ok(Math.abs(device(-5_000) - device(5_000)) <= 50);
});

test('the countdown second is stable across sub-second ticks', () => {
  const timer = startTimer({ serverNowMs: SERVER, speakerId: 'seat-prop', maxSeconds: 420, monotonicNowMs: 0 });
  assert.equal(displaySecond(timer, 0), 420);
  assert.equal(displaySecond(timer, 500), 420);
  assert.equal(displaySecond(timer, 1_000), 419);
  assert.equal(displaySecond(timer, 420_500), 0);
});

test('computeRemainingSeconds maps a skewed device clock onto the shared anchor', () => {
  const anchor = { anchorServerMs: SERVER, elapsedAtAnchorMs: 10_000, running: true, speakerId: 'seat-prop', maxSeconds: 420 };
  // Two pages opened at different times have different monotonic origins and a
  // different server-minus-mono offset; both must show the same second.
  const early = { mono: 5_000, offset: SERVER - 5_000 };
  const late = { mono: 9_000, offset: SERVER - 9_000 };
  assert.equal(computeRemainingSeconds(anchor, early.mono, early.offset), 410);
  assert.equal(computeRemainingSeconds(anchor, late.mono, late.offset), 410);
  assert.equal(computeElapsedMs(anchor, early.mono, early.offset), 10_000);
  // A paused anchor ignores advancing time entirely.
  const paused = { ...anchor, running: false };
  assert.equal(computeRemainingSeconds(paused, early.mono + 60_000, early.offset), 410);
  assert.equal(computeRemainingSeconds(undefined, 0, 0), 0);
  // A hostile anchor can never produce a negative countdown.
  assert.equal(computeRemainingSeconds({ ...anchor, elapsedAtAnchorMs: 999_999_999, running: false }, 0, 0), 0);
});

test('the POI window opens at 60.0s and closes at 360.0s on a seven-minute speech', () => {
  const anchor = { anchorServerMs: SERVER, elapsedAtAnchorMs: 0, running: true, speakerId: 'seat-prop', maxSeconds: 420 };
  const at = (elapsedMs: number) => poiWindow({ anchor, protectedTimeSeconds: 60, closeBeforeEndSeconds: 60, monotonicNowMs: elapsedMs, clockOffsetMs: SERVER });
  assert.equal(at(59_900).open, false);
  assert.equal(at(59_900).reason, 'protected-start');
  assert.equal(at(60_000).open, true);
  assert.equal(at(60_000).reason, 'open');
  assert.equal(at(359_999).open, true);
  assert.equal(at(360_000).open, false);
  assert.equal(at(360_000).reason, 'protected-end');
  assert.equal(at(420_000).reason, 'finished');
  assert.equal(isPoiOpen({ anchor, protectedTimeSeconds: 60, closeBeforeEndSeconds: 60, monotonicNowMs: 120_000, clockOffsetMs: SERVER }), true);
  // A format that takes no POIs is closed regardless of time.
  assert.equal(isPoiOpen({ anchor, protectedTimeSeconds: 0, closeBeforeEndSeconds: 0, poiAllowed: false, monotonicNowMs: 120_000, clockOffsetMs: SERVER }), false);
  // A paused clock keeps the window it had at the pause.
  const paused = { ...anchor, elapsedAtAnchorMs: 100_000, running: false };
  assert.equal(isPoiOpen({ anchor: paused, protectedTimeSeconds: 60, closeBeforeEndSeconds: 60, monotonicNowMs: 999_999, clockOffsetMs: SERVER }), true);
});
