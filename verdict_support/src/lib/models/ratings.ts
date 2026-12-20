// Multi-team Bayesian ratings. British Parliamentary ranks four teams per room,
// which 1v1 Glicko cannot express: this is a Plackett-Luce update (the model
// behind TrueSkill's ranking likelihood) carrying mu and sigma per team. Glicko-2
// remains the 1v1 engine in ../tournament.ts.

export type SkillRating = { mu: number; sigma: number };

export const newSkillRating = (): SkillRating => ({ mu: 25, sigma: 25 / 3 });

/** Conservative display rating: mu - 3 sigma, so uncertainty cannot inflate a rank. */
export const conservativeRating = (rating: SkillRating): number => Math.round((rating.mu - 3 * rating.sigma) * 10) / 10;

export type PlackettLuceOptions = { learningRate?: number; shrink?: number; scale?: number };

/**
 * One room update. `order` lists team indices best-first (BP: 1st..4th).
 * The update is the gradient of the Plackett-Luce likelihood, scaled by each
 * team's uncertainty, then sigma shrinks as evidence accumulates.
 */
export function plackettLuceUpdate(ratings: SkillRating[], order: number[], options: PlackettLuceOptions = {}): SkillRating[] {
  const learningRate = options.learningRate ?? 0.2;
  const shrink = options.shrink ?? 0.97;
  const scale = options.scale ?? 3;
  const clean = ratings.map(rating => ({ mu: Number(rating?.mu) || 25, sigma: Math.min(25 / 3, Math.max(0.8, Number(rating?.sigma) || 25 / 3)) }));
  const ranking = [...new Set(order.filter(index => Number.isInteger(index) && index >= 0 && index < clean.length))];
  if (ranking.length < 2) return clean;
  const next = clean.map(rating => ({ ...rating }));
  for (let position = 0; position < ranking.length - 1; position += 1) {
    const remaining = ranking.slice(position);
    const weights = remaining.map(index => Math.exp(next[index].mu / scale));
    const total = weights.reduce((sum, value) => sum + value, 0) || 1;
    remaining.forEach((index, offset) => {
      const probability = weights[offset] / total;
      const outcome = offset === 0 ? 1 : 0;
      const uncertainty = next[index].sigma / (25 / 3);
      next[index] = { mu: Math.round((next[index].mu + learningRate * (outcome - probability) * scale * uncertainty) * 100) / 100, sigma: next[index].sigma };
    });
  }
  return next.map(rating => ({ mu: rating.mu, sigma: Math.round(Math.max(0.8, rating.sigma * shrink) * 100) / 100 }));
}

/** Update every team in a room keyed by id; unknown teams start at the default. */
export function updateMultiTeamRatings(ratings: Record<string, SkillRating>, ranking: string[], options: PlackettLuceOptions = {}): Record<string, SkillRating> {
  const ids = [...new Set(ranking.filter(Boolean))];
  const current = ids.map(id => ratings[id] ?? newSkillRating());
  const updated = plackettLuceUpdate(current, ids.map((_, index) => index), options);
  const next = { ...ratings };
  ids.forEach((id, index) => { next[id] = updated[index]; });
  return next;
}

/** Ordinal positions (1 = winner) from a ranking list, shared across BP rooms. */
export function rankOrdinals(ranking: string[]): Record<string, number> {
  const ordinals: Record<string, number> = {};
  ranking.forEach((id, index) => { if (id && ordinals[id] === undefined) ordinals[id] = index + 1; });
  return ordinals;
}
