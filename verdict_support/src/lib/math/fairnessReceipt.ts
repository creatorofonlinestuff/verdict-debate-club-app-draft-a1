// Shapley-value rubric explainability and the student-visible fairness receipt.
//
// A rubric total hides how much of the verdict each criterion actually moved.
// The Shapley value is the unique attribution that is efficient (the shares add
// up to the final value), symmetric (equal contributions get equal credit) and
// honours dummy criteria (a criterion that never changes the value gets zero).
// It is computed exactly over all criterion subsets, which is practical for a
// rubric (<= 14 criteria) and needs no sampling.

export type ShapleyOptions = { maxPlayers?: number };

/**
 * Exact Shapley values for `players` under a set value function.
 * `value` is called once per subset; n > maxPlayers returns zeros rather than
 * an exponential hang.
 */
export function shapleyValues(players: string[], value: (subset: Set<string>) => number, options: ShapleyOptions = {}): Record<string, number> {
  const ids = [...new Set((Array.isArray(players) ? players : []).map(id => String(id)).filter(Boolean))];
  const size = ids.length;
  const result: Record<string, number> = Object.fromEntries(ids.map(id => [id, 0]));
  const maxPlayers = Math.max(1, Math.min(20, options.maxPlayers ?? 14));
  if (!size || size > maxPlayers) return result;
  const cache = new Map<number, number>();
  const valueOf = (mask: number): number => {
    const cached = cache.get(mask);
    if (cached !== undefined) return cached;
    const subset = new Set(ids.filter((_, index) => mask & (1 << index)));
    const computed = Number(value(subset));
    const safe = Number.isFinite(computed) ? computed : 0;
    cache.set(mask, safe);
    return safe;
  };
  const factorial = (n: number): number => (n <= 1 ? 1 : n * factorial(n - 1));
  const denominator = factorial(size);
  for (let index = 0; index < size; index += 1) {
    const withoutMask = ((1 << size) - 1) & ~(1 << index);
    let total = 0;
    for (let subset = withoutMask; ; subset = (subset - 1) & withoutMask) {
      const members = subset.toString(2).replace(/0/g, '').length;
      const weight = (factorial(members) * factorial(size - members - 1)) / denominator;
      total += weight * (valueOf(subset | (1 << index)) - valueOf(subset));
      if (subset === 0) break;
    }
    result[ids[index]] = total;
  }
  return result;
}

export type ReceiptCriterion = { id: string; raw: number; weight?: number; maxScore?: number };

export type FairnessReceiptInput = {
  criteria: ReceiptCriterion[];
  /** Estimated judge severity alpha_j in logits (positive = harsh). */
  judgeSeverity?: number;
  /** Model probability the participant would win before the round. */
  winProbability?: number;
  /** Realised outcome: 1 win, 0.5 draw, 0 loss. */
  outcome?: number;
  conflicts?: { judge: string; participants: string[]; violated?: boolean }[];
};

export type FairnessReceipt = {
  criteria: { id: string; raw: number; weight: number; maxScore: number; shapley: number; share: number }[];
  rawTotal: number;
  maxTotal: number;
  rawShare: number;
  calibratedShare: number;
  severityDelta: number;
  /** 1 means the round was a coin flip, 0 a foregone conclusion. */
  flipRisk: number;
  /** Realised minus expected outcome; positive means over-performed. */
  swing: number;
  coi: { checked: number; violations: string[]; clean: boolean };
  narrative: string[];
};

const round = (value: number, places = 4): number => Math.round(value * 10 ** places) / 10 ** places;
const clamp = (value: number, low: number, high: number): number => Math.min(high, Math.max(low, value));
const sigmoid = (value: number): number => 1 / (1 + Math.exp(-value));

/** Build the per-round fairness receipt shown to students and coaches. */
export function buildFairnessReceipt(input: FairnessReceiptInput): FairnessReceipt {
  const criteria = (Array.isArray(input.criteria) ? input.criteria : [])
    .map(row => ({
      id: String(row?.id ?? '').trim() || 'criterion',
      raw: Number.isFinite(Number(row?.raw)) ? Math.max(0, Number(row.raw)) : 0,
      weight: Number.isFinite(Number(row?.weight)) && Number(row?.weight) > 0 ? Number(row.weight) : 1,
      maxScore: Number.isFinite(Number(row?.maxScore)) && Number(row?.maxScore) > 0 ? Number(row.maxScore) : 100,
    }))
    .slice(0, 14);

  const rawTotal = criteria.reduce((total, row) => total + row.weight * row.raw, 0);
  const maxTotal = criteria.reduce((total, row) => total + row.weight * row.maxScore, 0);
  const rawShare = maxTotal > 0 ? clamp(rawTotal / maxTotal, 0, 1) : 0;

  // Value of a subset: weight-normalised mean performance of its members.
  const shapley = shapleyValues(criteria.map(row => row.id), subset => {
    const members = criteria.filter(row => subset.has(row.id));
    const weight = members.reduce((total, row) => total + row.weight, 0);
    if (!weight) return 0;
    return members.reduce((total, row) => total + row.weight * clamp(row.raw / row.maxScore, 0, 1), 0) / weight;
  });
  const explained = criteria.reduce((total, row) => total + (shapley[row.id] ?? 0), 0);

  const severity = Number.isFinite(Number(input.judgeSeverity)) ? Number(input.judgeSeverity) : 0;
  const calibratedShare = clamp(sigmoid(logitOf(rawShare) - severity), 0, 1);
  const winProbability = clamp(Number.isFinite(Number(input.winProbability)) ? Number(input.winProbability) : 0.5, 0, 1);
  const outcome = clamp(Number.isFinite(Number(input.outcome)) ? Number(input.outcome) : winProbability, 0, 1);
  const conflicts = Array.isArray(input.conflicts) ? input.conflicts : [];
  const violations = conflicts.filter(row => row?.violated === true)
    .map(row => `${String(row.judge ?? 'judge')} ↔ ${(Array.isArray(row.participants) ? row.participants : []).map(String).join(', ') || 'participants'}`);

  const narrative: string[] = [];
  narrative.push(severity === 0
    ? 'Panel severity is neutral: raw and calibrated shares agree.'
    : `Judge severity of ${severity > 0 ? '+' : ''}${round(severity, 2)} logits was removed (${round(rawShare * 100, 1)}% raw → ${round(calibratedShare * 100, 1)}% calibrated).`);
  const top = criteria.map(row => ({ id: row.id, contribution: shapley[row.id] ?? 0 })).sort((left, right) => right.contribution - left.contribution)[0];
  if (top) narrative.push(`Largest rubric contribution: ${top.id} (${round(top.contribution, 3)} of ${round(explained, 3)} explained).`);
  narrative.push(`Round proximity: ${round(1 - Math.abs(winProbability - 0.5) * 2, 3)} decisiveness, ${round(((2 * Math.min(winProbability, 1 - winProbability)) * 100), 1)}% flip risk.`);
  narrative.push(violations.length
    ? `Conflict-of-interest audit flagged: ${violations.join('; ')}.`
    : `Conflict-of-interest audit clean across ${conflicts.length} checked pairing${conflicts.length === 1 ? '' : 's'}.`);

  return {
    criteria: criteria.map(row => ({
      ...row,
      shapley: round(shapley[row.id] ?? 0),
      share: explained > 0 ? round((shapley[row.id] ?? 0) / explained) : 0,
    })),
    rawTotal: round(rawTotal, 2),
    maxTotal: round(maxTotal, 2),
    rawShare: round(rawShare),
    calibratedShare: round(calibratedShare),
    severityDelta: round(calibratedShare - rawShare),
    flipRisk: round(2 * Math.min(winProbability, 1 - winProbability)),
    swing: round(outcome - winProbability),
    coi: { checked: conflicts.length, violations, clean: violations.length === 0 },
    narrative,
  };
}

function logitOf(probability: number): number {
  const p = clamp(probability, 1e-6, 1 - 1e-6);
  return Math.log(p / (1 - p));
}
