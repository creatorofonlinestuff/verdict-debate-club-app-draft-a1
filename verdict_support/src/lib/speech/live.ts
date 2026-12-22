// Live speech pipeline: browser SpeechRecognition results in, a time-stamped
// transcript and pacing telemetry out. Pure state transitions with an injected
// clock so the round console, the mobile timer and the tests share one engine.
// Speech synthesis is exposed behind a tiny structural interface so the
// timekeeper can speak without touching the DOM in tests.

import { deliveryMetrics, type DeliveryMetrics } from '../flow';

export type TranscriptChunk = {
  id: number;
  text: string;
  atMs: number;
  final: boolean;
  speaker: string;
  segmentIndex: number;
};

export type LiveSpeechState = {
  segmentIndex: number;
  speaker: string;
  startedAtMs: number | null;
  endedAtMs: number | null;
  running: boolean;
  chunks: TranscriptChunk[];
  interim: string;
  nextChunkId: number;
};

export type SpeechResultUpdate = { finalText?: string; interimText?: string };

export type LiveMetrics = DeliveryMetrics & {
  elapsedSeconds: number;
  source: 'live' | 'stopped' | 'idle';
};

export function createLiveSpeech(segmentIndex = 0, speaker = 'Speaker'): LiveSpeechState {
  return {
    segmentIndex: Math.max(0, Math.round(segmentIndex)),
    speaker: String(speaker || 'Speaker').slice(0, 80),
    startedAtMs: null,
    endedAtMs: null,
    running: false,
    chunks: [],
    interim: '',
    nextChunkId: 1,
  };
}

export function startLiveSpeech(state: LiveSpeechState, nowMs: number): LiveSpeechState {
  const now = Math.max(0, Math.round(nowMs));
  return { ...state, running: true, startedAtMs: state.startedAtMs ?? now, endedAtMs: null };
}

/**
 * Append final text, replace interim text, and stamp every chunk. A provider
 * that re-emits the same final twice in a row (a known Web Speech quirk) is
 * deduplicated inside a short window, so a rapid interim-to-final burst cannot
 * double-count words or fillers.
 */
export function applySpeechResult(state: LiveSpeechState, update: SpeechResultUpdate, nowMs: number): LiveSpeechState {
  if (!state.running) return state;
  const now = Math.max(0, Math.round(nowMs));
  const finalText = String(update.finalText ?? '').replace(/\s+/g, ' ').trim();
  const interimText = String(update.interimText ?? '').replace(/\s+/g, ' ').trim().slice(0, 2_000);
  if (!finalText && interimText === state.interim) return state;
  const last = state.chunks.at(-1);
  const duplicate = Boolean(finalText && last && last.text === finalText && now - last.atMs < 350);
  const chunks = finalText && !duplicate
    ? [...state.chunks, { id: state.nextChunkId, text: finalText.slice(0, 4_000), atMs: now, final: true, speaker: state.speaker, segmentIndex: state.segmentIndex }]
    : state.chunks;
  return {
    ...state,
    chunks: chunks.slice(-500),
    interim: interimText,
    nextChunkId: finalText && !duplicate ? state.nextChunkId + 1 : state.nextChunkId,
  };
}

/**
 * Resume after a `network` / `no-speech` disconnect: keep every accumulated
 * chunk and the original start time, so elapsed time and WPM never reset.
 */
export function restartLiveSpeech(state: LiveSpeechState, nowMs: number): LiveSpeechState {
  if (!state.chunks.length && state.startedAtMs === null) return startLiveSpeech(state, nowMs);
  return { ...state, running: true, endedAtMs: null, interim: '' };
}

/** Exponential backoff with jitter for a recognition restart, capped at 8s. */
export function speechRestartDelay(attempt: number, random: () => number = Math.random): number {
  const base = Math.min(8_000, 250 * 2 ** Math.max(0, Math.min(5, Math.round(attempt))));
  return Math.min(8_000, Math.round(base * (0.8 + Math.max(0, Math.min(1, random())) * 0.4)));
}

export type SpeechAvailability = 'ready' | 'permission-denied' | 'no-microphone' | 'unsupported';

/** Degrade gracefully: denial or a missing API always leaves a manual path. */
export function speechFallback(availability: SpeechAvailability): { canListen: boolean; mode: 'voice' | 'manual'; note: string } {
  switch (availability) {
    case 'ready': return { canListen: true, mode: 'voice', note: transcriptionSourceNote('browser') };
    case 'permission-denied': return { canListen: false, mode: 'manual', note: 'Microphone access was denied. The timer and manual transcript still work - allow the mic in your browser settings to resume voice.' };
    case 'no-microphone': return { canListen: false, mode: 'manual', note: 'No microphone was found. Type or paste your speech; pacing and fillers still calculate.' };
    default: return { canListen: false, mode: 'manual', note: 'This browser has no Web Speech recognition. Type or paste the transcript.' };
  }
}

export function stopLiveSpeech(state: LiveSpeechState, nowMs: number): LiveSpeechState {
  if (!state.running && state.endedAtMs !== null) return state;
  return { ...state, running: false, endedAtMs: Math.max(0, Math.round(nowMs)), interim: '' };
}

/** Final text plus the in-flight interim tail. */
export function liveTranscript(state: LiveSpeechState): string {
  return [...state.chunks.map(chunk => chunk.text), state.interim].filter(Boolean).join(' ').replace(/\s+/g, ' ').trim();
}

export function liveElapsedSeconds(state: LiveSpeechState, nowMs: number): number {
  if (state.startedAtMs === null) return 0;
  const end = state.endedAtMs ?? (state.running ? Math.max(0, Math.round(nowMs)) : state.startedAtMs);
  return Math.max(0, (end - state.startedAtMs) / 1000);
}

/** Words-per-minute, fillers, hedges and sentence shape for the speech so far. */
export function liveMetrics(state: LiveSpeechState, nowMs: number): LiveMetrics {
  const elapsedSeconds = liveElapsedSeconds(state, nowMs);
  const metrics = deliveryMetrics(liveTranscript(state), elapsedSeconds);
  return {
    ...metrics,
    elapsedSeconds: Math.round(elapsedSeconds),
    source: state.startedAtMs === null ? 'idle' : state.running ? 'live' : 'stopped',
  };
}

export type RollingPace = { windowSeconds: number; words: number; wpm: number; chunks: number; trend: 'warming up' | 'steady' | 'accelerating' | 'slowing' };

/**
 * Pace over the trailing window. The trend compares the trailing window with
 * the window before it, so "accelerating" means the last 30s were faster.
 */
export function rollingPace(state: LiveSpeechState, nowMs: number, windowSeconds = 30): RollingPace {
  const windowMs = Math.max(5, Math.round(windowSeconds)) * 1000;
  const now = Math.max(0, Math.round(nowMs));
  const countWords = (fromMs: number, toMs: number): { words: number; chunks: number } => {
    const inWindow = state.chunks.filter(chunk => chunk.atMs > fromMs && chunk.atMs <= toMs);
    return { words: inWindow.reduce((sum, chunk) => sum + (chunk.text.match(/[A-Za-z']+/g)?.length ?? 0), 0), chunks: inWindow.length };
  };
  const current = countWords(now - windowMs, now);
  const previous = countWords(now - windowMs * 2, now - windowMs);
  const wpm = Math.round((current.words / Math.max(1, windowSeconds)) * 60);
  const previousWpm = Math.round((previous.words / Math.max(1, windowSeconds)) * 60);
  const trend: RollingPace['trend'] = !current.words ? 'warming up' : wpm > previousWpm + 15 ? 'accelerating' : wpm < previousWpm - 15 ? 'slowing' : 'steady';
  return { windowSeconds, words: current.words, wpm, chunks: current.chunks, trend };
}

export type SpeakerTimelineEntry = {
  speaker: string;
  segmentIndex: number;
  chunks: number;
  words: number;
  firstAtMs: number;
  lastAtMs: number;
};

/** Group stamped chunks by speaker and speech - diarization when the provider supplies labels. */
export function speakerTimeline(state: LiveSpeechState): SpeakerTimelineEntry[] {
  const groups = new Map<string, SpeakerTimelineEntry>();
  for (const chunk of state.chunks) {
    const key = `${chunk.segmentIndex}:${chunk.speaker}`;
    const entry = groups.get(key) ?? { speaker: chunk.speaker, segmentIndex: chunk.segmentIndex, chunks: 0, words: 0, firstAtMs: chunk.atMs, lastAtMs: chunk.atMs };
    entry.chunks += 1;
    entry.words += chunk.text.match(/[A-Za-z']+/g)?.length ?? 0;
    entry.firstAtMs = Math.min(entry.firstAtMs, chunk.atMs);
    entry.lastAtMs = Math.max(entry.lastAtMs, chunk.atMs);
    groups.set(key, entry);
  }
  return [...groups.values()].sort((left, right) => left.firstAtMs - right.firstAtMs);
}

export function pacingAdvice(metrics: Pick<LiveMetrics, 'pace' | 'fillersPerMinute' | 'wordsPerMinute'>): string {
  if (metrics.pace === 'no speech') return 'Speak or paste text and the pace meter starts.';
  if (metrics.pace === 'slow') return 'Under 100 wpm: link the claim to its warrant before the next point.';
  if (metrics.pace === 'steady') return 'Comfortable pace - use the pauses to signpost each impact.';
  if (metrics.pace === 'quick') return 'Above 140 wpm: slow down on impacts; judges need a beat to weigh them.';
  return 'Above 180 wpm: breathe and land one impact before starting the next.';
}

// ---- Speech synthesis (timekeeper) -----------------------------------------

export type TimeSignal = 'protected-end' | 'one-minute' | 'time' | 'grace' | 'prep-low' | 'poi-open';

export function timekeeperCue(signal: TimeSignal, secondsRemaining = 0): string {
  const seconds = Math.max(0, Math.round(secondsRemaining));
  switch (signal) {
    case 'protected-end': return 'Points of information are now open.';
    case 'one-minute': return 'One minute remaining.';
    case 'time': return 'Time. Wrap up your final impact.';
    case 'grace': return seconds > 0 ? `${seconds} seconds of grace remaining.` : 'Grace period over.';
    case 'prep-low': return seconds > 0 ? `${seconds} seconds of prep remaining.` : 'Prep time is over.';
    case 'poi-open': return 'A point of information is waiting.';
  }
}

export type UtteranceLike = { text: string; rate?: number; pitch?: number; lang?: string };
export type SynthLike<U extends UtteranceLike> = { speak(utterance: U): void; cancel(): void };
export type Announcer = { supported: boolean; speak(text: string): boolean; cancel(): void };

/**
 * Wrap any speech-synthesis implementation. Pass null (or a missing factory)
 * and the announcer becomes a silent no-op, so a browser without voices never
 * breaks a live round.
 */
export function createAnnouncer<U extends UtteranceLike>(
  synth: SynthLike<U> | null,
  makeUtterance: ((text: string) => U) | null,
): Announcer {
  if (!synth || !makeUtterance) return { supported: false, speak: () => false, cancel: () => {} };
  return {
    supported: true,
    speak: (text: string) => {
      const clean = String(text ?? '').replace(/\s+/g, ' ').trim().slice(0, 300);
      if (!clean) return false;
      try {
        synth.cancel();
        synth.speak(makeUtterance(clean));
        return true;
      } catch {
        return false;
      }
    },
    cancel: () => { try { synth.cancel(); } catch { /* nothing to cancel */ } },
  };
}

/** The browser announcer, or a silent one when speech synthesis is unavailable. */
export function browserAnnouncer(): Announcer {
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) {
    return createAnnouncer<SpeechSynthesisUtterance>(null, null);
  }
  const synth: SynthLike<SpeechSynthesisUtterance> = {
    speak: utterance => window.speechSynthesis.speak(utterance),
    cancel: () => window.speechSynthesis.cancel(),
  };
  return createAnnouncer(synth, text => {
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.rate = 1.02;
    utterance.pitch = 1;
    utterance.lang = 'en-US';
    return utterance;
  });
}

// ---- Cloud fallback selection ----------------------------------------------

export type TranscriptionSource = 'browser' | 'cloud' | 'manual';

/** Prefer on-device recognition; fall back to a configured cloud provider, then typing. */
export function chooseTranscriptionSource(browserAvailable: boolean, cloudConfigured: boolean): TranscriptionSource {
  if (browserAvailable) return 'browser';
  if (cloudConfigured) return 'cloud';
  return 'manual';
}

export function transcriptionSourceNote(source: TranscriptionSource): string {
  switch (source) {
    case 'browser': return 'Live transcription runs in this browser with the Web Speech API.';
    case 'cloud': return 'This browser has no speech recognition; a configured cloud provider will transcribe instead.';
    case 'manual': return 'No speech recognition available here - type or paste the transcript.';
  }
}
