// Dawid-Skene latent-class judge reliability + Huber-robust panel aggregation.
//
// Each judge is modelled as a noisy observation channel for the true verdict:
// a confusion matrix P(observed label | true class). The EM algorithm
// alternates between the posterior over each item's true class (E-step) and
// re-estimating every judge's confusion matrix from those posteriors
// (M-step). A judge who disagrees systematically gets a low diagonal
// reliability and loses influence - without being deleted, so a legitimate
// minority dissent stays visible in the item posterior.
//
// The scalar panel aggregator is separate: median/MAD scale, then Huber
// weights, so one wild ballot cannot drag a consensus while ordinary spread is
// preserved.

export type JudgeLabel = { judge: string; item: string; label: number };

export type DawidSkeneOptions = {
  classes: number;
  iterations?: number;
  tolerance?: number;
  /** Laplace smoothing inside confusion matrices and prevalence. */
  smoothing?: number;
};

export type DawidSkeneJudge = {
  judge: string;
  /** Mean posterior-weighted diagonal of the confusion matrix. */
  reliability: number;
  confusion: number[][];
  labels: number;
};

export type DawidSkeneItem = {
  item: string;
  probabilities: number[];
  consensus: number;
  confidence: number;
};

export type DawidSkeneResult = {
  items: DawidSkeneItem[];
  judges: DawidSkeneJudge[];
  prevalence: number[];
  iterations: number;
  converged: boolean;
  logLikelihood: number;
};

const round = (value: number, places = 4): number => Math.round(value * 10 ** places) / 10 ** places;

export function dawidSkene(labels: JudgeLabel[], options: DawidSkeneOptions): DawidSkeneResult {
  const classes = Math.max(2, Math.floor(Number(options?.classes) || 2));
  const smoothing = Math.max(0, Number(options?.smoothing ?? 0.5));
  const tolerance = Number(options?.tolerance ?? 1e-6);
  const maxIterations = Math.max(1, Math.min(500, Number(options?.iterations ?? 100)));
  const seen = new Set<string>();
  const rows = (Array.isArray(labels) ? labels : [])
    .map(row => ({
      judge: String(row?.judge ?? '').trim(),
      item: String(row?.item ?? '').trim(),
      label: Math.floor(Number(row?.label)),
    }))
    .filter(row => {
      if (!row.judge || !row.item || !Number.isFinite(row.label)) return false;
      const key = `${row.judge}~${row.item}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .map(row => ({ ...row, label: Math.min(classes - 1, Math.max(0, row.label)) }));
  const items = [...new Set(rows.map(row => row.item))];
  const judges = [...new Set(rows.map(row => row.judge))];
  if (!items.length || !judges.length) {
    return { items: [], judges: [], prevalence: Array.from({ length: classes }, () => 1 / classes), iterations: 0, converged: true, logLikelihood: 0 };
  }

  const byItem = new Map(items.map(item => [item, rows.filter(row => row.item === item)]));
  // Majority-vote start (ties share mass).
  let posteriors = new Map(items.map(item => {
    const counts = new Array<number>(classes).fill(0);
    for (const row of byItem.get(item) ?? []) counts[row.label] += 1;
    const total = counts.reduce((left, right) => left + right, 0) || 1;
    return [item, counts.map(count => count / total || 1 / classes)];
  }));
  let prevalence = new Array<number>(classes).fill(1 / classes);
  const confusion = new Map(judges.map(judge => [judge, Array.from({ length: classes }, () => new Array<number>(classes).fill(1 / classes))]));

  let iterations = 0;
  let converged = false;
  let logLikelihood = 0;
  for (; iterations < maxIterations; iterations += 1) {
    // M-step: confusion matrices and class prevalence.
    for (const judge of judges) {
      const matrix = Array.from({ length: classes }, () => new Array<number>(classes).fill(smoothing));
      for (const row of rows.filter(item => item.judge === judge)) {
        const posterior = posteriors.get(row.item) ?? [];
        for (let truth = 0; truth < classes; truth += 1) matrix[truth][row.label] += posterior[truth] ?? 0;
      }
      for (let truth = 0; truth < classes; truth += 1) {
        const total = matrix[truth].reduce((left, right) => left + right, 0);
        matrix[truth] = matrix[truth].map(value => value / (total || 1));
      }
      confusion.set(judge, matrix);
    }
    const nextPrevalence = new Array<number>(classes).fill(smoothing);
    for (const posterior of posteriors.values()) {
      for (let truth = 0; truth < classes; truth += 1) nextPrevalence[truth] += posterior[truth] ?? 0;
    }
    const prevalenceTotal = nextPrevalence.reduce((left, right) => left + right, 0);
    prevalence = nextPrevalence.map(value => value / prevalenceTotal);

    // E-step: item posterior given every judge's channel.
    logLikelihood = 0;
    const nextPosteriors = new Map<string, number[]>();
    for (const item of items) {
      const logWeights = new Array<number>(classes).fill(0);
      for (let truth = 0; truth < classes; truth += 1) {
        logWeights[truth] = Math.log(Math.max(1e-12, prevalence[truth]));
        for (const row of byItem.get(item) ?? []) {
          logWeights[truth] += Math.log(Math.max(1e-12, confusion.get(row.judge)?.[truth]?.[row.label] ?? 1e-12));
        }
      }
      const peak = Math.max(...logWeights);
      const weights = logWeights.map(value => Math.exp(value - peak));
      const total = weights.reduce((left, right) => left + right, 0);
      nextPosteriors.set(item, weights.map(value => value / total));
      logLikelihood += peak + Math.log(total);
    }
    let change = 0;
    for (const item of items) {
      const before = posteriors.get(item) ?? [];
      const after = nextPosteriors.get(item) ?? [];
      after.forEach((value, index) => { change = Math.max(change, Math.abs(value - (before[index] ?? 0))); });
    }
    posteriors = nextPosteriors;
    if (change < tolerance) { converged = true; break; }
  }

  return {
    items: items.map(item => {
      const probabilities = (posteriors.get(item) ?? []).map(value => round(value));
      const consensus = probabilities.indexOf(Math.max(...probabilities));
      return { item, probabilities, consensus, confidence: round(Math.max(...probabilities)) };
    }).sort((left, right) => left.item.localeCompare(right.item)),
    judges: judges.map(judge => {
      const matrix = confusion.get(judge) ?? [];
      const reliability = matrix.length ? matrix.reduce((total, row, index) => total + (row[index] ?? 0), 0) / matrix.length : 0;
      return {
        judge,
        reliability: round(reliability),
        confusion: matrix.map(row => row.map(value => round(value))),
        labels: rows.filter(row => row.judge === judge).length,
      };
    }).sort((left, right) => right.reliability - left.reliability || left.judge.localeCompare(right.judge)),
    prevalence: prevalence.map(value => round(value)),
    iterations: iterations + 1,
    converged,
    logLikelihood: round(logLikelihood, 2),
  };
}

export type RobustAggregate = {
  consensus: number;
  weights: number[];
  outliers: number[];
  median: number;
  scale: number;
};

/**
 * Huber M-estimate of a panel's scores. The scale is the MAD (floored so a
 * near-identical panel is not treated as infinitely precise); residuals beyond
 * the cutoff lose weight instead of being discarded.
 */
export function robustPanelAggregate(scores: number[], options: { cutoff?: number } = {}): RobustAggregate {
  const values = (Array.isArray(scores) ? scores : []).map(Number).filter(Number.isFinite);
  if (!values.length) return { consensus: 0, weights: [], outliers: [], median: 0, scale: 0 };
  const sorted = [...values].sort((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  const median = sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
  const deviations = values.map(value => Math.abs(value - median)).sort((left, right) => left - right);
  const madMiddle = Math.floor(deviations.length / 2);
  const mad = deviations.length % 2 ? deviations[madMiddle] : (deviations[madMiddle - 1] + deviations[madMiddle]) / 2;
  const scale = Math.max(1e-6, 1.4826 * mad, 0.05);
  const cutoff = Math.max(0.5, Number(options.cutoff) || 1.345);
  const weights = values.map(value => {
    const z = Math.abs(value - median) / scale;
    return z <= cutoff ? 1 : cutoff / z;
  });
  const weightTotal = weights.reduce((left, right) => left + right, 0);
  const consensus = weights.reduce((total, weight, index) => total + weight * values[index], 0) / (weightTotal || 1);
  return {
    consensus: round(consensus),
    weights: weights.map(value => round(value, 3)),
    outliers: values.map((value, index) => Math.abs(value - median) / scale > cutoff ? index : -1).filter(index => index >= 0),
    median: round(median),
    scale: round(scale, 3),
  };
}
