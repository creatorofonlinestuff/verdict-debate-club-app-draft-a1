// Pillar 2 - game theory, strategic equilibrium and POI economics (Models 11-20).
//
// British Parliamentary is a four-team asymmetric game: OG and OO share a
// bench but compete for the top half, CG must beat OG without handing the
// round to Opposition, and CO closes. Judging is bounded-rational, POIs trade
// 15 seconds of your speech for disruption, and whip speeches are
// concession-and-crystallisation problems. These models make those trade-offs
// explicit and computable.

import { EPS, clamp, finite, isRecord, mulberry32, round, softmax, sum } from './_util.mjs';

/** Exact bitmask enumeration is safe up to 16 players (2^16 = 65,536). */
export const EXACT_COALITION_PLAYER_LIMIT = 16;
/** JS bitwise masks are 32-bit, so sampled games stop at 30 players. */
export const MAX_COALITION_PLAYERS = 30;

export const BP_TEAMS = Object.freeze(['og', 'oo', 'cg', 'co']);
const BP_BENCHES = Object.freeze({ og: 'opening', oo: 'opening', cg: 'closing', co: 'closing' });
const BP_SIDES = Object.freeze({ og: 'government', oo: 'opposition', cg: 'government', co: 'opposition' });

const popcount = mask => {
  let count = 0;
  for (let value = mask; value; value &= value - 1) count += 1;
  return count;
};

const permutationsOf = items => {
  if (items.length <= 1) return [items];
  const out = [];
  for (let index = 0; index < items.length; index += 1) {
    const rest = [...items.slice(0, index), ...items.slice(index + 1)];
    for (const tail of permutationsOf(rest)) out.push([items[index], ...tail]);
  }
  return out;
};

const rankOf = (ranking, team) => ranking.indexOf(team);

// ---------------------------------------------------------------------------
// Model 11 - 4-team BP Nash best response
// ---------------------------------------------------------------------------

/**
 * Pure-strategy Nash search for a four-team BP ranking game.
 *
 * Each team's payoff for a final ranking is
 *
 *   u_t(ranking) = sum_{s != t} S[t][s] * sign(rank(s) - rank(t))
 *
 * i.e. it collects its pairwise edge over every team it outranks and pays it
 * for every team that outranks it. Best responses are computed by inserting a
 * team into all four slots of the others' fixed order. Sequential
 * best-response dynamics (OG -> OO -> CG -> CO) either reach a pure Nash
 * ranking or a detected cycle; both are returned with the full trajectory.
 */
export function bpNashBestResponse(pairwiseScores) {
  const scores = {};
  for (const team of BP_TEAMS) {
    scores[team] = {};
    for (const other of BP_TEAMS) {
      if (team === other) continue;
      const raw = isRecord(pairwiseScores) ? pairwiseScores[team]?.[other] ?? pairwiseScores[`${team}:${other}`] : 0;
      scores[team][other] = clamp(finite(raw, 0), -10, 10);
    }
  }
  const utility = (team, ranking) => {
    let total = 0;
    const ownRank = rankOf(ranking, team);
    for (const other of BP_TEAMS) {
      if (other === team) continue;
      total += scores[team][other] * Math.sign(rankOf(ranking, other) - ownRank);
    }
    return total;
  };
  const bestResponse = (team, ranking) => {
    const others = ranking.filter(member => member !== team);
    let bestRanking = ranking;
    let bestUtility = -Infinity;
    for (let slot = 0; slot <= others.length; slot += 1) {
      const candidate = [...others.slice(0, slot), team, ...others.slice(slot)];
      const value = utility(team, candidate);
      if (value > bestUtility + EPS) { bestUtility = value; bestRanking = candidate; }
    }
    return { ranking: bestRanking, utility: bestUtility };
  };
  const isNash = ranking => BP_TEAMS.every(team => bestResponse(team, ranking).utility <= utility(team, ranking) + EPS);

  let ranking = [...BP_TEAMS];
  const seen = new Map();
  const trajectory = [];
  let cycle = null;
  let iterations = 0;
  for (; iterations < 24; iterations += 1) {
    const key = ranking.join('>');
    if (seen.has(key)) {
      cycle = trajectory.slice(seen.get(key)).map(entry => entry.ranking);
      break;
    }
    seen.set(key, trajectory.length);
    trajectory.push({ step: iterations, ranking: [...ranking] });
    for (const team of BP_TEAMS) ranking = bestResponse(team, ranking).ranking;
  }
  const equilibria = trajectory.filter(entry => isNash(entry.ranking)).map(entry => entry.ranking);
  // A repeated ranking of length 1 is a fixed point (already an equilibrium),
  // not a best-response cycle.
  if (cycle && cycle.length <= 1) cycle = null;
  return {
    scores,
    utilities: Object.fromEntries(BP_TEAMS.map(team => [team, round(utility(team, ranking))])),
    trajectory,
    equilibria,
    cycle,
    isNash: isNash(ranking),
    iterations,
    finalRanking: ranking,
  };
}

// ---------------------------------------------------------------------------
// Model 12 - Logit Quantal Response Equilibrium
// ---------------------------------------------------------------------------

/**
 * Logit QRE for bounded-rational judges or teams choosing among ranks:
 *
 *   EU_t(r) = U_t(r) - kappa * sum_{s != t} P_s(r)
 *   P_t(r) = exp(lambda * EU_t(r)) / sum_r' exp(lambda * EU_t(r'))
 *
 * kappa prices position collisions (two teams cannot both be 1st), lambda is
 * the rationality parameter (0 = uniform, infinity = best response). The fixed
 * point is found by damped iteration; every row is a probability distribution.
 */
export function logitQRE(utilities, lambda = 2, options = {}) {
  const teams = isRecord(utilities) ? Object.keys(utilities) : BP_TEAMS;
  const matrix = teams.map(team => {
    const row = isRecord(utilities) ? utilities[team] : utilities?.[teams.indexOf(team)];
    return (Array.isArray(row) ? row : []).slice(0, 4).map(value => finite(value, 0));
  });
  const actionCount = Math.max(1, ...matrix.map(row => row.length));
  for (const row of matrix) while (row.length < actionCount) row.push(0);
  const rationality = Math.max(0, finite(lambda, 2));
  const kappa = Math.max(0, finite(options.collisionPenalty, 0.5));
  let probabilities = matrix.map(() => new Array(actionCount).fill(1 / actionCount));
  let converged = false;
  let iterations = 0;
  for (; iterations < 500; iterations += 1) {
    const next = matrix.map((row, teamIndex) => {
      const expected = row.map((value, action) => {
        let congestion = 0;
        probabilities.forEach((other, otherIndex) => { if (otherIndex !== teamIndex) congestion += other[action]; });
        return value - kappa * congestion;
      });
      return softmax(expected.map(value => rationality * value));
    });
    let delta = 0;
    next.forEach((row, teamIndex) => row.forEach((value, action) => {
      delta = Math.max(delta, Math.abs(value - probabilities[teamIndex][action]));
    }));
    probabilities = next;
    if (delta < 1e-12) { converged = true; iterations += 1; break; }
  }
  const expectedRanks = {};
  teams.forEach((team, teamIndex) => {
    expectedRanks[team] = round(probabilities[teamIndex].reduce((total, probability, action) => total + probability * (action + 1), 0));
  });
  return {
    teams,
    probabilities: Object.fromEntries(teams.map((team, index) => [team, probabilities[index].map(value => round(value))])),
    expectedRanks,
    lambda: rationality,
    iterations,
    converged,
  };
}

// ---------------------------------------------------------------------------
// Model 13 - Shapley speaker credit
// ---------------------------------------------------------------------------

const FACTORIALS = [1];
const factorial = value => {
  while (FACTORIALS.length <= value) FACTORIALS.push(FACTORIALS[FACTORIALS.length - 1] * FACTORIALS.length);
  return FACTORIALS[value];
};

/**
 * Shapley value over a cooperative game:
 *
 *   phi_i = sum_{S subset N\{i}} |S|!(|N|-|S|-1)!/|N|! * [v(S u {i}) - v(S)]
 *
 * Exact bitmask enumeration for n <= 16 (2^16 coalitions). Above that the
 * multilinear extension is sampled with Owen's method - random permutations,
 * each player credited its marginal contribution along the order - using a
 * seeded mulberry32 PRNG, so n = 25 costs 25 x samples value calls instead of
 * 33 million and never blocks the event loop. `exact` reports which path ran.
 */
export function shapleyValue(playerCount, valueFn, options = {}) {
  const n = Math.min(MAX_COALITION_PLAYERS, Math.max(0, Math.trunc(finite(playerCount, 0))));
  if (!n || typeof valueFn !== 'function') return { players: n, values: [], total: 0, exact: true };
  if (n <= EXACT_COALITION_PLAYER_LIMIT) {
    const size = 1 << n;
    const coalitionValues = new Array(size).fill(0);
    for (let mask = 0; mask < size; mask += 1) coalitionValues[mask] = finite(valueFn(mask), 0);
    const values = new Array(n).fill(0);
    for (let mask = 0; mask < size; mask += 1) {
      const members = popcount(mask);
      const weight = (factorial(members) * factorial(n - members - 1)) / factorial(n);
      if (!weight) continue;
      for (let player = 0; player < n; player += 1) {
        if (mask & (1 << player)) continue;
        values[player] += weight * (coalitionValues[mask | (1 << player)] - coalitionValues[mask]);
      }
    }
    return {
      players: n,
      values: values.map(value => round(value)),
      total: round(sum(values)),
      grandCoalition: round(coalitionValues[size - 1]),
      exact: true,
    };
  }
  const samples = clamp(Math.trunc(finite(options.samples, 1024)), 16, 20_000);
  const random = mulberry32(finite(options.seed, 42));
  const values = new Array(n).fill(0);
  for (let sample = 0; sample < samples; sample += 1) {
    const order = Array.from({ length: n }, (_, index) => index);
    for (let index = n - 1; index > 0; index -= 1) {
      const swap = Math.floor(random() * (index + 1));
      [order[index], order[swap]] = [order[swap], order[index]];
    }
    let mask = 0;
    let previous = finite(valueFn(0), 0);
    for (const player of order) {
      mask |= 1 << player;
      const current = finite(valueFn(mask), 0);
      values[player] += current - previous;
      previous = current;
    }
  }
  const averaged = values.map(value => value / samples);
  return {
    players: n,
    values: averaged.map(value => round(value)),
    total: round(sum(averaged)),
    exact: false,
    samples,
  };
}

/**
 * Speaker credit with cross-speaker synergy:
 *
 *   v(S) = (sum_{i in S} unit_i) * (1 + synergy * (|S| - 1) / n)
 *
 * Additive credit alone cannot explain why a strong partner raises a team's
 * score; the synergy term rewards coalitions, and the Shapley value splits the
 * surplus fairly (efficiency: the values sum to v(N)).
 */
export function speakerShapleyCredit(unitValues, synergy = 0.15) {
  const scores = (Array.isArray(unitValues) ? unitValues : []).map(value => clamp(finite(value, 0), 0, 1000));
  const n = scores.length;
  const gamma = clamp(synergy, 0, 1);
  const result = shapleyValue(n, mask => {
    let total = 0;
    for (let player = 0; player < n; player += 1) if (mask & (1 << player)) total += scores[player];
    return total * (1 + gamma * (Math.max(0, popcount(mask)) - 1) / Math.max(1, n));
  });
  return { ...result, synergy: gamma, inputTotal: round(sum(scores)) };
}

// ---------------------------------------------------------------------------
// Model 14 - Banzhaf power index
// ---------------------------------------------------------------------------

/**
 * Banzhaf power for weighted voting (closing extensions, team coalitions):
 *
 *   swing_i(S) = 1 iff w(S) < q and w(S) + w_i >= q
 *   absolute_i = swings_i / 2^(n-1)
 *   normalized_i = swings_i / sum_j swings_j
 *
 * q defaults to a simple majority of the total weight. Exact enumeration for
 * n <= 16; above that the swing probability is estimated from seeded random
 * coalitions (mulberry32) so n = 25 stays instant. `exact` reports the path.
 */
export function banzhafPower(weights, threshold, options = {}) {
  const w = (Array.isArray(weights) ? weights : []).map(value => Math.max(0, finite(value, 0))).slice(0, MAX_COALITION_PLAYERS);
  const n = w.length;
  if (!n) return { swings: [], absolute: [], normalized: [], threshold: 0, totalWeight: 0, exact: true };
  const totalWeight = sum(w);
  const quota = Math.max(1, finite(threshold, Math.floor(totalWeight / 2) + 1));
  const swings = new Array(n).fill(0);
  if (n <= EXACT_COALITION_PLAYER_LIMIT) {
    for (let player = 0; player < n; player += 1) {
      const others = Array.from({ length: n }, (_, index) => index).filter(index => index !== player);
      const combinations = 1 << others.length;
      for (let mask = 0; mask < combinations; mask += 1) {
        let coalitionWeight = 0;
        others.forEach((other, bit) => { if (mask & (1 << bit)) coalitionWeight += w[other]; });
        if (coalitionWeight < quota && coalitionWeight + w[player] >= quota) swings[player] += 1;
      }
    }
  } else {
    const samples = clamp(Math.trunc(finite(options.samples, 2048)), 32, 50_000);
    const random = mulberry32(finite(options.seed, 42));
    for (let player = 0; player < n; player += 1) {
      let hits = 0;
      for (let sample = 0; sample < samples; sample += 1) {
        let coalitionWeight = 0;
        for (let other = 0; other < n; other += 1) if (other !== player && random() < 0.5) coalitionWeight += w[other];
        if (coalitionWeight < quota && coalitionWeight + w[player] >= quota) hits += 1;
      }
      swings[player] = hits / samples;
    }
  }
  const totalSwings = sum(swings);
  const exact = n <= EXACT_COALITION_PLAYER_LIMIT;
  return {
    swings,
    absolute: swings.map(value => round(exact ? value / 2 ** Math.max(0, n - 1) : value)),
    normalized: swings.map(value => (totalSwings ? round(value / totalSwings) : 0)),
    threshold: quota,
    totalWeight,
    exact,
  };
}

// ---------------------------------------------------------------------------
// Model 15 - Bayesian POI signaling threshold
// ---------------------------------------------------------------------------

/**
 * Should this POI be accepted? The expected disruption of the opponent's
 * remaining speech must beat the time you pay for the answer:
 *
 *   expectedGain = E[disruption] * P(success)
 *   cost         = timeCostPerSecond * poiSeconds
 *   accept       iff expectedGain > cost
 *
 * The posterior that the opponent is rattled updates by Bayes:
 * P(rattled | engaged) = P(engaged | rattled) P(rattled) / evidence, so a
 * successful earlier POI raises the value of the next one.
 */
export function poiSignalingThreshold(input = {}) {
  const expectedDisruption = clamp(finite(input.expectedDisruption, 0.5), 0, 1);
  const successProbability = clamp(finite(input.successProbability, 0.5), 0, 1);
  const timeCostPerSecond = Math.max(0, finite(input.timeCostPerSecond, 0.5));
  const poiSeconds = clamp(finite(input.poiSeconds, 15), 1, 60);
  const priorRattled = clamp(finite(input.priorRattled, 0.5), 0.001, 0.999);
  const likelihoodRattled = clamp(finite(input.likelihoodRattled, 0.8), 0, 1);
  const likelihoodCalm = clamp(finite(input.likelihoodCalm, 0.3), 0, 1);
  const expectedGain = expectedDisruption * successProbability;
  const cost = timeCostPerSecond * poiSeconds;
  const surplus = expectedGain - cost;
  const evidence = likelihoodRattled * priorRattled + likelihoodCalm * (1 - priorRattled);
  const posterior = evidence > EPS ? (likelihoodRattled * priorRattled) / evidence : priorRattled;
  return {
    accept: surplus > EPS,
    expectedGain: round(expectedGain),
    cost: round(cost),
    surplus: round(surplus),
    threshold: round(cost),
    posteriorRattled: round(posterior),
    poiSeconds,
  };
}

// ---------------------------------------------------------------------------
// Model 16 - "squirrel" definition detector
// ---------------------------------------------------------------------------

/**
 * KL divergence between the motion and the team's definition, after softmax:
 *
 *   D_KL(P || Q) = sum_x P(x) log(P(x) / Q(x))
 *
 * A definition that reweights the topic's concepts far from the motion's own
 * distribution is a "squirrel" (off-motion) and is flagged above `threshold`.
 * Q is smoothed so the divergence stays finite when a term is absent.
 */
export function squirrelDivergence(motionEmbedding, definitionEmbedding, threshold = 0.25) {
  const motion = (Array.isArray(motionEmbedding) ? motionEmbedding : []).map(value => finite(value, 0));
  const definition = (Array.isArray(definitionEmbedding) ? definitionEmbedding : []).map(value => finite(value, 0));
  const length = Math.max(motion.length, definition.length);
  if (!length) return { kl: 0, flagged: false, threshold, cosine: 0 };
  const paddedMotion = Array.from({ length }, (_, index) => motion[index] ?? 0);
  const paddedDefinition = Array.from({ length }, (_, index) => definition[index] ?? 0);
  const p = softmax(paddedMotion);
  const q = softmax(paddedDefinition).map(value => Math.max(value, 1e-12));
  const qTotal = sum(q);
  const kl = Math.max(0, sum(p.map((value, index) => (value > EPS ? value * Math.log(value / (q[index] / qTotal)) : 0))));
  const normP = Math.sqrt(sum(p.map(value => value * value)));
  const normQ = Math.sqrt(sum(q.map(value => value * value)));
  const cosine = normP > EPS && normQ > EPS ? sum(p.map((value, index) => value * q[index])) / (normP * normQ) : 0;
  return { kl: round(kl), flagged: kl > Math.max(0, finite(threshold, 0.25)), threshold: finite(threshold, 0.25), cosine: round(cosine) };
}

// ---------------------------------------------------------------------------
// Model 17 - convex time allocation
// ---------------------------------------------------------------------------

/**
 * Optimal speech seconds per contention:
 *
 *   max sum_i w_i ln(1 + t_i)   subject to   sum_i t_i = T, t_i >= t_min
 *
 * The Lagrangian gives w_i / (1 + t_i) = lambda for active contentions, so
 * t_i = max(t_min, w_i/lambda - 1). lambda is found by bisection to exhaust
 * exactly T seconds (BP constructive speech T = 420 s), and the returned
 * `kktResidual` measures max(|sum t - T|, active |w/(1+t) - lambda|) - the
 * primal-dual optimality gap.
 */
export function convexTimeAllocation(weights, totalSeconds = 420, options = {}) {
  const w = (Array.isArray(weights) ? weights : []).map(value => Math.max(0, finite(value, 0)));
  const total = Math.max(0, finite(totalSeconds, 420));
  const n = w.length;
  const minSeconds = Math.max(0, finite(options.minSeconds, 0));
  if (!n) return { allocations: [], lambda: 0, objective: 0, total: 0, feasible: true, kktResidual: 0 };
  if (total < n * minSeconds - 1e-12) {
    const even = total / n;
    return {
      allocations: w.map(() => round(even, 3)),
      lambda: 0,
      objective: round(sum(w.map(weight => weight * Math.log(1 + even)))),
      total: round(total, 3),
      feasible: false,
      kktResidual: round(Math.abs(n * minSeconds - total)),
    };
  }
  if (w.every(value => value <= EPS)) {
    const even = Math.max(minSeconds, total / n);
    return { allocations: w.map(() => round(even, 3)), lambda: 0, objective: 0, total: round(n * even, 3), feasible: true, kktResidual: round(Math.abs(n * even - total)) };
  }
  const spent = lambda => sum(w.map(weight => Math.max(minSeconds, weight / Math.max(lambda, 1e-12) - 1)));
  let low = 1e-12;
  let high = Math.max(...w);
  for (let iteration = 0; iteration < 200; iteration += 1) {
    const middle = (low + high) / 2;
    if (spent(middle) > total) low = middle; else high = middle;
  }
  const lambda = (low + high) / 2;
  const allocations = w.map(weight => Math.max(minSeconds, weight / lambda - 1));
  const allocated = sum(allocations);
  const objective = sum(w.map((weight, index) => weight * Math.log(1 + allocations[index])));
  const totalResidual = Math.abs(allocated - total);
  const lambdaResidual = Math.max(0, ...w.map((weight, index) => {
    const ratio = weight / (1 + allocations[index]);
    return allocations[index] > minSeconds + 1e-9 ? Math.abs(ratio - lambda) : Math.max(0, ratio - lambda);
  }));
  return {
    allocations: allocations.map(value => round(value, 3)),
    lambda: round(lambda),
    objective: round(objective),
    total: round(allocated, 3),
    feasible: true,
    kktResidual: round(Math.max(totalResidual, lambdaResidual)),
  };
}

// ---------------------------------------------------------------------------
// Model 18 - whip concession regret bound
// ---------------------------------------------------------------------------

/**
 * Counterfactual regret of conceding clashes in a whip, with a finite-sample
 * bound. For each conceded clash the regret is the points lost against the best
 * alternative:
 *
 *   R_i = loss_i - min_j loss_j,   R_bar = (1/T) sum R_i
 *   bound = maxLoss * sqrt(2 ln A / T)
 *
 * by Hoeffding's inequality over A alternative responses. When R_bar <= bound
 * the concessions are statistically indistinguishable from the best response -
 * conceding them was defensible; otherwise the whip really gave away points.
 */
export function whipRegretBound(concessionLosses, options = {}) {
  const losses = (Array.isArray(concessionLosses) ? concessionLosses : []).map(value => Math.max(0, finite(value, 0)));
  const actions = Math.max(2, Math.trunc(finite(options.actions, 4)));
  const trials = losses.length;
  if (!trials) return { totalRegret: 0, averageRegret: 0, bound: 0, bounded: true, worstConcession: 0, regrets: [] };
  const best = Math.min(...losses);
  const regrets = losses.map(value => value - best);
  const totalRegret = sum(regrets);
  const averageRegret = totalRegret / trials;
  const maxLoss = Math.max(...losses, EPS);
  const bound = maxLoss * Math.sqrt((2 * Math.log(actions)) / trials);
  return {
    totalRegret: round(totalRegret),
    averageRegret: round(averageRegret),
    bound: round(bound),
    bounded: averageRegret <= bound + EPS,
    worstConcession: round(Math.max(...regrets)),
    regrets: regrets.map(value => round(value)),
  };
}

// ---------------------------------------------------------------------------
// Model 19 - Stackelberg framing advantage
// ---------------------------------------------------------------------------

/**
 * First-mover (OG framing) advantage as a Stackelberg game.
 *
 * The leader commits to a framing row; the follower best-responds to it (ties
 * break pessimistically against the leader). The leader's equilibrium payoff
 * is compared with the best simultaneous pure Nash payoff, and with maximin
 * when no pure Nash equilibrium exists:
 *
 *   advantage = u_leader(Stackelberg) - u_leader(simultaneous)
 */
export function stackelbergAdvantage(leaderPayoffs, followerPayoffs) {
  const rows = Array.isArray(leaderPayoffs) ? leaderPayoffs.length : 0;
  const cols = rows && Array.isArray(leaderPayoffs[0]) ? leaderPayoffs[0].length : 0;
  if (!rows || !cols) return { leaderAction: -1, followerAction: -1, leaderPayoff: 0, followerPayoff: 0, nashEquilibria: [], advantage: 0 };
  const L = (r, c) => finite(leaderPayoffs[r]?.[c], 0);
  const F = (r, c) => finite(followerPayoffs?.[r]?.[c], 0);

  let leaderAction = 0;
  let followerAction = 0;
  let leaderPayoff = -Infinity;
  for (let row = 0; row < rows; row += 1) {
    let bestFollower = 0;
    let bestFollowerPayoff = -Infinity;
    for (let column = 0; column < cols; column += 1) {
      const payoff = F(row, column);
      if (payoff > bestFollowerPayoff + EPS
        || (Math.abs(payoff - bestFollowerPayoff) <= EPS && L(row, column) < L(row, bestFollower))) {
        bestFollowerPayoff = payoff;
        bestFollower = column;
      }
    }
    if (L(row, bestFollower) > leaderPayoff + EPS) {
      leaderPayoff = L(row, bestFollower);
      leaderAction = row;
      followerAction = bestFollower;
    }
  }

  const nashEquilibria = [];
  for (let row = 0; row < rows; row += 1) {
    for (let column = 0; column < cols; column += 1) {
      const followerBest = Math.max(...Array.from({ length: rows }, (_, r) => F(r, column)));
      const leaderBest = Math.max(...Array.from({ length: rows }, (_, r) => L(r, column)));
      if (Math.abs(F(row, column) - followerBest) <= EPS && Math.abs(L(row, column) - leaderBest) <= EPS) {
        nashEquilibria.push({ leaderAction: row, followerAction: column, leaderPayoff: L(row, column) });
      }
    }
  }
  const simultaneous = nashEquilibria.length
    ? Math.max(...nashEquilibria.map(entry => entry.leaderPayoff))
    : Math.max(...Array.from({ length: rows }, (_, row) => Math.min(...Array.from({ length: cols }, (_, column) => L(row, column)))));
  return {
    leaderAction,
    followerAction,
    leaderPayoff: round(leaderPayoff),
    followerPayoff: round(F(leaderAction, followerAction)),
    nashEquilibria,
    simultaneousPayoff: round(simultaneous),
    advantage: round(leaderPayoff - simultaneous),
  };
}

// ---------------------------------------------------------------------------
// Model 20 - BP top-half coalition core stability
// ---------------------------------------------------------------------------

/**
 * Core stability of a proposed payoff split. A coalition blocks when it can
 * guarantee more on its own than the split gives it:
 *
 *   S blocks  iff  v(S) > sum_{i in S} x_i
 *
 * For BP the interesting coalitions are the top half {1,2}, the closing bench
 * {3,4} and any diagonal cross-bench pair. The split is in the core when no
 * coalition blocks and the grand coalition is exactly exhausted.
 */
export function coalitionCoreStability(payoffs, coalitionValues) {
  const teams = Array.isArray(payoffs) ? payoffs.map((_, index) => `team-${index + 1}`) : Object.keys(payoffs ?? {});
  const x = teams.map((team, index) => finite(Array.isArray(payoffs) ? payoffs[index] : payoffs[team], 0));
  const n = teams.length;
  const valueOf = mask => {
    if (typeof coalitionValues === 'function') return finite(coalitionValues(mask), 0);
    if (Array.isArray(coalitionValues)) return finite(coalitionValues[mask], 0);
    if (isRecord(coalitionValues)) return finite(coalitionValues[String(mask)] ?? coalitionValues[mask], 0);
    return 0;
  };
  const blocking = [];
  for (let mask = 1; mask < 1 << n; mask += 1) {
    const members = teams.filter((_, index) => mask & (1 << index));
    const promised = x.reduce((total, value, index) => total + ((mask & (1 << index)) ? value : 0), 0);
    const coalitionValue = valueOf(mask);
    if (coalitionValue > promised + 1e-9) blocking.push({ mask, teams: members, value: round(coalitionValue), promised: round(promised), excess: round(coalitionValue - promised) });
  }
  const grandCoalitionValue = valueOf((1 << n) - 1);
  const totalPayoff = sum(x);
  return {
    teams,
    stable: blocking.length === 0,
    efficient: Math.abs(grandCoalitionValue - totalPayoff) <= 1e-9,
    blocking: blocking.sort((left, right) => right.excess - left.excess || left.mask - right.mask),
    totalPayoff: round(totalPayoff),
    grandCoalitionValue: round(grandCoalitionValue),
    benches: teams.map((team, index) => ({ team, bench: BP_BENCHES[team] ?? 'unknown', side: BP_SIDES[team] ?? 'unknown', payoff: x[index] })),
  };
}
