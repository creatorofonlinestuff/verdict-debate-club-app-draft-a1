// MFRM calibration with fit diagnostics for debate rubrics.
//
// The rating-scale Many-Facet Rasch model is fit by Joint Maximum Likelihood
// (damped Newton steps, Fisher information as the step size) in `mfrm.ts`.
// This module wraps that fit and adds the two things an organiser actually
// needs before trusting a panel:
//
//   * INFIT / OUTFIT mean-square residuals. For response x with expected score
//     E and model variance V the standardised residual is
//         z = (x - E) / sqrt(V)
//     Outfit is the unweighted mean of z^2 (a wild off-target score dominates);
//     infit is the information-weighted sum, sum(z^2 V) / sum(V), so a judge is
//     judged mostly on the responses the model was confident about.
//     Outfit MSQ > 1.5 flags erratic scoring.
//   * A monotone threshold refinement: with the facet measures fixed, the
//     shared thresholds take Fisher-scoring steps, and every step is accepted
//     only when the marginal log-likelihood does not decrease (backtracking
//     line search). The recorded history is therefore non-decreasing by
//     construction, not by hope.
//
// Nothing here edits a ballot. Responses are read once, diagnostics are
// returned alongside the fitted measures, and the caller's array is untouched.

import { categoryDistribution, fitMfrm, type FacetResponse, type MfrmOptions, type MfrmResult } from './mfrm';

export type MfrmFitDiagnostic = {
  id: string;
  /** Facet measure from the MFRM fit (logits). */
  measure: number;
  se: number;
  responses: number;
  /** Unweighted mean-square residual. */
  outfit: number;
  /** Information-weighted mean-square residual. */
  infit: number;
  /** Wilson-Hilferty standardised outfit z. */
  zstd: number;
  /** 'erratic' wins over the severity labels when the outfit is out of range. */
  flag: 'ok' | 'harsh' | 'lenient' | 'erratic' | 'noisy';
};

export type CalibrationIteration = { iteration: number; logLikelihood: number; maxThresholdChange: number };

export type MfrmCalibrationOptions = MfrmOptions & {
  /** Outfit MSQ above which a facet is flagged erratic (default 1.5). */
  outfitFlag?: number;
  /** Infit MSQ above which a facet is flagged noisy (default 1.5). */
  infitFlag?: number;
  /** Threshold-refinement iterations (default 30). */
  refineIterations?: number;
  /** Refinement tolerance on the threshold change (default 1e-8). */
  refineTolerance?: number;
};

export type MfrmCalibrationResult = {
  mfrm: MfrmResult;
  judges: MfrmFitDiagnostic[];
  speakers: MfrmFitDiagnostic[];
  /** Log-likelihood at every accepted threshold step, starting from the fit. */
  logLikelihoodHistory: number[];
  iterations: CalibrationIteration[];
  monotone: boolean;
  flags: string[];
  /** The input ballots were only read; this is always true. */
  rawBallotsUntouched: true;
};

const round = (value: number, places = 6): number => Math.round(value * 10 ** places) / 10 ** places;

type CleanResponse = { speaker: string; judge: string; criterion: string; side: 'prop' | 'opp' | 'neutral'; category: number };

function cleanResponses(input: FacetResponse[], min: number, max: number): CleanResponse[] {
  return (Array.isArray(input) ? input : [])
    .map(row => ({
      speaker: String(row?.speaker ?? '').trim(),
      judge: String(row?.judge ?? '').trim(),
      criterion: String(row?.criterion ?? 'general').trim() || 'general',
      side: row?.side === 'prop' || row?.side === 'opp' ? row.side : 'neutral' as const,
      score: Number(row?.score),
    }))
    .filter(row => row.speaker && row.judge && Number.isFinite(row.score))
    .slice(0, 20_000)
    .map(row => ({
      speaker: row.speaker,
      judge: row.judge,
      criterion: row.criterion,
      side: row.side as 'prop' | 'opp' | 'neutral',
      category: Math.min(max, Math.max(min, Math.round(row.score))) - min,
    }));
}

function logLikelihoodOf(rows: CleanResponse[], eta: number[], thresholds: number[]): number {
  let total = 0;
  rows.forEach((row, index) => {
    const probability = categoryDistribution(eta[index], thresholds).probs[row.category] ?? 1e-12;
    total += Math.log(Math.max(1e-12, probability));
  });
  return total;
}

/**
 * Fit the MFRM, then refine the shared thresholds by Fisher scoring with a
 * line search that accepts only non-decreasing log-likelihood steps.
 */
export function calibrateMfrm(input: FacetResponse[], options: MfrmCalibrationOptions = {}): MfrmCalibrationResult {
  const mfrm = fitMfrm(input, options);
  const { min, max } = mfrm.scale;
  const rows = cleanResponses(input, min, max);

  const theta = new Map(mfrm.speakers.map(row => [row.id, row.measure]));
  const alpha = new Map(mfrm.judges.map(row => [row.id, row.measure]));
  const beta = new Map(mfrm.criteria.map(row => [row.id, row.measure]));
  const gamma = new Map(mfrm.sides.map(row => [row.id, row.measure]));
  const eta = rows.map(row =>
    (theta.get(row.speaker) ?? 0)
    - (alpha.get(row.judge) ?? 0)
    - (beta.get(row.criterion) ?? 0)
    - (gamma.get(row.side) ?? 0));

  let thresholds = [...mfrm.thresholds];
  let current = logLikelihoodOf(rows, eta, thresholds);
  const logLikelihoodHistory = [round(current, 6)];
  const iterations: CalibrationIteration[] = [];
  const maximum = Math.max(1, Math.min(200, Math.round(options.refineIterations ?? 30)));
  const tolerance = Math.max(1e-12, Number(options.refineTolerance ?? 1e-8));

  for (let iteration = 0; iteration < maximum && thresholds.length; iteration += 1) {
    let maxChange = 0;
    let changed = false;
    for (let index = 0; index < thresholds.length; index += 1) {
      let score = 0;
      let information = 0;
      rows.forEach((row, rowIndex) => {
        const { cumulative } = categoryDistribution(eta[rowIndex], thresholds);
        const atLeast = cumulative[index + 1] ?? 0;
        score += atLeast - (row.category >= index + 1 ? 1 : 0);
        information += atLeast * (1 - atLeast);
      });
      if (information <= 1e-9) continue;
      let step = Math.max(-0.5, Math.min(0.5, score / information));
      // Backtracking line search: accept only a non-decreasing likelihood.
      let accepted = false;
      for (let halving = 0; halving < 20 && Math.abs(step) > 1e-10; halving += 1) {
        const candidate = [...thresholds];
        candidate[index] += step;
        if (index > 0) candidate[index] = Math.max(candidate[index], candidate[index - 1] + 1e-6);
        if (index < candidate.length - 1) candidate[index] = Math.min(candidate[index], candidate[index + 1] - 1e-6);
        const next = logLikelihoodOf(rows, eta, candidate);
        if (next >= current - 1e-9) {
          thresholds = candidate;
          current = next;
          maxChange = Math.max(maxChange, Math.abs(step));
          changed = true;
          accepted = true;
          break;
        }
        step /= 2;
      }
      void accepted;
    }
    logLikelihoodHistory.push(round(current, 6));
    iterations.push({ iteration: iteration + 1, logLikelihood: round(current, 6), maxThresholdChange: round(maxChange, 8) });
    if (!changed || maxChange < tolerance) break;
  }

  const etaFinal = eta;
  const residuals = rows.map((row, index) => {
    const shape = categoryDistribution(etaFinal[index], thresholds);
    const variance = Math.max(1e-9, shape.variance);
    const squared = (row.category - shape.expected) ** 2 / variance;
    return { ...row, squared, variance };
  });

  const diagnose = (facet: 'judge' | 'speaker', estimates: MfrmResult['judges'], outfitFlag: number, infitFlag: number): MfrmFitDiagnostic[] =>
    estimates.map(estimate => {
      const mine = residuals.filter(row => row[facet] === estimate.id);
      const n = mine.length;
      const outfit = n ? mine.reduce((total, row) => total + row.squared, 0) / n : 1;
      const weight = mine.reduce((total, row) => total + row.variance, 0);
      const infit = weight > 0 ? mine.reduce((total, row) => total + row.squared * row.variance, 0) / weight : 1;
      const zstd = n > 1 ? (Math.cbrt(outfit) - (1 - 2 / (9 * n))) / Math.sqrt(2 / (9 * n)) : 0;
      const flag: MfrmFitDiagnostic['flag'] = outfit > outfitFlag
        ? 'erratic'
        : infit > infitFlag
          ? 'noisy'
          : estimate.measure > 0.5
            ? 'harsh'
            : estimate.measure < -0.5
              ? 'lenient'
              : 'ok';
      return {
        id: estimate.id,
        measure: estimate.measure,
        se: estimate.se,
        responses: n,
        outfit: round(outfit, 4),
        infit: round(infit, 4),
        zstd: round(zstd, 3),
        flag,
      };
    }).sort((left, right) => right.outfit - left.outfit || left.id.localeCompare(right.id));

  const outfitFlag = Number.isFinite(options.outfitFlag) ? Number(options.outfitFlag) : 1.5;
  const infitFlag = Number.isFinite(options.infitFlag) ? Number(options.infitFlag) : 1.5;
  const judges = diagnose('judge', mfrm.judges, outfitFlag, infitFlag);
  const speakers = diagnose('speaker', mfrm.speakers, outfitFlag, infitFlag);
  const monotone = logLikelihoodHistory.every((value, index) => index === 0 || value >= logLikelihoodHistory[index - 1] - 1e-6);
  const flags = [
    ...judges.filter(row => row.flag === 'erratic').map(row => `Judge ${row.id} is erratic (outfit ${row.outfit.toFixed(2)} > ${outfitFlag}).`),
    ...judges.filter(row => row.flag === 'noisy').map(row => `Judge ${row.id} is noisy (infit ${row.infit.toFixed(2)} > ${infitFlag}).`),
    ...(monotone ? [] : ['Threshold refinement did not keep the log-likelihood monotone; treat the history as diagnostic only.']),
  ];

  return {
    mfrm: { ...mfrm, thresholds: thresholds.map(value => round(value, 4)) },
    judges,
    speakers,
    logLikelihoodHistory,
    iterations,
    monotone,
    flags,
    rawBallotsUntouched: true,
  };
}

/**
 * Severity-adjusted speaker score: the MFRM ability behind a raw score is
 * theta = eta + alpha, so a harsh judge (alpha > 0) is added back.
 */
export function calibratedSpeakerScore(raw: number, judgeSeverity: number): number {
  return round(raw + judgeSeverity, 4);
}
