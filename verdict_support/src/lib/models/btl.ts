// Bradley-Terry-Luce side-bias auditor. Fits
//   P(proposition wins) = sigmoid(gamma + theta_prop - theta_opp)
// across a tournament's results. A gamma far from zero means the motion set or
// the draw is giving one bench an unfair edge; organisers can flag those
// motions for review.

export type BtlMatch = { prop: string; opp: string; winner: 'prop' | 'opp' | 'draw'; motion?: string };
export type BtlResult = {
  sideBias: number;
  strengths: Record<string, number>;
  propWinRate: number;
  matches: number;
  logLikelihood: number;
  balanced: boolean;
  verdict: string;
};

const sigmoid = (value: number): number => 1 / (1 + Math.exp(-Math.max(-20, Math.min(20, value))));

export function fitBtlSideBias(matches: BtlMatch[], options: { iterations?: number; learningRate?: number; l2?: number } = {}): BtlResult {
  const clean = (Array.isArray(matches) ? matches : []).filter(match => match && match.prop && match.opp && match.prop !== match.opp).slice(0, 2000);
  const iterations = Math.max(10, Math.min(5000, options.iterations ?? 500));
  const learningRate = options.learningRate ?? 0.05;
  const l2 = options.l2 ?? 0.01;
  const theta: Record<string, number> = {};
  for (const match of clean) { theta[match.prop] ??= 0; theta[match.opp] ??= 0; }
  let gamma = 0;
  for (let iteration = 0; iteration < iterations; iteration += 1) {
    let gammaGradient = 0;
    const gradient: Record<string, number> = {};
    for (const match of clean) {
      const probability = sigmoid(gamma + theta[match.prop] - theta[match.opp]);
      const outcome = match.winner === 'prop' ? 1 : match.winner === 'opp' ? 0 : 0.5;
      const error = outcome - probability;
      gammaGradient += error;
      gradient[match.prop] = (gradient[match.prop] ?? 0) + error;
      gradient[match.opp] = (gradient[match.opp] ?? 0) - error;
    }
    gamma += learningRate * (gammaGradient / Math.max(1, clean.length));
    for (const team of Object.keys(theta)) theta[team] += learningRate * ((gradient[team] ?? 0) / Math.max(1, clean.length) - l2 * theta[team]);
    const offset = Object.values(theta).reduce((sum, value) => sum + value, 0) / Math.max(1, Object.keys(theta).length);
    for (const team of Object.keys(theta)) theta[team] -= offset;
  }
  let logLikelihood = 0;
  for (const match of clean) {
    const probability = sigmoid(gamma + theta[match.prop] - theta[match.opp]);
    const outcome = match.winner === 'prop' ? 1 : match.winner === 'opp' ? 0 : 0.5;
    logLikelihood += outcome === 0.5 ? 0.5 * (Math.log(probability) + Math.log(1 - probability)) : outcome ? Math.log(probability) : Math.log(1 - probability);
  }
  const decisive = clean.filter(match => match.winner !== 'draw');
  const propWins = decisive.filter(match => match.winner === 'prop').length;
  const propWinRate = decisive.length ? Math.round((propWins / decisive.length) * 1000) / 1000 : 0.5;
  const sideBias = Math.round(gamma * 1000) / 1000;
  const balanced = Math.abs(sideBias) < 0.15 && propWinRate > 0.4 && propWinRate < 0.6;
  return {
    sideBias,
    strengths: Object.fromEntries(Object.entries(theta).map(([team, value]) => [team, Math.round(value * 100) / 100])),
    propWinRate,
    matches: clean.length,
    logLikelihood: Math.round(logLikelihood * 100) / 100,
    balanced,
    verdict: balanced ? 'Side balance looks fair.' : sideBias > 0 ? `Proposition edge (γ=${sideBias}). Review these motions.` : `Opposition edge (γ=${sideBias}). Review these motions.`,
  };
}

/** Per-motion win rates so organisers can flag one-sided motions. */
export function motionBalanceAudit(matches: BtlMatch[]): { motion: string; propWins: number; oppWins: number; draws: number; propRate: number; flagged: boolean }[] {
  const rows = new Map<string, { propWins: number; oppWins: number; draws: number }>();
  for (const match of matches) {
    if (!match?.motion) continue;
    const row = rows.get(match.motion) ?? { propWins: 0, oppWins: 0, draws: 0 };
    if (match.winner === 'prop') row.propWins += 1;
    else if (match.winner === 'opp') row.oppWins += 1;
    else row.draws += 1;
    rows.set(match.motion, row);
  }
  return [...rows.entries()].map(([motion, row]) => {
    const total = row.propWins + row.oppWins + row.draws;
    const propRate = total ? Math.round((row.propWins / total) * 1000) / 1000 : 0.5;
    return { motion, ...row, propRate, flagged: total >= 3 && (propRate > 0.75 || propRate < 0.25) };
  }).sort((left, right) => Math.abs(right.propRate - 0.5) - Math.abs(left.propRate - 0.5));
}
