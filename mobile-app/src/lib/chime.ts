// Bell chimes for the speaker timer.
//
// A debate bell carries meaning: POIs open, POIs close, time, grace. The cue
// table is pure data (tested without a device); playback is a lazy require of
// expo-audio so a unit test, the web preview or a simulator without an audio
// engine simply gets `false` instead of a crash.

import type { BellKind } from './timer';

export type BellCue = {
  label: string;
  /** How many chime bursts. */
  repeats: number;
  /** Silence between bursts, in ms. */
  gapMs: number;
  /** Nominal burst length used to space repeats. */
  durationMs: number;
  /** Pitch of the bell, in Hz (documented for custom assets). */
  frequency: number;
};

export const BELL_CUES: Record<BellKind, BellCue> = {
  'poi-open': { label: 'POIs open', repeats: 1, gapMs: 0, durationMs: 220, frequency: 1046.5 },
  'poi-closed': { label: 'POIs closed', repeats: 1, gapMs: 0, durationMs: 220, frequency: 784 },
  'one-minute': { label: 'One minute left', repeats: 2, gapMs: 160, durationMs: 240, frequency: 880 },
  'protected-end': { label: 'Protected time over', repeats: 2, gapMs: 140, durationMs: 240, frequency: 987.77 },
  time: { label: 'Time', repeats: 3, gapMs: 180, durationMs: 300, frequency: 659.25 },
  grace: { label: 'Grace expired', repeats: 1, gapMs: 0, durationMs: 500, frequency: 440 },
};

const wait = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, Math.max(0, ms)));

type AudioModule = {
  createAudioPlayer: (source: number, options?: Record<string, unknown>) => {
    play: () => void;
    seekTo: (seconds: number) => void;
    release: () => void;
  };
  setAudioModeAsync?: (mode: Record<string, unknown>) => Promise<void>;
};

/**
 * Play the bell for one threshold, returning false when the platform has no
 * audio engine. The WAV asset is a short decaying two-tone bell.
 */
export async function playBell(kind: BellKind): Promise<boolean> {
  const cue = BELL_CUES[kind] ?? BELL_CUES.time;
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const audio = require('expo-audio') as AudioModule;
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const source = require('../../assets/sounds/bell.wav') as number;
    if (audio.setAudioModeAsync) {
      await audio.setAudioModeAsync({ playsInSilentMode: true, shouldPlayInBackground: true }).catch(() => undefined);
    }
    const player = audio.createAudioPlayer(source);
    for (let repeat = 0; repeat < cue.repeats; repeat += 1) {
      player.seekTo(0);
      player.play();
      await wait(cue.durationMs + cue.gapMs);
    }
    player.release();
    return true;
  } catch {
    return false;
  }
}
