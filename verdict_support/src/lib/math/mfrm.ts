// Many-Facet Rasch Measurement (MFRM) for debate, moot and MUN rubrics.
//
// A raw rubric score mixes four things: how good the speaker is, how harsh the
// judge is, how hard the criterion is, and which side had the motion. The
// rating-scale model separates them:
//
//   logit P(X >= m) = theta_speaker - alpha_judge - beta_criterion - gamma_side - tau_m
//
// theta, alpha, beta and gamma are estimated jointly by Joint Maximum
// Likelihood (alternating damped Newton steps on each facet, re-centred for
// identifiability), with tau estimated as the shared rating-scale thresholds.
// Standard errors come from the observed information, so every measure carries
// a 95% interval, and an empirical-Bayes step can shrink theta toward the pool
// when a speaker has very few responses.
//
// Judge-severity invariance: alpha is subtracted, not ignored, so the same
// performance draw against a harsh panel and a lenient one lands at the same
// calibrated theta (the judges differ, the speaker does not).

export type FacetResponse = {
  speaker: string;
  judge: string;
  criterion?: string;
  side?: 'prop' | 'opp' | 'neutral';
  score: number;
};

export type MfrmOptions = {
  minScore?: number;
  maxScore?: number;
  iterations?: number;
  tolerance?: number;
  /** Empirical-Bayes shrinkage of speaker theta. */
  shrink?: boolean;
  /** Prior SD on the theta scale when shrinking (default 1). */
  priorSd?: number;
};

export type FacetEstimate = {
  id: string;
  measure: number;
  se: number;
  ci95: [number, number];
  responses: number;
  rawMean: number;
};

export type MfrmResult = {
  speakers: FacetEstimate[];
  judges: FacetEstimate[];
  criteria: FacetEstimate[];
  sides: FacetEstimate[];
  thresholds: number[];
  iterations: number;
  converged: boolean;
  logLikelihood: number;
  responses: number;
  scale: { min: number; max: number; categories: number };
  warnings: string[];
};

const round = (value: number, places = 6): number => Math.round(value * 10 ** places) / 10 ** places;

type CategoryShape = { probs: number[]; expected: number; variance: number; cumulative: number[] };

/** Rating-scale category distribution for a given eta and thresholds. */
export function categoryDistribution(eta: number, thresholds: number[]): CategoryShape {
  const logits = [0];
  let sum = 0;
  for (let category = 1; category <= thresholds.length; category += 1) {
    sum += thresholds[category - 1];
    logits.push(category * eta - sum);
  }
  const peak = Math.max(...logits);
  const exps = logits.map(value => Math.exp(value - peak));
  const total = exps.reduce((left, right) => left + right, 0);
  const probs = exps.map(value => value / total);
  const expected = probs.reduce((acc, probability, category) => acc + category * probability, 0);
  const variance = probs.reduce((acc, probability, category) => acc + category * category * probability, 0) - expected * expected;
  const cumulative = probs.map((_, category) => probs.slice(category).reduce((left, right) => left + right, 0));
  return { probs, expected, variance: Math.max(0, variance), cumulative };
}

type FacetStat = { measure: number; info: number; n: number; rawSum: number };

/**
 * One facet's damped Newton passes. `baseEta` excludes this facet and `sign`
 * is its coefficient in eta (+1 for theta, -1 for alpha/beta/gamma).
 */
function estimateFacet(
  labels: string[],
  scores: number[],
  baseEta: number[],
  thresholds: number[],
  sign: 1 | -1,
): Map<string, FacetStat> {
  const ids = [...new Set(labels)];
  const measures = new Map<string, number>(ids.map(id => [id, 0]));
  for (let pass = 0; pass < 4; pass += 1) {
    const first = new Map<string, number>();
    const information = new Map<string, number>();
    labels.forEach((label, index) => {
      const eta = baseEta[index] + sign * (measures.get(label) ?? 0);
      const { expected, variance } = categoryDistribution(eta, thresholds);
      first.set(label, (first.get(label) ?? 0) + sign * (scores[index] - expected));
      information.set(label, (information.get(label) ?? 0) + variance);
    });
    let maxStep = 0;
    for (const id of ids) {
      const info = information.get(id) ?? 0;
      if (info <= 1e-9) continue;
      const step = Math.max(-1, Math.min(1, (first.get(id) ?? 0) / info)) * 0.7;
      measures.set(id, (measures.get(id) ?? 0) + step);
      maxStep = Math.max(maxStep, Math.abs(step));
    }
    const mean = ids.reduce((total, id) => total + (measures.get(id) ?? 0), 0) / Math.max(1, ids.length);
    for (const id of ids) measures.set(id, (measures.get(id) ?? 0) - mean);
    if (maxStep < 1e-5) break;
  }

  const info = new Map<string, number>(ids.map(id => [id, 0]));
  const counts = new Map<string, number>(ids.map(id => [id, 0]));
  const sums = new Map<string, number>(ids.map(id => [id, 0]));
  labels.forEach((label, index) => {
    const eta = baseEta[index] + sign * (measures.get(label) ?? 0);
    info.set(label, (info.get(label) ?? 0) + categoryDistribution(eta, thresholds).variance);
    counts.set(label, (counts.get(label) ?? 0) + 1);
    sums.set(label, (sums.get(label) ?? 0) + scores[index]);
  });
  return new Map(ids.map(id => [id, {
    measure: measures.get(id) ?? 0,
    info: info.get(id) ?? 0,
    n: counts.get(id) ?? 0,
    rawSum: sums.get(id) ?? 0,
  }]));
}

function facetEstimates(stats: Map<string, FacetStat>, shrinkFactor = 1): FacetEstimate[] {
  return [...stats.entries()].map(([id, row]) => {
    const se = row.info > 1e-9 ? 1 / Math.sqrt(row.info) : Infinity;
    const measure = row.measure * shrinkFactor;
    return {
      id,
      measure: round(measure, 4),
      se: round(se, 4),
      ci95: [round(measure - 1.96 * se, 4), round(measure + 1.96 * se, 4)] as [number, number],
      responses: row.n,
      rawMean: round(row.rawSum / Math.max(1, row.n), 4),
    };
  }).sort((left, right) => right.measure - left.measure || left.id.localeCompare(right.id));
}

/**
 * Fit the rating-scale MFRM. Returns every facet with its 95% interval; a
 * single-category dataset is handled gracefully with a warning.
 */
export function fitMfrm(input: FacetResponse[], options: MfrmOptions = {}): MfrmResult {
  const warnings: string[] = [];
  const cleaned = (Array.isArray(input) ? input : [])
    .map(row => ({
      speaker: String(row?.speaker ?? '').trim(),
      judge: String(row?.judge ?? '').trim(),
      criterion: String(row?.criterion ?? 'general').trim() || 'general',
      side: row?.side === 'prop' || row?.side === 'opp' ? row.side : 'neutral',
      score: Number(row?.score),
    }))
    .filter(row => row.speaker && row.judge && Number.isFinite(row.score))
    .slice(0, 20_000);
  if (!cleaned.length) throw new Error('MFRM needs at least one scored response.');

  const observedMin = Math.min(...cleaned.map(row => row.score));
  const observedMax = Math.max(...cleaned.map(row => row.score));
  const min = Number.isFinite(options.minScore) ? Number(options.minScore) : Math.floor(observedMin);
  const max = Number.isFinite(options.maxScore) ? Number(options.maxScore) : Math.ceil(observedMax);
  const scores = cleaned.map(row => Math.min(max, Math.max(min, Math.round(row.score))) - min);
  const categories = max - min + 1;
  const responses = cleaned.length;

  const speakers = [...new Set(cleaned.map(row => row.speaker))];
  const judges = [...new Set(cleaned.map(row => row.judge))];
  const criteria = [...new Set(cleaned.map(row => row.criterion))];
  const sides = [...new Set(cleaned.map(row => row.side))];
  const theta = new Map(speakers.map(id => [id, 0]));
  const alpha = new Map(judges.map(id => [id, 0]));
  const beta = new Map(criteria.map(id => [id, 0]));
  const gamma = new Map(sides.map(id => [id, 0]));

  // Threshold starts from the empirical cumulative proportions.
  const thresholds = Array.from({ length: Math.max(0, categories - 1) }, (_, index) => {
    const category = index + 1;
    const atLeast = scores.filter(score => score >= category).length;
    const proportion = Math.min(0.98, Math.max(0.02, atLeast / responses));
    return -Math.log(proportion / (1 - proportion));
  });

  const etaWith = (drop: 'speaker' | 'judge' | 'criterion' | 'side' | null = null): number[] => cleaned.map(row => (
    (drop === 'speaker' ? 0 : theta.get(row.speaker) ?? 0)
    - (drop === 'judge' ? 0 : alpha.get(row.judge) ?? 0)
    - (drop === 'criterion' ? 0 : beta.get(row.criterion) ?? 0)
    - (drop === 'side' ? 0 : gamma.get(row.side) ?? 0)
  ));

  let converged = false;
  let iterations = 0;
  const maxIterations = Math.max(5, Math.min(300, options.iterations ?? 80));
  const tolerance = options.tolerance ?? 1e-4;
  for (; iterations < maxIterations; iterations += 1) {
    const before = [...theta.values(), ...alpha.values(), ...beta.values(), ...gamma.values(), ...thresholds];

    for (const [id, row] of estimateFacet(cleaned.map(item => item.speaker), scores, etaWith('speaker'), thresholds, 1)) theta.set(id, row.measure);
    for (const [id, row] of estimateFacet(cleaned.map(item => item.judge), scores, etaWith('judge'), thresholds, -1)) alpha.set(id, row.measure);
    for (const [id, row] of estimateFacet(cleaned.map(item => item.criterion), scores, etaWith('criterion'), thresholds, -1)) beta.set(id, row.measure);
    for (const [id, row] of estimateFacet(cleaned.map(item => item.side), scores, etaWith('side'), thresholds, -1)) gamma.set(id, row.measure);

    // Threshold Newton step: tau_m is shared by every response.
    for (let threshold = 0; threshold < thresholds.length; threshold += 1) {
      let score = 0;
      let info = 0;
      cleaned.forEach((_, index) => {
        const eta = etaWith()[index];
        const { cumulative } = categoryDistribution(eta, thresholds);
        const atLeast = cumulative[threshold + 1] ?? 0;
        score += atLeast - (scores[index] >= threshold + 1 ? 1 : 0);
        info += atLeast * (1 - atLeast);
      });
      if (info > 1e-9) thresholds[threshold] += Math.max(-1, Math.min(1, (score / info) * 0.5));
      if (threshold > 0) thresholds[threshold] = Math.max(thresholds[threshold], thresholds[threshold - 1] + 1e-4);
    }

    const after = [...theta.values(), ...alpha.values(), ...beta.values(), ...gamma.values(), ...thresholds];
    const changed = Math.max(...after.map((value, index) => Math.abs(value - before[index])));
    if (changed < tolerance) { converged = true; break; }
  }

  // Refresh every facet's information at the converged values.
  const speakerStats = estimateFacet(cleaned.map(row => row.speaker), scores, etaWith('speaker'), thresholds, 1);
  const judgeStats = estimateFacet(cleaned.map(row => row.judge), scores, etaWith('judge'), thresholds, -1);
  const criterionStats = estimateFacet(cleaned.map(row => row.criterion), scores, etaWith('criterion'), thresholds, -1);
  const sideStats = estimateFacet(cleaned.map(row => row.side), scores, etaWith('side'), thresholds, -1);

  // Empirical-Bayes shrinkage: prior variance is the observed spread minus
  // the average sampling variance, floored so a tiny field cannot over-shrink.
  let shrinkFactor = 1;
  if (options.shrink && speakerStats.size > 1) {
    const priorSd = Number.isFinite(options.priorSd) && Number(options.priorSd) > 0 ? Number(options.priorSd) : 1;
    const values = [...speakerStats.values()].map(row => row.measure);
    const mean = values.reduce((left, right) => left + right, 0) / values.length;
    const variance = values.reduce((total, value) => total + (value - mean) ** 2, 0) / Math.max(1, values.length - 1);
    const sampling = [...speakerStats.values()].reduce((total, row) => total + (row.info > 1e-9 ? 1 / row.info : 0), 0) / values.length;
    const priorVariance = Math.max(priorSd * priorSd * 0.05, variance - sampling);
    shrinkFactor = priorVariance / (priorVariance + sampling);
  }

  const finalEta = etaWith();
  let logLikelihood = 0;
  cleaned.forEach((_, index) => {
    const probability = categoryDistribution(finalEta[index], thresholds).probs[scores[index]] ?? 1e-12;
    logLikelihood += Math.log(Math.max(1e-12, probability));
  });
  if (categories < 2) warnings.push('Every response uses one category; facet measures are 0 by construction.');
  if (!converged) warnings.push('The MFRM did not fully converge; treat intervals as approximate.');
  if (judges.length === 1) warnings.push('A single judge cannot be separated from the field mean; severity is centred at 0.');

  return {
    speakers: facetEstimates(speakerStats, shrinkFactor),
    judges: facetEstimates(judgeStats),
    criteria: facetEstimates(criterionStats),
    sides: facetEstimates(sideStats),
    thresholds: thresholds.map(value => round(value, 4)),
    iterations: iterations + 1,
    converged,
    logLikelihood: round(logLikelihood, 4),
    responses,
    scale: { min, max, categories },
    warnings,
  };
}

/**
 * Judge-calibrated score. Because eta = theta - alpha, the ability behind a
 * raw score is theta = eta + alpha: a harsh judge (alpha > 0) must not
 * penalise the speaker, so severity is added back.
 */
export function calibratedScore(raw: number, judgeSeverity: number): number {
  return round(raw + judgeSeverity, 4);
}
