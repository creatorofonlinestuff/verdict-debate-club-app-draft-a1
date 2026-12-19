import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  applyStakes,
  buildTestVariants,
  normalizeDebateGrade,
  objectiveSignature,
  parseStakes,
  parseTestPayload,
  scoreSubmission,
  summarizeErrorPatterns,
  type AssessmentTest,
  type TestSubmission,
} from '../src/lib/assessment.ts';

const testPayload = {
  id: 'test-1',
  title: 'Transport reasoning check',
  description: 'A short check',
  stakes: { kind: 'mastery', multiplier: 1.5, label: 'Mastery gate', badge: 'Gate', gate: 0.75 },
  variables: { city: ['Oslo', 'Bogotá'] },
  questions: [
    { id: 'q1', prompt: 'Why might {city} limit cars?', options: ['Congestion', 'Air quality', 'Both'], correctIndex: 2, skill: 'Analysis', marks: 3 },
    { id: 'q2', prompt: 'What is a counter-argument?', options: ['A reply', 'A claim'], correctIndex: 0, skill: 'Rebuttal', marks: 2 },
    { id: 'q3', prompt: 'What is weighing?', options: ['Comparing impacts', 'Listing points'], correctIndex: 0, skill: 'Clash', marks: 2 },
  ],
};

const parsed = (): AssessmentTest => {
  const result = parseTestPayload(testPayload);
  assert.ok(result);
  return result;
};

test('stakes default, clamp and stay teacher-defined', () => {
  const defaultMastery = parseStakes({ kind: 'mastery' });
  assert.equal(defaultMastery.multiplier, 1);
  assert.equal(defaultMastery.gate, 0.8);
  const clamped = parseStakes({ kind: 'gpa', multiplier: 99, gate: 2, label: '  Finals  ', badge: 'x'.repeat(40) });
  assert.equal(clamped.multiplier, 5);
  assert.equal(clamped.gate, 1);
  assert.equal(clamped.label, 'Finals');
  assert.equal(clamped.badge.length, 20);
  assert.equal(parseStakes({ kind: 'mystery' }).kind, 'custom');
});

test('test payloads are validated defensively', () => {
  assert.equal(parseTestPayload(null), null);
  assert.equal(parseTestPayload({ title: 'x' }), null);
  const result = parsed();
  assert.equal(result.questions.length, 3);
  assert.equal(result.status, 'draft');
  assert.deepEqual(result.variables, { city: ['Oslo', 'Bogotá'] });
  const bad = parseTestPayload({ title: 'Bad', questions: [{ prompt: 'ok question', options: ['a', 'b'], correctIndex: 5 }] });
  assert.equal(bad, null);
});

test('variants keep the same objectives but differ per student', () => {
  const source = parsed();
  const now = new Date('2026-12-19T10:00:00Z');
  const [first, second] = buildTestVariants(source, ['student-a', 'student-b'], now);
  assert.equal(first.objectiveSignature, objectiveSignature(source));
  assert.equal(second.objectiveSignature, first.objectiveSignature);
  assert.notDeepEqual(first.questions.map(question => question.options), second.questions.map(question => question.options));
  for (const variant of [first, second]) {
    variant.questions.forEach((question, index) => {
      const original = source.questions[index];
      assert.deepEqual([...question.options].sort(), [...original.options].sort());
      assert.equal(question.options[question.correctIndex], original.options[original.correctIndex]);
    });
    assert.match(variant.questions[0].prompt, /Oslo|Bogotá/);
    assert.ok(!variant.questions[0].prompt.includes('{city}'));
  }
  const again = buildTestVariants(source, ['student-a'], now)[0];
  assert.deepEqual(again, first);
});

test('submissions are scored against the variant, not the original', () => {
  const source = parsed();
  const [variant] = buildTestVariants(source, ['student-a']);
  const answers = Object.fromEntries(variant.questions.map(question => [question.id, question.correctIndex]));
  const perfect = scoreSubmission(variant, answers);
  assert.equal(perfect.score, perfect.maxScore);
  assert.equal(perfect.score, 7);
  const mixed = scoreSubmission(variant, { ...answers, q2: (variant.questions[1].correctIndex + 1) % variant.questions[1].options.length });
  assert.equal(mixed.score, 5);
  assert.equal(mixed.perQuestion.filter(row => !row.correct).length, 1);
});

test('stakes weight the percentage without hiding the raw result', () => {
  const result = applyStakes({ kind: 'mastery', multiplier: 1.5, label: 'Mastery gate', badge: 'Gate', gate: 0.75 }, 7, 10);
  assert.equal(result.percentage, 70);
  assert.equal(result.weighted, 1.05);
  assert.equal(result.gatePassed, false);
  assert.equal(applyStakes({ kind: 'diagnostic', multiplier: 0.5, label: 'Low', badge: 'Explore' }, 7, 10).gatePassed, true);
});

test('review cards come from mark arithmetic and stay pending for the teacher', () => {
  const source = parsed();
  const [variantA, variantB] = buildTestVariants(source, ['student-a', 'student-b']);
  const submission = (variantId: string, studentId: string, answers: Record<string, number>): TestSubmission => ({
    id: `sub-${studentId}`, testId: source.id, variantId, studentId, answers, score: 0, maxScore: 0, status: 'submitted', submittedAt: '2026-12-19T10:00:00Z',
  });
  const wrong = (variant: typeof variantA) => Object.fromEntries(variant.questions.map(question => [question.id, (question.correctIndex + 1) % question.options.length]));
  const cards = summarizeErrorPatterns([
    { submission: submission(variantA.id, 'student-a', wrong(variantA)), variant: variantA },
    { submission: submission(variantB.id, 'student-b', { ...wrong(variantB), q3: variantB.questions[2].correctIndex }), variant: variantB },
  ]);
  assert.ok(cards.length >= 1);
  assert.equal(cards[0].status, 'pending');
  assert.match(cards[0].title, /answers missed/);
  assert.ok(cards.every(card => card.kind === 'remedial' || card.kind === 'practice'));
  assert.deepEqual(summarizeErrorPatterns([]), []);
});

test('AI debate grades are clamped to the rubric before a teacher sees them', () => {
  const grade = normalizeDebateGrade({
    criteria: [
      { id: 'cwi', title: 'Claim-warrant-impact', score: 99, max: 5, rationale: 'Clear chain' },
      { id: 'weigh', label: 'Weighing', score: -3, max: 5, rationale: 'No comparison' },
      { id: 'junk' },
    ],
    strengths: ['Sharp mechanism', 'Good stakeholders'],
    nextSteps: ['Weigh reversibility'],
    fallacies: ['Straw man'],
  }, 10);
  assert.ok(grade);
  assert.equal(grade.criteria.length, 2);
  assert.equal(grade.criteria[0].score, 5);
  assert.equal(grade.criteria[1].score, 0);
  assert.equal(grade.total, 5);
  assert.equal(grade.maxTotal, 10);
  assert.deepEqual(grade.improvements, ['Weigh reversibility']);
  assert.deepEqual(grade.fallacyFlags, ['Straw man']);
  assert.equal(normalizeDebateGrade(null), null);
  assert.equal(normalizeDebateGrade({ criteria: [{ junk: true }] }), null);
});
