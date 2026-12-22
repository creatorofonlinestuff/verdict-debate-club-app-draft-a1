import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  applySpeechResult, createLiveSpeech, liveElapsedSeconds, liveMetrics, liveTranscript, restartLiveSpeech,
  speechFallback, speechRestartDelay, startLiveSpeech, stopLiveSpeech,
} from '../src/lib/speech/live.ts';

test('a rapid 220 WPM stream commits every final exactly once', () => {
  let state = startLiveSpeech(createLiveSpeech(0, 'Prime Minister'), 1_000);
  const finals = 55;
  for (let index = 0; index < finals; index += 1) {
    const at = 1_000 + Math.round((index + 1) * 1_090);
    // Interim bursts arrive between finals and must never be committed.
    state = applySpeechResult(state, { interimText: `interim words ${index}` }, at - 300);
    const words = index % 11 === 0 ? 'um like basically' : index % 7 === 0 ? 'you know the mechanism' : 'four words of argument';
    state = applySpeechResult(state, { finalText: words }, at);
  }
  assert.equal(state.chunks.length, finals, 'no final is dropped');
  assert.equal(new Set(state.chunks.map(chunk => chunk.id)).size, finals, 'no chunk id repeats');
  assert.equal(state.chunks.some(chunk => chunk.text.startsWith('interim')), false, 'interim text is never committed');
  const metrics = liveMetrics(state, 1_000 + finals * 1_090);
  assert.ok(metrics.wordsPerMinute >= 200 && metrics.wordsPerMinute <= 240, `wpm ${metrics.wordsPerMinute}`);
  assert.ok(metrics.fillers.some(filler => filler.word === 'um'));
  assert.ok(metrics.fillers.some(filler => filler.word === 'like'));
  assert.ok(metrics.fillerTotal >= 5);
  assert.ok(liveTranscript(state).length > 100);
});

test('a duplicated final from the provider is de-duplicated inside the window', () => {
  let state = startLiveSpeech(createLiveSpeech(), 0);
  state = applySpeechResult(state, { finalText: 'the same sentence' }, 1_000);
  state = applySpeechResult(state, { finalText: 'the same sentence' }, 1_200);
  assert.equal(state.chunks.length, 1);
  // A legitimate repeat after the window is kept.
  state = applySpeechResult(state, { finalText: 'the same sentence' }, 3_000);
  assert.equal(state.chunks.length, 2);
});

test('a mid-speech disconnect restarts without losing text or elapsed time', () => {
  let state = startLiveSpeech(createLiveSpeech(), 5_000);
  state = applySpeechResult(state, { finalText: 'before the wifi dropped' }, 15_000);
  state = stopLiveSpeech(state, 20_000);
  const stopped = state;
  state = restartLiveSpeech(state, 25_000);
  assert.equal(state.running, true);
  assert.equal(state.startedAtMs, 5_000, 'the original start anchors elapsed time');
  assert.deepEqual(state.chunks, stopped.chunks);
  assert.equal(liveElapsedSeconds(state, 35_000), 30);
  state = applySpeechResult(state, { finalText: 'after the wifi returned' }, 36_000);
  assert.equal(state.chunks.length, 2);
});

test('restart backoff is bounded and jittered', () => {
  const low = speechRestartDelay(0, () => 0);
  const high = speechRestartDelay(0, () => 1);
  assert.ok(low >= 200 && low <= 250);
  assert.ok(high >= 250 && high <= 350);
  assert.ok(speechRestartDelay(20, () => 1) <= 8_000);
});

test('mic denial and unsupported browsers degrade to a manual path', () => {
  for (const availability of ['permission-denied', 'no-microphone', 'unsupported'] as const) {
    const fallback = speechFallback(availability);
    assert.equal(fallback.canListen, false);
    assert.equal(fallback.mode, 'manual');
    assert.ok(fallback.note.length > 20);
  }
  assert.deepEqual(speechFallback('ready').mode, 'voice');
});

test('an eight-minute speech keeps memory bounded', () => {
  let state = startLiveSpeech(createLiveSpeech(), 0);
  for (let index = 0; index < 1_000; index += 1) {
    state = applySpeechResult(state, { finalText: `segment ${index} with a few words` }, index * 480);
  }
  assert.equal(state.chunks.length, 500, 'the transcript ring buffer is capped');
  assert.equal(state.nextChunkId, 1_001);
  assert.equal(state.chunks.at(-1)?.text, 'segment 999 with a few words');
  const metrics = liveMetrics(state, 8 * 60 * 1_000);
  assert.ok(metrics.words > 0);
  assert.ok(metrics.elapsedSeconds <= 480);
});
