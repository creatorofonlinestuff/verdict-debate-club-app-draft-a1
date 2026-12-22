import assert from 'node:assert/strict';
import { test } from 'node:test';
import { applyRoomAction, createRoomTimerState, timerSnapshot } from '../src/lib/timers.ts';
import {
  acceptPoi, createPoiQueueState, declinePoi, expirePois, offerPoi, pendingPois,
} from '../src/lib/debate/poi.ts';
import {
  microphoneErrorMessage, startDictation, type SpeechRecognitionConstructor, type SpeechRecognitionLike,
} from '../src/lib/speech.ts';
import { chooseTranscriptionSource, createAnnouncer, createLiveSpeech, applySpeechResult, startLiveSpeech } from '../src/lib/speech/live.ts';

class FakeRecognition implements SpeechRecognitionLike {
  continuous = false;
  interimResults = false;
  lang = '';
  onresult: SpeechRecognitionLike['onresult'] = null;
  onerror: SpeechRecognitionLike['onerror'] = null;
  onend: (() => void) | null = null;
  started = 0;
  stopped = 0;
  static startError: Error | null = null;
  start(): void {
    this.started += 1;
    if (FakeRecognition.startError) throw FakeRecognition.startError;
  }
  stop(): void { this.stopped += 1; }
}

const fakeConstructor = (): SpeechRecognitionConstructor => {
  let instance: FakeRecognition | null = null;
  const Constructor = function () {
    instance = new FakeRecognition();
    return instance;
  } as unknown as SpeechRecognitionConstructor;
  Object.defineProperty(Constructor, 'instance', { get: () => instance });
  return Constructor;
};

test('the speech clock derives elapsed time from timestamps, so a backgrounded tab cannot drift', () => {
  const idle = createRoomTimerState('wsdc');
  const started = applyRoomAction(idle, 'start', 1_000);
  const tenMinutesLater = timerSnapshot(started, 1_000 + 10 * 60_000);
  assert.equal(tenMinutesLater.elapsedMs, 600_000);
  assert.equal(tenMinutesLater.remainingMs, 0);
  assert.equal(tenMinutesLater.overtimeMs, 600_000 - 480_000);
  const paused = applyRoomAction(started, 'pause', 1_000 + 600_000);
  assert.equal(paused.timer.elapsedMs, 600_000);
  const resumed = applyRoomAction(paused, 'resume', 1_000 + 900_000);
  const final = timerSnapshot(resumed, 1_000 + 960_000);
  assert.equal(final.elapsedMs, 660_000, 'a 5-minute pause adds no elapsed time');
});

test('POIs lock during protected time and the final minute, and unlock only in the window', () => {
  const state = createRoomTimerState('wsdc');
  const running = applyRoomAction(state, 'start', 1_000);
  const protectedTime = timerSnapshot(running, 1_000 + 30_000);
  assert.equal(protectedTime.poiWindowOpen, false);
  const open = timerSnapshot(running, 1_000 + 61_000);
  assert.equal(open.poiWindowOpen, true);
  const finalMinute = timerSnapshot(running, 1_000 + 425_000);
  assert.equal(finalMinute.poiWindowOpen, false);

  const blocked = offerPoi(createPoiQueueState('proposition'), { fromSide: 'opposition', nowMs: 31_000, windowOpen: protectedTime.poiWindowOpen });
  assert.equal(blocked.ok, false);
  const allowed = offerPoi(createPoiQueueState('proposition'), { fromSide: 'opposition', nowMs: 61_000, windowOpen: open.poiWindowOpen, remainingMs: open.remainingMs });
  assert.equal(allowed.ok, true);

  const reply = applyRoomAction(createRoomTimerState('wsdc'), 'next', 0);
  let replyState = reply;
  for (let step = 0; step < 5; step += 1) replyState = applyRoomAction(replyState, 'next', 0);
  const replySnapshot = timerSnapshot(replyState, 0);
  assert.equal(replySnapshot.segmentIndex, 6);
  assert.equal(replySnapshot.poiAllowed, false);
  assert.equal(replySnapshot.poiWindowOpen, false);
});

test('rapid-fire POIs serialize: one pending per bench, accept or decline resolves it', () => {
  let state = createPoiQueueState('proposition');
  const first = offerPoi(state, { fromSide: 'opposition', nowMs: 1_000, windowOpen: true });
  assert.equal(first.ok, true);
  if (!first.ok || !first.offer) return;
  state = first.state;
  const duplicate = offerPoi(state, { fromSide: 'opposition', nowMs: 1_050, windowOpen: true });
  assert.equal(duplicate.ok, false);
  const accepted = acceptPoi(state, first.offer.id, 1_500);
  assert.equal(accepted.ok, true);
  if (accepted.ok) {
    assert.equal(accepted.state.acceptedThisSpeech, 1);
    assert.equal(pendingPois(accepted.state).length, 0);
  }

  let secondState = createPoiQueueState('proposition');
  const second = offerPoi(secondState, { fromSide: 'opposition', nowMs: 20_000, windowOpen: true });
  assert.equal(second.ok, true);
  if (!second.ok || !second.offer) return;
  secondState = second.state;
  const declined = declinePoi(secondState, second.offer.id, 21_000);
  assert.equal(declined.ok, true);
  if (declined.ok) {
    assert.equal(declined.state.declinedThisSpeech, 1);
    assert.equal(pendingPois(declined.state).length, 0);
  }
});

test('an ignored POI auto-expires after the configured TTL', () => {
  const offered = offerPoi(createPoiQueueState('proposition'), { fromSide: 'opposition', nowMs: 1_000, windowOpen: true, rules: { offerTtlMs: 15_000 } });
  assert.equal(offered.ok, true);
  if (!offered.ok) return;
  const at14s = expirePois(offered.state, 15_000, { offerTtlMs: 15_000 });
  assert.equal(at14s.expired.length, 0);
  const at15s = expirePois(offered.state, 16_000, { offerTtlMs: 15_000 });
  assert.equal(at15s.expired.length, 1);
  assert.equal(at15s.state.offers[0].status, 'expired');
});

test('dictation degrades cleanly with no API, denied permission, mid-speech disconnect and manual notes', () => {
  const states: { listening: boolean; error?: string }[] = [];
  const none = startDictation(() => {}, (listening, error) => states.push({ listening, error }), 'en-US', null);
  assert.equal(none, null);
  assert.equal(states.at(-1)?.listening, false);
  assert.match(states.at(-1)?.error ?? '', /Web Speech API/);
  assert.equal(chooseTranscriptionSource(false, false), 'manual');

  const Constructor = fakeConstructor();
  FakeRecognition.startError = new Error('permission denied');
  const denied = startDictation(() => {}, (listening, error) => states.push({ listening, error }), 'en-US', Constructor);
  assert.equal(denied, null);
  assert.match(states.at(-1)?.error ?? '', /could not start/);

  FakeRecognition.startError = null;
  const handle = startDictation(() => {}, (listening, error) => states.push({ listening, error }), 'en-US', Constructor);
  assert.ok(handle);
  const recognition = (Constructor as unknown as { instance: FakeRecognition }).instance;
  assert.equal(recognition.started, 1);
  recognition.onerror?.({ error: 'network' });
  assert.equal(states.at(-1)?.listening, false);
  assert.match(states.at(-1)?.error ?? '', /network service/);
  recognition.onend?.();
  handle.stop();
  assert.equal(recognition.stopped, 1);
  assert.equal(states.at(-1)?.listening, false);
  assert.match(microphoneErrorMessage('not-allowed'), /permission was denied/);
  assert.match(microphoneErrorMessage('audio-capture'), /No microphone/);
  assert.match(microphoneErrorMessage('no-speech'), /No speech/);
  assert.match(microphoneErrorMessage(undefined), /could not be used/);

  const live = startLiveSpeech(createLiveSpeech(), 0);
  assert.equal(applySpeechResult(live, { finalText: 'manual fallback works' }, 1_000).chunks[0].text, 'manual fallback works');
});

test('the announcer is silent, not broken, when speech synthesis is missing', () => {
  const silent = createAnnouncer<{ text: string }>(null, null);
  assert.equal(silent.supported, false);
  assert.equal(silent.speak('Time'), false);
  assert.doesNotThrow(() => silent.cancel());
});
