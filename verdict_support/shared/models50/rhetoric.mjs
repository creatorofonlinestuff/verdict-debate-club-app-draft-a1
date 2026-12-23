// Pillar 4 - rhetorical cadence, semantic alignment and flow dynamics (Models 31-40).
//
// A closing team can repeat an opening argument with synonyms, a rebuttal can
// miss the warrant it claims to answer ("ships passing in the night"), and a
// whip can fail to crystallise. These models read the transcript as a sequence
// rather than a bag of claims: lexical saturation, optimal-transport alignment,
// hidden speech phases, self-exciting clash bursts, pacing entropy, signposting,
// Pareto weighing, strawman drift, late-matter hazard and dead-air density.

import {
  EPS, clamp, compareStrings, cosineSimilarity, finite, isRecord, l1Normalize, mean, round,
  shannonEntropy, stddev, sum, tokenize,
} from './_util.mjs';

// ---------------------------------------------------------------------------
// Model 31 - BM25 extension novelty
// ---------------------------------------------------------------------------

/**
 * BM25 novelty of a new extension against earlier speeches:
 *
 *   score(D) = sum_q IDF(q) * tf(q,D) (k1 + 1) / (tf(q,D) + k1 (1 - b + b |D|/avgdl))
 *   IDF(q)   = ln(1 + (N - df(q) + 0.5) / (df(q) + 0.5))
 *
 * with k1 = 1.5, b = 0.75. Sublinear term saturation means repeating a warrant
 * a third time barely raises the score - exactly the derivative-extension
 * signal judges look for. novelty = 1 - best normalised score.
 */
export function bm25ExtensionNovelty(newText, priorTexts, options = {}) {
  const k1 = clamp(finite(options.k1, 1.5), 0, 5);
  const b = clamp(finite(options.b, 0.75), 0, 1);
  const query = tokenize(newText);
  const documents = (Array.isArray(priorTexts) ? priorTexts : [])
    .map(entry => tokenize(typeof entry === 'string' ? entry : entry?.text ?? ''))
    .filter(document => document.length > 0);
  if (!query.length || !documents.length) return { novelty: 1, bestMatchIndex: -1, scores: [], maxNormalizedScore: 0, queryTerms: [...new Set(query)].length };
  const n = documents.length;
  const averageLength = mean(documents.map(document => document.length)) || 1;
  const uniqueQuery = [...new Set(query)];
  const documentFrequency = new Map(uniqueQuery.map(term => [term, documents.filter(document => document.includes(term)).length]));
  const idf = term => Math.log(1 + (n - documentFrequency.get(term) + 0.5) / (documentFrequency.get(term) + 0.5));
  const scores = documents.map(document => {
    const length = document.length || 1;
    let score = 0;
    for (const term of uniqueQuery) {
      const termFrequency = document.filter(token => token === term).length;
      if (!termFrequency) continue;
      score += idf(term) * (termFrequency * (k1 + 1)) / (termFrequency + k1 * (1 - b + (b * length) / averageLength));
    }
    return score;
  });
  const maxPossible = sum(uniqueQuery.map(term => {
    const termFrequency = query.filter(token => token === term).length;
    return (idf(term) * (termFrequency * (k1 + 1))) / (termFrequency + k1 * (1 - b + (b * query.length) / averageLength));
  }));
  const best = Math.max(...scores);
  const maxNormalizedScore = maxPossible > EPS ? clamp(best / maxPossible, 0, 1) : 0;
  return {
    novelty: round(clamp(1 - maxNormalizedScore, 0, 1)),
    bestMatchIndex: scores.indexOf(best),
    scores: scores.map(value => round(value)),
    maxNormalizedScore: round(maxNormalizedScore),
    queryTerms: uniqueQuery.length,
  };
}

// ---------------------------------------------------------------------------
// Model 32 - Sinkhorn optimal-transport clash alignment
// ---------------------------------------------------------------------------

/**
 * Wasserstein alignment between rebuttal units and the warrants they claim to
 * answer, solved with Sinkhorn's fixed-point iteration on the entropic plan:
 *
 *   K_ij = exp(-C_ij / epsilon),  C_ij = 1 - cos(r_i, w_j)
 *   u_i = r_i / sum_j K_ij v_j,   v_j = c_j / sum_i K_ij u_i
 *   P = diag(u) K diag(v),        EMD = <P, C>
 *
 * A high earth-mover distance with a low best-match probability means the
 * rebuttal answered something the other side never said - the "ships passing
 * in the night" failure mode.
 */
export function sinkhornClashAlignment(rebuttalEmbeddings, warrantEmbeddings, options = {}) {
  const source = (Array.isArray(rebuttalEmbeddings) ? rebuttalEmbeddings : []).map(vector => (Array.isArray(vector) ? vector.map(value => finite(value)) : []));
  const target = (Array.isArray(warrantEmbeddings) ? warrantEmbeddings : []).map(vector => (Array.isArray(vector) ? vector.map(value => finite(value)) : []));
  const n = source.length;
  const m = target.length;
  if (!n || !m) return { plan: [], emd: 0, bestMatches: [], aligned: false, iterations: 0 };
  const epsilon = clamp(finite(options.epsilon, 0.1), 1e-3, 10);
  const maxIterations = clamp(Math.trunc(finite(options.iterations, 100)), 1, 1000);
  const alignmentThreshold = Math.max(0, finite(options.alignmentThreshold, 0.5));
  const cost = source.map(vector => target.map(other => clamp(1 - cosineSimilarity(vector, other), 0, 2)));

  // Log-domain Sinkhorn-Knopp: scaling factors stay in log space, so
  // exp(-C/epsilon) never underflows to 0 even for epsilon = 0.01.
  const logSumExp = values => {
    let maximum = -Infinity;
    for (const value of values) if (value > maximum) maximum = value;
    if (!Number.isFinite(maximum)) return maximum;
    let accumulator = 0;
    for (const value of values) accumulator += Math.exp(value - maximum);
    return maximum + Math.log(accumulator);
  };
  const logKernel = cost.map(row => row.map(value => -value / epsilon));
  const logRowMarginal = new Array(n).fill(-Math.log(n));
  const logColumnMarginal = new Array(m).fill(-Math.log(m));
  let logU = new Array(n).fill(0);
  let logV = new Array(m).fill(0);
  let iterations = 0;
  for (; iterations < maxIterations; iterations += 1) {
    const previousU = [...logU];
    const previousV = [...logV];
    logU = logU.map((_, row) => logRowMarginal[row] - logSumExp(logKernel[row].map((value, column) => value + logV[column])));
    logV = logV.map((_, column) => logColumnMarginal[column] - logSumExp(logKernel.map((row, index) => row[column] + logU[index])));
    const delta = Math.max(
      ...logU.map((value, index) => Math.abs(value - previousU[index])),
      ...logV.map((value, index) => Math.abs(value - previousV[index])),
    );
    if (delta < 1e-12) { iterations += 1; break; }
  }
  const plan = logKernel.map((row, i) => row.map((value, j) => Math.exp(value + logU[i] + logV[j])));
  const emd = sum(plan.map((row, i) => sum(row.map((value, j) => value * cost[i][j]))));
  const bestMatches = plan.map(row => row.indexOf(Math.max(...row)));
  const bestProbabilities = plan.map(row => Math.max(...row));
  return {
    plan: plan.map(row => row.map(value => round(value))),
    emd: round(emd),
    bestMatches,
    bestProbabilities: bestProbabilities.map(value => round(value)),
    aligned: emd < alignmentThreshold,
    iterations,
    cost: cost.map(row => row.map(value => round(value))),
  };
}

// ---------------------------------------------------------------------------
// Model 33 - 5-state Viterbi speech-phase segmentation
// ---------------------------------------------------------------------------

export const SPEECH_PHASES = Object.freeze(['framing', 'constructive', 'rebuttal', 'weighing', 'crystallization']);

const PHASE_TARGETS = Object.freeze({
  framing: { lexicalDensity: 0.5, clash: 0.05, weighing: 0.05, crystallization: 0.05, rebuttal: 0.05 },
  constructive: { lexicalDensity: 0.7, clash: 0.25, weighing: 0.15, crystallization: 0.05, rebuttal: 0.15 },
  rebuttal: { lexicalDensity: 0.6, clash: 0.8, weighing: 0.2, crystallization: 0.05, rebuttal: 0.8 },
  weighing: { lexicalDensity: 0.6, clash: 0.5, weighing: 0.8, crystallization: 0.2, rebuttal: 0.3 },
  crystallization: { lexicalDensity: 0.5, clash: 0.3, weighing: 0.7, crystallization: 0.9, rebuttal: 0.2 },
});

const PHASE_TRANSITIONS = Object.freeze([
  [0.6, 0.4, 0, 0, 0],
  [0, 0.6, 0.3, 0.1, 0],
  [0, 0.2, 0.5, 0.2, 0.1],
  [0, 0, 0.2, 0.5, 0.3],
  [0, 0, 0, 0.2, 0.8],
]);

const PHASE_PRIOR = Object.freeze([0.7, 0.15, 0.08, 0.05, 0.02]);

const FEATURE_NAMES = Object.freeze(['lexicalDensity', 'clash', 'weighing', 'crystallization', 'rebuttal']);

/**
 * Viterbi segmentation of a speech into Framing -> Constructive -> Rebuttal ->
 * Weighing -> Crystallization.
 *
 * Emissions are Gaussian: log e_k(x) = -sum_f (x_f - target_kf)^2 / (2 sigma^2),
 * with a left-to-right sticky transition matrix. The posterior path answers
 * "did the speaker actually crystallise late?" - `lateCrystallized` is true
 * when the final third of the speech contains a crystallization window.
 */
export function hmmSpeechPhaseSegmentation(features, options = {}) {
  const windows = (Array.isArray(features) ? features : []).map(entry => {
    const record = isRecord(entry) ? entry : {};
    return Object.fromEntries(FEATURE_NAMES.map(name => [name, clamp(finite(record[name], 0), 0, 1)]));
  });
  if (!windows.length) return { states: [], stateIndices: [], lateCrystallized: false, phaseCounts: {}, logLikelihood: 0 };
  const sigma = clamp(finite(options.sigma, 0.35), 0.05, 2);
  const emission = windows.map(window => SPEECH_PHASES.map(phase => {
    const targets = PHASE_TARGETS[phase];
    return -sum(FEATURE_NAMES.map(name => ((window[name] - targets[name]) ** 2) / (2 * sigma * sigma)));
  }));
  const logTransitions = PHASE_TRANSITIONS.map(row => row.map(value => (value > 0 ? Math.log(value) : -Infinity)));
  const delta = emission[0].map((value, state) => Math.log(PHASE_PRIOR[state]) + value);
  const backpointers = [new Array(SPEECH_PHASES.length).fill(-1)];
  for (let time = 1; time < windows.length; time += 1) {
    const next = new Array(SPEECH_PHASES.length).fill(-Infinity);
    const back = new Array(SPEECH_PHASES.length).fill(-1);
    for (let state = 0; state < SPEECH_PHASES.length; state += 1) {
      for (let previous = 0; previous < SPEECH_PHASES.length; previous += 1) {
        if (logTransitions[previous][state] === -Infinity) continue;
        const candidate = delta[previous] + logTransitions[previous][state];
        if (candidate > next[state] + 1e-12) { next[state] = candidate; back[state] = previous; }
      }
      next[state] += emission[time][state];
    }
    delta.splice(0, delta.length, ...next);
    backpointers.push(back);
  }
  let state = delta.indexOf(Math.max(...delta));
  const logLikelihood = delta[state];
  const path = new Array(windows.length).fill(0);
  for (let time = windows.length - 1; time >= 0; time -= 1) {
    path[time] = state;
    state = backpointers[time][state];
    if (time === 0) break;
  }
  const states = path.map(index => SPEECH_PHASES[index]);
  const finalThird = path.slice(Math.floor(path.length * (2 / 3)));
  return {
    states,
    stateIndices: path,
    lateCrystallized: finalThird.includes(SPEECH_PHASES.indexOf('crystallization')),
    phaseCounts: Object.fromEntries(SPEECH_PHASES.map(phase => [phase, states.filter(value => value === phase).length])),
    logLikelihood: round(logLikelihood),
  };
}

// ---------------------------------------------------------------------------
// Model 34 - self-exciting Hawkes clash bursts
// ---------------------------------------------------------------------------

/**
 * Hawkes conditional intensity for POI / clash bursts:
 *
 *   lambda(t) = mu + sum_{t_i < t} alpha exp(-beta (t - t_i))
 *
 * with the stability constraint alpha / beta < 1 (branching ratio). The
 * expected long-run rate is mu / (1 - alpha/beta), so a bursty exchange
 * inflates the future rate - the mathematical shape of a heated crossfire.
 */
export function hawkesBurstIntensity(eventTimes, parameters = {}, atTime) {
  const mu = Math.max(0, finite(parameters.mu, 0.1));
  const beta = Math.max(1e-3, finite(parameters.beta, 1.2));
  const alpha = clamp(finite(parameters.alpha, 0.6), 0, beta * 0.998);
  const times = (Array.isArray(eventTimes) ? eventTimes : []).map(value => Math.max(0, finite(value, 0))).sort((left, right) => left - right);
  const t = Math.max(0, finite(atTime, times.length ? times[times.length - 1] : 0));
  let intensity = mu;
  for (const eventTime of times) if (eventTime < t) intensity += alpha * Math.exp(-beta * (t - eventTime));
  const branchingRatio = alpha / beta;
  return {
    intensity: round(intensity),
    mu: round(mu),
    alpha: round(alpha),
    beta: round(beta),
    branchingRatio: round(branchingRatio),
    stable: branchingRatio < 1,
    expectedLongRunRate: round(mu / Math.max(EPS, 1 - branchingRatio)),
    eventCount: times.length,
  };
}

// ---------------------------------------------------------------------------
// Model 35 - pacing entropy and clarity index
// ---------------------------------------------------------------------------

/**
 * Pacing regularity: Shannon entropy of substantive claims per 15 s window,
 * normalised by log(windows), plus the coefficient of variation. The clarity
 * index blends both (even pace = 1, one huge dump and silence = 0).
 */
export function pacingEntropy(claimsPerWindow) {
  const windows = (Array.isArray(claimsPerWindow) ? claimsPerWindow : []).map(value => Math.max(0, finite(value, 0)));
  if (!windows.length) return { entropy: 0, normalizedEntropy: 0, coefficientOfVariation: 0, clarityIndex: 0, deadWindows: 0 };
  const probabilities = l1Normalize(windows);
  const entropy = shannonEntropy(probabilities);
  const normalizedEntropy = windows.length > 1 ? entropy / Math.log(windows.length) : 0;
  const mu = mean(windows);
  const coefficientOfVariation = mu > EPS ? stddev(windows) / mu : 0;
  return {
    entropy: round(entropy),
    normalizedEntropy: round(clamp(normalizedEntropy, 0, 1)),
    coefficientOfVariation: round(coefficientOfVariation),
    clarityIndex: round(clamp(0.6 * normalizedEntropy + 0.4 * (1 - clamp(coefficientOfVariation, 0, 1)), 0, 1)),
    deadWindows: windows.filter(value => value <= 0).length,
  };
}

// ---------------------------------------------------------------------------
// Model 36 - structural signposting coverage
// ---------------------------------------------------------------------------

const SIGNPOST_GROUPS = Object.freeze([
  { id: 'opening', weight: 0.2, markers: ['first', 'second', 'third', 'to begin'] },
  { id: 'mechanism', weight: 0.2, markers: ['because', 'mechanism', 'which means', 'as a result'] },
  { id: 'contrast', weight: 0.2, markers: ['however', 'even if', 'on the other hand', 'but'] },
  { id: 'weighing', weight: 0.25, markers: ['weigh', 'outweigh', 'magnitude', 'probability', 'more important'] },
  { id: 'closing', weight: 0.15, markers: ['in conclusion', 'for these reasons', 'crystall', 'therefore'] },
]);

/**
 * Weighted coverage of the five structural signpost groups (opening,
 * mechanism, contrast, weighing, closing). A group counts as covered when any
 * of its markers appears as a substring of the speaker's text markers, so
 * "firstly" covers "first" without an exact-token match.
 */
export function signpostingCoverage(markers) {
  const present = (Array.isArray(markers)
    ? markers
    : typeof markers === 'string' ? [markers] : Object.keys(markers ?? {}).filter(key => markers[key]))
    .map(value => String(value).toLowerCase().trim()).filter(Boolean);
  const groups = SIGNPOST_GROUPS.map(group => {
    const hits = group.markers.filter(marker => present.some(value => value.includes(marker) || marker.includes(value)));
    return { id: group.id, weight: group.weight, covered: hits.length > 0, hits };
  });
  const totalWeight = sum(SIGNPOST_GROUPS.map(group => group.weight));
  const coveredWeight = sum(groups.filter(group => group.covered).map(group => group.weight));
  return {
    score: round(coveredWeight / totalWeight),
    coveredGroups: groups.filter(group => group.covered).map(group => group.id),
    missingGroups: groups.filter(group => !group.covered).map(group => group.id),
    groups,
  };
}

// ---------------------------------------------------------------------------
// Model 37 - Pareto weighing dominance
// ---------------------------------------------------------------------------

/**
 * Pareto frontier over impacts scored on (magnitude, probability,
 * reversibility) - better impacts are larger, likelier and less reversible.
 * Option a dominates b iff a is at least as good on every axis and strictly
 * better on one. Expected value = magnitude * probability * (1 - 0.5 reversibility).
 */
export function paretoWeighingDominance(options) {
  const clean = (Array.isArray(options) ? options : []).filter(isRecord).map((entry, index) => ({
    id: String(entry.id ?? `option-${index + 1}`),
    magnitude: Math.max(0, finite(entry.magnitude, 0)),
    probability: clamp(finite(entry.probability, 0), 0, 1),
    reversibility: clamp(finite(entry.reversibility, 0), 0, 1),
  }));
  const dominates = (left, right) => left.magnitude >= right.magnitude
    && left.probability >= right.probability
    && left.reversibility <= right.reversibility
    && (left.magnitude > right.magnitude || left.probability > right.probability || left.reversibility < right.reversibility);
  const expectedValue = entry => entry.magnitude * entry.probability * (1 - 0.5 * entry.reversibility);
  const frontier = clean.filter(entry => !clean.some(other => other !== entry && dominates(other, entry)));
  return {
    frontier: frontier.map(entry => entry.id).sort((left, right) => {
      const a = frontier.find(entry => entry.id === left);
      const b = frontier.find(entry => entry.id === right);
      return expectedValue(b) - expectedValue(a) || compareStrings(left, right);
    }),
    dominated: Object.fromEntries(clean.filter(entry => !frontier.includes(entry)).map(entry => [
      entry.id,
      clean.filter(other => other !== entry && dominates(other, entry)).map(other => other.id),
    ])),
    expectedValues: Object.fromEntries(clean.map(entry => [entry.id, round(expectedValue(entry))])),
    optionCount: clean.length,
  };
}

// ---------------------------------------------------------------------------
// Model 38 - strawman semantic drift
// ---------------------------------------------------------------------------

/**
 * Quote distortion: cosine drift 1 - cos(original, quote) between the
 * opponent's original warrant embedding and the rebuttal's restatement. Above
 * the threshold the rebuttal is attacking a strawman, not the argument.
 */
export function strawmanDrift(originalEmbedding, quotedEmbedding, threshold = 0.35) {
  const original = (Array.isArray(originalEmbedding) ? originalEmbedding : []).map(value => finite(value));
  const quoted = (Array.isArray(quotedEmbedding) ? quotedEmbedding : []).map(value => finite(value));
  const cosine = cosineSimilarity(original, quoted);
  const drift = round(clamp(1 - cosine, 0, 2));
  return {
    cosine: round(cosine),
    drift,
    flagged: drift > Math.max(0, finite(threshold, 0.35)),
    threshold: finite(threshold, 0.35),
  };
}

// ---------------------------------------------------------------------------
// Model 39 - late-matter hazard curve
// ---------------------------------------------------------------------------

/**
 * Continuous hazard of unresponded new matter in a restricted whip / reply:
 *
 *   h(t) = h0 * exp(kappa * max(0, t - protectedUntil) / 60) * (1 + newMatter(t))
 *
 * Protected time is cheap; after it the hazard grows exponentially and spikes
 * in buckets with new matter. Cumulative risk is 1 - prod(1 - h_bucket), i.e.
 * the probability that at least one unresponded assertion lands.
 */
export function lateMatterHazard(input = {}) {
  const speechIndex = clamp(Math.trunc(finite(input.speechIndex, 0)), 0, 30);
  const restrictedIndices = (Array.isArray(input.restrictedIndices) ? input.restrictedIndices : [4, 5]).map(value => Math.trunc(finite(value, -1)));
  const restricted = restrictedIndices.includes(speechIndex);
  const duration = clamp(finite(input.duration, 420), 15, 1200);
  const protectedUntil = clamp(finite(input.protectedUntil, 60), 0, duration);
  const hazardBase = Math.max(0, finite(input.hazardBase, 0.05));
  const kappa = Math.max(0, finite(input.kappa, 0.4));
  const events = (Array.isArray(input.newMatterEvents) ? input.newMatterEvents : []).map(entry => ({
    atSeconds: clamp(finite(entry?.atSeconds ?? entry, 0), 0, duration),
    weight: clamp(finite(entry?.weight, 1), 0, 10),
  }));
  const buckets = [];
  let survival = 1;
  for (let start = 0; start < duration; start += 15) {
    const newMatterWeight = sum(events.filter(event => event.atSeconds >= start && event.atSeconds < start + 15).map(event => event.weight));
    const hazard = restricted
      ? clamp(hazardBase * Math.exp((kappa * Math.max(0, start - protectedUntil)) / 60) * (1 + newMatterWeight), 0, 0.95)
      : 0;
    survival *= 1 - hazard;
    buckets.push({ start, hazard: round(hazard), cumulativeRisk: round(1 - survival), newMatterWeight: round(newMatterWeight) });
  }
  const cumulativeRisk = round(1 - survival);
  return {
    restricted,
    buckets,
    cumulativeRisk,
    flagged: restricted && cumulativeRisk > 0.5,
    expectedNewMatter: round(sum(events.map(event => event.weight))),
    protectedUntil,
  };
}

// ---------------------------------------------------------------------------
// Model 40 - 15 s claim density and dead-air entropy
// ---------------------------------------------------------------------------

/**
 * Substantive claim density per 15 s bucket, dead-air ratio and the longest
 * silence. Dead-air entropy is the normalised entropy of the bucket counts:
 * all speech in one bucket is as uninformative as none at all, evenly spread
 * speech maximises it.
 */
export function claimDensityAndDeadAir(units, durationSeconds = 420) {
  const duration = clamp(finite(durationSeconds, 420), 15, 3600);
  const bucketCount = Math.ceil(duration / 15);
  const counts = new Array(bucketCount).fill(0);
  const times = (Array.isArray(units) ? units : [])
    .map(entry => clamp(finite(isRecord(entry) ? entry.atSeconds ?? entry.t : entry, 0), 0, duration))
    .sort((left, right) => left - right);
  for (const time of times) counts[Math.min(bucketCount - 1, Math.floor(time / 15))] += 1;
  const probabilities = l1Normalize(counts);
  const entropy = shannonEntropy(probabilities);
  const normalizedEntropy = bucketCount > 1 ? entropy / Math.log(bucketCount) : 0;
  const deadAirRatio = counts.filter(count => count === 0).length / bucketCount;
  let longestGap = 0;
  let previous = 0;
  for (const time of times) { longestGap = Math.max(longestGap, time - previous); previous = time; }
  longestGap = Math.max(longestGap, duration - previous);
  const densityPerMinute = round((times.length / duration) * 60);
  const flags = [];
  if (deadAirRatio > 0.5) flags.push('sparse-speech');
  if (longestGap > 90) flags.push('long-dead-air');
  if (densityPerMinute < 1) flags.push('low-claim-density');
  return {
    buckets: counts.map((count, index) => ({ start: index * 15, count, density: round(count / 15) })),
    claimCount: times.length,
    densityPerMinute,
    deadAirEntropy: round(clamp(normalizedEntropy, 0, 1)),
    deadAirRatio: round(deadAirRatio),
    longestGap: round(longestGap),
    duration,
    flags,
  };
}
