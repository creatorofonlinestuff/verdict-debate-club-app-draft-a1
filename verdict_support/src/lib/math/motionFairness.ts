// Bradley-Terry Proposition/Opposition side-bias estimation and Glicko-2
// fairness compensation.
//
// Debate motions are not symmetric: some strongly favour Proposition. If a
// debater wins on the hard Opposition side they have beaten both their
// opponent and the motion, so their rating gain should be larger; losing on
// that side should cost less. The bias beta_prop is the Bradley-Terry log-odds
// of a Proposition win, shrunk toward zero by sample size so a motion played
// twice cannot swing ratings.
//
// The Glicko-2 update itself stays canonical (../tournament): deviation and
// volatility come from the standard update, and only the rating step is
// recomputed with side-adjusted expectations.

import { glickoUpdate, type GlickoRating } from '../tournament';

export type DebateSideResult = {
  motionId: string;
  propId: string;
  oppId: string;
  winner: 'prop' | 'opp' | 'tie';
};

export type MotionSideBias = {
  motionId: string;
  debates: number;
  propWins: number;
  oppWins: number;
  ties: number;
  /** Bradley-Terry log-odds that Proposition wins (positive = Prop favoured). */
  betaProp: number;
  propWinProbability: number;
  /** How hard the Opposition side is: the Proposition win probability. */
  oppositionDifficulty: number;
  /** 0..1 shrinkage confidence from the number of debates on this motion. */
  confidence: number;
};

export type SideBiasOptions = {
  /** Laplace prior pseudo-wins per side (default 1). */
  prior?: number;
  /** Debates at which the raw estimate is trusted halfway (default 4). */
  shrinkage?: number;
  /** Clamp for beta_prop (default 1.5). */
  maxBeta?: number;
};

const DEFAULT_BIAS: Required<SideBiasOptions> = { prior: 1, shrinkage: 4, maxBeta: 1.5 };
const GLICKO_SCALE = 173.7178;

const round = (value: number, places = 4): number => Math.round(value * 10 ** places) / 10 ** places;
const clamp = (value: number, low: number, high: number): number => Math.min(high, Math.max(low, value));

export function sigmoid(value: number): number {
  if (value >= 0) return 1 / (1 + Math.exp(-value));
  const exp = Math.exp(value);
  return exp / (1 + exp);
}

export function logit(probability: number): number {
  const p = clamp(Number(probability) || 0, 1e-6, 1 - 1e-6);
  return Math.log(p / (1 - p));
}

/** Bradley-Terry log-strength difference with a Laplace prior. */
export function bradleyTerryLogit(winsFirst: number, winsSecond: number, prior = 1): number {
  const a = Math.max(0, Number(winsFirst) || 0) + Math.max(0, prior);
  const b = Math.max(0, Number(winsSecond) || 0) + Math.max(0, prior);
  return Math.log(a / b);
}

/**
 * Estimate beta_prop per motion from debate results. Ties count as half a win
 * for each side; each motion shrinks by debates / (debates + shrinkage).
 */
export function estimateSideBias(results: DebateSideResult[], options: SideBiasOptions = {}): MotionSideBias[] {
  const config = { ...DEFAULT_BIAS, ...options };
  const grouped = new Map<string, { propWins: number; oppWins: number; ties: number }>();
  for (const result of Array.isArray(results) ? results : []) {
    const motionId = String(result?.motionId ?? '').trim();
    if (!motionId) continue;
    const row = grouped.get(motionId) ?? { propWins: 0, oppWins: 0, ties: 0 };
    if (result.winner === 'prop') row.propWins += 1;
    else if (result.winner === 'opp') row.oppWins += 1;
    else row.ties += 1;
    grouped.set(motionId, row);
  }
  return [...grouped.entries()].map(([motionId, row]) => {
    const debates = row.propWins + row.oppWins + row.ties;
    const propScore = row.propWins + row.ties / 2;
    const oppScore = row.oppWins + row.ties / 2;
    const raw = bradleyTerryLogit(propScore, oppScore, config.prior);
    const confidence = debates / (debates + config.shrinkage);
    const betaProp = round(clamp(raw * confidence, -config.maxBeta, config.maxBeta), 4);
    const propWinProbability = round(sigmoid(betaProp), 4);
    return {
      motionId,
      debates,
      propWins: row.propWins,
      oppWins: row.oppWins,
      ties: row.ties,
      betaProp,
      propWinProbability,
      oppositionDifficulty: propWinProbability,
      confidence: round(confidence, 4),
    };
  }).sort((left, right) => left.motionId.localeCompare(right.motionId));
}

/** Look up a motion, defaulting to a neutral (unbiased) estimate. */
export function biasForMotion(biases: MotionSideBias[], motionId: string): MotionSideBias {
  const found = biases.find(bias => bias.motionId === motionId);
  if (found) return found;
  return {
    motionId,
    debates: 0,
    propWins: 0,
    oppWins: 0,
    ties: 0,
    betaProp: 0,
    propWinProbability: 0.5,
    oppositionDifficulty: 0.5,
    confidence: 0,
  };
}

/**
 * Move a base Glicko expectation by the motion's side bias. The bias is added
 * in log-odds space from the *player's* perspective: Proposition adds
 * beta_prop, Opposition subtracts it.
 */
export function sideAdjustedExpectation(input: {
  baseExpectation: number;
  side: 'prop' | 'opp';
  betaProp: number;
}): number {
  const beta = Number.isFinite(input.betaProp) ? input.betaProp : 0;
  const shift = input.side === 'prop' ? beta : -beta;
  return sigmoid(logit(input.baseExpectation) + shift);
}

/**
 * Multiplier applied to a Glicko rating delta. It is the ratio between the
 * surprise actually felt (side-adjusted) and the surprise the standard model
 * expected: > 1 for a win against the favoured side, < 1 for a loss on the
 * hard side. Clamped so one motion can never dominate a rating.
 */
export function fairnessMultiplier(input: {
  baseExpectation: number;
  side: 'prop' | 'opp';
  score: 0 | 0.5 | 1;
  betaProp: number;
  dampening?: number;
  min?: number;
  max?: number;
}): number {
  const adjusted = sideAdjustedExpectation(input);
  const standardGain = Math.abs(input.score - input.baseExpectation);
  const adjustedGain = Math.abs(input.score - adjusted);
  const ratio = standardGain > 0.08 ? adjustedGain / standardGain : 1;
  const dampening = Number.isFinite(input.dampening) ? Number(input.dampening) : 1;
  return round(clamp(1 + dampening * (ratio - 1), input.min ?? 0.5, input.max ?? 1.75), 4);
}

export type SideAwareGlickoResult = {
  rating: GlickoRating;
  /** Canonical Glicko-2 result before the side adjustment. */
  standard: GlickoRating;
  adjustments: {
    side: 'prop' | 'opp';
    score: number;
    baseExpectation: number;
    sideExpectation: number;
    multiplier: number;
  }[];
  baseDelta: number;
  sideDelta: number;
};

/**
 * Glicko-2 with a side-fair rating step. Deviation and volatility are exactly
 * the canonical update; the rating is recomputed from the side-adjusted
 * surprises so a hard-side win is worth more and a hard-side loss costs less.
 */
export function applySideAwareGlicko(input: {
  player: GlickoRating;
  results: { opponent: GlickoRating; score: 0 | 0.5 | 1; side: 'prop' | 'opp'; betaProp: number }[];
  tau?: number;
}): SideAwareGlickoResult {
  const results = Array.isArray(input.results) ? input.results : [];
  const standard = glickoUpdate(input.player, results.map(result => ({ opponent: result.opponent, score: result.score })), input.tau);
  const mu = (input.player.rating - 1500) / GLICKO_SCALE;
  const phiPrime = standard.deviation / GLICKO_SCALE;
  const g = (phiJ: number) => 1 / Math.sqrt(1 + (3 * phiJ * phiJ) / (Math.PI * Math.PI));
  const adjustments: SideAwareGlickoResult['adjustments'] = [];
  let improvement = 0;
  for (const result of results) {
    const muJ = (result.opponent.rating - 1500) / GLICKO_SCALE;
    const gJ = g(result.opponent.deviation / GLICKO_SCALE);
    const baseExpectation = 1 / (1 + Math.exp(-gJ * (mu - muJ)));
    const sideExpectation = sideAdjustedExpectation({ baseExpectation, side: result.side, betaProp: result.betaProp });
    improvement += gJ * (result.score - sideExpectation);
    adjustments.push({
      side: result.side,
      score: result.score,
      baseExpectation: round(baseExpectation),
      sideExpectation: round(sideExpectation),
      multiplier: fairnessMultiplier({ baseExpectation, side: result.side, score: result.score, betaProp: result.betaProp }),
    });
  }
  const rating = results.length ? round((mu + phiPrime * phiPrime * improvement) * GLICKO_SCALE + 1500, 2) : standard.rating;
  return {
    rating: { ...standard, rating },
    standard,
    adjustments,
    baseDelta: round(standard.rating - input.player.rating, 2),
    sideDelta: round(rating - input.player.rating, 2),
  };
}
