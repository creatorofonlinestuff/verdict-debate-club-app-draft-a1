import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  applySpeechResult, createAnnouncer, createLiveSpeech, liveElapsedSeconds, liveMetrics,
  restartLiveSpeech, speechFallback, startLiveSpeech, stopLiveSpeech, type LiveSpeechState,
} from '../src/lib/speech/live.ts';

// Resilience contract for the live speech engine. The engine is pure state
// with an injected clock, so we drive it the way the round console does: a
// wall-clock ticker, a visibility listener that stops/resumes recognition, and
// a microphone boundary that can fail. Nothing here relies on real audio, real
// timers or a real browser.

/** Replace performance.now() with a controllable clock and restore it afterwards. */
function installPerformanceClock(start = 1_000) {
  const original = performance.now;
  const clock = { now: start };
  performance.now = () => clock.now;
  return { clock, restore: () => { performance.now = original; } };
}

/** Minimal DOM stand-ins with listener accounting, like the integrity tests use. */
class FakeDocument extends EventTarget {
  hidden = false;
  added = 0;
  removed = 0;
  override addEventListener(type: string, callback: EventListenerOrEventListenerObject | null, options?: AddEventListenerOptions | boolean): void {
    this.added += 1;
    super.addEventListener(type, callback, options);
  }
  override removeEventListener(type: string, callback: EventListenerOrEventListenerObject | null, options?: EventListenerOptions | boolean): void {
    this.removed += 1;
    super.removeEventListener(type, callback, options);
  }
}

type Scheduler = {
  setInterval(callback: () => void): number;
  clearInterval(id: number): void;
  readonly active: number;
  tick(): void;
};

/** A deterministic stand-in for setInterval/clearInterval that exposes leaks. */
const createScheduler = (): Scheduler => {
  let nextId = 1;
  const pending = new Map<number, () => void>();
  return {
    setInterval(callback) { const id = nextId; nextId += 1; pending.set(id, callback); return id; },
    clearInterval(id) { pending.delete(id); },
    get active() { return pending.size; },
    tick() { for (const callback of [...pending.values()]) callback(); },
  };
};

/**
 * The browser wiring the round console uses, reduced to its contract: one
 * ticker while visible, none while hidden, recognition stopped/resumed around
 * visibility changes, and the speech anchor never reset.
 */
function createVisibilityTicker(documentTarget: FakeDocument, now: () => number, holder: { state: LiveSpeechState }) {
  const scheduler = createScheduler();
  const ticks: number[] = [];
  let intervalId: number | null = null;
  const startInterval = () => {
    if (intervalId !== null) return; // never two tickers
    intervalId = scheduler.setInterval(() => { ticks.push(liveElapsedSeconds(holder.state, now())); });
  };
  const stopInterval = () => {
    if (intervalId === null) return;
    scheduler.clearInterval(intervalId);
    intervalId = null;
  };
  const onVisibilityChange = () => {
    if (documentTarget.hidden) {
      holder.state = stopLiveSpeech(holder.state, now());
      stopInterval();
    } else {
      holder.state = restartLiveSpeech(holder.state, now());
      startInterval();
    }
  };
  documentTarget.addEventListener('visibilitychange', onVisibilityChange);
  startInterval();
  return {
    scheduler,
    ticks,
    dispose: () => { stopInterval(); documentTarget.removeEventListener('visibilitychange', onVisibilityChange); },
  };
}

test('a 2s main-thread freeze is caught up exactly once and accumulates no drift', () => {
  const { clock, restore } = installPerformanceClock();
  try {
    let state = startLiveSpeech(createLiveSpeech(0, 'Prime Minister'), performance.now());
    const samples: number[] = [];
    for (const offset of [0, 250, 500, 750, 1_000, 3_000, 3_250, 3_500]) {
      clock.now = 1_000 + offset;
      samples.push(liveElapsedSeconds(state, performance.now()));
    }
    assert.deepEqual(samples, [0, 0.25, 0.5, 0.75, 1, 3, 3.25, 3.5]);
    assert.equal(samples[5] - samples[4], 2, 'the 2s freeze is one catch-up jump, not one per missed tick');
    for (let index = 1; index < samples.length; index += 1) assert.ok(samples[index] >= samples[index - 1], 'monotonic');

    // Two hundred ticks around the freeze always equal wall-clock time exactly.
    for (let tick = 0; tick <= 200; tick += 1) {
      clock.now = 1_000 + tick * 10;
      assert.equal(liveElapsedSeconds(state, performance.now()), (clock.now - 1_000) / 1_000);
    }
    // Repeated snapshots at the same instant never double count.
    clock.now = 4_500;
    assert.equal(liveElapsedSeconds(state, performance.now()), 3.5);
    assert.equal(liveElapsedSeconds(state, performance.now()), 3.5);

    // Post-freeze results are stamped with wall-clock time, so pace stays honest.
    state = applySpeechResult(state, { finalText: 'after the freeze' }, performance.now());
    assert.equal(state.chunks.at(-1)?.atMs, 4_500);
    assert.equal(liveMetrics(state, performance.now()).elapsedSeconds, 4);
  } finally {
    restore();
  }
});

test('20 hidden/visible cycles keep exactly one interval and one anchor', () => {
  const documentTarget = new FakeDocument();
  let now = 10_000;
  const holder = { state: startLiveSpeech(createLiveSpeech(0, 'Speaker'), now) };
  const anchor = holder.state.startedAtMs;
  holder.state = applySpeechResult(holder.state, { finalText: 'said before hiding' }, now);
  const ticker = createVisibilityTicker(documentTarget, () => now, holder);
  assert.equal(ticker.scheduler.active, 1);

  for (let cycle = 0; cycle < 20; cycle += 1) {
    now += 500;
    documentTarget.hidden = true;
    documentTarget.dispatchEvent(new Event('visibilitychange'));
    assert.equal(ticker.scheduler.active, 0, `cycle ${cycle}: no interval while hidden`);
    // Delayed recognition results arriving while hidden are ignored, not counted twice.
    holder.state = applySpeechResult(holder.state, { finalText: `late result ${cycle}` }, now);
    now += 700;
    documentTarget.hidden = false;
    documentTarget.dispatchEvent(new Event('visibilitychange'));
    assert.equal(ticker.scheduler.active, 1, `cycle ${cycle}: exactly one interval when visible`);
    ticker.scheduler.tick();
  }

  assert.equal(holder.state.startedAtMs, anchor, 'the anchor never moves');
  assert.equal(holder.state.chunks.length, 1, 'hidden results are not double counted');
  assert.equal(holder.state.running, true);
  assert.equal(liveElapsedSeconds(holder.state, now), (now - anchor) / 1_000);
  assert.equal(ticker.ticks.length, 20);
  for (let index = 1; index < ticker.ticks.length; index += 1) assert.ok(ticker.ticks[index] > ticker.ticks[index - 1], 'ticks are strictly monotonic');
  assert.equal(new Set(ticker.ticks).size, ticker.ticks.length, 'no tick is counted twice');

  // Pure engine calls never touch listeners or timers.
  const listeners = documentTarget.added - documentTarget.removed;
  startLiveSpeech(holder.state, now);
  stopLiveSpeech(holder.state, now);
  restartLiveSpeech(holder.state, now);
  applySpeechResult(holder.state, { finalText: 'pure call' }, now);
  assert.equal(documentTarget.added - documentTarget.removed, listeners);
  assert.equal(ticker.scheduler.active, 1);

  ticker.dispose();
  assert.equal(ticker.scheduler.active, 0, 'no leaked interval');
  assert.equal(documentTarget.added - documentTarget.removed, 0, 'no leaked visibility listener');
});

type MediaDevicesLike = { getUserMedia: (constraints: { audio: boolean }) => Promise<unknown> };

/** The graceful microphone boundary: a failed device request always yields a manual path. */
async function openMicrophone(mediaDevices: MediaDevicesLike) {
  try {
    const stream = await mediaDevices.getUserMedia({ audio: true });
    return { stream, fallback: speechFallback('ready') };
  } catch (error) {
    const name = error instanceof Error ? error.name : '';
    const availability = name === 'NotFoundError' ? 'no-microphone'
      : name === 'NotAllowedError' ? 'permission-denied'
        : 'unsupported';
    return { stream: null, fallback: speechFallback(availability) };
  }
}

test('a machine with no microphone degrades to the manual path with no unhandled rejection', async () => {
  const seen: unknown[] = [];
  const onUnhandled = (reason: unknown) => { seen.push(reason); };
  process.on('unhandledRejection', onUnhandled);
  try {
    const mediaDevices: MediaDevicesLike = {
      getUserMedia: async () => { throw new DOMException('Requested device not found', 'NotFoundError'); },
    };
    const result = await openMicrophone(mediaDevices);
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(seen, [], 'the rejection is handled');
    assert.equal(result.stream, null);
    assert.equal(result.fallback.canListen, false);
    assert.equal(result.fallback.mode, 'manual');
    assert.match(result.fallback.note, /No microphone/);

    const denied = await openMicrophone({
      getUserMedia: async () => { throw new DOMException('Permission denied', 'NotAllowedError'); },
    });
    assert.equal(denied.fallback.mode, 'manual');
    assert.match(denied.fallback.note, /denied/);
  } finally {
    process.off('unhandledRejection', onUnhandled);
  }
});

test('a speech-synthesis device that disappears mid-round never breaks the timekeeper', () => {
  const synth = {
    speak: () => { throw new DOMException('No audio output device', 'NotFoundError'); },
    cancel: () => { throw new DOMException('No audio output device', 'NotFoundError'); },
  };
  const announcer = createAnnouncer(synth, text => ({ text }));
  assert.equal(announcer.speak('One minute remaining.'), false);
  assert.doesNotThrow(() => announcer.cancel());
});
