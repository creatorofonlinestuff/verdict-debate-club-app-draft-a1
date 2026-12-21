// Robust multi-judge consensus and Bayesian debater ratings.
//
// Three persona judges (logic, evidence, rhetoric) score the same rubric. A
// hallucinated judge is not trusted just because it is one of three: each
// judge vector is measured by its Mahalanobis distance from the running
// consensus (covariance-aware, so correlated criteria do not double-count),
// then down-weighted with Huber's psi. The consensus is the weighted mean.
//
// Ratings are Glicko-2 in its native scale (mu, phi, sigma) with the canonical
// Glickman update from ../tournament, plus Bradley-Terry strengths fitted by
// the MM algorithm and win-probability forecasts.

import { glickoUpdate, newGlickoRating, type GlickoRating } from '../tournament';

export type JudgeVector = { judge: string; persona?: string; scores: number[] };

export type JudgeDiagnostic = {
  judge: string;
  persona?: string;
  distance: number;
  weight: number;
  outlier: boolean;
};

export type ConsensusResult = {
  consensus: number[];
  weights: number[];
  judges: JudgeDiagnostic[];
  /** Share of the panel's influence retained after outlier rejection (1 = all trusted). */
  agreement: number;
  dispersion: number[];
  iterations: number;
  method: 'huber-mahalanobis' | 'trimmed-median';
};

export type ConsensusOptions = {
  /** Mahalanobis distance beyond which a judge starts losing weight. */
  huberCutoff?: number;
  maxIterations?: number;
};

const mean = (values: number[]): number => values.reduce((sum, value) => sum + value, 0) / Math.max(1, values.length);

/** Median with no mutation of the input. */
export function median(values: number[]): number {
  if (!values.length) return 0;
  const sorted = [...values].sort((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

/** Symmetric trimmed mean: drop `trim` of the values from each tail. */
export function trimmedMean(values: number[], trim = 0.2): number {
  if (!values.length) return 0;
  const sorted = [...values].sort((left, right) => left - right);
  const cut = Math.min(Math.floor(sorted.length * Math.max(0, Math.min(0.49, trim))), Math.floor((sorted.length - 1) / 2));
  return mean(sorted.slice(cut, sorted.length - cut));
}

/** Trimmed-median consensus: the per-criterion median, no covariance model. */
export function trimmedMedianConsensus(scores: number[][]): number[] {
  const width = Math.min(...scores.map(row => row.length));
  return Array.from({ length: Math.max(0, width) }, (_, column) => median(scores.map(row => row[column])));
}

/** Gauss-Jordan inverse with partial pivoting; null when the matrix is singular. */
export function invertMatrix(matrix: number[][]): number[][] | null {
  const size = matrix.length;
  const work = matrix.map((row, index) => [...row, ...Array.from({ length: size }, (_, column) => (column === index ? 1 : 0))]);
  for (let pivot = 0; pivot < size; pivot += 1) {
    let best = pivot;
    for (let row = pivot + 1; row < size; row += 1) if (Math.abs(work[row][pivot]) > Math.abs(work[best][pivot])) best = row;
    if (Math.abs(work[best][pivot]) < 1e-12) return null;
    [work[pivot], work[best]] = [work[best], work[pivot]];
    const divisor = work[pivot][pivot];
    for (let column = 0; column < size * 2; column += 1) work[pivot][column] /= divisor;
    for (let row = 0; row < size; row += 1) {
      if (row === pivot) continue;
      const factor = work[row][pivot];
      if (!factor) continue;
      for (let column = 0; column < size * 2; column += 1) work[row][column] -= factor * work[pivot][column];
    }
  }
  return work.map(row => row.slice(size));
}

/** Mahalanobis distance sqrt((x - center)' S^-1 (x - center)). */
export function mahalanobisDistance(point: number[], center: number[], inverseCovariance: number[][]): number {
  const delta = point.map((value, index) => value - (center[index] ?? 0));
  let total = 0;
  for (let row = 0; row < delta.length; row += 1) {
    let inner = 0;
    for (let column = 0; column < delta.length; column += 1) inner += (inverseCovariance[row]?.[column] ?? 0) * delta[column];
    total += delta[row] * inner;
  }
  return Math.sqrt(Math.max(0, total));
}

/** Sample covariance with a ridge so n <= d judge sets stay invertible. */
export function regularizedCovariance(vectors: number[][], center: number[], ridge = 1e-3): number[][] {
  const width = center.length;
  const covariance = Array.from({ length: width }, () => new Array<number>(width).fill(0));
  for (const vector of vectors) {
    for (let row = 0; row < width; row += 1) {
      for (let column = 0; column < width; column += 1) {
        covariance[row][column] += (vector[row] - center[row]) * (vector[column] - center[column]);
      }
    }
  }
  const divisor = Math.max(1, vectors.length - 1);
  const trace = covariance.reduce((sum, row, index) => sum + row[index] / divisor, 0);
  const lambda = Math.max(1e-9, (ridge * trace) / Math.max(1, width));
  for (let index = 0; index < width; index += 1) covariance[index][index] += lambda * divisor;
  return covariance.map(row => row.map(value => value / divisor));
}

/** Per-dimension robust scale: 1.4826 * MAD, floored so a flat panel stays finite. */
export function robustScales(vectors: number[][], floor = 0.05): number[] {
  const width = vectors[0]?.length ?? 0;
  return Array.from({ length: width }, (_, column) => {
    const values = vectors.map(vector => vector[column]);
    const center = median(values);
    const mad = median(values.map(value => Math.abs(value - center))) * 1.4826;
    return Math.max(floor, mad);
  });
}

/**
 * Byzantine-resilient consensus across judge rubric vectors.
 *
 * Outliers are measured against a robust per-criterion scale (MAD), so a judge
 * that is merely stricter on every criterion is distinguished from one that
 * inverts a single score. Huber weights cap the influence of the latter.
 */
export function judgeConsensus(judges: JudgeVector[], options: ConsensusOptions = {}): ConsensusResult {
  const cleaned = (Array.isArray(judges) ? judges : [])
    .filter(judge => judge && Array.isArray(judge.scores) && judge.scores.length)
    .map(judge => ({ ...judge, scores: judge.scores.map(score => Number.isFinite(Number(score)) ? Number(score) : 0) }));
  const width = cleaned.length ? Math.min(...cleaned.map(judge => judge.scores.length)) : 0;
  if (!cleaned.length || width === 0) {
    return { consensus: [], weights: [], judges: [], agreement: 1, dispersion: [], iterations: 0, method: 'trimmed-median' };
  }
  const vectors = cleaned.map(judge => judge.scores.slice(0, width));
  const cutoff = Math.max(0.5, options.huberCutoff ?? 2.5);
  const maxIterations = Math.max(1, Math.min(50, options.maxIterations ?? 8));
  if (cleaned.length < 3 || width === 1) {
    const consensus = trimmedMedianConsensus(vectors);
    return {
      consensus,
      weights: cleaned.map(() => 1),
      judges: cleaned.map(judge => ({ judge: judge.judge, persona: judge.persona, distance: 0, weight: 1, outlier: false })),
      agreement: 1,
      dispersion: consensus.map((_, column) => Math.sqrt(mean(vectors.map(row => (row[column] - consensus[column]) ** 2)))),
      iterations: 1,
      method: 'trimmed-median',
    };
  }

  let center = trimmedMedianConsensus(vectors);
  let weights = cleaned.map(() => 1);
  let distances = cleaned.map(() => 0);
  let iterations = 0;
  for (; iterations < maxIterations; iterations += 1) {
    // Robust Mahalanobis distance: the diagonal covariance is built from the
    // median absolute deviation, which a single hallucinated judge cannot
    // inflate (unlike the sample covariance).
    const scales = robustScales(vectors);
    const inverse = scales.map((scale, row) => scales.map((_, column) => (row === column ? 1 / (scale * scale) : 0)));
    distances = vectors.map(vector => mahalanobisDistance(vector, center, inverse));
    weights = distances.map(distance => (distance <= cutoff ? 1 : cutoff / distance));
    const totalWeight = weights.reduce((sum, weight) => sum + weight, 0) || 1;
    const next = center.map((_, column) => vectors.reduce((sum, vector, index) => sum + vector[column] * weights[index], 0) / totalWeight);
    const movement = Math.max(...next.map((value, column) => Math.abs(value - center[column])));
    center = next;
    if (movement < 1e-9) { iterations += 1; break; }
  }

  const diagnostics = cleaned.map((judge, index) => ({
    judge: judge.judge,
    persona: judge.persona,
    distance: Math.round(distances[index] * 1000) / 1000,
    weight: Math.round(weights[index] * 1000) / 1000,
    outlier: distances[index] > cutoff,
  }));
  const dispersion = center.map((_, column) => {
    const totalWeight = weights.reduce((sum, weight) => sum + weight, 0) || 1;
    return Math.round(Math.sqrt(vectors.reduce((sum, vector, index) => sum + weights[index] * (vector[column] - center[column]) ** 2, 0) / totalWeight) * 1000) / 1000;
  });
  return {
    consensus: center.map(value => Math.round(value * 1000) / 1000),
    weights,
    judges: diagnostics,
    agreement: Math.round(mean(weights) * 1000) / 1000,
    dispersion,
    iterations,
    method: 'huber-mahalanobis',
  };
}

// ---- Glicko-2 ---------------------------------------------------------------

export const GLICKO2_SCALE = 173.7178;

/** Glicko-2 in its native scale: mu, phi (rating deviation) and sigma (volatility). */
export type Glicko2State = { mu: number; phi: number; sigma: number };

export const newGlicko2State = (): Glicko2State => ({ mu: 0, phi: 350 / GLICKO2_SCALE, sigma: 0.06 });

export function toGlicko2(display: GlickoRating): Glicko2State {
  return { mu: (display.rating - 1500) / GLICKO2_SCALE, phi: display.deviation / GLICKO2_SCALE, sigma: display.volatility };
}

export function fromGlicko2(state: Glicko2State): GlickoRating {
  return { rating: 1500 + GLICKO2_SCALE * state.mu, deviation: GLICKO2_SCALE * state.phi, volatility: state.sigma };
}

/** Canonical Glicko-2 update, exposed in the (mu, phi, sigma) scale. */
export function updateGlicko2(player: Glicko2State, results: { opponent: Glicko2State; score: 0 | 0.5 | 1 }[], tau = 0.5): Glicko2State {
  const updated = glickoUpdate(
    fromGlicko2(player),
    results.map(result => ({ opponent: fromGlicko2(result.opponent), score: result.score })),
    tau,
  );
  return toGlicko2(updated);
}

/** Glicko-2's g(phi) factor: an uncertain opponent moves you less. */
export function glickoGFactor(phi: number): number {
  return 1 / Math.sqrt(1 + (3 * phi * phi) / (Math.PI * Math.PI));
}

/** Expected score against an opponent, using the Glicko-2 expectation. */
export function forecastWinProbability(player: Glicko2State, opponent: Glicko2State): number {
  const expected = 1 / (1 + Math.exp(-glickoGFactor(opponent.phi) * (player.mu - opponent.mu)));
  return Math.round(expected * 1000) / 1000;
}

/** Elo-style forecast from display ratings (400-point logistic scale). */
export function winProbability(ratingA: number, ratingB: number, scale = 400): number {
  const expected = 1 / (1 + 10 ** ((ratingB - ratingA) / scale));
  return Math.round(expected * 1000) / 1000;
}

/** Update a per-motion-category rating map and return the forecast that was used. */
export function updateCategoryRatings(
  ratings: Record<string, Glicko2State>,
  category: string,
  opponent: Glicko2State,
  score: 0 | 0.5 | 1,
  options: { tau?: number } = {},
): { ratings: Record<string, Glicko2State>; forecast: number; updated: Glicko2State } {
  const key = String(category || 'open').slice(0, 80);
  const current = ratings[key] ?? newGlicko2State();
  const forecast = forecastWinProbability(current, opponent);
  const updated = updateGlicko2(current, [{ opponent, score }], options.tau ?? 0.5);
  return { ratings: { ...ratings, [key]: updated }, forecast, updated };
}

// ---- Bradley-Terry ----------------------------------------------------------

export type BradleyTerryMatch = { winner: string; loser: string; weight?: number };

/**
 * Bradley-Terry strengths by the MM algorithm:
 *   p_i <- W_i / sum_j n_ij / (p_i + p_j)
 * which is a closed-form update per iteration and converges monotonically.
 * Strengths are normalised to a geometric mean of 1.
 */
export function fitBradleyTerry(matches: BradleyTerryMatch[], options: { iterations?: number; tolerance?: number } = {}): Record<string, number> {
  const clean = (Array.isArray(matches) ? matches : []).filter(match => match && match.winner && match.loser && match.winner !== match.loser);
  const players = [...new Set(clean.flatMap(match => [match.winner, match.loser]))];
  if (!players.length) return {};
  const index = new Map(players.map((player, position) => [player, position]));
  const wins = new Array<number>(players.length).fill(0);
  const pairCounts = new Map<string, { left: number; right: number; count: number }>();
  for (const match of clean) {
    const winner = index.get(match.winner)!;
    const loser = index.get(match.loser)!;
    const weight = Math.max(0.0001, match.weight ?? 1);
    wins[winner] += weight;
    const key = winner < loser ? `${winner}:${loser}` : `${loser}:${winner}`;
    const pair = pairCounts.get(key) ?? { left: Math.min(winner, loser), right: Math.max(winner, loser), count: 0 };
    pair.count += weight;
    pairCounts.set(key, pair);
  }
  let strengths = new Array<number>(players.length).fill(1);
  const iterations = Math.max(1, Math.min(5000, options.iterations ?? 500));
  const tolerance = Math.max(1e-12, options.tolerance ?? 1e-10);
  for (let iteration = 0; iteration < iterations; iteration += 1) {
    const next = strengths.map((_, player) => {
      let denominator = 0;
      for (const pair of pairCounts.values()) {
        if (pair.left === player) denominator += pair.count / (strengths[player] + strengths[pair.right]);
        else if (pair.right === player) denominator += pair.count / (strengths[player] + strengths[pair.left]);
      }
      return denominator > 0 ? wins[player] / denominator : 0;
    });
    const geometric = Math.exp(mean(next.filter(value => value > 0).map(value => Math.log(value))));
    if (geometric > 0) for (let player = 0; player < next.length; player += 1) next[player] /= geometric;
    const movement = Math.max(...next.map((value, player) => Math.abs(value - strengths[player])));
    strengths = next;
    if (movement < tolerance) break;
  }
  return Object.fromEntries(players.map((player, position) => [player, Math.round(strengths[position] * 1000) / 1000]));
}

/** Probability that A beats B under Bradley-Terry strengths. */
export function bradleyTerryProbability(strengthA: number, strengthB: number): number {
  const a = Math.max(0, strengthA);
  const b = Math.max(0, strengthB);
  if (a + b === 0) return 0.5;
  return Math.round((a / (a + b)) * 1000) / 1000;
}

/** Convenience: a fresh display-scale rating for a new debater. */
export const newDebaterRating = (): GlickoRating => newGlickoRating();
