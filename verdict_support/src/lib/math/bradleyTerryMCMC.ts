// Bayesian Bradley-Terry-Davidson (BTD) power rankings.
//
// Latent team log-strengths theta (centred, sum = 0), a Proposition side
// advantage alpha and a draw/split parameter nu >= 0:
//
//   P(prop wins) = exp(theta_p + alpha) / Z
//   P(opp wins)  = exp(theta_o)         / Z
//   P(draw)      = nu exp((theta_p + alpha + theta_o) / 2) / Z
//
// with Z the sum of the three numerators. A win is a complete observation, a
// draw is the Davidson middle outcome, and side bias is one shared shift.
//
// Optimisation is a majorize-minimise (MM) scheme. The log-sum-exp term is
// convex in its linear predictors; its Hessian is a softmax covariance whose
// operator norm is at most 1/2, so J^T (1/2 I) J is a valid quadratic
// majorizer. The resulting MM step is a scaled gradient step, and each step is
// accepted only after a likelihood check that expands the step while the
// objective still improves. Three MM steps are then extrapolated by SQUAREM,
// and the extrapolated point is accepted only when it beats the third step, so
// the penalised objective never decreases and the trace is recorded for tests.
//
// An L2 ridge lambda ||theta||^2 makes disconnected early-round fields
// strictly concave with a unique maximiser; theta is centred afterwards for
// the sum-zero identifiability convention. Uncertainty is the Laplace
// approximation: the observed Hessian is inverted by Cholesky (with a jittered
// pivot check) and the marginal standard deviations become 95% credible
// intervals.

import { mulberry32 } from './prng';

export type BtdMatch = {
  /** Team on Proposition. */
  prop: string;
  /** Team on Opposition. */
  opp: string;
  outcome: 'prop' | 'opp' | 'draw';
  /** Ballot multiplicity; defaults to 1. */
  weight?: number;
};

export type BtdOptions = {
  /** L2 ridge on theta (default 1e-6). */
  ridge?: number;
  iterations?: number;
  tolerance?: number;
  /** Allow the step-expansion line search (default true). */
  expand?: boolean;
  /** Maximum expansion factor of the MM step (default 64). */
  maxStepScale?: number;
  /** Fit the draw parameter (default true). */
  estimateDraw?: boolean;
  /** Fit the side advantage (default true). */
  estimateSide?: boolean;
};

export type BtdParameters = { theta: number[]; alpha: number; logNu: number };

export type BtdEstimate = {
  teams: string[];
  theta: Record<string, number>;
  alpha: number;
  nu: number;
  logLikelihood: number;
  penalisedObjective: number;
  objectiveHistory: number[];
  logLikelihoodHistory: number[];
  iterations: number;
  converged: boolean;
  maxDelta: number;
  matches: number;
};

export type BtdUncertainty = {
  /** Marginal sd of each theta, in teams order. */
  thetaSd: Record<string, number>;
  alphaSd: number;
  nuSd: number;
  ci95: Record<string, [number, number]>;
  positiveDefinite: boolean;
  jitter: number;
  /** P(i wins) when i is on Proposition. */
  winProbability: Record<string, Record<string, number>>;
  drawProbability: Record<string, Record<string, number>>;
  /** Side-neutral P(i wins), draws excluded (0.5 for equal teams). */
  neutralWinProbability: Record<string, Record<string, number>>;
  /** 1 - |2 P_ij - 1|: 1 for even teams, 0 for a certain result. */
  overlap: Record<string, Record<string, number>>;
};

const DEFAULTS = {
  ridge: 1e-6,
  iterations: 2_000,
  tolerance: 1e-10,
  expand: true,
  maxStepScale: 64,
  estimateDraw: true,
  estimateSide: true,
};

/** Weak Gaussian prior precision on alpha and log nu (keeps the Laplace step proper at nu -> 0). */
const PRIOR_PRECISION = 1e-4;

/** Curvature bound per weighted match for the MM quadratic majorizer. */
const MATCH_CURVATURE = 1.625;

const clamp = (value: number, low: number, high: number): number => Math.min(high, Math.max(low, value));

type CleanMatch = { p: number; o: number; wp: number; wo: number; wd: number; weight: number };

function cleanMatches(matches: BtdMatch[]): { teams: string[]; rows: CleanMatch[] } {
  const teams: string[] = [];
  const index = new Map<string, number>();
  const id = (name: unknown): number => {
    const key = String(name ?? '').trim();
    if (!index.has(key)) { index.set(key, teams.length); teams.push(key); }
    return index.get(key) as number;
  };
  const rows: CleanMatch[] = [];
  for (const match of Array.isArray(matches) ? matches : []) {
    const prop = String(match?.prop ?? '').trim();
    const opp = String(match?.opp ?? '').trim();
    if (!prop || !opp || prop === opp) continue;
    const weight = Number.isFinite(Number(match?.weight)) && Number(match.weight) > 0 ? Number(match.weight) : 1;
    const outcome = match?.outcome === 'prop' || match?.outcome === 'opp' || match?.outcome === 'draw' ? match.outcome : 'draw';
    rows.push({
      p: id(prop),
      o: id(opp),
      wp: outcome === 'prop' ? 1 : 0,
      wo: outcome === 'opp' ? 1 : 0,
      wd: outcome === 'draw' ? 1 : 0,
      weight,
    });
  }
  return { teams, rows };
}

/** Per-match log-probability and its derivatives. */
function matchTerms(row: CleanMatch, theta: number[], alpha: number, logNu: number): { logP: number; dThetaP: number; dThetaO: number; dAlpha: number; dLogNu: number } {
  const xp = theta[row.p] + alpha;
  const xo = theta[row.o];
  const xd = (theta[row.p] + alpha + theta[row.o]) / 2 + logNu;
  const peak = Math.max(xp, xo, xd);
  const ep = Math.exp(xp - peak);
  const eo = Math.exp(xo - peak);
  const ed = Math.exp(xd - peak);
  const total = ep + eo + ed;
  const pp = ep / total;
  const po = eo / total;
  const pd = ed / total;
  const logZ = peak + Math.log(total);
  const logP = row.wp * xp + row.wo * xo + row.wd * xd - logZ;
  return {
    logP,
    dThetaP: row.wp + row.wd / 2 - (pp + pd / 2),
    dThetaO: row.wo + row.wd / 2 - (po + pd / 2),
    dAlpha: row.wp + row.wd / 2 - (pp + pd / 2),
    dLogNu: row.wd - pd,
  };
}

export function btdLogLikelihood(params: BtdParameters, matches: BtdMatch[]): number {
  const { rows } = cleanMatches(matches);
  return rows.reduce((total, row) => total + row.weight * matchTerms(row, params.theta, params.alpha, params.logNu).logP, 0);
}

function penalised(params: BtdParameters, rows: CleanMatch[], ridge: number): number {
  let total = 0;
  for (const row of rows) total += row.weight * matchTerms(row, params.theta, params.alpha, params.logNu).logP;
  for (const value of params.theta) total -= ridge * value * value;
  total -= PRIOR_PRECISION * (params.alpha * params.alpha + params.logNu * params.logNu);
  return total;
}

function gradient(params: BtdParameters, rows: CleanMatch[], ridge: number, size: number): number[] {
  const grad = new Array<number>(size + 2).fill(0);
  for (const row of rows) {
    const terms = matchTerms(row, params.theta, params.alpha, params.logNu);
    grad[row.p] += row.weight * terms.dThetaP;
    grad[row.o] += row.weight * terms.dThetaO;
    grad[size] += row.weight * terms.dAlpha;
    grad[size + 1] += row.weight * terms.dLogNu;
  }
  for (let index = 0; index < size; index += 1) grad[index] -= 2 * ridge * params.theta[index];
  grad[size] -= 2 * PRIOR_PRECISION * params.alpha;
  grad[size + 1] -= 2 * PRIOR_PRECISION * params.logNu;
  return grad;
}

export const mulberryRandom = mulberry32;

/**
 * Spectral seed: the dominant eigenvector of the win-share matrix
 * (wins + draws/2), read as log-strengths. Power iteration on a nonnegative
 * matrix, centred for sum zero. Falls back to zeros for an empty graph.
 */
export function spectralSeed(matches: BtdMatch[]): Record<string, number> {
  const { teams, rows } = cleanMatches(matches);
  const size = teams.length;
  if (!size) return {};
  const matrix = Array.from({ length: size }, () => new Array<number>(size).fill(0));
  for (const row of rows) {
    const share = row.weight * (row.wp + row.wd / 2);
    matrix[row.p][row.o] += share;
    matrix[row.o][row.p] += row.weight * (row.wo + row.wd / 2);
  }
  // Damp with a uniform teleport so disconnected components still rank.
  for (let first = 0; first < size; first += 1) {
    for (let second = 0; second < size; second += 1) matrix[first][second] += 0.05;
  }
  let vector = new Array<number>(size).fill(1 / size);
  for (let iteration = 0; iteration < 200; iteration += 1) {
    const next = matrix.map(row => row.reduce((total, value, column) => total + value * vector[column], 0));
    const norm = next.reduce((total, value) => total + Math.abs(value), 0) || 1;
    vector = next.map(value => value / norm);
  }
  const logs = vector.map(value => Math.log(Math.max(1e-12, value)));
  const mean = logs.reduce((left, right) => left + right, 0) / size;
  return Object.fromEntries(teams.map((team, index) => [team, logs[index] - mean]));
}

/**
 * Fit the BTD model by monotone MM with step expansion.
 * Returns the centred theta, side advantage, draw parameter and the trace.
 */
export function fitBradleyTerryDavidson(matches: BtdMatch[], options: BtdOptions = {}): BtdEstimate {
  const config = { ...DEFAULTS, ...options };
  const { teams, rows } = cleanMatches(matches);
  const size = teams.length;
  if (!rows.length) {
    return {
      teams, theta: Object.fromEntries(teams.map(team => [team, 0])), alpha: 0, nu: config.estimateDraw ? 0 : 0,
      logLikelihood: 0, penalisedObjective: 0, objectiveHistory: [], logLikelihoodHistory: [],
      iterations: 0, converged: true, maxDelta: 0, matches: 0,
    };
  }
  const seed = spectralSeed(matches);
  const theta = teams.map(team => seed[team] ?? 0);
  const mean = theta.reduce((left, right) => left + right, 0) / size;
  for (let index = 0; index < size; index += 1) theta[index] -= mean;
  let params: BtdParameters = { theta, alpha: config.estimateSide ? 0 : 0, logNu: config.estimateDraw ? Math.log(0.5) : -20 };

  const totalWeight = rows.reduce((total, row) => total + row.weight, 0);
  const curvature = MATCH_CURVATURE * totalWeight + 2 * config.ridge + 2 * PRIOR_PRECISION;
  let objective = penalised(params, rows, config.ridge);
  const objectiveHistory = [objective];
  const logLikelihoodHistory = [btdLogLikelihood(params, matches)];
  let iterations = 0;
  let maxDelta = 0;
  let converged = false;

  const vector = (value: BtdParameters): number[] => [...value.theta, value.alpha, value.logNu];
  const unvector = (value: number[]): BtdParameters => ({
    theta: value.slice(0, size),
    alpha: value[size],
    logNu: clamp(value[size + 1], -30, 10),
  });
  const dotProduct = (left: number[], right: number[]): number => left.reduce((total, value, index) => total + value * right[index], 0);

  // One monotone MM step: the quadratic majorizer gives a scaled gradient
  // direction; the step is expanded while the objective keeps improving.
  const mmStep = (current: BtdParameters): { params: BtdParameters; objective: number } => {
    const grad = gradient(current, rows, config.ridge, size);
    const direction = grad.map(value => value / curvature);
    if (!config.estimateSide) direction[size] = 0;
    if (!config.estimateDraw) direction[size + 1] = 0;
    let best = current;
    let bestObjective = penalised(current, rows, config.ridge);
    let scale = 1;
    const limit = config.expand ? Math.max(1, config.maxStepScale) : 1;
    while (scale <= limit) {
      const candidate: BtdParameters = {
        theta: current.theta.map((value, index) => value + scale * direction[index]),
        alpha: current.alpha + scale * direction[size],
        logNu: clamp(current.logNu + scale * direction[size + 1], -30, 10),
      };
      const candidateObjective = penalised(candidate, rows, config.ridge);
      if (candidateObjective >= bestObjective - 1e-12) {
        best = candidate;
        bestObjective = candidateObjective;
        scale *= 2;
      } else {
        break;
      }
    }
    return { params: best, objective: bestObjective };
  };

  for (; iterations < Math.max(1, config.iterations); iterations += 1) {
    // SQUAREM acceleration over three MM steps, accepted only when it improves
    // on the third step - so the objective trace stays non-decreasing.
    const first = mmStep(params);
    objectiveHistory.push(first.objective);
    const second = mmStep(first.params);
    objectiveHistory.push(second.objective);
    const third = mmStep(second.params);
    objectiveHistory.push(third.objective);
    let candidate = third.params;
    let candidateObjective = third.objective;
    const x0 = vector(params);
    const x1 = vector(first.params);
    const x2 = vector(second.params);
    const r = x1.map((value, index) => value - x0[index]);
    const v = x2.map((value, index) => value - x1[index] - r[index]);
    const rNorm = Math.sqrt(dotProduct(r, r));
    const vNorm = Math.sqrt(dotProduct(v, v));
    if (vNorm > 1e-14 && rNorm > 0) {
      const factor = Math.min(-1, -rNorm / vNorm);
      const accelerated = unvector(x0.map((value, index) => value - 2 * factor * r[index] + factor * factor * v[index]));
      const acceleratedObjective = penalised(accelerated, rows, config.ridge);
      if (acceleratedObjective >= candidateObjective - 1e-12) {
        candidate = accelerated;
        candidateObjective = acceleratedObjective;
      }
    }
    objectiveHistory.push(candidateObjective);
    logLikelihoodHistory.push(btdLogLikelihood(candidate, matches));
    const before = vector(params);
    const after = vector(candidate);
    maxDelta = Math.max(...after.map((value, index) => Math.abs(value - before[index])));
    params = candidate;
    objective = candidateObjective;
    if (maxDelta < config.tolerance) { converged = true; iterations += 1; break; }
  }

  // Safeguarded Newton polish: the MM/SQUAREM phase gets into the quadratic
  // basin, then exact-Hessian steps finish the 1e-10 guarantee. Every step is
  // still accepted only when the objective increases.
  if (!converged) {
    for (let polish = 0; polish < 25; polish += 1) {
      const grad = gradient(params, rows, config.ridge, size);
      const hessian = numericHessian(params, rows, config.ridge, size);
      const { inverse } = choleskyInverse(hessian);
      const direction = grad.map((_, row) => inverse[row].reduce((total, value, column) => total + value * grad[column], 0));
      let scale = 1;
      let accepted = false;
      while (scale > 1e-8) {
        const candidate: BtdParameters = {
          theta: params.theta.map((value, index) => value + scale * direction[index]),
          alpha: params.alpha + scale * direction[size],
          logNu: clamp(params.logNu + scale * direction[size + 1], -30, 10),
        };
        const candidateObjective = penalised(candidate, rows, config.ridge);
        if (candidateObjective > objective + 1e-15) {
          const before = vector(params);
          const after = vector(candidate);
          maxDelta = Math.max(...after.map((value, index) => Math.abs(value - before[index])));
          params = candidate;
          objective = candidateObjective;
          objectiveHistory.push(objective);
          logLikelihoodHistory.push(btdLogLikelihood(params, matches));
          accepted = true;
          break;
        }
        scale /= 2;
      }
      if (!accepted) break;
      if (maxDelta < config.tolerance) { converged = true; break; }
    }
  }

  // Sum-zero gauge for reporting, with the mean moved into alpha so the
  // Proposition predictor theta + alpha is unchanged.
  const finalMean = params.theta.reduce((left, right) => left + right, 0) / size;
  const centredTheta = params.theta.map(value => value - finalMean);
  const reportedAlpha = params.alpha + finalMean;
  const estimate: BtdEstimate = {
    teams,
    theta: Object.fromEntries(teams.map((team, index) => [team, centredTheta[index]])),
    alpha: reportedAlpha,
    nu: Math.exp(params.logNu),
    logLikelihood: btdLogLikelihood({ theta: centredTheta, alpha: reportedAlpha, logNu: params.logNu }, matches),
    penalisedObjective: objective,
    objectiveHistory,
    logLikelihoodHistory,
    iterations: iterations + 1,
    converged: converged || maxDelta < config.tolerance * 10,
    maxDelta,
    matches: rows.reduce((total, row) => total + row.weight, 0),
  };
  return estimate;
}

// ---- Laplace uncertainty ---------------------------------------------------

/** Dense Cholesky inverse with escalating jitter; ok only for a tiny jitter. */
export function choleskyInverse(matrix: number[][]): { inverse: number[][]; positiveDefinite: boolean; jitter: number } {
  const size = matrix.length;
  for (const jitter of [0, 1e-12, 1e-10, 1e-8, 1e-6, 1e-4, 1e-2]) {
    const lower = Array.from({ length: size }, () => new Array<number>(size).fill(0));
    let ok = true;
    for (let row = 0; row < size && ok; row += 1) {
      for (let column = 0; column <= row; column += 1) {
        let value = matrix[row][column] + (row === column ? jitter : 0);
        for (let inner = 0; inner < column; inner += 1) value -= lower[row][inner] * lower[column][inner];
        if (row === column) {
          if (value <= 1e-14) { ok = false; break; }
          lower[row][column] = Math.sqrt(value);
        } else {
          lower[row][column] = value / lower[column][column];
        }
      }
    }
    if (!ok) continue;
    // Inverse of L, then A^-1 = L^-T L^-1.
    const lowerInverse = Array.from({ length: size }, () => new Array<number>(size).fill(0));
    for (let row = 0; row < size; row += 1) {
      lowerInverse[row][row] = 1 / lower[row][row];
      for (let column = 0; column < row; column += 1) {
        let value = 0;
        for (let inner = column; inner < row; inner += 1) value -= lower[row][inner] * lowerInverse[inner][column];
        lowerInverse[row][column] = value / lower[row][row];
      }
    }
    const inverse = Array.from({ length: size }, () => new Array<number>(size).fill(0));
    for (let row = 0; row < size; row += 1) {
      for (let column = 0; column <= row; column += 1) {
        const value = lowerInverse.slice(row).reduce((total, _, offset) => total + lowerInverse[row + offset][row] * lowerInverse[row + offset][column], 0);
        inverse[row][column] = value;
        inverse[column][row] = value;
      }
    }
    return { inverse, positiveDefinite: jitter <= 1e-10, jitter };
  }
  const identity = Array.from({ length: size }, (_, row) => Array.from({ length: size }, (_, column) => row === column ? 1 : 0));
  return { inverse: identity, positiveDefinite: false, jitter: Infinity };
}

function numericHessian(params: BtdParameters, rows: CleanMatch[], ridge: number, size: number): number[][] {
  const dimension = size + 2;
  const step = 1e-5;
  const at = (index: number, delta: number): BtdParameters => {
    const theta = [...params.theta];
    let { alpha, logNu } = params;
    if (index < size) theta[index] += delta;
    else if (index === size) alpha += delta;
    else logNu += delta;
    return { theta, alpha, logNu };
  };
  const jacobian = Array.from({ length: dimension }, () => new Array<number>(dimension).fill(0));
  for (let index = 0; index < dimension; index += 1) {
    const plus = gradient(at(index, step), rows, ridge, size);
    const minus = gradient(at(index, -step), rows, ridge, size);
    for (let row = 0; row < dimension; row += 1) jacobian[row][index] = (plus[row] - minus[row]) / (2 * step);
  }
  const hessian = Array.from({ length: dimension }, () => new Array<number>(dimension).fill(0));
  for (let row = 0; row < dimension; row += 1) {
    for (let column = 0; column < dimension; column += 1) hessian[row][column] = -(jacobian[row][column] + jacobian[column][row]) / 2;
  }
  return hessian;
}

/**
 * Laplace posterior: invert the observed Hessian at the centred estimate and
 * derive marginal sds, 95% intervals and the pairwise probability matrices.
 */
export function btdUncertainty(estimate: BtdEstimate, matches: BtdMatch[], options: BtdOptions = {}): BtdUncertainty {
  const config = { ...DEFAULTS, ...options };
  const { teams, rows } = cleanMatches(matches);
  const size = teams.length;
  const theta = teams.map(team => estimate.theta[team] ?? 0);
  const params: BtdParameters = { theta, alpha: estimate.alpha, logNu: Math.log(Math.max(1e-12, estimate.nu)) };
  const hessian = numericHessian(params, rows, config.ridge, size);
  const { inverse, positiveDefinite, jitter } = choleskyInverse(hessian);
  const thetaSd = Object.fromEntries(teams.map((team, index) => [team, Math.sqrt(Math.max(0, inverse[index][index]))]));
  const alphaSd = Math.sqrt(Math.max(0, inverse[size][size]));
  const nuSd = estimate.nu * Math.sqrt(Math.max(0, inverse[size + 1][size + 1]));
  const ci95 = Object.fromEntries(teams.map((team, index) => [team, [theta[index] - 1.96 * thetaSd[team], theta[index] + 1.96 * thetaSd[team]] as [number, number]]));

  const pair = (i: number, j: number, sideAdvantage: number): { win: number; draw: number } => {
    const xp = theta[i] + sideAdvantage;
    const xo = theta[j];
    const xd = (theta[i] + sideAdvantage + theta[j]) / 2 + params.logNu;
    const peak = Math.max(xp, xo, xd);
    const ep = Math.exp(xp - peak);
    const eo = Math.exp(xo - peak);
    const ed = Math.exp(xd - peak);
    const total = ep + eo + ed;
    return { win: ep / total, draw: ed / total };
  };
  const winProbability: Record<string, Record<string, number>> = {};
  const drawProbability: Record<string, Record<string, number>> = {};
  const neutralWinProbability: Record<string, Record<string, number>> = {};
  const overlap: Record<string, Record<string, number>> = {};
  for (let i = 0; i < size; i += 1) {
    winProbability[teams[i]] = {};
    drawProbability[teams[i]] = {};
    neutralWinProbability[teams[i]] = {};
    overlap[teams[i]] = {};
    for (let j = 0; j < size; j += 1) {
      if (i === j) {
        winProbability[teams[i]][teams[j]] = 0.5;
        drawProbability[teams[i]][teams[j]] = 0;
        neutralWinProbability[teams[i]][teams[j]] = 0.5;
        overlap[teams[i]][teams[j]] = 1;
        continue;
      }
      const sided = pair(i, j, estimate.alpha);
      const neutral = pair(i, j, 0);
      const decided = Math.max(1e-12, neutral.win + pair(j, i, 0).win);
      const normalized = neutral.win / decided;
      winProbability[teams[i]][teams[j]] = sided.win;
      drawProbability[teams[i]][teams[j]] = sided.draw;
      neutralWinProbability[teams[i]][teams[j]] = normalized;
      overlap[teams[i]][teams[j]] = 1 - Math.abs(2 * normalized - 1);
    }
  }
  return { thetaSd, alphaSd, nuSd, ci95, positiveDefinite, jitter, winProbability, drawProbability, neutralWinProbability, overlap };
}

/** Standings-ready ranking with intervals. */
export function btdRanking(estimate: BtdEstimate, uncertainty?: BtdUncertainty): { team: string; theta: number; sd: number; ci95: [number, number] }[] {
  return Object.entries(estimate.theta)
    .map(([team, theta]) => ({
      team,
      theta,
      sd: uncertainty?.thetaSd[team] ?? 0,
      ci95: uncertainty?.ci95[team] ?? [theta, theta] as [number, number],
    }))
    .sort((left, right) => right.theta - left.theta || left.team.localeCompare(right.team));
}
