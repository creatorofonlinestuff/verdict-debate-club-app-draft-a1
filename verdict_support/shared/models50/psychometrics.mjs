// Pillar 3 - Bayesian judge calibration and tournament pairing (Models 21-30).
//
// Speaker tabs and power pairings are only as good as the judge model behind
// them: a harsh panel can compress a 78 into a 74, split panels disagree, and
// Swiss pairing on two-team rounds is a non-bipartite matching problem. These
// models estimate latent strength, separate judge harshness from team skill,
// agree a panel ranking, predict panel reliability, and pair the next round.

import { EPS, clamp, compareStrings, finite, isRecord, mean, mulberry32, round, sum } from './_util.mjs';

const normalPdf = value => Math.exp(-0.5 * value * value) / Math.sqrt(2 * Math.PI);

// Abramowitz-Stegun 7.1.26 erf approximation; |error| < 1.5e-7.
const erf = value => {
  const sign = value < 0 ? -1 : 1;
  const x = Math.abs(value);
  const t = 1 / (1 + 0.3275911 * x);
  const poly = t * (0.254829592 + t * (-0.284496736 + t * (1.421413741 + t * (-1.453152027 + t * 1.061405429))));
  return sign * (1 - poly * Math.exp(-x * x));
};

const normalCdf = value => 0.5 * (1 + erf(value / Math.SQRT2));

// ---------------------------------------------------------------------------
// Model 21 - Bradley-Terry-Davidson
// ---------------------------------------------------------------------------

/**
 * Bradley-Terry-Davidson paired-comparison model with ties:
 *
 *   P(a beats b) = pi_a / (pi_a + pi_b + nu * sqrt(pi_a pi_b))
 *   P(tie)       = nu * sqrt(pi_a pi_b) / (pi_a + pi_b + nu * sqrt(pi_a pi_b))
 *
 * Fit by gradient ascent on log(pi) with L2 shrinkage, mean-centred for
 * identifiability. Ratings are exp(theta) with geometric mean 1, so a 2.0
 * rating means twice the odds of a 1.0 rating.
 */
export function bradleyTerryDavidson(matches, options = {}) {
  const clean = (Array.isArray(matches) ? matches : []).filter(isRecord).map(entry => {
    const a = String(entry.a ?? entry.winner ?? entry.teamA ?? '').trim();
    const b = String(entry.b ?? entry.loser ?? entry.teamB ?? '').trim();
    const raw = String(entry.outcome ?? entry.result ?? '').toLowerCase();
    const outcome = raw === 'tie' || raw === 'draw' ? 'tie' : raw === 'b' ? 'b' : 'a';
    return { a, b, outcome };
  }).filter(entry => entry.a && entry.b && entry.a !== entry.b);
  const players = [...new Set(clean.flatMap(entry => [entry.a, entry.b]))].sort(compareStrings);
  const n = players.length;
  if (!n) return { ratings: {}, logLikelihood: 0, iterations: 0, converged: true };
  const index = new Map(players.map((id, position) => [id, position]));
  const nu = clamp(finite(options.tieNu, 1), 0.01, 10);
  const learningRate = clamp(finite(options.learningRate, 0.08), 1e-4, 1);
  const l2 = clamp(finite(options.l2, 0.01), 0, 1);
  const evaluate = (params) => {
    const gradient = new Array(n).fill(0);
    let likelihood = 0;
    for (const entry of clean) {
      const ia = index.get(entry.a);
      const ib = index.get(entry.b);
      const ta = params[ia];
      const tb = params[ib];
      const ea = Math.exp(ta);
      const eb = Math.exp(tb);
      const et = nu * Math.exp((ta + tb) / 2);
      const denom = ea + eb + et;
      const da = ea / denom;
      const db = eb / denom;
      const dt = et / denom;
      if (entry.outcome === 'a') {
        likelihood += Math.log(Math.max(da, 1e-12));
        gradient[ia] += 1 - da;
        gradient[ib] -= db;
      } else if (entry.outcome === 'b') {
        likelihood += Math.log(Math.max(db, 1e-12));
        gradient[ia] -= da;
        gradient[ib] += 1 - db;
      } else {
        likelihood += Math.log(Math.max(dt, 1e-12));
        gradient[ia] += 0.5 - da;
        gradient[ib] += 0.5 - db;
      }
    }
    likelihood -= l2 * sum(params.map(value => value * value));
    for (let player = 0; player < n; player += 1) gradient[player] -= 2 * l2 * params[player];
    return { likelihood, gradient };
  };
  // Log-abilities are clamped to [-10, 10] and a backtracking line search
  // guarantees the log-likelihood never decreases between iterations.
  let theta = new Array(n).fill(0);
  let current = evaluate(theta);
  let monotone = true;
  let converged = false;
  let iterations = 0;
  for (; iterations < 600; iterations += 1) {
    const direction = current.gradient.map(value => value / Math.max(1, clean.length));
    let step = learningRate;
    let candidate = theta.map((value, player) => clamp(value + step * direction[player], -10, 10));
    let next = evaluate(candidate);
    let attempts = 0;
    while (next.likelihood < current.likelihood - 1e-12 && attempts < 24) {
      step /= 2;
      attempts += 1;
      candidate = theta.map((value, player) => clamp(value + step * direction[player], -10, 10));
      next = evaluate(candidate);
    }
    // Centering all log-abilities is a likelihood-preserving symmetry.
    const center = mean(candidate);
    candidate = candidate.map(value => clamp(value - center, -10, 10));
    next = evaluate(candidate);
    if (next.likelihood < current.likelihood - 1e-9) monotone = false;
    const delta = Math.max(...candidate.map((value, player) => Math.abs(value - theta[player])));
    theta = candidate;
    current = next;
    if (delta < 1e-11) { converged = true; iterations += 1; break; }
  }
  const ratings = Object.fromEntries(players.map((id, position) => [id, round(Math.exp(theta[position]))]));
  return { ratings, logLikelihood: round(current.likelihood), iterations, converged, monotone, players: n };
}

// ---------------------------------------------------------------------------
// Model 22 - 2PL judge IRT
// ---------------------------------------------------------------------------

/**
 * Two-parameter logistic judge model:
 *
 *   P(Y_ij > s) = sigma(beta_j (theta_i - alpha_j - tau_s))
 *
 * theta_i is a team's latent strength, alpha_j a judge's harshness and beta_j
 * their discrimination (beta = exp(raw) keeps it strictly positive). For a
 * binary ballot s = 0, so P(team i wins judge j's ballot) = sigma(beta_j (theta_i - alpha_j)).
 * Fitted by deterministic joint gradient ascent with L2 shrinkage; theta is
 * mean-centred for identifiability, so harsh panels cannot tank a team tab.
 */
export function judgeIrt2pl(responses, options = {}) {
  const clean = (Array.isArray(responses) ? responses : []).filter(isRecord).map(entry => ({
    judgeId: String(entry.judgeId ?? entry.judge ?? '').trim(),
    teamId: String(entry.teamId ?? entry.team ?? entry.subject ?? '').trim(),
    score: clamp(finite(entry.score ?? entry.correct ?? entry.win, 0), 0, 1),
  })).filter(entry => entry.judgeId && entry.teamId);
  const teams = [...new Set(clean.map(entry => entry.teamId))].sort(compareStrings);
  const judges = [...new Set(clean.map(entry => entry.judgeId))].sort(compareStrings);
  if (!teams.length || !judges.length) return { ability: {}, harshness: {}, discrimination: {}, logLikelihood: 0, iterations: 0 };
  const teamIndex = new Map(teams.map((id, position) => [id, position]));
  const judgeIndex = new Map(judges.map((id, position) => [id, position]));
  const THETA_BOUND = 10;
  const ALPHA_BOUND = 10;
  const RAW_BETA_MIN = Math.log(0.05);
  const RAW_BETA_MAX = Math.log(8);
  let theta = new Array(teams.length).fill(0);
  let alpha = new Array(judges.length).fill(0);
  let rawBeta = new Array(judges.length).fill(0);
  const learningRate = clamp(finite(options.learningRate, 0.08), 1e-4, 1);
  const l2 = clamp(finite(options.l2, 0.02), 0, 1);
  const evaluate = (thetaValues, alphaValues, betaValues) => {
    const gradTheta = new Array(teams.length).fill(0);
    const gradAlpha = new Array(judges.length).fill(0);
    const gradBeta = new Array(judges.length).fill(0);
    let likelihood = 0;
    for (const entry of clean) {
      const i = teamIndex.get(entry.teamId);
      const j = judgeIndex.get(entry.judgeId);
      const beta = Math.exp(betaValues[j]);
      const z = beta * (thetaValues[i] - alphaValues[j]);
      const p = 1 / (1 + Math.exp(-clamp(z, -40, 40)));
      const residual = entry.score - p;
      likelihood += entry.score * Math.log(Math.max(p, 1e-12)) + (1 - entry.score) * Math.log(Math.max(1 - p, 1e-12));
      gradTheta[i] += beta * residual;
      gradAlpha[j] -= beta * residual;
      gradBeta[j] += beta * (thetaValues[i] - alphaValues[j]) * residual;
    }
    likelihood -= l2 * (sum(thetaValues.map(value => value * value)) + sum(alphaValues.map(value => value * value)) + sum(betaValues.map(value => value * value)));
    for (let i = 0; i < thetaValues.length; i += 1) gradTheta[i] -= 2 * l2 * thetaValues[i];
    for (let j = 0; j < alphaValues.length; j += 1) {
      gradAlpha[j] -= 2 * l2 * alphaValues[j];
      gradBeta[j] -= 2 * l2 * betaValues[j];
    }
    return { likelihood, gradTheta, gradAlpha, gradBeta };
  };
  // Discrimination is clamped to [0.05, 8] and log-abilities to [-10, 10];
  // the backtracking line search makes the log-likelihood monotone.
  let current = evaluate(theta, alpha, rawBeta);
  const scale = Math.max(1, clean.length);
  let monotone = true;
  let iterations = 0;
  for (; iterations < 500; iterations += 1) {
    let step = learningRate;
    let accepted = null;
    for (let attempt = 0; attempt < 24; attempt += 1) {
      const candidateTheta = theta.map((value, i) => clamp(value + step * (current.gradTheta[i] / scale), -THETA_BOUND, THETA_BOUND));
      const candidateAlpha = alpha.map((value, j) => clamp(value + step * (current.gradAlpha[j] / scale), -ALPHA_BOUND, ALPHA_BOUND));
      const candidateBeta = rawBeta.map((value, j) => clamp(value + step * (current.gradBeta[j] / scale), RAW_BETA_MIN, RAW_BETA_MAX));
      // Shifting theta and alpha together leaves every z unchanged.
      const center = mean(candidateTheta);
      const centeredTheta = candidateTheta.map(value => value - center);
      const centeredAlpha = candidateAlpha.map(value => clamp(value - center, -ALPHA_BOUND, ALPHA_BOUND));
      const evaluated = evaluate(centeredTheta, centeredAlpha, candidateBeta);
      if (evaluated.likelihood >= current.likelihood - 1e-12) {
        accepted = { theta: centeredTheta, alpha: centeredAlpha, rawBeta: candidateBeta, evaluated };
        break;
      }
      step /= 2;
    }
    if (!accepted) break;
    const delta = Math.max(
      ...accepted.theta.map((value, i) => Math.abs(value - theta[i])),
      ...accepted.alpha.map((value, j) => Math.abs(value - alpha[j])),
      ...accepted.rawBeta.map((value, j) => Math.abs(value - rawBeta[j])),
    );
    if (accepted.evaluated.likelihood < current.likelihood - 1e-9) monotone = false;
    theta = accepted.theta;
    alpha = accepted.alpha;
    rawBeta = accepted.rawBeta;
    current = accepted.evaluated;
    if (delta < 1e-10) { iterations += 1; break; }
  }
  return {
    ability: Object.fromEntries(teams.map((id, position) => [id, round(theta[position])])),
    harshness: Object.fromEntries(judges.map((id, position) => [id, round(alpha[position])])),
    discrimination: Object.fromEntries(judges.map((id, position) => [id, round(Math.exp(rawBeta[position]))])),
    logLikelihood: round(current.likelihood),
    iterations,
    monotone,
  };
}

// ---------------------------------------------------------------------------
// Model 23 - Glicko-2
// ---------------------------------------------------------------------------

/**
 * Glicko-2 rating update for one player over one rating period.
 *
 * The rating deviation phi grows with volatility when idle and shrinks after
 * games; volatility sigma is re-estimated with the Illinois algorithm on
 *
 *   f(x) = (e^x (delta^2 - phi^2 - v - e^x)) / (2 (phi^2 + v + e^x)^2) - (x - a) / tau^2
 *
 * so a player whose results are surprisingly extreme for their RD gets a
 * larger sigma and rebounds faster. Scale factor 173.7178 maps to the
 * 1500/350 display scale.
 */
export function glicko2Update(player, opponents, options = {}) {
  const tau = clamp(finite(options.tau, 0.5), 0.01, 2);
  const scale = 173.7178;
  const rating = finite(player?.rating, 1500);
  const rd = finite(player?.rd, 350);
  const volatility = Math.max(1e-9, finite(player?.volatility, 0.06));
  const mu = (rating - 1500) / scale;
  const phi = Math.max(1e-9, rd / scale);
  const games = (Array.isArray(opponents) ? opponents : []).filter(isRecord).map(entry => ({
    mu: (finite(entry.rating, 1500) - 1500) / scale,
    phi: Math.max(0.01, finite(entry.rd, 350) / scale),
    score: clamp(finite(entry.score, 0.5), 0, 1),
  }));
  const g = phiJ => 1 / Math.sqrt(1 + (3 * phiJ * phiJ) / (Math.PI * Math.PI));
  const expectation = (muJ, phiJ) => 1 / (1 + Math.exp(-g(phiJ) * (mu - muJ)));

  if (!games.length) {
    const phiPrime = Math.sqrt(phi * phi + volatility * volatility);
    return {
      rating: round(rating, 2),
      rd: round(phiPrime * scale, 2),
      volatility: round(volatility, 6),
      ratingDelta: 0,
      rdDelta: round((phiPrime - phi) * scale, 2),
      games: 0,
    };
  }

  let vInverse = 0;
  let deltaSum = 0;
  for (const game of games) {
    const gj = g(game.phi);
    const expectationJ = expectation(game.mu, game.phi);
    vInverse += gj * gj * expectationJ * (1 - expectationJ);
    deltaSum += gj * (game.score - expectationJ);
  }
  const v = vInverse > EPS ? 1 / vInverse : 1e6;
  const delta = v * deltaSum;

  const a = Math.log(volatility * volatility);
  const f = x => {
    const ex = Math.exp(x);
    return (ex * (delta * delta - phi * phi - v - ex)) / (2 * (phi * phi + v + ex) ** 2) - (x - a) / (tau * tau);
  };
  let A = a;
  let B;
  if (delta * delta > phi * phi + v) B = Math.log(delta * delta - phi * phi - v);
  else {
    let k = 1;
    while (f(a - k * tau) < 0 && k < 100) k += 1;
    B = a - k * tau;
  }
  let fA = f(A);
  let fB = f(B);
  // Illinois algorithm: deterministic bracket, tolerance 1e-10, <= 100 steps.
  for (let iteration = 0; iteration < 100 && Math.abs(B - A) > 1e-10; iteration += 1) {
    const C = A + ((A - B) * fA) / (fB - fA);
    const fC = f(C);
    if (fC * fB < 0) { A = B; fA = fB; } else fA /= 2;
    B = C;
    fB = fC;
  }
  const sigmaPrime = Math.max(1e-9, Math.exp(A / 2));
  const phiStar = Math.sqrt(phi * phi + sigmaPrime * sigmaPrime);
  const phiPrime = 1 / Math.sqrt(1 / (phiStar * phiStar) + 1 / v);
  const muPrime = mu + phiPrime * phiPrime * deltaSum;
  return {
    rating: round(muPrime * scale + 1500, 2),
    rd: round(phiPrime * scale, 2),
    volatility: round(sigmaPrime, 9),
    ratingDelta: round((muPrime - mu) * scale, 2),
    rdDelta: round((phiPrime - phi) * scale, 2),
    games: games.length,
  };
}

// ---------------------------------------------------------------------------
// Model 24 - TrueSkill speaker / partner-synergy decomposition
// ---------------------------------------------------------------------------

/**
 * Approximate TrueSkill factor graph with expectation propagation.
 *
 * A team's performance is the sum of its speakers' skills plus a shared
 * synergy latent (does this pair lift each other?), with performance noise
 * beta. The outcome is a truncated Gaussian on the performance difference:
 *
 *   c^2 = sum sigma_i^2 + 2 beta^2,   d = meanA - meanB
 *   win:  v = phi(d/c)/Phi(d/c),  w = v (v + d/c)
 *   mu_i += sigma_i^2 / c * v,       sigma_i^2 *= 1 - sigma_i^2 / c^2 * w
 *
 * Draws use the epsilon-margin truncated Gaussian. A few sweeps over the match
 * list are enough for stable speaker-level mu/sigma and per-pair synergy.
 */
export function trueSkillDecomposition(matches, options = {}) {
  const mu0 = finite(options.mu, 25);
  const sigma0 = Math.max(1e-6, finite(options.sigma, 25 / 3));
  const beta = Math.max(1e-6, finite(options.beta, sigma0 / 2));
  const tau = Math.max(0, finite(options.tau, 0.1));
  const synergySigma = Math.max(1e-6, finite(options.synergySigma, 2));
  const sweeps = clamp(Math.trunc(finite(options.iterations, 4)), 1, 20);
  const drawMargin = Math.max(0, finite(options.drawMargin, 0.1));
  const speakers = new Map();
  const synergy = new Map();
  const ensureSpeaker = id => {
    if (!speakers.has(id)) speakers.set(id, { mu: mu0, sigma: sigma0, games: 0 });
    return speakers.get(id);
  };
  const pairKey = ids => [...ids].sort(compareStrings).join('+');
  const ensureSynergy = key => {
    if (!synergy.has(key)) synergy.set(key, { mu: 0, sigma: synergySigma, games: 0 });
    return synergy.get(key);
  };
  const clean = (Array.isArray(matches) ? matches : []).filter(isRecord).map(entry => {
    const teamA = (Array.isArray(entry.teamA) ? entry.teamA : entry.teamA ? [entry.teamA] : []).map(String).filter(Boolean);
    const teamB = (Array.isArray(entry.teamB) ? entry.teamB : entry.teamB ? [entry.teamB] : []).map(String).filter(Boolean);
    const score = clamp(finite(entry.score ?? entry.outcome, 1), 0, 1);
    return { teamA, teamB, score };
  }).filter(entry => entry.teamA.length && entry.teamB.length);

  for (let sweep = 0; sweep < sweeps; sweep += 1) {
    for (const match of clean) {
      const keyA = pairKey(match.teamA);
      const keyB = pairKey(match.teamB);
      const playersA = match.teamA.map(ensureSpeaker);
      const playersB = match.teamB.map(ensureSpeaker);
      const synA = ensureSynergy(keyA);
      const synB = ensureSynergy(keyB);
      for (const player of [...playersA, ...playersB]) player.sigma = Math.sqrt(player.sigma * player.sigma + tau * tau);
      const varA = sum(playersA.map(player => player.sigma ** 2)) + synA.sigma ** 2;
      const varB = sum(playersB.map(player => player.sigma ** 2)) + synB.sigma ** 2;
      const meanA = sum(playersA.map(player => player.mu)) + synA.mu;
      const meanB = sum(playersB.map(player => player.mu)) + synB.mu;
      const c2 = varA + varB + 2 * beta * beta;
      const c = Math.sqrt(c2);
      if (c <= EPS) continue;
      const d = meanA - meanB;

      let v = 0;
      let w = 0;
      if (match.score > 0.5) {
        const t = d / c;
        const cdf = Math.max(normalCdf(t), 1e-9);
        v = normalPdf(t) / cdf;
        w = v * (v + t);
      } else if (match.score < 0.5) {
        const t = -d / c;
        const cdf = Math.max(normalCdf(t), 1e-9);
        v = -(normalPdf(t) / cdf);
        w = (normalPdf(t) / cdf) * (normalPdf(t) / cdf + t);
      } else {
        const t = Math.abs(d) / c;
        const eps = drawMargin;
        const cdf = Math.max(normalCdf(eps - t) - normalCdf(-eps - t), 1e-9);
        const pdf = normalPdf(-eps - t) - normalPdf(eps - t);
        v = Math.sign(d || 1) * (pdf / cdf);
        w = ((eps - t) * normalPdf(eps - t) + (eps + t) * normalPdf(-eps - t)) / cdf;
      }
      const apply = (player, sign) => {
        const muDelta = sign * (player.sigma ** 2 / c) * v;
        const sigmaFactor = Math.max(0.0001, 1 - (player.sigma ** 2 / c2) * w);
        player.mu += muDelta;
        player.sigma = Math.max(1e-6, player.sigma * Math.sqrt(sigmaFactor));
      };
      for (const player of playersA) apply(player, 1);
      for (const player of playersB) apply(player, -1);
      synA.mu += (synA.sigma ** 2 / c) * v;
      synA.sigma = Math.max(1e-6, synA.sigma * Math.sqrt(Math.max(0.0001, 1 - (synA.sigma ** 2 / c2) * w)));
      synB.mu -= (synB.sigma ** 2 / c) * v;
      synB.sigma = Math.max(1e-6, synB.sigma * Math.sqrt(Math.max(0.0001, 1 - (synB.sigma ** 2 / c2) * w)));
      synA.games += 1;
      synB.games += 1;
      if (sweep === 0) for (const player of [...playersA, ...playersB]) player.games += 1;
    }
  }
  return {
    speakers: Object.fromEntries([...speakers.entries()].sort(([left], [right]) => compareStrings(left, right))
      .map(([id, value]) => [id, { mu: round(value.mu), sigma: round(value.sigma), games: value.games }])),
    synergy: Object.fromEntries([...synergy.entries()].sort(([left], [right]) => compareStrings(left, right))
      .map(([id, value]) => [id, { mu: round(value.mu), sigma: round(value.sigma), games: value.games }])),
    matches: clean.length,
  };
}

// ---------------------------------------------------------------------------
// Model 25 - judge vs. panel KL drift
// ---------------------------------------------------------------------------

/**
 * Distributional drift between one judge and the panel:
 *
 *   D_KL(P_judge || P_panel),   JS = 0.5 KL(P_j || M) + 0.5 KL(P_p || M)
 *
 * over a smoothed histogram of ballot scores. KL is asymmetric (a lenient
 * outlier spreads mass where the panel has little) while Jensen-Shannon is
 * symmetric and bounded, so both are reported. A judge is flagged when either
 * exceeds its threshold.
 */
export function panelKlDivergence(judgeScores, panelScores, options = {}) {
  const judge = (Array.isArray(judgeScores) ? judgeScores : []).map(value => finite(value, 0));
  const panel = (Array.isArray(panelScores) ? panelScores : []).map(value => finite(value, 0));
  const bins = clamp(Math.trunc(finite(options.bins, 5)), 2, 20);
  const smoothing = Math.max(1e-6, finite(options.smoothing, 0.5));
  const klThreshold = Math.max(0, finite(options.klThreshold, 0.5));
  const jsThreshold = Math.max(0, finite(options.jsThreshold, 0.2));
  if (!judge.length || !panel.length) return { kl: 0, js: 0, flagged: false, judgeDistribution: [], panelDistribution: [] };
  const all = [...judge, ...panel];
  const low = Math.min(...all);
  const high = Math.max(...all);
  const width = high - low || 1;
  const histogram = values => {
    const counts = new Array(bins).fill(0);
    for (const value of values) {
      const bucket = clamp(Math.floor(((value - low) / width) * bins), 0, bins - 1);
      counts[bucket] += 1;
    }
    const smoothed = counts.map(count => count + smoothing);
    const total = sum(smoothed);
    return smoothed.map(count => count / total);
  };
  const p = histogram(judge);
  const q = histogram(panel);
  const mid = p.map((value, index) => 0.5 * (value + q[index]));
  const klTo = (values, reference) => Math.max(0, sum(values.map((value, index) => (value > EPS ? value * Math.log(value / Math.max(reference[index], 1e-12)) : 0))));
  const klPQ = klTo(p, q);
  const klQP = klTo(q, p);
  const js = 0.5 * sum(p.map((value, index) => (value > EPS ? value * Math.log(value / mid[index]) : 0)))
    + 0.5 * sum(q.map((value, index) => (value > EPS ? value * Math.log(value / mid[index]) : 0)));
  return {
    kl: round(klPQ),
    reverseKl: round(klQP),
    js: round(js),
    flagged: klPQ > klThreshold || js > jsThreshold,
    klThreshold,
    jsThreshold,
    judgeDistribution: p.map(value => round(value)),
    panelDistribution: q.map(value => round(value)),
  };
}

// ---------------------------------------------------------------------------
// Model 26 - Kemeny-Young panel consensus
// ---------------------------------------------------------------------------

/**
 * Kemeny-Young consensus ranking: the permutation minimising Kendall-tau
 * distance to every ballot, equivalently maximising
 *
 *   score(pi) = sum_{a before b in pi} margin(a, b)
 *
 * where margin(a, b) = #ballots preferring a to b - #preferring b to a. Exact
 * over all permutations for up to 7 candidates (5040). Ties break to the
 * lexicographically smallest ranking so split 3/5/7-judge panels resolve
 * deterministically.
 */
export function kemenyYoung(ballots) {
  const cleanBallots = (Array.isArray(ballots) ? ballots : [])
    .map(ballot => (Array.isArray(ballot) ? ballot.map(value => String(value).trim()).filter(Boolean) : []))
    .filter(ballot => ballot.length >= 1);
  const candidates = [...new Set(cleanBallots.flat())].sort(compareStrings);
  const n = candidates.length;
  if (n < 2) return { ranking: candidates, score: 0, tiedRankings: n ? 1 : 0, pairwise: {}, candidates };
  if (n > 7) return { ranking: null, score: 0, tiedRankings: 0, pairwise: {}, candidates, reason: 'too_many_candidates' };
  const wins = Object.fromEntries(candidates.map(a => [a, Object.fromEntries(candidates.map(b => [b, 0]))]));
  for (const ballot of cleanBallots) {
    for (let i = 0; i < ballot.length; i += 1) {
      for (let j = i + 1; j < ballot.length; j += 1) {
        if (wins[ballot[i]] && wins[ballot[j]]) wins[ballot[i]][ballot[j]] += 1;
      }
    }
  }
  const margin = (a, b) => wins[a][b] - wins[b][a];
  const permutations = [];
  const build = (remaining, prefix) => {
    if (!remaining.length) { permutations.push([...prefix]); return; }
    for (const candidate of remaining) {
      build(remaining.filter(other => other !== candidate), [...prefix, candidate]);
    }
  };
  build(candidates, []);
  let bestScore = -Infinity;
  const bestRankings = [];
  for (const permutation of permutations) {
    let score = 0;
    for (let i = 0; i < permutation.length; i += 1) {
      for (let j = i + 1; j < permutation.length; j += 1) score += margin(permutation[i], permutation[j]);
    }
    if (score > bestScore + EPS) { bestScore = score; bestRankings.length = 0; bestRankings.push(permutation); }
    else if (Math.abs(score - bestScore) <= EPS) bestRankings.push(permutation);
  }
  bestRankings.sort((left, right) => compareStrings(left.join('>'), right.join('>')));
  return {
    ranking: bestRankings[0],
    score: round(bestScore),
    tiedRankings: bestRankings.length,
    alternatives: bestRankings.slice(0, 5),
    pairwise: Object.fromEntries(candidates.map(a => [a, Object.fromEntries(candidates.map(b => [b, margin(a, b)]))])),
    candidates,
  };
}

// ---------------------------------------------------------------------------
// Model 27 - Spearman-Brown panel reliability
// ---------------------------------------------------------------------------

/**
 * Spearman-Brown prophecy:
 *
 *   r_k = k r_1 / (1 + (k - 1) r_1)
 *
 * predicting a k-judge panel's reliability from one judge's. Concave in k:
 * going from 1 to 3 judges buys far more than 5 to 7, which is exactly why a
 * 7-judge final panel is not 7x more reliable than a single chair.
 */
export function spearmanBrownReliability(singleRaterReliability, panelSize) {
  const r1 = clamp(finite(singleRaterReliability, 0), -0.999, 0.999);
  const k = clamp(Math.trunc(finite(panelSize, 1)), 1, 100);
  const denom = 1 + (k - 1) * r1;
  if (denom <= 1e-9) return 0;
  return round(clamp((k * r1) / denom, 0, 1));
}

// ---------------------------------------------------------------------------
// Model 28 - Blossom Swiss matching
// ---------------------------------------------------------------------------

// Edmonds' blossom maximum-cardinality matching (O(V^3)), deterministic.
function maximumMatching(n, adjacency) {
  const match = new Array(n).fill(-1);
  const p = new Array(n).fill(-1);
  const base = new Array(n).fill(0);
  const used = new Array(n).fill(false);
  const blossom = new Array(n).fill(false);
  let queue = [];

  const lca = (a, b) => {
    const seen = new Array(n).fill(false);
    for (;;) {
      a = base[a];
      seen[a] = true;
      if (match[a] === -1) break;
      a = p[match[a]];
    }
    for (;;) {
      b = base[b];
      if (seen[b]) return b;
      b = p[match[b]];
    }
  };

  const markPath = (v, rootBase, child) => {
    while (base[v] !== rootBase) {
      blossom[base[v]] = true;
      blossom[base[match[v]]] = true;
      p[v] = child;
      child = match[v];
      v = p[match[v]];
    }
  };

  const findPath = root => {
    used.fill(false);
    p.fill(-1);
    for (let i = 0; i < n; i += 1) base[i] = i;
    used[root] = true;
    queue = [root];
    for (let head = 0; head < queue.length; head += 1) {
      const v = queue[head];
      for (const to of adjacency[v]) {
        if (base[v] === base[to] || match[v] === to) continue;
        if (to === root || (match[to] !== -1 && p[match[to]] !== -1)) {
          const currentBase = lca(v, to);
          blossom.fill(false);
          markPath(v, currentBase, to);
          markPath(to, currentBase, v);
          for (let i = 0; i < n; i += 1) {
            if (!blossom[base[i]]) continue;
            base[i] = currentBase;
            if (!used[i]) { used[i] = true; queue.push(i); }
          }
        } else if (p[to] === -1) {
          p[to] = v;
          if (match[to] === -1) return to;
          used[match[to]] = true;
          queue.push(match[to]);
        }
      }
    }
    return -1;
  };

  for (let vertex = 0; vertex < n; vertex += 1) {
    if (match[vertex] !== -1) continue;
    const found = findPath(vertex);
    if (found === -1) continue;
    let current = found;
    while (current !== -1) {
      const previous = p[current];
      const next = previous === -1 ? -1 : match[previous];
      match[current] = previous;
      if (previous !== -1) match[previous] = current;
      current = next;
    }
  }
  return match;
}

/**
 * Maximum-cardinality matching on a general (non-bipartite) graph.
 *
 * Swiss rooms are teams paired 1-2, 3-4, ... - the pairing graph is not
 * bipartite because a team can be the high or the low seed of its room, so a
 * bipartite Hungarian assignment is the wrong algorithm. Edmonds' blossom
 * contraction handles odd cycles exactly. Edges are sanitised (no self-loops,
 * no duplicates) and the matching is deterministic.
 */
export function blossomMaximumMatching(vertexCount, edges) {
  const n = clamp(Math.trunc(finite(vertexCount, 0)), 0, 256);
  const adjacency = Array.from({ length: n }, () => []);
  const seen = new Set();
  let accepted = 0;
  for (const edge of Array.isArray(edges) ? edges : []) {
    if (!isRecord(edge)) continue;
    const a = Math.trunc(finite(edge.a ?? edge.u ?? edge.from, -1));
    const b = Math.trunc(finite(edge.b ?? edge.v ?? edge.to, -1));
    if (a < 0 || b < 0 || a >= n || b >= n || a === b) continue;
    const key = a < b ? `${a}:${b}` : `${b}:${a}`;
    if (seen.has(key)) continue;
    seen.add(key);
    adjacency[a].push(b);
    adjacency[b].push(a);
    accepted += 1;
  }
  for (const list of adjacency) list.sort((left, right) => left - right);
  const match = maximumMatching(n, adjacency);
  const pairs = [];
  for (let vertex = 0; vertex < n; vertex += 1) {
    if (match[vertex] > vertex) pairs.push({ a: vertex, b: match[vertex] });
  }
  const unmatched = Array.from({ length: n }, (_, index) => index).filter(index => match[index] === -1);
  return { pairs, unmatched, cardinality: pairs.length, edges: accepted };
}

/**
 * Swiss pairing as a bottleneck matching problem.
 *
 * "Within a bracket, no team should be paired far from its power" is a
 * minimax objective, so binary search the smallest spread threshold for which
 * a perfect matching exists, then return that blossom matching. An odd field
 * gives the bye to the lowest-power team (or `byeId`). The result is
 * deterministic and minimises the worst room spread.
 */
export function swissBlossomPairing(teams, options = {}) {
  const clean = (Array.isArray(teams) ? teams : []).filter(isRecord).map(entry => ({
    id: String(entry.id ?? entry.teamId ?? '').trim(),
    power: finite(entry.power ?? entry.points ?? entry.score, 0),
  })).filter(entry => entry.id);
  clean.sort((left, right) => right.power - left.power || compareStrings(left.id, right.id));
  const n = clean.length;
  if (n < 2) return { pairs: [], bye: n ? clean[0].id : null, threshold: 0, maxSpread: 0, repeatPairings: 0 };
  const pairKey = (a, b) => (a < b ? `${a}:${b}` : `${b}:${a}`);
  const previousPairs = new Set();
  for (const entry of Array.isArray(options.previousPairs) ? options.previousPairs : []) {
    const pair = Array.isArray(entry) ? entry : isRecord(entry) ? [entry.a ?? entry.teamA, entry.b ?? entry.teamB] : [];
    const a = String(pair[0] ?? '').trim();
    const b = String(pair[1] ?? '').trim();
    if (a && b && a !== b) previousPairs.add(pairKey(a, b));
  }
  const previousByes = new Set((Array.isArray(options.previousByes) ? options.previousByes : []).map(String));
  const odd = n % 2 === 1;
  const byeIndex = odd
    ? (() => {
      const requested = options.byeId ? clean.findIndex(entry => entry.id === String(options.byeId)) : -1;
      if (requested >= 0) return requested;
      const eligible = clean.map((entry, index) => ({ entry, index })).filter(({ entry }) => !previousByes.has(entry.id));
      const pool = eligible.length ? eligible : clean.map((entry, index) => ({ entry, index }));
      let chosen = pool[0];
      for (const item of pool) if (item.entry.power < chosen.entry.power) chosen = item;
      return chosen.index;
    })()
    : -1;
  const active = clean.filter((_, index) => index !== byeIndex);
  const m = active.length;
  const diffs = [];
  for (let i = 0; i < m; i += 1) for (let j = i + 1; j < m; j += 1) diffs.push(Math.abs(active[i].power - active[j].power));
  const candidates = [...new Set(diffs.map(value => round(value)))].sort((left, right) => left - right);
  const matchingAt = (threshold, forbidRepeats) => {
    const edges = [];
    for (let i = 0; i < m; i += 1) {
      for (let j = i + 1; j < m; j += 1) {
        if (Math.abs(active[i].power - active[j].power) > threshold + 1e-9) continue;
        if (forbidRepeats && previousPairs.has(pairKey(active[i].id, active[j].id))) continue;
        edges.push({ a: i, b: j });
      }
    }
    return blossomMaximumMatching(m, edges);
  };
  const solve = forbidRepeats => {
    let low = 0;
    let high = candidates.length - 1;
    let best = candidates.length ? candidates[candidates.length - 1] : 0;
    while (low <= high) {
      const middle = Math.floor((low + high) / 2);
      if (matchingAt(candidates[middle], forbidRepeats).cardinality === Math.floor(m / 2)) { best = candidates[middle]; high = middle - 1; } else low = middle + 1;
    }
    return { best, result: matchingAt(best, forbidRepeats) };
  };
  // Prefer fresh pairings; only allow repeats when no perfect matching exists.
  let solved = solve(previousPairs.size > 0);
  if (solved.result.cardinality !== Math.floor(m / 2) && previousPairs.size > 0) solved = solve(false);
  const { best, result } = solved;
  const pairs = result.pairs.map(pair => ({
    a: active[pair.a].id,
    b: active[pair.b].id,
    spread: round(Math.abs(active[pair.a].power - active[pair.b].power)),
  }));
  return {
    pairs,
    bye: byeIndex >= 0 ? clean[byeIndex].id : null,
    threshold: round(best),
    maxSpread: pairs.length ? Math.max(...pairs.map(pair => pair.spread)) : 0,
    perfect: result.cardinality === Math.floor(m / 2),
    repeatPairings: pairs.filter(pair => previousPairs.has(pairKey(pair.a, pair.b))).length,
  };
}

// ---------------------------------------------------------------------------
// Model 29 - Min-cost max-flow assignment
// ---------------------------------------------------------------------------

/**
 * Integer min-cost max-flow on the assignment network
 * source -> rows -> columns -> sink with unit capacities.
 *
 * Successive shortest augmenting paths (SPFA, since the residual graph can
 * carry negative reverse costs) route every unit at the cheapest available
 * marginal cost, which is globally optimal for the assignment problem. Rooms
 * and positions are columns with capacity, so the same solver balances power
 * brackets, club collisions and OG/OO/CG/CO position counts in one pass.
 */
export function minCostAssignment(costMatrix, options = {}) {
  const matrix = (Array.isArray(costMatrix) ? costMatrix : []).map(row => (Array.isArray(row) ? row : []).map(value => finite(value, 0)));
  const rows = matrix.length;
  const cols = Math.max(0, ...matrix.map(row => row.length));
  if (!rows || !cols) return { assignment: [], totalCost: 0, flow: 0 };
  const columnCapacity = Array.from({ length: cols }, (_, column) => Math.max(1, Math.trunc(finite(options.columnCapacity?.[column], 1))));
  const source = rows + cols;
  const sink = source + 1;
  const graph = Array.from({ length: sink + 1 }, () => []);
  const addEdge = (from, to, capacity, cost) => {
    const forward = { to, capacity, cost, flow: 0, reverse: graph[to].length };
    const backward = { to: from, capacity: 0, cost: -cost, flow: 0, reverse: graph[from].length };
    graph[from].push(forward);
    graph[to].push(backward);
    return forward;
  };
  for (let row = 0; row < rows; row += 1) addEdge(source, row, 1, 0);
  for (let row = 0; row < rows; row += 1) {
    for (let column = 0; column < cols; column += 1) addEdge(row, rows + column, 1, matrix[row][column] ?? 0);
  }
  for (let column = 0; column < cols; column += 1) addEdge(rows + column, sink, columnCapacity[column], 0);

  let flow = 0;
  let totalCost = 0;
  const maxFlow = Math.min(rows, sum(columnCapacity));
  while (flow < maxFlow) {
    const distance = new Array(graph.length).fill(Infinity);
    const inQueue = new Array(graph.length).fill(false);
    const previous = new Array(graph.length).fill(null);
    distance[source] = 0;
    const queue = [source];
    inQueue[source] = true;
    while (queue.length) {
      const current = queue.shift();
      inQueue[current] = false;
      for (const edge of graph[current]) {
        if (edge.capacity - edge.flow <= 0) continue;
        const next = distance[current] + edge.cost;
        if (next < distance[edge.to] - 1e-12) {
          distance[edge.to] = next;
          previous[edge.to] = { node: current, edge };
          if (!inQueue[edge.to]) { inQueue[edge.to] = true; queue.push(edge.to); }
        }
      }
    }
    if (!Number.isFinite(distance[sink])) break;
    let augment = maxFlow - flow;
    for (let node = sink; node !== source; node = previous[node].node) {
      const { edge } = previous[node];
      augment = Math.min(augment, edge.capacity - edge.flow);
    }
      for (let node = sink; node !== source; node = previous[node].node) {
      const { edge } = previous[node];
      edge.flow += augment;
      graph[node][edge.reverse].flow -= augment;
    }
    flow += augment;
    totalCost += augment * distance[sink];
  }
  const assignment = [];
  for (let row = 0; row < rows; row += 1) {
    for (const edge of graph[row]) {
      if (edge.to >= rows && edge.to < rows + cols && edge.flow > 0) assignment.push({ row, column: edge.to - rows, cost: matrix[row][edge.to - rows] ?? 0 });
    }
  }
  return { assignment, totalCost: round(totalCost), flow };
}

/**
 * BP room/position/club balancing on top of the min-cost assignment.
 *
 * Rooms are filled by power band (strongest teams in room 1, ...), positions
 * are costed by how often a team already held them, and club collisions are
 * priced iteratively: solve, count same-club teams per room, raise those
 * costs, and re-solve once. Returns rooms with team ids and positions.
 */
export function balanceBpRooms(teams, options = {}) {
  const clean = (Array.isArray(teams) ? teams : []).filter(isRecord).map(entry => ({
    id: String(entry.id ?? entry.teamId ?? '').trim(),
    power: finite(entry.power ?? entry.points, 0),
    club: String(entry.club ?? entry.institution ?? '').trim(),
    previousPositions: Array.isArray(entry.previousPositions) ? entry.previousPositions.map(String) : [],
  })).filter(entry => entry.id);
  const teamsPerRoom = clamp(Math.trunc(finite(options.teamsPerRoom, 4)), 2, 8);
  const positions = Array.isArray(options.positions) && options.positions.length >= teamsPerRoom
    ? options.positions.slice(0, teamsPerRoom).map(String)
    : ['og', 'oo', 'cg', 'co'].slice(0, teamsPerRoom);
  const roomCount = Math.max(1, Math.ceil(clean.length / teamsPerRoom));
  const sortedByPower = [...clean].sort((left, right) => right.power - left.power || compareStrings(left.id, right.id));
  const roomTargets = Array.from({ length: roomCount }, (_, room) => {
    const slice = sortedByPower.slice(room * teamsPerRoom, (room + 1) * teamsPerRoom);
    return slice.length ? mean(slice.map(entry => entry.power)) : 0;
  });
  const slots = [];
  for (let room = 0; room < roomCount; room += 1) {
    for (let position = 0; position < teamsPerRoom; position += 1) slots.push({ room, position: positions[position] });
  }
  const buildCosts = clubPenalty => clean.map(team => slots.map(slot => {
    const powerCost = Math.abs(team.power - roomTargets[slot.room]) / 100;
    const positionCost = team.previousPositions.includes(slot.position) ? 0.75 : 0;
    return powerCost + positionCost + (clubPenalty[clubKey(team.club, slot.room)] ?? 0);
  }));
  const clubKey = (club, room) => `${club}@${room}`;
  const clubPenalty = {};
  let solution = minCostAssignment(buildCosts(clubPenalty), { columnCapacity: slots.map(() => 1) });
  for (let pass = 0; pass < 2; pass += 1) {
    const roomTeams = new Map();
    for (const { row, column } of solution.assignment) {
      const room = slots[column].room;
      const list = roomTeams.get(room) ?? [];
      list.push(clean[row]);
      roomTeams.set(room, list);
    }
    let collisions = 0;
    for (const [room, members] of roomTeams) {
      const counts = new Map();
      for (const member of members) if (member.club) counts.set(member.club, (counts.get(member.club) ?? 0) + 1);
      for (const [club, count] of counts) if (count > 1) { collisions += count - 1; clubPenalty[clubKey(club, room)] = (clubPenalty[clubKey(club, room)] ?? 0) + 1.5; }
    }
    if (!collisions) break;
    solution = minCostAssignment(buildCosts(clubPenalty), { columnCapacity: slots.map(() => 1) });
  }
  const rooms = Array.from({ length: roomCount }, (_, room) => {
    const members = solution.assignment.filter(entry => slots[entry.column].room === room)
      .map(entry => ({ teamId: clean[entry.row].id, club: clean[entry.row].club, power: clean[entry.row].power, position: slots[entry.column].position }))
      .sort((left, right) => compareStrings(left.position, right.position));
    const clubs = members.map(member => member.club).filter(Boolean);
    return {
      room: room + 1,
      teams: members,
      powerSpread: members.length ? round(Math.max(...members.map(member => member.power)) - Math.min(...members.map(member => member.power))) : 0,
      clubCollisions: clubs.length - new Set(clubs).size,
    };
  });
  return {
    rooms,
    totalCost: solution.totalCost,
    assigned: solution.flow,
    unassigned: clean.map(entry => entry.id).filter(id => !solution.assignment.some(entry => clean[entry.row].id === id)),
  };
}

// ---------------------------------------------------------------------------
// Model 30 - seeded Monte Carlo break bubble
// ---------------------------------------------------------------------------

/**
 * Seeded Monte Carlo break-bubble forecaster.
 *
 * Each trial replays the remaining rounds: teams are shuffled with a seeded
 * mulberry32 PRNG, paired, and a room is won with Bradley-Terry probability
 * p = 1 / (1 + 10^((powerB - powerA)/400)); winners take 3 team points and
 * every speaker earns bounded noise on the speaker tab. Teams are re-ranked
 * and the top `breakSize` break. Because every trial breaks exactly
 * breakSize teams, sum(breakProbability) = breakSize - a conservation
 * invariant the tests pin exactly.
 */
export function monteCarloBreakBubble(teams, options = {}) {
  const clean = (Array.isArray(teams) ? teams : []).filter(isRecord).map(entry => ({
    id: String(entry.id ?? entry.teamId ?? '').trim(),
    points: finite(entry.points ?? entry.teamPoints, 0),
    power: finite(entry.power ?? entry.rating, 1500),
    speaker: finite(entry.speaker ?? entry.speakerPoints, 70),
  })).filter(entry => entry.id);
  const n = clean.length;
  const trials = clamp(Math.trunc(finite(options.trials, 2000)), 1, 10000);
  const seed = Math.trunc(finite(options.seed, 42));
  const breakSize = clamp(Math.trunc(finite(options.breakSize, Math.min(8, n))), 1, Math.max(1, n));
  if (!n) return { teams: [], trials, seed, breakSize };
  const random = mulberry32(seed);
  const counts = Object.fromEntries(clean.map(entry => [entry.id, 0]));
  const seedSums = Object.fromEntries(clean.map(entry => [entry.id, 0]));
  for (let trial = 0; trial < trials; trial += 1) {
    const order = [...clean];
    for (let index = order.length - 1; index > 0; index -= 1) {
      const swap = Math.floor(random() * (index + 1));
      [order[index], order[swap]] = [order[swap], order[index]];
    }
    const points = new Map(clean.map(entry => [entry.id, entry.points]));
    const speakers = new Map(clean.map(entry => [entry.id, entry.speaker + random() * 2]));
    for (let index = 0; index + 1 < order.length; index += 2) {
      const a = order[index];
      const b = order[index + 1];
      const pA = 1 / (1 + 10 ** ((b.power - a.power) / 400));
      const winner = random() < pA ? a : b;
      const loser = winner === a ? b : a;
      points.set(winner.id, points.get(winner.id) + 3);
      points.set(loser.id, points.get(loser.id) + (random() < 0.15 ? 1 : 0));
      speakers.set(winner.id, speakers.get(winner.id) + 1 + random());
      speakers.set(loser.id, speakers.get(loser.id) + random());
    }
    const ranked = [...clean].sort((left, right) => (points.get(right.id) - points.get(left.id))
      || (speakers.get(right.id) - speakers.get(left.id))
      || compareStrings(left.id, right.id));
    ranked.slice(0, breakSize).forEach((entry, index) => {
      counts[entry.id] += 1;
      seedSums[entry.id] += index + 1;
    });
  }
  const projected = clean.map(entry => ({
    teamId: entry.id,
    breakProbability: round(counts[entry.id] / trials),
    expectedSeed: counts[entry.id] ? round(seedSums[entry.id] / counts[entry.id], 3) : null,
    breaks: counts[entry.id],
  })).sort((left, right) => right.breakProbability - left.breakProbability || compareStrings(left.teamId, right.teamId));
  return { teams: projected, trials, seed, breakSize, expectedBreakers: round(sum(projected.map(entry => entry.breakProbability))) };
}
