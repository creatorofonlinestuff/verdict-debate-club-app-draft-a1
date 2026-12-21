// Drift-free timing from a monotonic anchor.
//
// `Date.now()` is wall-clock time: NTP can step it, a user can change it, and a
// device that sleeps may jump it. `performance.now()` is monotonic but has no
// calendar meaning. The anchor keeps both at one instant:
//
//   anchor = { epochMs, monoMs, endsAtEpochMs }
//
// The corrected "now" is epochMs + (monoNow - monoMs): calendar-addressable,
// but advancing only with the monotonic clock. A wall-clock jump is reported
// as drift instead of moving the speech clock.

export type ClockAnchor = { epochMs: number; monoMs: number; endsAtEpochMs: number };

/** Monotonic milliseconds, with a wall-clock fallback for stripped runtimes. */
export function monoNow(): number {
  const perf = (globalThis as { performance?: { now?: () => number } }).performance;
  return perf && typeof perf.now === 'function' ? perf.now() : Date.now();
}

/** Anchor an absolute deadline to both clocks at one instant. */
export function anchorClock(endsAtEpochMs: number, nowEpochMs: number = Date.now(), nowMonoMs: number = monoNow()): ClockAnchor {
  return { epochMs: nowEpochMs, monoMs: nowMonoMs, endsAtEpochMs: Number(endsAtEpochMs) };
}

/** Calendar-form now that only advances with the monotonic clock. */
export function correctedNow(anchor: ClockAnchor, _nowEpochMs: number = Date.now(), nowMonoMs: number = monoNow()): number {
  return anchor.epochMs + (nowMonoMs - anchor.monoMs);
}

export function remainingMs(anchor: ClockAnchor, nowEpochMs: number = Date.now(), nowMonoMs: number = monoNow()): number {
  return Math.max(0, anchor.endsAtEpochMs - correctedNow(anchor, nowEpochMs, nowMonoMs));
}

export function overrunMs(anchor: ClockAnchor, nowEpochMs: number = Date.now(), nowMonoMs: number = monoNow()): number {
  return Math.max(0, correctedNow(anchor, nowEpochMs, nowMonoMs) - anchor.endsAtEpochMs);
}

/** How far the wall clock has jumped relative to the monotonic clock (ms). */
export function driftMs(anchor: ClockAnchor, nowEpochMs: number = Date.now(), nowMonoMs: number = monoNow()): number {
  return nowEpochMs - correctedNow(anchor, nowEpochMs, nowMonoMs);
}

/** mm:ss for a millisecond remainder. */
export function formatRemaining(ms: number): string {
  const total = Math.max(0, Math.round(ms / 1000));
  return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
}
