// Criterion-referenced rubric scoring. Maps transcript quality, flow survival,
// pace, fillers and clash responsiveness onto WSDC-style (Content/Style/
// Strategy), BP-style (Matter/Manner/Method) or MYP criteria, with concrete
// line-level drills rather than a single number.

import { cadenceReport } from './readability';
import { fillerDensity, speakingRate } from './prosody';

export type RubricFraming = 'wsdc' | 'bp' | 'myp';
export type RubricInput = {
  transcript: string;
  survivedArguments?: number;
  totalArguments?: number;
  wpm?: number;
  fillerRate?: number;
  pitchVariance?: number;
  clashResponsiveness?: number;
  elapsedSeconds?: number;
};

export type RubricResult = {
  framing: RubricFraming;
  content: number;
  style: number;
  strategy: number;
  criteria: { id: string; label: string; score: number }[];
  total: number;
  band: string;
  drills: string[];
};

const clamp = (value: number): number => Math.max(0, Math.min(100, Math.round(value)));

export function scoreRubric(input: RubricInput, framing: RubricFraming = 'wsdc'): RubricResult {
  const transcript = String(input.transcript ?? '');
  const cadence = cadenceReport(transcript);
  const rate = input.wpm ?? speakingRate(transcript, input.elapsedSeconds ?? 0).wpm;
  const fillers = input.fillerRate ?? fillerDensity(transcript).perHundredWords;
  const survived = Math.max(0, Number(input.survivedArguments) || 0);
  const totalArguments = Math.max(0, Number(input.totalArguments) || 0);
  const survival = totalArguments ? survived / totalArguments : 0.5;
  const clash = Math.min(1, Math.max(0, input.clashResponsiveness ?? 0.5));
  const pitch = Math.min(1, Math.max(0, (input.pitchVariance ?? 0) / 40));
  const paceScore = rate <= 0 ? 55 : rate < 100 ? 45 + rate / 4 : rate <= 140 ? 85 + (5 - Math.abs(rate - 120) / 10) : rate <= 180 ? 80 - (rate - 140) / 4 : Math.max(20, 60 - (rate - 180) / 3);
  const fillerPenalty = Math.min(30, fillers * 3);
  const weighing = /\b(outweigh|even if|timeframe|magnitude|reversib|probability|on balance|short-term|long-term)\b/i.test(transcript);
  const mechanism = /\b(because|therefore|which means|leads to|results in|so that)\b/i.test(transcript);
  const content = clamp(45 + survival * 30 + clash * 15 + (weighing ? 6 : 0) + (mechanism ? 5 : 0) + Math.min(10, cadence.score / 10));
  const style = clamp(50 + paceScore * 0.25 + pitch * 15 + cadence.score * 0.2 - fillerPenalty);
  const strategy = clamp(40 + survival * 25 + clash * 25 + (weighing ? 10 : 0));
  const criteria = framing === 'bp'
    ? [{ id: 'matter', label: 'Matter', score: content }, { id: 'manner', label: 'Manner', score: style }, { id: 'method', label: 'Method', score: strategy }]
    : framing === 'myp'
      ? [{ id: 'a', label: 'A · Knowing and understanding', score: content }, { id: 'b', label: 'B · Investigating', score: Math.round((content + strategy) / 2) }, { id: 'c', label: 'C · Communicating', score: style }, { id: 'd', label: 'D · Critical thinking', score: strategy }]
      : [{ id: 'content', label: 'Content', score: content }, { id: 'style', label: 'Style', score: style }, { id: 'strategy', label: 'Strategy', score: strategy }];
  const total = framing === 'wsdc'
    ? Math.round(content * 0.4 + style * 0.4 + strategy * 0.2)
    : framing === 'bp'
      ? Math.round(content * 0.5 + style * 0.25 + strategy * 0.25)
      : Math.round(criteria.reduce((sum, criterion) => sum + criterion.score, 0) / Math.max(1, criteria.length));
  const band = total >= 90 ? 'Outstanding' : total >= 75 ? 'Excellent' : total >= 60 ? 'Good' : total >= 45 ? 'Developing' : 'Starting out';
  const drills = [
    content < 65 ? 'Add one warrant per claim: state the mechanism, not just the outcome.' : '',
    survival < 0.5 && total > 0 ? 'Half your points were answered: extend the strongest one instead of adding a new claim.' : '',
    clash < 0.4 ? 'Quote the opposing premise before you answer it, so the judge hears the clash.' : '',
    !weighing ? 'Close with an explicit weighing sentence: magnitude, probability, timeframe, reversibility.' : '',
    rate > 180 ? 'You are rushing: cut one example and land the impact.' : rate > 0 && rate < 100 ? 'Slow is fine, but link points: "because" before the next claim.' : '',
    fillers > 4 ? 'Replace fillers with a half-second pause - silence reads as confidence.' : '',
    cadence.grade > 12 ? 'Split your longest sentence; put the claim first.' : '',
  ].filter(Boolean);
  return { framing, content, style, strategy, criteria, total, band, drills: drills.length ? drills : ['Keep the claim-first, impact-last structure and add a weighing line.'] };
}

/** 60-80 WSDC / 50-100 BP speaker-point conversion from the 0-100 rubric. */
export function toSpeakerPoints(total: number, scale: 'wsdc' | 'bp' = 'wsdc'): number {
  const value = Math.max(0, Math.min(100, total));
  if (scale === 'bp') return Math.round(50 + value * 0.5);
  return Math.round(60 + value * 0.2);
}
