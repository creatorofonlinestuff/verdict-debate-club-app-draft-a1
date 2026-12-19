import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  MOTION_FACTOR_KEYS,
  averageChallenge,
  generatedMotionToLibraryMotion,
  parseGeneratedMotions,
} from '../src/lib/motion-generator.ts';

const validMotion = {
  id: 'generated-1-ai-ethics',
  wording: 'This House would require schools to teach students how to audit AI answers.',
  category: 'Education',
  format: 'World Schools',
  researchDemand: 'moderate',
  difficultyFactors: { conceptual: 3, research: 3, argument: 4, stakeholders: 3, rebuttal: 4, context: 3 },
  backgroundContext: 'Weigh critical skills against curriculum time and unequal access to tools.',
  stakeholders: ['students', 'teachers'],
  skillNames: ['analysis', 'evidence'],
  rationale: 'Matches your media literacy interest and 30-minute prep window.',
};

test('generated motions are strictly validated and deduplicated', () => {
  const parsed = parseGeneratedMotions({ motions: [
    validMotion,
    { ...validMotion, id: 'duplicate', wording: validMotion.wording.toLocaleLowerCase() },
    { wording: 'Too short' },
    'not an object',
  ] });
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0].id, 'generated-1-ai-ethics');
  assert.equal(parsed[0].generatedBy, 'ai');
  assert.equal(parsed[0].category, 'Education');
});

test('malformed payloads return no motions', () => {
  assert.deepEqual(parseGeneratedMotions(null), []);
  assert.deepEqual(parseGeneratedMotions('nope'), []);
  assert.deepEqual(parseGeneratedMotions({ motions: 'nope' }), []);
  assert.deepEqual(parseGeneratedMotions({}), []);
});

test('only three motions are returned, with cleaned list fields', () => {
  const many = Array.from({ length: 5 }, (_, index) => ({ ...validMotion, id: `m-${index}`, wording: `${validMotion.wording} Variant ${index}` }));
  const parsed = parseGeneratedMotions({ motions: many, offline: true });
  assert.equal(parsed.length, 3);
  assert.equal(parsed[0].generatedBy, 'offline');
  assert.deepEqual(parsed[0].stakeholders, ['students', 'teachers']);
});

test('factors and research demand are clamped and repaired', () => {
  const [parsed] = parseGeneratedMotions({ motions: [
    { ...validMotion, researchDemand: 'extreme', difficultyFactors: { conceptual: 9, research: -3, argument: 'x', stakeholders: 4.6, rebuttal: 0, context: 2.2 } },
  ] });
  assert.equal(parsed.researchDemand, 'low');
  assert.deepEqual(MOTION_FACTOR_KEYS.map(key => parsed.difficultyFactors[key]), [5, 1, 3, 5, 1, 2]);
  assert.equal(averageChallenge(parsed.difficultyFactors), 2.8);
});

test('a generated motion converts into a library motion', () => {
  const [parsed] = parseGeneratedMotions({ motions: [validMotion] });
  const library = generatedMotionToLibraryMotion(parsed);
  assert.equal(library.id, 'generated-generated-1-ai-ethics');
  assert.equal(library.source_name, 'AI-generated practice prompt');
  assert.equal(library.source_url, null);
  assert.equal(library.research_demand, 'moderate');
  assert.equal(library.format, 'World Schools');
  assert.deepEqual(library.skill_names, ['analysis', 'evidence']);
  assert.deepEqual(library.stakeholders, ['students', 'teachers']);
  assert.deepEqual(library.difficulty_factors, validMotion.difficultyFactors);
  assert.equal(generatedMotionToLibraryMotion({ ...parsed, generatedBy: 'offline' }).source_name, 'Offline practice prompt');
});
