import type { Motion, Observation, Skill } from './supabase';
import type { MotionWithSkills } from './recommendation';
import { motionCatalog } from '../../motion-catalog.js';

export const PREVIEW_STUDENT_ID = 'verdict-preview-student';
export type PreviewDebate = { id: string; motion: string; debated_on: string; format: string | null };
export type PreviewGoal = { id: string; title: string; skill_id: string | null; status: string; reason?: string | null };
export type PreviewReflection = { id: string; debate_id: string | null; went_well: string | null; difficult: string | null; learned: string | null; next_step: string | null; created_at: string };
export type PreviewMentorFeedback = { id: string; student_id: string; debate_id: string | null; strength: string; development_area: string; next_step: string; created_at: string };

export const previewSkills: Skill[] = [
  { id: 'preview-argument', name: 'Argument construction', short_name: 'Arguments', description: 'Build a clear claim with reasons and logical structure.', sort_order: 1 },
  { id: 'preview-evidence', name: 'Evidence and research', short_name: 'Evidence', description: 'Find, assess and use relevant evidence responsibly.', sort_order: 2 },
  { id: 'preview-analysis', name: 'Analysis and impact', short_name: 'Analysis', description: 'Explain causal links, impacts and why they matter.', sort_order: 3 },
  { id: 'preview-rebuttal', name: 'Rebuttal', short_name: 'Rebuttal', description: 'Respond directly to the opposing case with reasons and support.', sort_order: 4 },
  { id: 'preview-listening', name: 'Listening and responsiveness', short_name: 'Listening', description: 'Listen closely and adapt to what others actually say.', sort_order: 5 },
  { id: 'preview-clash', name: 'Clash and comparison', short_name: 'Clash', description: 'Compare competing arguments and identify the central disagreement.', sort_order: 6 },
  { id: 'preview-delivery', name: 'Delivery', short_name: 'Delivery', description: 'Use voice, pace and presence to communicate clearly.', sort_order: 7 },
  { id: 'preview-strategy', name: 'Strategy and prioritisation', short_name: 'Strategy', description: 'Select and prioritise the most important issues.', sort_order: 8 },
  { id: 'preview-teamwork', name: 'Teamwork and collaboration', short_name: 'Teamwork', description: 'Coordinate roles and build a coherent team case.', sort_order: 9 },
  { id: 'preview-questioning', name: 'Cross-examination and questioning', short_name: 'Questions', description: 'Ask and answer purposeful questions that test reasoning.', sort_order: 10 },
];

const previewSkillByKey = new Map(previewSkills.map(skill => [skill.id.replace('preview-', ''), skill]));

export const previewMotions: MotionWithSkills[] = motionCatalog.map((motion: Motion & { skill_keys: string[]; interest_tags: string[]; stakeholders: string[] }) => {
  const matchedSkills = motion.skill_keys.map(key => previewSkillByKey.get(key)).filter((skill): skill is Skill => Boolean(skill));
  return {
    ...motion,
    skill_ids: matchedSkills.map(skill => skill.id),
    skill_names: matchedSkills.map(skill => skill.name),
  };
});

export type PreviewData = {
  observations: Observation[];
  debates: PreviewDebate[];
  goals: PreviewGoal[];
  reflections: PreviewReflection[];
  mentorFeedback: PreviewMentorFeedback[];
};

const PREVIEW_DATA_KEY = 'verdict-support-preview-data-v1';
const dateDaysAgo = (days: number) => {
  const date = new Date();
  date.setDate(date.getDate() - days);
  return date.toISOString();
};

export function createPreviewData(): PreviewData {
  const motions = previewMotions;
  return {
    observations: [
      { id: 'preview-observation-1', skill_id: 'preview-argument', score: 4, source: 'mentor', confidence: 0.85, evidence: 'Connected the claim to a clear reason during practice.', observed_at: dateDaysAgo(12) },
      { id: 'preview-observation-2', skill_id: 'preview-argument', score: 3, source: 'student_self', confidence: 0.7, evidence: 'I explained my point but could make the impact clearer.', observed_at: dateDaysAgo(5) },
      { id: 'preview-observation-3', skill_id: 'preview-evidence', score: 3, source: 'student_self', confidence: 0.7, evidence: 'I found one useful example and linked it to my case.', observed_at: dateDaysAgo(9) },
      { id: 'preview-observation-4', skill_id: 'preview-rebuttal', score: 4, source: 'mentor', confidence: 0.8, evidence: 'Responded to the opposing point before returning to the main case.', observed_at: dateDaysAgo(18) },
      { id: 'preview-observation-5', skill_id: 'preview-listening', score: 3, source: 'student_self', confidence: 0.65, evidence: 'I noted a new concern raised by the other side.', observed_at: dateDaysAgo(3) },
    ],
    debates: [
      { id: 'preview-debate-1', motion: motions[0].wording, debated_on: dateDaysAgo(12).slice(0, 10), format: 'World Schools' },
      { id: 'preview-debate-2', motion: motions[1].wording, debated_on: dateDaysAgo(5).slice(0, 10), format: 'Classroom practice' },
      { id: 'preview-debate-3', motion: motions[2].wording, debated_on: dateDaysAgo(21).slice(0, 10), format: 'British Parliamentary' },
      { id: 'preview-debate-4', motion: motions[3].wording, debated_on: dateDaysAgo(30).slice(0, 10), format: 'Model United Nations' },
      { id: 'preview-debate-5', motion: motions[4].wording, debated_on: dateDaysAgo(38).slice(0, 10), format: 'Indian Parliamentary' },
    ],
    goals: [
      { id: 'preview-goal-1', title: 'Explain the impact after each main argument', skill_id: 'preview-analysis', status: 'active', reason: 'I want the judge to see why each point matters.' },
      { id: 'preview-goal-2', title: 'Use one relevant example in my next case', skill_id: 'preview-evidence', status: 'active', reason: 'A specific example will help make my reasoning clearer.' },
    ],
    reflections: [
      { id: 'preview-reflection-1', debate_id: 'preview-debate-2', went_well: 'I made my opening point clearly.', difficult: 'I rushed the response round.', learned: 'A short pause helped me listen before answering.', next_step: 'Pause, then answer the point I heard.', created_at: dateDaysAgo(4) },
    ],
    mentorFeedback: [
      { id: 'preview-feedback-1', student_id: PREVIEW_STUDENT_ID, debate_id: 'preview-debate-1', strength: 'You explained who benefits from the proposal and connected it to access.', development_area: 'Compare that benefit with the cost of providing the service.', next_step: 'Try one sentence that weighs access against public spending.', created_at: dateDaysAgo(10) },
    ],
  };
}

function isPreviewData(value: unknown): value is PreviewData {
  if (!value || typeof value !== 'object') return false;
  const data = value as Partial<PreviewData>;
  return ['observations', 'debates', 'goals', 'reflections', 'mentorFeedback'].every(key => Array.isArray(data[key as keyof PreviewData]));
}

export function loadPreviewData(): PreviewData {
  try {
    const raw = localStorage.getItem(PREVIEW_DATA_KEY);
    if (raw) {
      const parsed: unknown = JSON.parse(raw);
      if (isPreviewData(parsed)) return parsed;
    }
  } catch { /* Storage is optional; fall back to a fresh sample workspace. */ }
  return createPreviewData();
}

export function persistPreviewData(data: PreviewData) {
  try { localStorage.setItem(PREVIEW_DATA_KEY, JSON.stringify(data)); }
  catch { /* Keep the current visit usable when browser storage is unavailable. */ }
}
