// Assessment platform contracts and pure engine: unique test variants,
// custom stakes, score summaries, teacher review cards and the debate-grade
// contract. Shared by the UI, the local server (keep its JS mirror in sync)
// and the tests, so payload shapes stay small and predictable.

export type StakesKind = 'diagnostic' | 'mastery' | 'gpa' | 'peer' | 'custom';

export type StakesConfig = {
  kind: StakesKind;
  multiplier: number;
  label: string;
  badge: string;
  gate?: number;
};

export type TestQuestion = {
  id: string;
  prompt: string;
  options: string[];
  correctIndex: number;
  skill: string;
  marks: number;
  explanation?: string;
};

export type AssessmentTest = {
  id: string;
  title: string;
  description: string;
  questions: TestQuestion[];
  stakes: StakesConfig;
  boardId?: string | null;
  status: 'draft' | 'published' | 'returned';
  variables?: Record<string, string[]>;
  createdAt: string;
};

export type TestVariant = {
  id: string;
  testId: string;
  studentId: string;
  variantIndex: number;
  questions: TestQuestion[];
  objectiveSignature: string;
  createdAt: string;
};

export type TeacherAnnotation = { questionId: string; note: string; marks?: number };

export type ReturnedPaper = {
  id: string;
  submissionId: string;
  teacherId: string;
  annotations: TeacherAnnotation[];
  overrideScore?: number | null;
  summary: string;
  revisionStatus: 'open' | 'revision_requested' | 'accepted' | 'closed';
  releasedAt: string;
};

export type TestSubmission = {
  id: string;
  testId: string;
  variantId: string;
  studentId: string;
  answers: Record<string, number>;
  score: number;
  maxScore: number;
  status: 'submitted' | 'graded' | 'returned' | 'revised';
  submittedAt: string;
  studentName?: string;
  returned?: ReturnedPaper | null;
};

export type DebateGradeCriterion = { id: string; label: string; score: number; max: number; rationale: string };

export type DebateGrade = {
  total: number;
  maxTotal: number;
  criteria: DebateGradeCriterion[];
  strengths: string[];
  improvements: string[];
  fallacyFlags: string[];
  model?: string;
};

export type ReviewCard = {
  id: string;
  kind: 'remedial' | 'practice' | 'rubric';
  title: string;
  reason: string;
  evidence: string;
  suggestedAction: string;
  status: 'pending' | 'approved' | 'dismissed';
};

const clamp = (value: number, min: number, max: number): number => Math.min(max, Math.max(min, value));

export const cleanText = (value: unknown, max: number): string => typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max) : '';

export const STAKES_DEFAULTS: Record<StakesKind, StakesConfig> = {
  diagnostic: { kind: 'diagnostic', multiplier: 0.5, label: 'Low-stakes diagnostic', badge: 'Explore' },
  mastery: { kind: 'mastery', multiplier: 1, label: 'Mastery gatekeeper', badge: 'Mastery', gate: 0.8 },
  gpa: { kind: 'gpa', multiplier: 2, label: 'GPA weighted', badge: 'Counts' },
  peer: { kind: 'peer', multiplier: 1.2, label: 'Peer challenge', badge: 'Duel' },
  custom: { kind: 'custom', multiplier: 1, label: 'Custom stakes', badge: 'Custom' },
};

export function parseStakes(raw: unknown): StakesConfig {
  const record = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {};
  const kind: StakesKind = record.kind === 'diagnostic' || record.kind === 'mastery' || record.kind === 'gpa' || record.kind === 'peer' ? record.kind : 'custom';
  const fallback = STAKES_DEFAULTS[kind];
  const multiplierRaw = Number(record.multiplier);
  const gateRaw = Number(record.gate);
  return {
    kind,
    multiplier: Math.round(clamp(Number.isFinite(multiplierRaw) ? multiplierRaw : fallback.multiplier, 0.1, 5) * 100) / 100,
    label: cleanText(record.label, 60) || fallback.label,
    badge: cleanText(record.badge, 20) || fallback.badge,
    ...(Number.isFinite(gateRaw) ? { gate: Math.round(clamp(gateRaw, 0, 1) * 100) / 100 } : kind === 'mastery' ? { gate: fallback.gate } : {}),
  };
}

export function parseTestQuestion(raw: unknown, index = 0): TestQuestion | null {
  const record = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {};
  const prompt = cleanText(record.prompt, 800);
  const options = Array.isArray(record.options) ? record.options.map(option => cleanText(option, 240)).filter(Boolean).slice(0, 8) : [];
  const correctIndex = Math.round(Number(record.correctIndex ?? record.correct_index));
  if (prompt.length < 5 || options.length < 2) return null;
  if (!Number.isInteger(correctIndex) || correctIndex < 0 || correctIndex >= options.length) return null;
  const marks = Math.round(clamp(Number(record.marks) || 1, 1, 20));
  return {
    id: cleanText(record.id, 80) || `q-${index + 1}`,
    prompt,
    options,
    correctIndex,
    skill: cleanText(record.skill, 60) || 'General',
    marks,
    ...(cleanText(record.explanation, 400) ? { explanation: cleanText(record.explanation, 400) } : {}),
  };
}

export function parseTestPayload(raw: unknown): AssessmentTest | null {
  const record = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {};
  const title = cleanText(record.title, 160);
  if (title.length < 2) return null;
  const questions = (Array.isArray(record.questions) ? record.questions : [])
    .slice(0, 40)
    .map((entry, index) => parseTestQuestion(entry, index))
    .filter((entry): entry is TestQuestion => Boolean(entry));
  if (!questions.length) return null;
  const seen = new Set<string>();
  const unique = questions.filter(question => {
    const key = question.id.toLocaleLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  const variables = record.variables && typeof record.variables === 'object'
    ? Object.fromEntries(Object.entries(record.variables as Record<string, unknown>).slice(0, 6)
      .map(([key, values]) => [cleanText(key, 30), Array.isArray(values) ? values.map(value => cleanText(value, 80)).filter(Boolean).slice(0, 12) : []])
      .filter(([key, values]) => key && (values as string[]).length))
    : undefined;
  return {
    id: cleanText(record.id, 80) || 'test-draft',
    title,
    description: cleanText(record.description, 400),
    questions: unique,
    stakes: parseStakes(record.stakes),
    boardId: cleanText(record.boardId, 80) || null,
    status: record.status === 'published' || record.status === 'returned' ? record.status : 'draft',
    ...(variables && Object.keys(variables).length ? { variables } : {}),
    createdAt: cleanText(record.createdAt, 40) || new Date().toISOString(),
  };
}

export const objectiveSignature = (test: Pick<AssessmentTest, 'questions'>): string =>
  test.questions.map(question => `${question.skill.toLocaleLowerCase()}:${question.marks}`).sort().join('|');

function hashString(value: string): number {
  let hash = 2166136261;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6D2B79F5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), 1 | value);
    value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value;
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffledIndexes(length: number, random: () => number): number[] {
  const indexes = Array.from({ length }, (_, index) => index);
  for (let index = indexes.length - 1; index > 0; index -= 1) {
    const swap = Math.floor(random() * (index + 1));
    [indexes[index], indexes[swap]] = [indexes[swap], indexes[index]];
  }
  return indexes;
}

/**
 * One anti-cheat variant per student: the same objectives and marks, but
 * shuffled options, remapped correct answers, and parameterised stem values.
 * Deterministic per (test, student) so regenerating never changes a variant.
 */
export function buildTestVariants(test: AssessmentTest, studentIds: string[], now: Date = new Date()): TestVariant[] {
  const variables = test.variables ?? {};
  return studentIds.slice(0, 200).map((studentId, index) => {
    const random = mulberry32(hashString(`${test.id}:${studentId}:${index}`));
    return {
      id: `${test.id}-variant-${index + 1}`,
      testId: test.id,
      studentId,
      variantIndex: index + 1,
      questions: test.questions.map(question => {
        const order = shuffledIndexes(question.options.length, random);
        let prompt = question.prompt;
        for (const [name, values] of Object.entries(variables)) {
          if (values.length) prompt = prompt.replaceAll(`{${name}}`, values[Math.floor(random() * values.length)]);
        }
        return {
          ...question,
          prompt,
          options: order.map(originalIndex => question.options[originalIndex]),
          correctIndex: order.indexOf(question.correctIndex),
        };
      }),
      objectiveSignature: objectiveSignature(test),
      createdAt: now.toISOString(),
    };
  });
}

export type QuestionOutcome = { questionId: string; correct: boolean; awarded: number; marks: number; skill: string };

export function scoreSubmission(variant: Pick<TestVariant, 'questions'>, answers: Record<string, number>): { score: number; maxScore: number; perQuestion: QuestionOutcome[] } {
  const perQuestion = variant.questions.map(question => {
    const answer = answers?.[question.id];
    const correct = Number.isInteger(answer) && answer === question.correctIndex;
    return { questionId: question.id, correct, awarded: correct ? question.marks : 0, marks: question.marks, skill: question.skill };
  });
  return {
    score: perQuestion.reduce((sum, row) => sum + row.awarded, 0),
    maxScore: perQuestion.reduce((sum, row) => sum + row.marks, 0),
    perQuestion,
  };
}

export function applyStakes(stakes: StakesConfig, score: number, maxScore: number): { percentage: number; weighted: number; gatePassed: boolean; label: string; badge: string } {
  const percentage = maxScore > 0 ? clamp(score / maxScore, 0, 1) : 0;
  return {
    percentage: Math.round(percentage * 1000) / 10,
    weighted: Math.round(percentage * stakes.multiplier * 1000) / 1000,
    gatePassed: stakes.gate === undefined ? true : percentage >= stakes.gate,
    label: stakes.label,
    badge: stakes.badge,
  };
}

/**
 * Deterministic recommendations for the teacher approval queue. The AI does
 * not decide anything here: it is mark arithmetic over submitted variants,
 * surfaced as cards a teacher must approve.
 */
export function summarizeErrorPatterns(entries: { submission: TestSubmission; variant: TestVariant }[]): ReviewCard[] {
  const skillStats = new Map<string, { misses: number; attempts: number; questionIds: Set<string> }>();
  for (const { submission, variant } of entries) {
    for (const row of scoreSubmission(variant, submission.answers).perQuestion) {
      const stat = skillStats.get(row.skill) ?? { misses: 0, attempts: 0, questionIds: new Set<string>() };
      stat.attempts += 1;
      if (!row.correct) {
        stat.misses += 1;
        stat.questionIds.add(row.questionId);
      }
      skillStats.set(row.skill, stat);
    }
  }
  return [...skillStats.entries()]
    .filter(([, stat]) => stat.misses >= 2 || (stat.attempts > 0 && stat.misses / stat.attempts >= 0.5))
    .sort((a, b) => b[1].misses - a[1].misses || a[0].localeCompare(b[0]))
    .slice(0, 4)
    .map(([skill, stat]) => ({
      id: `review-${skill.replace(/[^a-z0-9]+/gi, '-').toLocaleLowerCase()}`,
      kind: stat.attempts >= 3 && stat.misses / stat.attempts >= 0.5 ? 'remedial' : 'practice',
      title: `${skill}: ${stat.misses} of ${stat.attempts} answers missed`,
      reason: `Learners lost marks on ${stat.questionIds.size} question${stat.questionIds.size === 1 ? '' : 's'} targeting ${skill}.`,
      evidence: `Deterministic mark analysis across ${entries.length} submission${entries.length === 1 ? '' : 's'} - review before acting.`,
      suggestedAction: stat.attempts >= 3 ? `Assign a short remedial set on ${skill}.` : `Add one focused practice question on ${skill}.`,
      status: 'pending',
    }));
}

/** Validate and clamp the JSON returned by the debate-grading model. */
export function normalizeDebateGrade(raw: unknown, maxTotal = 30): DebateGrade | null {
  const record = raw && typeof raw === 'object' ? raw as Record<string, unknown> : null;
  if (!record) return null;
  const list = (value: unknown, maximum: number, length: number): string[] => Array.isArray(value)
    ? value.map(item => cleanText(item, length)).filter(Boolean).slice(0, maximum)
    : [];
  const criteria = (Array.isArray(record.criteria) ? record.criteria : []).slice(0, 8).map((entry, index) => {
    const item = entry && typeof entry === 'object' ? entry as Record<string, unknown> : {};
    const max = Math.round(clamp(Number(item.max) || 5, 1, 20));
    const score = Math.round(clamp(Number(item.score) || 0, 0, max) * 10) / 10;
    return {
      id: cleanText(item.id, 60) || `criterion-${index + 1}`,
      label: cleanText(item.label ?? item.title, 80) || `Criterion ${index + 1}`,
      score,
      max,
      rationale: cleanText(item.rationale ?? item.feedback, 600),
    };
  }).filter(item => item.rationale || item.score > 0);
  if (!criteria.length) return null;
  return {
    total: Math.min(maxTotal, Math.round(criteria.reduce((sum, item) => sum + item.score, 0) * 10) / 10),
    maxTotal: Math.min(maxTotal, criteria.reduce((sum, item) => sum + item.max, 0)),
    criteria,
    strengths: list(record.strengths, 3, 240),
    improvements: list(record.improvements ?? record.nextSteps, 3, 240),
    fallacyFlags: list(record.fallacyFlags ?? record.fallacies, 5, 120),
    model: cleanText(record.model, 80),
  };
}
