import assert from 'node:assert/strict';
import { test } from 'node:test';
import { synthesizeMotionSet } from '../shared/motion-synthesis.mjs';

type Synthesised = {
  id: string; wording: string; category: string; format: string; researchDemand: string;
  difficultyFactors: Record<string, number>; backgroundContext: string; stakeholders: string[]; skillNames: string[]; rationale: string;
};

const baseInput = { seed: 'AI in classrooms', categories: ['Technology'], skills: ['evidence'], challenge: 'balanced', prepMinutes: 30, variation: 1 };
const run = (overrides: Record<string, unknown> = {}): Synthesised[] => synthesizeMotionSet({ ...baseInput, ...overrides }, 3) as Synthesised[];

test('synthesis is deterministic for the same input', () => {
  assert.deepEqual(run(), run());
});

test('a new variation or seed produces a different set', () => {
  const first = run();
  const otherVariation = run({ variation: 2 });
  const otherSeed = run({ seed: 'public transport fares' });
  const key = (set: Synthesised[]) => set.map(item => item.wording).join('|');
  assert.notEqual(key(first), key(otherVariation));
  assert.notEqual(key(first), key(otherSeed));
});

test('category preferences steer the domains', () => {
  const education = run({ categories: ['Education'] });
  assert.ok(education.some(item => item.category === 'Education'));
});

test('sets are unique and exclude recently practiced motions', () => {
  const first = run();
  const recent = [first[0].wording];
  const next = run({ recentPractice: recent });
  assert.equal(new Set(next.map(item => item.wording)).size, next.length);
  assert.ok(next.every(item => item.wording !== recent[0]));
});

test('every motion carries balanced metadata and valid factors', () => {
  for (const motion of run()) {
    assert.match(motion.wording, /^This House would .+\.$/);
    assert.equal(motion.difficultyFactors && Object.keys(motion.difficultyFactors).length, 6);
    for (const value of Object.values(motion.difficultyFactors)) assert.ok(value >= 1 && value <= 5);
    assert.equal(motion.researchDemand, motion.difficultyFactors.research >= 4 ? 'high' : motion.difficultyFactors.research <= 2 ? 'low' : 'moderate');
    assert.ok(motion.backgroundContext.length > 30);
    assert.ok(motion.stakeholders.length > 0);
    assert.ok(motion.rationale.length > 0);
  }
});
