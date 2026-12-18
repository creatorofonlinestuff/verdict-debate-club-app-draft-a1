import type { Observation } from './supabase.ts';

export type SkillEstimate = {
  level: number | null;
  evidenceCount: number;
  confidence: 'not assessed' | 'limited evidence' | 'developing evidence';
  trend: 'not enough evidence' | 'steady' | 'improving' | 'revisit';
  explanation: string;
};

/**
 * Transparent, deliberately conservative prototype estimate.
 * Mentor observations receive 1.5x the influence of self-assessments;
 * structured observations receive 1.25x. Recency fades with a 120-day
 * half-life and assessor confidence scales influence from 0.5 to 1.
 */
export function estimateSkill(observations: Observation[], now = Date.now()): SkillEstimate {
  if (!observations.length) {
    return {
      level: null,
      evidenceCount: 0,
      confidence: 'not assessed',
      trend: 'not enough evidence',
      explanation: 'No observations yet. Your development starts with evidence, not a preset score.',
    };
  }

  const sourceWeight = { mentor: 1.5, structured_observation: 1.25, student_self: 1 };
  let weighted = 0;
  let totalWeight = 0;
  for (const item of observations) {
    const ageDays = Math.max(0, (now - new Date(item.observed_at).getTime()) / 86_400_000);
    const recency = Math.pow(0.5, ageDays / 120);
    const confidence = Math.min(1, Math.max(0.5, item.confidence));
    const weight = sourceWeight[item.source] * recency * confidence;
    weighted += item.score * weight;
    totalWeight += weight;
  }

  const mean = weighted / totalWeight;
  const evidenceFactor = observations.length / (observations.length + 2);
  const level = 3 + (mean - 3) * evidenceFactor;
  const confidence = observations.length < 3 ? 'limited evidence' : 'developing evidence';
  const ordered = [...observations].sort((a, b) => new Date(a.observed_at).getTime() - new Date(b.observed_at).getTime());
  let trend: SkillEstimate['trend'] = 'not enough evidence';
  let trendNote = 'Trend needs at least four records, with two earlier and two more recent observations.';
  if (ordered.length >= 4) {
    const splitAt = Math.floor(ordered.length / 2);
    const earlier = ordered.slice(0, splitAt);
    const recent = ordered.slice(splitAt);
    const comparisonMean = (group: Observation[]) => {
      let sum = 0;
      let weightSum = 0;
      for (const item of group) {
        const weight = sourceWeight[item.source] * Math.min(1, Math.max(0.5, item.confidence));
        sum += item.score * weight;
        weightSum += weight;
      }
      return sum / weightSum;
    };
    const change = comparisonMean(recent) - comparisonMean(earlier);
    trend = change >= 0.35 ? 'improving' : change <= -0.35 ? 'revisit' : 'steady';
    trendNote = `Trend compares ${earlier.length} earlier record${earlier.length === 1 ? '' : 's'} with ${recent.length} more recent record${recent.length === 1 ? '' : 's'}, adjusted for source and confidence. It is a prompt to reflect, not a prediction.`;
  }
  return {
    level,
    evidenceCount: observations.length,
    confidence,
    trend,
    explanation: `${observations.length} observation${observations.length === 1 ? '' : 's'} contribute. Mentor and structured observations carry more weight than self-assessment; older evidence fades. ${trendNote} This is a learning aid, not a validated score.`,
  };
}

/** A detected recurring pattern in a student's reflections and observations. */
export type DiagnosticPattern = {
  skill_id: string;
  skill_name: string;
  type: 'recurring_strength' | 'recurring_blind_spot' | 'fluctuating' | 'improving_area';
  severity: 'minor' | 'moderate' | 'significant';
  evidence: string;
  quotes: string[];
  suggestedFocus: string;
  firstSeen: string;
  lastSeen: string;
  occurrenceCount: number;
};

export type ReflectionInput = {
  id: string;
  debate_id: string | null;
  went_well: string | null;
  difficult: string | null;
  learned: string | null;
  next_step: string | null;
  created_at: string;
};

export type DebateInput = {
  id: string;
  motion: string;
  format: string | null;
  debated_on: string;
};

export type MotionCatalogEntry = {
  wording: string;
  skill_ids: string[];
};

const motionsByWordings = new Map<string, { skill_ids: string[] }>();

/** Register motions so reflection text can be linked to skills. */
export function registerMotionsForDiagnosis(motions: MotionCatalogEntry[]) {
  for (const m of motions) motionsByWordings.set(m.wording.toLowerCase(), { skill_ids: m.skill_ids });
}

/**
 * Diagnostic memory: analyse reflections + observations across skills to find
 * recurring themes — strengths the student keeps leaning on, blind spots they
 * keep hitting, and fluctuating scores. The coach remembers what keeps coming
 * up instead of treating every session as a blank slate.
 */
export function diagnosePatterns(
  reflections: ReflectionInput[],
  observations: Observation[],
  skills: { id: string; name: string }[],
  debates: DebateInput[],
  now = Date.now(),
): DiagnosticPattern[] {
  const skillById = new Map(skills.map(s => [s.id, s]));
  const patterns: DiagnosticPattern[] = [];

  const positiveSignals = ['went well', 'strong', 'proud', 'confident', 'clear', 'effective', 'worked'];
  const negativeSignals = ['difficult', 'struggle', 'unsure', 'weak', 'missed', 'forgot', 'dropped', 'hard', 'confused'];

  const skillReflections = new Map<string, { positive: number; negative: number; quotes: string[]; dates: string[] }>();
  for (const reflection of reflections) {
    const debate = debates.find(d => d.id === reflection.debate_id);
    if (!debate) continue;
    const motion = motionsByWordings.get(debate.motion.toLowerCase());
    const linkedSkillIds = motion?.skill_ids ?? [];
    const text = `${reflection.went_well ?? ''} ${reflection.difficult ?? ''} ${reflection.learned ?? ''}`.toLowerCase();
    let pos = 0; let neg = 0;
    for (const sig of positiveSignals) if (text.includes(sig)) pos++;
    for (const sig of negativeSignals) if (text.includes(sig)) neg++;
    for (const skillId of linkedSkillIds) {
      const entry = skillReflections.get(skillId) ?? { positive: 0, negative: 0, quotes: [], dates: [] };
      entry.positive += pos;
      entry.negative += neg;
      if (reflection.next_step) entry.quotes.push(reflection.next_step);
      entry.dates.push(reflection.created_at);
      skillReflections.set(skillId, entry);
    }
  }

  const obsBySkill = new Map<string, Observation[]>();
  for (const obs of observations) {
    const list = obsBySkill.get(obs.skill_id) ?? [];
    list.push(obs);
    obsBySkill.set(obs.skill_id, list);
  }

  for (const [skillId, obsList] of obsBySkill) {
    const skill = skillById.get(skillId);
    if (!skill) continue;
    const scores = obsList.map(o => o.score).sort((a, b) => a - b);
    const avg = scores.reduce((a, b) => a + b, 0) / scores.length;
    const recent = obsList.slice(-3);
    const recentAvg = recent.map(o => o.score).reduce((a, b) => a + b, 0) / recent.length;
    const refl = skillReflections.get(skillId);
    const negMentions = refl?.negative ?? 0;
    const posMentions = refl?.positive ?? 0;

    if (avg < 2.5 && obsList.length >= 2) {
      patterns.push({
        skill_id: skillId,
        skill_name: skill.name,
        type: 'recurring_blind_spot',
        severity: avg < 2.0 ? 'significant' : 'moderate',
        evidence: `Average score of ${avg.toFixed(1)}/5 across ${obsList.length} observation${obsList.length === 1 ? '' : 's'}.`,
        quotes: refl?.quotes.slice(0, 3) ?? [],
        suggestedFocus: `Practise one ${skill.name.toLowerCase()} micro-skill at a time — start with a 15-minute drill on a single claim rather than a full speech.`,
        firstSeen: obsList[0]?.observed_at ?? '',
        lastSeen: obsList[obsList.length - 1]?.observed_at ?? '',
        occurrenceCount: obsList.length,
      });
    } else if (avg >= 4.0 && obsList.length >= 2 && posMentions > negMentions) {
      patterns.push({
        skill_id: skillId,
        skill_name: skill.name,
        type: 'recurring_strength',
        severity: 'minor',
        evidence: `Average score of ${avg.toFixed(1)}/5 across ${obsList.length} observation${obsList.length === 1 ? '' : 's'}, with more positive than difficult reflections.`,
        quotes: refl?.quotes.slice(0, 3) ?? [],
        suggestedFocus: `Use this strength as an anchor — lead with your best ${skill.name.toLowerCase()} in the next debate to build confidence.`,
        firstSeen: obsList[0]?.observed_at ?? '',
        lastSeen: obsList[obsList.length - 1]?.observed_at ?? '',
        occurrenceCount: obsList.length,
      });
    } else if (Math.abs(recentAvg - avg) > 1.0 && obsList.length >= 3) {
      patterns.push({
        skill_id: skillId,
        skill_name: skill.name,
        type: 'fluctuating',
        severity: 'moderate',
        evidence: `Scores swing between ${Math.min(...scores)} and ${Math.max(...scores)}/5 — inconsistent from round to round.`,
        quotes: refl?.quotes.slice(0, 3) ?? [],
        suggestedFocus: `Build a pre-debate checklist for ${skill.name.toLowerCase()} so each round starts from the same baseline.`,
        firstSeen: obsList[0]?.observed_at ?? '',
        lastSeen: obsList[obsList.length - 1]?.observed_at ?? '',
        occurrenceCount: obsList.length,
      });
    }
  }

  const order = { recurring_blind_spot: 0, fluctuating: 1, recurring_strength: 2, improving_area: 3 };
  return patterns.sort((a, b) => order[a.type] - order[b.type] || b.severity.localeCompare(a.severity));
}
