// Decomposed impact calculus with Bayesian updating. An impact is a chain of
// probabilistic links (link, internal link, brink) leading to a magnitude over
// a timeframe. Rebuttals are likelihood ratios applied in log-odds space, so a
// strong answer to one link degrades the whole chain proportionally.

export type ImpactChain = { link: number; internalLink: number; brink: number; magnitude: number; timeframeYears: number };
export type ImpactNamed = { label: string; chain: ImpactChain };

export const DEFAULT_IMPACT_CHAIN: ImpactChain = { link: 0.7, internalLink: 0.6, brink: 0.8, magnitude: 60, timeframeYears: 5 };

const clamp01 = (value: number): number => Math.min(0.999, Math.max(0.001, Number.isFinite(value) ? value : 0.5));
const clampUnit = (value: number): number => Math.min(1, Math.max(0, Number.isFinite(value) ? value : 0.5));
const clamp = (value: number, min: number, max: number): number => Math.min(max, Math.max(min, value));

export function sanitizeChain(chain: Partial<ImpactChain> | null | undefined): ImpactChain {
  return {
    link: clampUnit(Number(chain?.link ?? DEFAULT_IMPACT_CHAIN.link)),
    internalLink: clampUnit(Number(chain?.internalLink ?? DEFAULT_IMPACT_CHAIN.internalLink)),
    brink: clampUnit(Number(chain?.brink ?? DEFAULT_IMPACT_CHAIN.brink)),
    magnitude: clamp(Number(chain?.magnitude ?? DEFAULT_IMPACT_CHAIN.magnitude), 1, 100),
    timeframeYears: clamp(Number(chain?.timeframeYears ?? DEFAULT_IMPACT_CHAIN.timeframeYears), 0.25, 100),
  };
}

export function chainProbability(chain: ImpactChain): number {
  const clean = sanitizeChain(chain);
  return clean.link * clean.internalLink * clean.brink;
}

/** Expected persuasive utility: probability-weighted magnitude discounted by time. */
export function expectedUtility(chain: ImpactChain): number {
  const clean = sanitizeChain(chain);
  return Math.round((chainProbability(clean) * clean.magnitude / Math.sqrt(clean.timeframeYears)) * 100) / 100;
}

export const toLogit = (probability: number): number => Math.log(clamp01(probability) / (1 - clamp01(probability)));
export const fromLogit = (logit: number): number => 1 / (1 + Math.exp(-clamp(logit, -20, 20)));

export function logOddsUpdate(priorProbability: number, likelihoodRatio: number): number {
  const ratio = clamp(Number(likelihoodRatio) || 1, 0.01, 100);
  return fromLogit(toLogit(priorProbability) + Math.log(ratio));
}

/** Apply a rebuttal likelihood ratio to one link of the chain. */
export function applyRebuttal(chain: ImpactChain, target: 'link' | 'internalLink' | 'brink', likelihoodRatio: number): ImpactChain {
  const clean = sanitizeChain(chain);
  return { ...clean, [target]: logOddsUpdate(clean[target], likelihoodRatio) };
}

export type ImpactComparison = { winner: 'first' | 'second' | 'tie'; margin: number; rationale: string };

/** Compare two impacts on scope, certainty, magnitude and timeframe. */
export function compareImpacts(first: ImpactNamed, second: ImpactNamed): ImpactComparison {
  const a = expectedUtility(first.chain);
  const b = expectedUtility(second.chain);
  const margin = Math.round(Math.abs(a - b) * 100) / 100;
  if (margin < 0.5) return { winner: 'tie', margin, rationale: `Both impacts are close in expected utility (${a} vs ${b}); weigh who bears the harm and how reversible it is.` };
  const winner = a > b ? 'first' : 'second';
  const winning = a > b ? first : second;
  const losing = a > b ? second : first;
  const certainty = chainProbability(winning.chain) - chainProbability(losing.chain);
  const speed = losing.chain.timeframeYears - winning.chain.timeframeYears;
  const reasons = [
    certainty > 0.05 ? 'higher probability along the chain' : '',
    winning.chain.magnitude > losing.chain.magnitude ? 'larger magnitude' : '',
    speed > 0 ? 'faster timeframe' : '',
  ].filter(Boolean);
  return { winner, margin, rationale: `${winning.label} outweighs ${losing.label} by ${margin} utility${reasons.length ? `: ${reasons.join(', ')}` : ''}.` };
}

/** Sensitivity: which single rebuttal would flip the comparison? */
export function flipPoint(chain: ImpactChain, opponentUtility: number): { target: 'link' | 'internalLink' | 'brink'; ratio: number } | null {
  for (const target of ['link', 'internalLink', 'brink'] as const) {
    let ratio = 0.9;
    for (let step = 0; step < 40; step += 1) {
      const next = applyRebuttal(chain, target, ratio);
      if (expectedUtility(next) < opponentUtility) return { target, ratio: Math.round(ratio * 100) / 100 };
      ratio *= 0.85;
    }
  }
  return null;
}
