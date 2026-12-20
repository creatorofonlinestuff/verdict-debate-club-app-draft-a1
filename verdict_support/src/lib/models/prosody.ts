// Speech acoustics: short-time energy, autocorrelation pitch tracking and a
// monotone-risk summary. Pure DSP over a Float32Array so it runs on live
// microphone frames in the arena and is fully testable with synthetic tones.

export type PitchFrame = { time: number; f0: number; energy: number };

export function rmsEnvelope(samples: Float32Array, frameSize = 512): number[] {
  const frames: number[] = [];
  for (let start = 0; start + frameSize <= samples.length; start += frameSize) {
    let sum = 0;
    for (let index = start; index < start + frameSize; index += 1) sum += samples[index] * samples[index];
    frames.push(Math.sqrt(sum / frameSize));
  }
  return frames;
}

/**
 * Pitch estimate for one frame using the normalised square difference function
 * (McLeod's NSDF): exact for a periodic signal regardless of frame length.
 * Returns 0 for unvoiced or silent frames.
 */
export function autocorrelationPitch(frame: Float32Array, sampleRate: number, minHz = 70, maxHz = 400): number {
  if (!frame.length || !Number.isFinite(sampleRate) || sampleRate <= 0) return 0;
  const size = frame.length;
  const centred = new Float64Array(size);
  let average = 0;
  for (let index = 0; index < size; index += 1) average += frame[index];
  average /= size;
  for (let index = 0; index < size; index += 1) centred[index] = frame[index] - average;
  let energy = 0;
  for (let index = 0; index < size; index += 1) energy += centred[index] * centred[index];
  const rms = Math.sqrt(energy / size);
  if (rms < 0.01) return 0;
  const prefix = new Float64Array(size + 1);
  for (let index = 0; index < size; index += 1) prefix[index + 1] = prefix[index] + centred[index] * centred[index];
  const minLag = Math.max(2, Math.floor(sampleRate / maxHz));
  const maxLag = Math.min(size - 1, Math.ceil(sampleRate / minHz));
  const nsdf = new Float64Array(maxLag + 2);
  let bestLag = 0;
  let bestScore = 0;
  for (let lag = minLag; lag <= maxLag; lag += 1) {
    let numerator = 0;
    for (let index = 0; index + lag < size; index += 1) numerator += centred[index] * centred[index + lag];
    const denominator = (prefix[size - lag] - prefix[0]) + (prefix[size] - prefix[lag]);
    const score = denominator ? (2 * numerator) / denominator : 0;
    nsdf[lag] = score;
    if (score > bestScore) { bestScore = score; bestLag = lag; }
  }
  if (!bestLag || bestScore < 0.5) return 0;
  // Shortest near-maximal lag avoids octave-down errors.
  for (let lag = minLag; lag <= bestLag; lag += 1) {
    if (nsdf[lag] >= bestScore * 0.9) { bestLag = lag; break; }
  }
  const left = bestLag - 1 >= 0 ? nsdf[bestLag - 1] : nsdf[bestLag];
  const middle = nsdf[bestLag];
  const right = nsdf[bestLag + 1] ?? nsdf[bestLag];
  const curvature = left - 2 * middle + right;
  const shift = Math.abs(curvature) > 1e-9 ? (0.5 * (left - right)) / curvature : 0;
  return Math.round((sampleRate / (bestLag + shift)) * 10) / 10;
}

export function pitchContour(samples: Float32Array, sampleRate: number, frameSize = 1024, hop = 512): PitchFrame[] {
  const frames: PitchFrame[] = [];
  for (let start = 0; start + frameSize <= samples.length; start += hop) {
    const frame = samples.subarray(start, start + frameSize);
    let energy = 0;
    for (let index = 0; index < frame.length; index += 1) energy += frame[index] * frame[index];
    frames.push({ time: Math.round((start / sampleRate) * 1000) / 1000, f0: autocorrelationPitch(frame, sampleRate), energy: Math.sqrt(energy / frame.length) });
  }
  return frames;
}

const mean = (values: number[]): number => values.reduce((sum, value) => sum + value, 0) / Math.max(1, values.length);
const variance = (values: number[]): number => {
  if (!values.length) return 0;
  const average = mean(values);
  return values.reduce((sum, value) => sum + (value - average) ** 2, 0) / values.length;
};

export type ProsodySummary = {
  meanPitch: number;
  pitchStdDev: number;
  voicedRatio: number;
  energyVariance: number;
  monotoneRisk: 'low' | 'moderate' | 'high';
  cadence: 'steady' | 'varied' | 'rushed' | 'sparse';
  advice: string[];
};

export function prosodySummary(samples: Float32Array, sampleRate: number): ProsodySummary {
  const contour = pitchContour(samples, sampleRate);
  const voiced = contour.filter(frame => frame.f0 > 0).map(frame => frame.f0);
  const voicedRatio = contour.length ? Math.round((voiced.length / contour.length) * 100) / 100 : 0;
  const averagePitch = voiced.length ? Math.round(mean(voiced) * 10) / 10 : 0;
  const deviation = voiced.length > 1 ? Math.round(Math.sqrt(variance(voiced)) * 10) / 10 : 0;
  const coefficient = averagePitch ? deviation / averagePitch : 0;
  const monotoneRisk = !voiced.length ? 'high' : coefficient < 0.08 ? 'high' : coefficient < 0.16 ? 'moderate' : 'low';
  const energyVariance = Math.round(variance(contour.map(frame => frame.energy)) * 10000) / 10000;
  const cadence: ProsodySummary['cadence'] = voiced.length < 3 ? 'sparse' : coefficient > 0.3 ? 'varied' : coefficient < 0.08 ? 'rushed' : 'steady';
  const advice = [
    monotoneRisk === 'high' ? 'Pitch is flat: stress the operative verb in each impact and drop your voice at the period.' : '',
    energyVariance < 0.001 ? 'Energy barely moves: build volume before the impact, not through the whole sentence.' : '',
    voicedRatio < 0.4 ? 'Long unvoiced gaps: check the microphone or use pauses deliberately after a claim.' : '',
  ].filter(Boolean);
  return {
    meanPitch: averagePitch,
    pitchStdDev: deviation,
    voicedRatio,
    energyVariance,
    monotoneRisk,
    cadence,
    advice: advice.length ? advice : ['Prosody is varied enough to carry emphasis - keep it.'],
  };
}

/** Words per minute from a transcript and elapsed speaking time. */
export function speakingRate(transcript: string, elapsedSeconds: number): { words: number; wpm: number; verdict: 'slow' | 'steady' | 'quick' | 'very quick' } {
  const count = String(transcript ?? '').trim() ? String(transcript).trim().split(/\s+/).length : 0;
  if (!elapsedSeconds || elapsedSeconds <= 0) return { words: count, wpm: 0, verdict: 'slow' };
  const wpm = Math.round((count / elapsedSeconds) * 60);
  return { words: count, wpm, verdict: wpm < 100 ? 'slow' : wpm <= 140 ? 'steady' : wpm <= 180 ? 'quick' : 'very quick' };
}

export function fillerDensity(transcript: string): { fillers: Record<string, number>; total: number; perHundredWords: number } {
  const tokens = String(transcript ?? '').toLowerCase().match(/[a-z']+/g) ?? [];
  const fillers: Record<string, number> = {};
  for (const token of tokens) if (['um', 'uh', 'like', 'basically', 'actually', 'literally', 'you know', 'sort of'].includes(token)) fillers[token] = (fillers[token] ?? 0) + 1;
  const total = Object.values(fillers).reduce((sum, value) => sum + value, 0);
  return { fillers, total, perHundredWords: tokens.length ? Math.round((total / tokens.length) * 1000) / 10 : 0 };
}

/** Pause cadence from frame energies: count silences longer than a threshold. */
export function pauseCadence(samples: Float32Array, sampleRate: number, silenceThreshold = 0.02): { pauses: number; averagePauseSeconds: number; longestPauseSeconds: number } {
  const frameSize = 512;
  const envelope = rmsEnvelope(samples, frameSize);
  const frameSeconds = frameSize / sampleRate;
  const runs: number[] = [];
  let current = 0;
  for (const energy of envelope) {
    if (energy < silenceThreshold) current += 1;
    else if (current) { runs.push(current); current = 0; }
  }
  if (current) runs.push(current);
  const pauses = runs.filter(run => run * frameSeconds >= 0.25);
  return {
    pauses: pauses.length,
    averagePauseSeconds: pauses.length ? Math.round(mean(pauses) * frameSeconds * 10) / 10 : 0,
    longestPauseSeconds: pauses.length ? Math.round(Math.max(...pauses) * frameSeconds * 10) / 10 : 0,
  };
}
