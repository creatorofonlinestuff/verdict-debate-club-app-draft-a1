import test from 'node:test';
import assert from 'node:assert/strict';
import { estimateSkill } from '../src/lib/adaptive.ts';
import { recommendMotion, type MotionWithSkills } from '../src/lib/recommendation.ts';
import type { Observation } from '../src/lib/supabase.ts';

const today = '2026-11-20T00:00:00.000Z';
function observation(overrides: Partial<Observation> = {}): Observation {
  return {
    id: crypto.randomUUID(), skill_id: 'skill-a', score: 5, source: 'student_self',
    confidence: 1, evidence: 'A concrete example from practice.', observed_at: today, ...overrides,
  };
}

test('no evidence stays unassessed instead of inventing a baseline score', () => {
  const result = estimateSkill([], Date.parse(today));
  assert.equal(result.level, null);
  assert.equal(result.confidence, 'not assessed');
  assert.equal(result.evidenceCount, 0);
});

test('one high rating is damped toward the middle while evidence is limited', () => {
  const result = estimateSkill([observation()], Date.parse(today));
  assert.ok(result.level !== null && result.level > 3 && result.level < 5);
  assert.equal(result.confidence, 'limited evidence');
});

test('mentor evidence has more influence than an equal self rating', () => {
  const self = estimateSkill([observation({ score: 5, source: 'student_self' }), observation({ score: 1, source: 'student_self' })], Date.parse(today));
  const mentor = estimateSkill([observation({ score: 5, source: 'mentor' }), observation({ score: 1, source: 'student_self' })], Date.parse(today));
  assert.ok(mentor.level !== null && self.level !== null && mentor.level > self.level);
});

test('older observations contribute less than recent observations', () => {
  const recent = estimateSkill([observation({ score: 5, source: 'mentor', observed_at: today }), observation({ score: 1, source: 'mentor', observed_at: today })], Date.parse(today));
  const oldLow = estimateSkill([observation({ score: 5, source: 'mentor', observed_at: today }), observation({ score: 1, source: 'mentor', observed_at: '2025-11-20T00:00:00.000Z' })], Date.parse(today));
  assert.ok(recent.level !== null && oldLow.level !== null && oldLow.level > recent.level);
});

test('an active goal steers motion choice toward its linked skill', () => {
  const motions = [
    { id: 'a', wording: 'Debate A', category: 'Education', format: null, source_name: 'Curated', source_url: null, difficulty_factors: {}, research_demand: 'low', background_context: 'Context A', skill_ids: ['skill-a'], skill_names: ['Argument construction'] },
    { id: 'b', wording: 'Debate B', category: 'Technology', format: null, source_name: 'Curated', source_url: null, difficulty_factors: {}, research_demand: 'high', background_context: 'Context B', skill_ids: ['skill-b'], skill_names: ['Evidence'] },
  ] as MotionWithSkills[];
  const result = recommendMotion(motions, [], [], [{ skill_id: 'skill-b' }], []);
  assert.equal(result?.motion.id, 'b');
  assert.match(result?.rationale ?? '', /active goal/);
});

test('a new student gets a manageable prompt without an invented skill estimate', () => {
  const motions = [
    { id: 'a', wording: 'Advanced debate', category: 'Technology', format: null, source_name: 'Curated', source_url: null, difficulty_factors: {}, research_demand: 'high', background_context: 'Context A', skill_ids: [], skill_names: [] },
    { id: 'b', wording: 'Introductory debate', category: 'Education', format: null, source_name: 'Curated', source_url: null, difficulty_factors: {}, research_demand: 'low', background_context: 'Context B', skill_ids: [], skill_names: [] },
  ] as MotionWithSkills[];
  const result = recommendMotion(motions, [], [], [], []);
  assert.equal(result?.motion.id, 'b');
  assert.match(result?.rationale ?? '', /not added a skill observation yet/);
});
