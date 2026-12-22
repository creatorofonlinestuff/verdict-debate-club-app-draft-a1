import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  applySpeechResult,
  browserAnnouncer,
  chooseTranscriptionSource,
  createAnnouncer,
  createLiveSpeech,
  liveElapsedSeconds,
  liveMetrics,
  liveTranscript,
  pacingAdvice,
  rollingPace,
  speakerTimeline,
  startLiveSpeech,
  stopLiveSpeech,
  timekeeperCue,
  transcriptionSourceNote,
} from '../src/lib/speech/live.ts';

test('final text is stamped and interim text is replaced, not appended', () => {
  let state = createLiveSpeech(2, 'Proposition 1');
  state = startLiveSpeech(state, 1_000);
  assert.equal(liveElapsedSeconds(state, 11_000), 10);
  state = applySpeechResult(state, { interimText: 'we should' }, 3_000);
  assert.equal(state.interim, 'we should');
  state = applySpeechResult(state, { finalText: 'We should ban homework.', interimText: 'because' }, 5_000);
  assert.equal(state.chunks.length, 1);
  assert.equal(state.chunks[0].text, 'We should ban homework.');
  assert.equal(state.chunks[0].atMs, 5_000);
  assert.equal(state.chunks[0].segmentIndex, 2);
  assert.equal(state.interim, 'because');
  assert.equal(liveTranscript(state), 'We should ban homework. because');
  state = applySpeechResult(state, { interimText: 'because it' }, 6_000);
  assert.equal(state.interim, 'because it');
  assert.equal(state.chunks.length, 1);
});

test('results are ignored before the speech starts and after it stops', () => {
  const idle = createLiveSpeech();
  assert.equal(applySpeechResult(idle, { finalText: 'ignored' }, 1_000), idle);
  const running = startLiveSpeech(idle, 1_000);
  const stopped = stopLiveSpeech(running, 9_000);
  assert.equal(stopped.running, false);
  assert.equal(stopped.endedAtMs, 9_000);
  assert.equal(applySpeechResult(stopped, { finalText: 'late' }, 10_000), stopped);
  assert.equal(liveElapsedSeconds(stopped, 30_000), 8);
});

test('live metrics measure pace and fillers from the transcript so far', () => {
  let state = startLiveSpeech(createLiveSpeech(0, 'Speaker'), 0);
  state = applySpeechResult(state, { finalText: 'We should act because the harm is real, and we should act now.' }, 10_000);
  state = applySpeechResult(state, { finalText: 'Um, like, the evidence is basically clear.' }, 20_000);
  const metrics = liveMetrics(state, 60_000);
  assert.equal(metrics.elapsedSeconds, 60);
  assert.equal(metrics.words, 20);
  assert.equal(metrics.wordsPerMinute, 20);
  assert.equal(metrics.pace, 'slow');
  assert.ok(metrics.fillerTotal >= 3);
  assert.equal(metrics.source, 'live');
  assert.match(pacingAdvice(metrics), /Under 100 wpm/);
});

test('rolling pace compares the trailing window with the one before it', () => {
  let state = startLiveSpeech(createLiveSpeech(), 0);
  state = applySpeechResult(state, { finalText: 'one two three four five six seven eight nine ten' }, 20_000);
  state = applySpeechResult(state, { finalText: 'one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty' }, 40_000);
  state = applySpeechResult(state, { finalText: 'one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty twentyone twentytwo twentythree twentyfour twentyfive twentysix twentyseven twentyeight twentynine thirty' }, 55_000);
  const pace = rollingPace(state, 60_000, 30);
  assert.equal(pace.windowSeconds, 30);
  assert.equal(pace.chunks, 2);
  assert.ok(pace.words > 0);
  assert.equal(pace.trend, 'accelerating');
  const quiet = rollingPace(startLiveSpeech(createLiveSpeech(), 0), 10_000);
  assert.equal(quiet.trend, 'warming up');
  assert.equal(quiet.wpm, 0);
});

test('speaker timeline groups chunks by speaker and speech', () => {
  let state = startLiveSpeech(createLiveSpeech(0, 'Proposition'), 0);
  state = applySpeechResult(state, { finalText: 'First point here now.' }, 1_000);
  state = applySpeechResult(state, { finalText: 'Second point follows.' }, 5_000);
  const timeline = speakerTimeline(state);
  assert.equal(timeline.length, 1);
  assert.equal(timeline[0].speaker, 'Proposition');
  assert.equal(timeline[0].chunks, 2);
  assert.equal(timeline[0].words, 7);
  assert.equal(timeline[0].firstAtMs, 1_000);
  assert.equal(timeline[0].lastAtMs, 5_000);
});

test('the timekeeper speaks through any synthesis implementation', () => {
  const spoken: string[] = [];
  let cancelled = 0;
  const synth = {
    speak: (utterance: { text: string }) => { spoken.push(utterance.text); },
    cancel: () => { cancelled += 1; },
  };
  const announcer = createAnnouncer(synth, text => ({ text }));
  assert.equal(announcer.supported, true);
  assert.equal(announcer.speak('  One minute   remaining. '), true);
  assert.deepEqual(spoken, ['One minute remaining.']);
  assert.equal(cancelled, 1);
  announcer.cancel();
  assert.equal(cancelled, 2);
  assert.equal(announcer.speak('   '), false);

  const silent = createAnnouncer<{ text: string }>(null, null);
  assert.equal(silent.supported, false);
  assert.equal(silent.speak('nothing'), false);
  assert.doesNotThrow(() => silent.cancel());
  assert.equal(browserAnnouncer().supported, false, 'no window.speechSynthesis under Node');
});

test('timekeeper cues are short, spoken sentences', () => {
  assert.match(timekeeperCue('protected-end'), /Points of information/);
  assert.match(timekeeperCue('one-minute'), /One minute/);
  assert.match(timekeeperCue('time'), /Time/);
  assert.match(timekeeperCue('grace', 12), /12 seconds/);
  assert.match(timekeeperCue('grace', 0), /Grace period over/);
  assert.match(timekeeperCue('prep-low', 30), /30 seconds/);
  assert.match(timekeeperCue('poi-open'), /point of information/i);
});

test('transcription falls back from browser to cloud to manual', () => {
  assert.equal(chooseTranscriptionSource(true, true), 'browser');
  assert.equal(chooseTranscriptionSource(false, true), 'cloud');
  assert.equal(chooseTranscriptionSource(false, false), 'manual');
  assert.match(transcriptionSourceNote('browser'), /Web Speech/);
  assert.match(transcriptionSourceNote('cloud'), /cloud provider/);
  assert.match(transcriptionSourceNote('manual'), /type or paste/);
});
