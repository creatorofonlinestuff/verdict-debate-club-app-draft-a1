import type { MotionWithSkills } from './recommendation';

// Client-side contract for POST /api/motion/generate. The server already
// validates model output; this layer re-checks it before rendering so a
// malformed or hostile payload can never leak into the UI (same defence in
// depth as parseAiPalette in palette-generator.ts).

export type MotionFactorKey = 'conceptual' | 'research' | 'argument' | 'stakeholders' | 'rebuttal' | 'context';
export type MotionResearchDemand = 'low' | 'moderate' | 'high';

export type GeneratedMotion = {
  id: string;
  wording: string;
  category: string;
  format: string;
  researchDemand: MotionResearchDemand;
  difficultyFactors: Record<MotionFactorKey, number>;
  backgroundContext: string;
  stakeholders: string[];
  skillNames: string[];
  rationale: string;
  generatedBy: 'ai' | 'offline';
};

export const MOTION_FACTOR_KEYS: MotionFactorKey[] = ['conceptual', 'research', 'argument', 'stakeholders', 'rebuttal', 'context'];

/**
 * Curated legacy prompts are reference material, not the default practice
 * feed. Anything sourced from the curated catalog is routed to the opt-in
 * Reference Archive and kept out of recommendations and generators.
 */
export function isReferenceArchiveMotion(motion: { source_name?: string | null }): boolean {
  const source = String(motion?.source_name ?? '').toLocaleLowerCase();
  return source.includes('curated') || source.includes('reference archive');
}

export const MOTION_FACTOR_LABELS: Record<MotionFactorKey, string> = {
  conceptual: 'Concepts',
  research: 'Research',
  argument: 'Argument',
  stakeholders: 'People',
  rebuttal: 'Rebuttal',
  context: 'Context',
};

export const DEMAND_LEVELS: MotionResearchDemand[] = ['low', 'moderate', 'high'];

const clampFactor = (value: unknown, fallback = 3): number => {
  const number = Number(value);
  return Number.isFinite(number) ? Math.min(5, Math.max(1, Math.round(number))) : fallback;
};

const cleanText = (value: unknown, max: number): string => typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max) : '';

const cleanList = (value: unknown, maximum: number, max: number): string[] => Array.isArray(value)
  ? value.map(item => String(item).trim().slice(0, max)).filter(Boolean).slice(0, maximum)
  : [];

function demandFromFactors(research: number): MotionResearchDemand {
  return research >= 4 ? 'high' : research <= 2 ? 'low' : 'moderate';
}

export function averageChallenge(factors: Record<MotionFactorKey, number>): number {
  const values = MOTION_FACTOR_KEYS.map(key => factors[key]);
  return Math.round((values.reduce((sum, value) => sum + value, 0) / values.length) * 10) / 10;
}

/**
 * Validate the generator response. Accepts `{ motions: [...], offline?: boolean }`
 * and returns at most three unique motions, dropping anything malformed.
 */
export function parseGeneratedMotions(payload: unknown): GeneratedMotion[] {
  const record = payload && typeof payload === 'object' ? payload as Record<string, unknown> : {};
  const entries = Array.isArray(record.motions) ? record.motions : [];
  const generatedBy: GeneratedMotion['generatedBy'] = record.offline === true ? 'offline' : 'ai';
  const seen = new Set<string>();
  const motions: GeneratedMotion[] = [];
  entries.slice(0, 3).forEach((entry, index) => {
    if (!entry || typeof entry !== 'object') return;
    const item = entry as Record<string, unknown>;
    const wording = cleanText(item.wording, 300);
    if (wording.length < 15) return;
    const key = wording.toLocaleLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    const factorsRaw = item.difficultyFactors && typeof item.difficultyFactors === 'object' ? item.difficultyFactors as Record<string, unknown> : {};
    const difficultyFactors = Object.fromEntries(MOTION_FACTOR_KEYS.map(factor => [factor, clampFactor(factorsRaw[factor])])) as Record<MotionFactorKey, number>;
    const demand = String(item.researchDemand ?? '').toLocaleLowerCase();
    motions.push({
      id: cleanText(item.id, 80) || `generated-${index + 1}`,
      wording,
      category: cleanText(item.category, 60) || 'Practice',
      format: cleanText(item.format, 60),
      researchDemand: DEMAND_LEVELS.includes(demand as MotionResearchDemand) ? demand as MotionResearchDemand : demandFromFactors(difficultyFactors.research),
      difficultyFactors,
      backgroundContext: cleanText(item.backgroundContext, 400),
      stakeholders: cleanList(item.stakeholders, 6, 60),
      skillNames: cleanList(item.skillNames, 4, 60),
      rationale: cleanText(item.rationale, 300),
      generatedBy,
    });
  });
  return motions;
}

/** Convert a generated prompt into the library motion shape used for cards. */
export function generatedMotionToLibraryMotion(motion: GeneratedMotion): MotionWithSkills {
  return {
    id: `generated-${motion.id}`,
    wording: motion.wording,
    category: motion.category,
    format: motion.format || null,
    source_name: motion.generatedBy === 'ai' ? 'AI-generated practice prompt' : 'Offline practice prompt',
    source_url: null,
    difficulty_factors: { ...motion.difficultyFactors },
    research_demand: motion.researchDemand,
    background_context: motion.backgroundContext,
    interest_tags: [],
    stakeholders: motion.stakeholders,
    skill_ids: [],
    skill_names: motion.skillNames,
  };
}
