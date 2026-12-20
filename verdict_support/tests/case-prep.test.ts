import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildCaseTree, motionTopic, redTeamCase } from '../src/lib/casePrep.ts';

test('motion topics strip the house wrapper', () => {
  assert.equal(motionTopic('This House would ban single-use plastics.'), 'ban single-use plastics');
  assert.equal(motionTopic('THW regulate AI in schools'), 'regulate AI in schools');
  assert.equal(motionTopic('This House believes that homework harms rest'), 'homework harms rest');
  assert.equal(motionTopic(''), 'the motion');
});

test('the case tree is structured per side and format', () => {
  const prop = buildCaseTree('This House would make AI tutoring mandatory in public schools', { side: 'proposition', format: 'wsdc' });
  assert.equal(prop.side, 'proposition');
  assert.equal(prop.format, 'wsdc');
  assert.equal(prop.contentions.length, 3);
  assert.equal(prop.contentions[0].id, 'P1');
  assert.ok(prop.contentions.every(block => block.claim && block.warrant && block.impact && block.evidence));
  assert.ok(prop.contentions.every(block => block.a2.length === 3));
  assert.ok(prop.weighing.length >= 3);
  assert.ok(prop.weakestLink.repair.length > 20);

  const opp = buildCaseTree('This House would make AI tutoring mandatory in public schools', { side: 'opposition', format: 'bp' });
  assert.equal(opp.side, 'opposition');
  assert.equal(opp.format, 'bp');
  assert.equal(opp.contentions[0].id, 'O1');
  assert.notEqual(opp.contentions[0].claim, prop.contentions[0].claim);
  assert.notEqual(opp.burden, prop.burden);
});

test('the red team attacks every branch with a severity and a response', () => {
  const attacks = redTeamCase(buildCaseTree('This House would ban homework', { side: 'proposition' }));
  assert.equal(attacks.length, 3);
  assert.ok(attacks.every(attack => attack.judgeQuestion.length > 20 && attack.response.length > 20));
  assert.ok(attacks.every(attack => ['high', 'medium', 'low'].includes(attack.severity)));
  assert.deepEqual(attacks.map(attack => attack.target), ['P1', 'P2', 'P3']);
});
