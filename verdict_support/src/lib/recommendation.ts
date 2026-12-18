import { estimateSkill } from './adaptive.ts';
import type { Motion, Observation, Skill } from './supabase.ts';

export type MotionWithSkills = Motion & {
  skill_ids: string[];
  skill_names: string[];
  interest_tags?: string[];
  stakeholders?: string[];
};
export type DebateHistory = string | { motion: string; format: string | null; debated_on: string };
export type ChallengePreference = 'gentle' | 'balanced' | 'stretch';
export type MotionPreferences = {
  categories: string[];
  format: string;
  focusSkillIds: string[];
  challenge: ChallengePreference;
  prepMinutes: 15 | 30 | 60;
};
export type ChallengeFit = 'gentle start' | 'balanced practice' | 'thoughtful stretch';
export type RecommendationSignals = {
  activeGoals: number;
  chosenFocus: number;
  evidenceOpportunity: number;
  challengeFit: number;
  topicInterest: number;
  formatFit: number;
  topicVariety: number;
  skillVariety: number;
  firstTimePractice: number;
};
export type MotionOption = {
  motion: MotionWithSkills;
  rationale: string;
  reasons: string[];
  challengeFit: ChallengeFit;
  score: number;
  signals: RecommendationSignals;
  indicativeDifficulty: number;
};
export type MotionRecommendation = (MotionOption & {
  alternatives: MotionOption[];
  evaluatedCount: number;
  revisitingAll: boolean;
}) | null;

const demandLevel = { low: 2, moderate: 3, high: 4 } as const;
const normalize = (value: string) => value.trim().toLocaleLowerCase();
const clamp = (value: number, min = 0, max = 1) => Math.min(max, Math.max(min, value));
const cleanFormat = (value: string | null | undefined) => value?.trim().toLocaleLowerCase() ?? '';

/**
 * Use all six catalogue dimensions. The upper factor matters so one demanding
 * research or context requirement is not hidden by the other easier factors.
 * This is only a practice-planning guide, never an assessment multiplier.
 */
function difficultyOf(motion: MotionWithSkills): number {
  const factors = motion.difficulty_factors ?? {};
  const values = Object.values(factors).filter((value) => Number.isFinite(value) && value >= 1 && value <= 5);
  if (!values.length) return demandLevel[motion.research_demand] ?? 3;
  const mean = values.reduce((sum, value) => sum + value, 0) / values.length;
  const highest = Math.max(...values);
  const research = factors.research ?? demandLevel[motion.research_demand] ?? 3;
  return mean * 0.62 + highest * 0.23 + research * 0.15;
}

function targetDifficulty(preferences: MotionPreferences, hasEvidence = true): number {
  const prepTarget = preferences.prepMinutes === 15 ? 2.35 : preferences.prepMinutes === 60 ? 3.65 : 3.05;
  const challengeAdjustment = preferences.challenge === 'gentle' ? -0.45 : preferences.challenge === 'stretch' ? 0.45 : 0;
  // A learner with no evidence yet should meet manageable motions first, so
  // pull the target below the midpoint instead of pitching them a hard round.
  const evidenceAdjustment = hasEvidence ? 0 : -0.7;
  return clamp((prepTarget + challengeAdjustment + evidenceAdjustment - 1) / 4, 0, 1) * 4 + 1;
}

function evidenceOpportunity(skillId: string, observations: Observation[], now: number): number {
  const rows = observations.filter((item) => item.skill_id === skillId);
  const estimate = estimateSkill(rows, now);
  if (!rows.length) return 1;

  const newest = Math.max(...rows.map((item) => new Date(item.observed_at).getTime()).filter(Number.isFinite));
  const ageDays = Number.isFinite(newest) ? Math.max(0, (now - newest) / 86_400_000) : 365;
  const limitedEvidence = estimate.confidence === 'limited evidence' ? 0.48 : 0;
  const noRecentEvidence = ageDays > 180 ? 0.3 : ageDays > 100 ? 0.16 : 0;
  // A repeated, low estimate is a possible practice opportunity, not a label.
  const revisit = estimate.evidenceCount >= 3 && estimate.level !== null && estimate.level < 2.5 ? 0.16 : 0;
  return clamp(0.62 / (1 + rows.length * 0.28) + limitedEvidence + noRecentEvidence + revisit);
}

function fitLabel(difficulty: number, target: number): ChallengeFit {
  if (difficulty < target - 0.58) return 'gentle start';
  if (difficulty > target + 0.58) return 'thoughtful stretch';
  return 'balanced practice';
}

function historyRows(history: DebateHistory[]) {
  return history.map((item) => typeof item === 'string'
    ? { motion: item, format: null, debated_on: '' }
    : item);
}

/**
 * Return the best fit and two meaningfully different alternatives. We use the
 * separate learning signals available in a real account instead of an overall
 * skill average. Weights are explicit product assumptions, not validated
 * assessment science; they should be reviewed with learners and mentors.
 */
export function recommendMotion(
  motions: MotionWithSkills[],
  skills: Skill[],
  observations: Observation[],
  goals: { skill_id: string | null; title?: string }[],
  history: DebateHistory[],
  preferences: MotionPreferences = { categories: [], format: '', focusSkillIds: [], challenge: 'balanced', prepMinutes: 30 },
  now = Date.now(),
): MotionRecommendation {
  if (!motions.length) return null;

  const recent = historyRows(history).slice(0, 4);
  const allHistory = historyRows(history);
  const used = new Set(allHistory.map((item) => normalize(item.motion)));
  const recentMotions = new Set(recent.map((item) => normalize(item.motion)));
  const recentCategories = new Set(recent.flatMap((item) => {
    const prior = motions.find((motion) => normalize(motion.wording) === normalize(item.motion));
    return prior ? [prior.category] : [];
  }));
  const recentSkillIds = new Set(recent.flatMap((item) => {
    const prior = motions.find((motion) => normalize(motion.wording) === normalize(item.motion));
    return prior?.skill_ids ?? [];
  }));
  const fresh = motions.filter((motion) => !used.has(normalize(motion.wording)));
  const candidates = fresh.length ? fresh : motions;
  const validGoals = goals.filter((goal): goal is { skill_id: string; title?: string } => Boolean(goal.skill_id));
  const activeGoalIds = [...new Set(validGoals.map((goal) => goal.skill_id))];
  const selectedFocusIds = preferences.focusSkillIds.filter((id) => skills.some((skill) => skill.id === id));
  const skillById = new Map(skills.map((skill) => [skill.id, skill]));
  const target = targetDifficulty(preferences, observations.length > 0);

  const ranked: MotionOption[] = candidates.map((motion) => {
    const matches = motion.skill_ids.filter((id) => skillById.has(id));
    // Goal and focus matching read the raw motion skill ids: a goal should
    // still steer the choice even before the skills table has loaded.
    const goalMatches = motion.skill_ids.filter((id) => activeGoalIds.includes(id));
    const focusMatches = motion.skill_ids.filter((id) => selectedFocusIds.includes(id));
    const opportunityMatches = [...matches].sort((a, b) => evidenceOpportunity(b, observations, now) - evidenceOpportunity(a, observations, now));
    const evidenceMatches = opportunityMatches.slice(0, 2).filter((id) => evidenceOpportunity(id, observations, now) >= 0.33);
    const difficulty = difficultyOf(motion);
    const distance = Math.abs(difficulty - target);
    const categoryRepeated = recentCategories.has(motion.category);
    const exactRecent = recentMotions.has(normalize(motion.wording));
    const exactSeen = used.has(normalize(motion.wording));
    const formatMatches = Boolean(preferences.format) && cleanFormat(preferences.format) === cleanFormat(motion.format);
    const preferredCategory = preferences.categories.includes(motion.category);
    const focusRatio = selectedFocusIds.length ? focusMatches.length / selectedFocusIds.length : 0;
    const goalRatio = activeGoalIds.length ? goalMatches.length / activeGoalIds.length : 0;
    const evidenceNeed = evidenceMatches.length
      ? evidenceMatches.reduce((sum, id) => sum + evidenceOpportunity(id, observations, now), 0) / evidenceMatches.length
      : 0;

    const signals: RecommendationSignals = {
      activeGoals: goalMatches.length ? 20 * clamp(goalRatio) : 0,
      chosenFocus: focusMatches.length ? 17 * clamp(focusRatio) : 0,
      evidenceOpportunity: 13 * evidenceNeed,
      challengeFit: Math.max(0, 16 - distance * 6.1),
      topicInterest: preferredCategory ? 11 : 0,
      formatFit: preferences.format ? (formatMatches ? 6 : 0) : 3,
      topicVariety: recentCategories.size ? (categoryRepeated ? 1 : 7) : 4,
      skillVariety: matches.length ? 5 * (matches.filter((id) => !recentSkillIds.has(id)).length / matches.length) : 0,
      firstTimePractice: exactSeen ? (exactRecent ? 0 : 1) : 5,
    };

    // Short preparation windows favour lower research demand. A learner can
    // still choose any motion; this only changes its planning fit.
    if (preferences.prepMinutes <= 15 && motion.research_demand === 'high') signals.challengeFit = Math.max(0, signals.challengeFit - 4);
    else if (preferences.prepMinutes <= 30 && motion.research_demand === 'high') signals.challengeFit = Math.max(0, signals.challengeFit - 2);

    const score = Object.values(signals).reduce((sum, value) => sum + value, 0);
    const reasons: string[] = [];
    if (goalMatches.length) {
      const names = goalMatches.map((id) => skillById.get(id)?.name).filter(Boolean);
      const titles = [...new Set(validGoals.filter((goal) => goal.skill_id && goalMatches.includes(goal.skill_id)).map((goal) => goal.title).filter(Boolean))];
      if (titles.length) reasons.push(`it supports your goal “${titles[0]}”${names.length ? ` through ${names.join(' and ')}` : ''}`);
      else if (names.length) reasons.push(`it practises the skill${names.length === 1 ? '' : 's'} in your active goal: ${names.join(' and ')}`);
      else reasons.push('it matches a skill in your active goal');
    }
    if (focusMatches.length) reasons.push(`it includes your chosen ${focusMatches.map((id) => skillById.get(id)?.short_name ?? skillById.get(id)?.name).join(' and ')} focus`);
    if (evidenceMatches.length) {
      const evidenceSkill = skillById.get(evidenceMatches[0]);
      const records = observations.filter((item) => item.skill_id === evidenceMatches[0]).length;
      reasons.push(records ? `it offers another chance to build ${evidenceSkill?.name ?? 'skill'} evidence` : `no ${evidenceSkill?.name ?? 'skill'} observation is recorded yet, so this is a useful place to gather evidence`);
    }
    const challengeText = preferences.challenge === 'gentle' ? 'gentle' : preferences.challenge === 'stretch' ? 'stretch' : 'balanced';
    reasons.push(`its combined challenge estimate is ${difficulty.toFixed(1)}/5 for your ${preferences.prepMinutes}-minute preparation and ${challengeText} challenge preference`);
    if (preferredCategory) reasons.push(`it matches the ${motion.category} topic you selected`);
    if (formatMatches) reasons.push(`it uses your preferred ${motion.format} format`);
    if (!categoryRepeated && recentCategories.size) reasons.push(`it adds a topic beyond your recent ${[...recentCategories].join(', ')} practice`);
    if (matches.some((id) => !recentSkillIds.has(id)) && recentSkillIds.size) reasons.push(`it also gives practice in a skill you have not used in your last few recorded debates`);
    if (exactSeen) reasons.push(exactRecent ? 'you debated this motion recently, so it is included only as a deliberate revisit' : 'you have seen this motion before, so it can help you compare how your approach changes');
    else if (recentCategories.size && categoryRepeated) reasons.push(`it deepens a topic area you have practised recently`);
    if (!observations.length) reasons.push('you have not added a skill observation yet, so nothing is treated as a weakness');

    return {
      motion,
      score: Math.round(score * 10) / 10,
      rationale: `Recommended because ${reasons.slice(0, 4).join('; ')}.`,
      reasons,
      challengeFit: fitLabel(difficulty, target),
      signals,
      indicativeDifficulty: Math.round(difficulty * 10) / 10,
    };
  }).sort((a, b) => b.score - a.score || a.motion.id.localeCompare(b.motion.id));

  const [best, ...others] = ranked;
  return best ? { ...best, alternatives: others.slice(0, 2), evaluatedCount: ranked.length, revisitingAll: fresh.length === 0 } : null;
}
