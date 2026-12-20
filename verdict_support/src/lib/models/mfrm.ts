// Many-Facet Rasch Measurement (MFRM): estimate judge severity and speaker
// ability on a shared logit scale so a speaker award is not decided by an easy
// panel. Fit statistics (infit/outfit) expose judges who are inconsistent.

export type FacetScore = { judge: string; speaker: string; score: number; round?: number };
export type FacetFit = { infit: number; outfit: number; severity: number; observations: number; interpretation: 'consistent' | 'noisy' | 'misfitting' };
export type FacetResult = {
  judgeSeverity: Record<string, number>;
  speakerAbility: Record<string, number>;
  fit: Record<string, FacetFit>;
  personSeparation: number;
  iterations: number;
};

const mean = (values: number[]): number => values.reduce((sum, value) => sum + value, 0) / Math.max(1, values.length);

export function estimateFacets(scores: FacetScore[], options: { iterations?: number; tolerance?: number } = {}): FacetResult {
  const clean = (Array.isArray(scores) ? scores : []).filter(item => item && typeof item.judge === 'string' && typeof item.speaker === 'string' && Number.isFinite(Number(item.score))).slice(0, 5000)
    .map(item => ({ judge: item.judge.slice(0, 60), speaker: item.speaker.slice(0, 60), score: Number(item.score), round: item.round }));
  const iterations = Math.max(1, Math.min(200, options.iterations ?? 60));
  const tolerance = options.tolerance ?? 1e-6;
  const judges = [...new Set(clean.map(item => item.judge))];
  const speakers = [...new Set(clean.map(item => item.speaker))];
  const severity: Record<string, number> = Object.fromEntries(judges.map(judge => [judge, 0]));
  const ability: Record<string, number> = Object.fromEntries(speakers.map(speaker => [speaker, 0]));
  let performed = 0;
  for (let iteration = 0; iteration < iterations; iteration += 1) {
    performed = iteration + 1;
    let change = 0;
    for (const speaker of speakers) {
      const rows = clean.filter(item => item.speaker === speaker);
      const next = mean(rows.map(item => item.score - severity[item.judge]));
      change = Math.max(change, Math.abs(next - ability[speaker]));
      ability[speaker] = next;
    }
    for (const judge of judges) {
      const rows = clean.filter(item => item.judge === judge);
      const next = mean(rows.map(item => item.score - ability[item.speaker]));
      change = Math.max(change, Math.abs(next - severity[judge]));
      severity[judge] = next;
    }
    // Identify: severity sums to zero, ability absorbs the offset.
    const offset = mean(Object.values(severity));
    for (const judge of judges) severity[judge] -= offset;
    for (const speaker of speakers) ability[speaker] += offset;
    if (change < tolerance) break;
  }
  const residuals = clean.map(item => item.score - ability[item.speaker] - severity[item.judge]);
  const spread = Math.sqrt(mean(residuals.map(value => value * value))) || 1;
  const fit: Record<string, FacetFit> = {};
  for (const judge of judges) {
    const own = clean.map((item, index) => ({ item, residual: residuals[index] })).filter(entry => entry.item.judge === judge);
    const standardized = own.map(entry => entry.residual / spread);
    const outfit = mean(standardized.map(value => value * value));
    const clipped = standardized.map(value => Math.max(-2, Math.min(2, value)));
    const infit = mean(clipped.map(value => value * value));
    fit[judge] = {
      infit: Math.round(infit * 100) / 100,
      outfit: Math.round(outfit * 100) / 100,
      severity: Math.round(severity[judge] * 100) / 100,
      observations: own.length,
      interpretation: outfit > 2 || infit > 1.5 ? 'misfitting' : outfit > 1.3 || infit > 1.2 ? 'noisy' : 'consistent',
    };
  }
  const abilities = Object.values(ability);
  const abilitySd = Math.sqrt(mean(abilities.map(value => (value - mean(abilities)) ** 2)));
  const residualSd = spread;
  const separation = residualSd > 0 ? Math.round((abilitySd / residualSd) * 100) / 100 : 0;
  return {
    judgeSeverity: Object.fromEntries(Object.entries(severity).map(([judge, value]) => [judge, Math.round(value * 100) / 100])),
    speakerAbility: Object.fromEntries(Object.entries(ability).map(([speaker, value]) => [speaker, Math.round(value * 100) / 100])),
    fit,
    personSeparation: separation,
    iterations: performed,
  };
}

/** Calibrated speaker points: remove panel severity before ranking awards. */
export function calibrateSpeakerPoints(score: FacetScore, result: FacetResult): number {
  const severity = result.judgeSeverity[score.judge] ?? 0;
  return Math.round((Number(score.score) - severity) * 10) / 10;
}
