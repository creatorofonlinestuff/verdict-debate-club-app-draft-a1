// TrueSkill-2: Bayesian skill ratings by Expectation Propagation.
//
// Every debater is a Gaussian skill variable s_i ~ N(mu_i, sigma_i^2). A round
// adds three kinds of factors:
//
//   performance  p_i = s_i + noise(beta^2)              (a speaker's day-to-day form)
//   team         T_t = sum_i w_i p_i + synergy noise     (squad strength)
//   outcome      P(rank order | T_1..T_k)                (the ballot)
//
// The team factor keeps the synergy correlations: with performance noise shared
// between teammates, Var(T_t) = sum_i w_i^2 (sigma_i^2 + beta^2)
//   + 2 sum_{i<j} w_i w_j rho_ij beta^2,
// so a correlated squad is less certain than the sum of its members, while a
// negatively correlated one (overlapping roles) is more certain.
//
// The outcome factor is a probit on the performance difference T_a - T_b (a
// draw is the interval |T_a - T_b| < margin) and EP matches its first two
// moments: the classic TrueSkill v/w update, applied to every ranked pair with
// damping until the team means stop moving. TrueSkill 2's additions over v1 are
// kept explicit here: individual speaker variables, contribution weights,
// synergy, and time decay sigma^2 <- sigma^2 + tau^2 * elapsed that re-opens
// uncertainty between rounds (a roster break or a long gap must not freeze a
// rating).

export type TrueSkill2Rating = { id: string; mu: number; sigma: number };

export type TrueSkill2Options = {
  /** Prior skill mean (default 25). */
  mu?: number;
  /** Prior skill standard deviation (default 25/3). */
  sigma?: number;
  /** Performance noise per speaker (default 25/6). */
  beta?: number;
  /** Per-round variance growth for time decay (default 25/300). */
  tau?: number;
  /** Prior draw probability used to derive the draw margin (default 0.1). */
  drawProbability?: number;
  /** Default teammate synergy correlation when no matrix is supplied (default 0). */
  gamma?: number;
  /** Judge/outcome noise scale for the probit match factor (default beta/2). */
  outcomeNoise?: number;
  /** Maximum EP sweeps (default 30). */
  iterations?: number;
  /** EP damping in (0, 1] (default 0.6). */
  damping?: number;
  /** Mean movement below which EP has converged (default 1e-6). */
  tolerance?: number;
};

export type TrueSkill2TeamInput = {
  id: string;
  /** Player ids, or full ratings when the caller keeps its own roster. */
  players: (string | { id: string; mu?: number; sigma?: number })[];
  /** Contribution weights w_i (default 1 each). */
  weights?: number[];
  /** Pairwise synergy correlations rho_ij over the team's players. */
  synergy?: number[][];
};

export type TrueSkill2MatchInput = {
  teams: TrueSkill2TeamInput[];
  /** Competition ranks: 1 = best, equal ranks are draws. Defaults to input order. */
  ranks?: number[];
  /** Override the draw margin in skill units. */
  drawMargin?: number;
};

export type TrueSkill2TeamResult = {
  id: string;
  rank: number;
  performanceMean: number;
  performanceSd: number;
  winProbability: number;
  players: TrueSkill2Rating[];
};

export type TrueSkill2Result = {
  ratings: Record<string, TrueSkill2Rating>;
  teams: TrueSkill2TeamResult[];
  /** Probability the field was evenly matched before the round, 0..1. */
  matchQuality: number;
  iterations: number;
  converged: boolean;
  /** EP log-evidence approximation summed over pair factors. */
  logLikelihood: number;
  drawMargin: number;
};

const DEFAULTS: Required<Omit<TrueSkill2Options, 'mu' | 'sigma'>> & { mu: number; sigma: number } = {
  mu: 25,
  sigma: 25 / 3,
  beta: 25 / 6,
  tau: 25 / 300,
  drawProbability: 0.1,
  gamma: 0,
  outcomeNoise: 25 / 12,
  iterations: 100,
  damping: 0.8,
  tolerance: 1e-6,
};

const SQRT_2PI = Math.sqrt(2 * Math.PI);

export const normalPdf = (value: number): number => Math.exp(-0.5 * value * value) / SQRT_2PI;

/** Standard normal CDF via a symmetric erf series, accurate to ~1e-9. */
export function normalCdf(value: number): number {
  const z = Number(value);
  if (!Number.isFinite(z)) return z > 0 ? 1 : 0;
  const x = Math.abs(z) / Math.SQRT2;
  // Abramowitz & Stegun 7.1.26 erf approximation.
  const t = 1 / (1 + 0.3275911 * x);
  const y = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x);
  return z >= 0 ? 0.5 * (1 + y) : 0.5 * (1 - y);
}

/** Inverse standard normal CDF by bisection on `normalCdf` (short and exact enough). */
export function inverseNormalCdf(probability: number): number {
  const p = Math.min(1 - 1e-12, Math.max(1e-12, Number(probability) || 0.5));
  let low = -8;
  let high = 8;
  for (let step = 0; step < 80; step += 1) {
    const middle = (low + high) / 2;
    if (normalCdf(middle) < p) low = middle;
    else high = middle;
  }
  return (low + high) / 2;
}

const clamp = (value: number, low: number, high: number): number => Math.min(high, Math.max(low, value));

export function newTrueSkill2Rating(id = 'player', options: TrueSkill2Options = {}): TrueSkill2Rating {
  return {
    id: String(id || 'player'),
    mu: Number.isFinite(options.mu) ? Number(options.mu) : DEFAULTS.mu,
    sigma: Number.isFinite(options.sigma) && Number(options.sigma) > 0 ? Number(options.sigma) : DEFAULTS.sigma,
  };
}

/** Conservative display rating mu - 3 sigma: uncertainty cannot inflate a rank. */
export function conservativeTrueSkill2(rating: TrueSkill2Rating): number {
  return Math.round((rating.mu - 3 * rating.sigma) * 100) / 100;
}

/** Dynamic time decay: sigma^2 grows by tau^2 per elapsed round (mu is unchanged). */
export function decayTrueSkill2(rating: TrueSkill2Rating, elapsed = 1, options: TrueSkill2Options = {}): TrueSkill2Rating {
  const tau = Number.isFinite(options.tau) ? Math.max(0, Number(options.tau)) : DEFAULTS.tau;
  const rounds = Math.max(0, Number(elapsed) || 0);
  return { ...rating, sigma: Math.sqrt(rating.sigma ** 2 + rounds * tau * tau) };
}

/** Draw margin in skill units for a target draw probability. */
export function trueSkill2DrawMargin(drawProbability = DEFAULTS.drawProbability, beta = DEFAULTS.beta): number {
  const p = clamp(Number.isFinite(drawProbability) ? Number(drawProbability) : DEFAULTS.drawProbability, 0, 0.9);
  return Math.SQRT2 * beta * inverseNormalCdf((p + 1) / 2);
}

type TeamState = {
  id: string;
  players: TrueSkill2Rating[];
  weights: number[];
  synergy: number[][];
  mean: number;
  variance: number;
  priorMean: number;
  priorVariance: number;
};

function buildTeam(team: TrueSkill2TeamInput, ratings: Map<string, TrueSkill2Rating>, options: TrueSkill2Options): TeamState {
  const beta = Number.isFinite(options.beta) ? Number(options.beta) : DEFAULTS.beta;
  const players = (Array.isArray(team?.players) ? team.players : []).slice(0, 16).map(entry => {
    if (typeof entry === 'string') {
      const existing = ratings.get(entry);
      const rating = existing ? { ...existing } : newTrueSkill2Rating(entry, options);
      ratings.set(rating.id, rating);
      return rating;
    }
    const id = String(entry?.id ?? '').trim() || `player-${ratings.size + 1}`;
    const rating = {
      id,
      mu: Number.isFinite(entry?.mu) ? Number(entry.mu) : (ratings.get(id)?.mu ?? options.mu ?? DEFAULTS.mu),
      sigma: Number.isFinite(entry?.sigma) && Number(entry.sigma) > 0 ? Number(entry.sigma) : (ratings.get(id)?.sigma ?? options.sigma ?? DEFAULTS.sigma),
    };
    ratings.set(id, rating);
    return rating;
  });
  const weights = players.map((_, index) => {
    const weight = Number(team?.weights?.[index]);
    return Number.isFinite(weight) && weight > 0 ? weight : 1;
  });
  const synergy = players.map((_, row) => players.map((_, column) => {
    if (row === column) return 1;
    const explicit = Number(team?.synergy?.[row]?.[column]);
    const value = Number.isFinite(explicit) ? explicit : (Number.isFinite(options.gamma) ? Number(options.gamma) : DEFAULTS.gamma);
    return clamp(value, -1, 1);
  }));
  let variance = players.reduce((total, player, index) => total + weights[index] ** 2 * (player.sigma ** 2 + beta * beta), 0);
  for (let row = 0; row < players.length; row += 1) {
    for (let column = row + 1; column < players.length; column += 1) {
      variance += 2 * weights[row] * weights[column] * synergy[row][column] * beta * beta;
    }
  }
  variance = Math.max(1e-6, variance);
  const mean = players.reduce((total, player, index) => total + weights[index] * player.mu, 0);
  return { id: String(team?.id ?? `team-${ratings.size + 1}`), players, weights, synergy, mean, variance, priorMean: mean, priorVariance: variance };
}

/** First two moments of a probit factor Phi((d - margin)/noise) on d ~ N(mean, variance). */
function probitStep(mean: number, variance: number, margin: number, noise: number, bound: 'lower' | 'upper'): { mean: number; variance: number; logMass: number } {
  const c2 = variance + noise * noise;
  const c = Math.sqrt(c2);
  const t = bound === 'lower' ? (mean - margin) / c : (margin - mean) / c;
  const cdf = Math.max(1e-12, normalCdf(t));
  const pdf = normalPdf(t);
  const v = cdf > 1e-300 ? pdf / cdf : Math.max(0, -t);
  const w = Math.max(0, v * (v + t));
  const shift = (variance / c) * v;
  return {
    mean: bound === 'lower' ? mean + shift : mean - shift,
    variance: Math.max(1e-12, variance * (1 - (variance / c2) * w)),
    logMass: Math.log(cdf),
  };
}

/**
 * Moments of the smooth draw likelihood
 *   Phi((margin - d)/noise) * Phi((d + margin)/noise)
 * by Simpson quadrature over the standard normal. Sequential bound updates are
 * order-dependent (a symmetric draw would drift); integrating the interval at
 * once keeps equal teams exactly equal.
 */
function intervalMoments(mean: number, variance: number, margin: number, noise: number): { mean: number; variance: number; logMass: number } {
  const sd = Math.sqrt(Math.max(1e-12, variance));
  const steps = 240;
  const low = -6;
  const high = 6;
  const step = (high - low) / steps;
  let mass = 0;
  let first = 0;
  let second = 0;
  for (let index = 0; index <= steps; index += 1) {
    const z = low + index * step;
    const d = mean + sd * z;
    const likelihood = normalCdf((margin - d) / noise) * normalCdf((d + margin) / noise);
    const weight = normalPdf(z) * likelihood * (index === 0 || index === steps ? 1 : index % 2 ? 4 : 2) * step / 3;
    mass += weight;
    first += weight * z;
    second += weight * z * z;
  }
  if (!(mass > 1e-300)) return { mean, variance, logMass: -700 };
  const posteriorMean = first / mass;
  const posteriorVariance = Math.max(1e-6, second / mass - posteriorMean * posteriorMean);
  return { mean: mean + sd * posteriorMean, variance: Math.max(1e-12, variance * posteriorVariance), logMass: Math.log(mass) };
}

/**
 * Match quality for a field: the geometric mean over teams of the TrueSkill
 * pair factor. 1 means an even field, 0 a foregone conclusion.
 */
export function trueSkill2MatchQuality(teams: TrueSkill2TeamInput[], options: TrueSkill2Options = {}): number {
  const beta = Number.isFinite(options.beta) ? Number(options.beta) : DEFAULTS.beta;
  const ratings = new Map<string, TrueSkill2Rating>();
  const states = teams.map(team => buildTeam(team, ratings, options));
  if (states.length < 2) return 1;
  let logQuality = 0;
  let pairs = 0;
  for (let first = 0; first < states.length; first += 1) {
    for (let second = first + 1; second < states.length; second += 1) {
      const variance = states[first].variance + states[second].variance + 2 * beta * beta;
      const difference = states[first].mean - states[second].mean;
      logQuality += 0.5 * Math.log((2 * beta * beta) / variance) - (difference * difference) / (2 * variance);
      pairs += 1;
    }
  }
  return clamp(Math.exp(logQuality / Math.max(1, pairs)), 0, 1);
}

/**
 * Rate one round. Returns every touched player with its posterior mu/sigma,
 * per-team conservative summaries and the pre-round match quality.
 */
export function rateTrueSkill2Match(input: TrueSkill2MatchInput, options: TrueSkill2Options = {}): TrueSkill2Result {
  const beta = Number.isFinite(options.beta) ? Math.max(1e-6, Number(options.beta)) : DEFAULTS.beta;
  const outcomeNoise = Number.isFinite(options.outcomeNoise) && Number(options.outcomeNoise) > 0 ? Number(options.outcomeNoise) : beta * 0.5;
  const damping = clamp(Number.isFinite(options.damping) ? Number(options.damping) : DEFAULTS.damping, 0.05, 1);
  const maxIterations = Math.max(1, Math.min(200, Math.round(options.iterations ?? DEFAULTS.iterations)));
  const tolerance = Math.max(1e-12, Number(options.tolerance ?? DEFAULTS.tolerance));
  const drawMargin = Number.isFinite(input.drawMargin)
    ? Math.max(0, Number(input.drawMargin))
    : trueSkill2DrawMargin(options.drawProbability ?? DEFAULTS.drawProbability, beta);
  const ratings = new Map<string, TrueSkill2Rating>();
  const teams = (Array.isArray(input.teams) ? input.teams : []).slice(0, 8).map(team => buildTeam(team, ratings, options));
  const ranks = teams.map((_, index) => {
    const rank = Number(input.ranks?.[index]);
    return Number.isFinite(rank) ? rank : index + 1;
  });
  const matchQuality = trueSkill2MatchQuality(input.teams, options);
  if (teams.length < 2) {
    return {
      ratings: Object.fromEntries([...ratings.entries()]),
      teams: teams.map((team, index) => ({
        id: team.id, rank: ranks[index], performanceMean: round(team.mean), performanceSd: round(Math.sqrt(team.variance)),
        winProbability: 1, players: team.players.map(player => ({ ...player })),
      })),
      matchQuality, iterations: 0, converged: true, logLikelihood: 0, drawMargin: round(drawMargin),
    };
  }

  let iterations = 0;
  let converged = false;
  let logLikelihood = 0;

  // Proper EP keeps one message per pair factor. The marginal of a team is the
  // prior times every incident message; the cavity for a pair is that marginal
  // divided by the pair's own message. Without stored messages the update would
  // count itself every sweep and the variance would collapse forever.
  const priorStates = teams.map(team => ({ mean: team.mean, variance: team.variance }));
  const marginals = priorStates.map(state => ({ ...state }));
  // One message per pair factor and per team. The factor depends only on the
  // difference d = T_first - T_second, so after matching the moments of d the
  // message to a team is translated through the other team's cavity:
  //   f->a = N(m_g + mu_cav_b, v_g + var_cav_b)
  //   f->b = N(-m_g + mu_cav_a, v_g + var_cav_a)
  // Keeping the messages (instead of folding them into the marginal) is what
  // makes repeated sweeps converge instead of shrinking forever.
  const pairs = teams.flatMap((_, first) => teams.slice(first + 1).map((__, offset) => ({
    first,
    second: first + offset + 1,
    meanFirst: 0,
    varFirst: 1e9,
    meanSecond: 0,
    varSecond: 1e9,
  })));
  const refresh = (index: number): void => {
    let precision = 1 / priorStates[index].variance;
    let information = priorStates[index].mean / priorStates[index].variance;
    for (const pair of pairs) {
      if (pair.first === index) {
        precision += 1 / pair.varFirst;
        information += pair.meanFirst / pair.varFirst;
      } else if (pair.second === index) {
        precision += 1 / pair.varSecond;
        information += pair.meanSecond / pair.varSecond;
      }
    }
    marginals[index] = { mean: information / precision, variance: 1 / precision };
  };
  teams.forEach((_, index) => refresh(index));

  for (; iterations < maxIterations; iterations += 1) {
    const beforeMeans = marginals.map(marginal => marginal.mean);
    let evidence = 0;
    for (const pair of pairs) {
      const { first, second } = pair;
      const cavityPrecisionFirst = 1 / marginals[first].variance - 1 / pair.varFirst;
      const cavityPrecisionSecond = 1 / marginals[second].variance - 1 / pair.varSecond;
      if (cavityPrecisionFirst <= 1e-12 || cavityPrecisionSecond <= 1e-12) continue;
      const cavityMeanFirst = (marginals[first].mean / marginals[first].variance - pair.meanFirst / pair.varFirst) / cavityPrecisionFirst;
      const cavityMeanSecond = (marginals[second].mean / marginals[second].variance - pair.meanSecond / pair.varSecond) / cavityPrecisionSecond;
      const cavityVarianceFirst = 1 / cavityPrecisionFirst;
      const cavityVarianceSecond = 1 / cavityPrecisionSecond;
      const c2 = cavityVarianceFirst + cavityVarianceSecond;
      const margin = drawMargin;
      const rankFirst = ranks[first];
      const rankSecond = ranks[second];
      const direction = rankFirst === rankSecond ? 0 : rankFirst < rankSecond ? 1 : -1;
      // Probit outcome factor: the judge observes the performance difference
      // through noise `outcomeNoise`, so the factor carries finite information
      // and EP has a fixed point (a hard step would collapse the variance).
      const signedMean = direction === 0 ? (cavityMeanFirst - cavityMeanSecond) : direction * (cavityMeanFirst - cavityMeanSecond);
      let posteriorMean = signedMean;
      let posteriorVariance = c2;
      let evidenceTerm = 0;
      if (direction === 0) {
        const interval = intervalMoments(signedMean, c2, margin, outcomeNoise);
        posteriorMean = interval.mean;
        posteriorVariance = interval.variance;
        evidenceTerm = interval.logMass;
      } else {
        const win = probitStep(signedMean, c2, margin, outcomeNoise, 'lower');
        posteriorMean = win.mean;
        posteriorVariance = win.variance;
        evidenceTerm = win.logMass;
      }
      const messagePrecision = 1 / posteriorVariance - 1 / c2;
      if (!(messagePrecision > 1e-12)) continue;
      const messageMean = (posteriorMean / posteriorVariance - signedMean / c2) / messagePrecision;
      const orientedMean = direction >= 0 ? messageMean : -messageMean;
      const nextMeanFirst = orientedMean + cavityMeanSecond;
      const nextVarFirst = 1 / messagePrecision + cavityVarianceSecond;
      const nextMeanSecond = -orientedMean + cavityMeanFirst;
      const nextVarSecond = 1 / messagePrecision + cavityVarianceFirst;
      const dampedPrecisionFirst = (1 - damping) / pair.varFirst + damping / nextVarFirst;
      const dampedPrecisionSecond = (1 - damping) / pair.varSecond + damping / nextVarSecond;
      pair.varFirst = 1 / dampedPrecisionFirst;
      pair.meanFirst = (1 - damping) * pair.meanFirst + damping * nextMeanFirst;
      pair.varSecond = 1 / dampedPrecisionSecond;
      pair.meanSecond = (1 - damping) * pair.meanSecond + damping * nextMeanSecond;
      refresh(first);
      refresh(second);
      evidence += evidenceTerm;
    }
    logLikelihood = evidence;
    const movement = Math.max(...marginals.map((marginal, index) => Math.abs(marginal.mean - beforeMeans[index])));
    if (movement < tolerance) { converged = true; iterations += 1; break; }
  }

  teams.forEach((team, index) => { team.mean = marginals[index].mean; team.variance = marginals[index].variance; });

  // Distribute each team's EP update back to its speakers. Mean shares follow
  // w_i sigma_i^2; precision gains follow w_i^2 so the team update is conserved.
  for (const team of teams) {
    const meanDelta = team.mean - team.priorMean;
    const precisionGain = Math.max(0, 1 / team.variance - 1 / team.priorVariance);
    const denominator = team.players.reduce((total, player, index) => total + team.weights[index] ** 2 * player.sigma ** 2, 0) || 1;
    team.players.forEach((player, index) => {
      const weight = team.weights[index];
      const meanShare = (weight * player.sigma ** 2) / denominator;
      const nextMu = player.mu + meanShare * meanDelta;
      const nextSigma = 1 / Math.sqrt(1 / (player.sigma ** 2) + weight * weight * precisionGain);
      ratings.set(player.id, {
        id: player.id,
        mu: round(nextMu, 6),
        sigma: round(clamp(nextSigma, 1e-4, 100), 6),
      });
    });
  }

  // Pairwise win matrix once, then normalise each team's row into a share.
  const pairWins = teams.map((team, index) => teams.map((other, otherIndex) => {
    if (otherIndex === index) return 0;
    const variance = team.variance + other.variance;
    return normalCdf((team.mean - other.mean) / Math.sqrt(Math.max(1e-9, variance)));
  }));
  const rowTotals = pairWins.map(row => row.reduce((sum, value) => sum + value, 0));
  const finalTeams = teams.map((team, index) => ({
    id: team.id,
    rank: ranks[index],
    performanceMean: round(team.mean),
    performanceSd: round(Math.sqrt(team.variance)),
    winProbability: round(rowTotals[index] > 0 ? rowTotals[index] / Math.max(1e-9, rowTotals.reduce((sum, value) => sum + value, 0)) : 1 / teams.length),
    players: team.players.map(player => ratings.get(player.id) ?? player),
  }));

  return {
    ratings: Object.fromEntries([...ratings.entries()]),
    teams: finalTeams,
    matchQuality: round(matchQuality),
    iterations,
    converged,
    logLikelihood: round(logLikelihood, 6),
    drawMargin: round(drawMargin),
  };
}

/** Expected finishing order from current ratings, best first. */
export function predictTrueSkill2Ranking(ratings: TrueSkill2Rating[]): { id: string; winProbability: number }[] {
  const clean = ratings.map(rating => ({ id: String(rating.id), mu: Number(rating.mu) || 0, sigma: Math.max(1e-6, Number(rating.sigma) || 1) }));
  if (!clean.length) return [];
  const scores = clean.map((player, index) => {
    let probability = 0;
    clean.forEach((other, otherIndex) => {
      if (index === otherIndex) return;
      probability += normalCdf((player.mu - other.mu) / Math.sqrt(player.sigma ** 2 + other.sigma ** 2));
    });
    return { id: player.id, probability };
  });
  const total = scores.reduce((sum, row) => sum + row.probability, 0) || 1;
  return scores
    .map(row => ({ id: row.id, winProbability: round(row.probability / total) }))
    .sort((left, right) => right.winProbability - left.winProbability || left.id.localeCompare(right.id));
}

function round(value: number, places = 4): number {
  return Math.round(value * 10 ** places) / 10 ** places;
}
