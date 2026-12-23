import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  extractFlowUnits, mergeFlowUnits, summarizeSpeechFlow,
  type SpeechFlowUnit,
} from '../src/lib/speechToFlow.ts';

const prior = (): SpeechFlowUnit[] => [
  {
    id: 'opp-1', kind: 'claim', side: 'opposition', seatId: 'seat-opp', text: 'AI tutoring costs too much for rural schools',
    sentenceIndex: 0, atMs: 0, confidence: 0.6, parentId: null, targets: [], status: 'open',
  },
  {
    id: 'opp-2', kind: 'claim', side: 'opposition', seatId: 'seat-opp', text: 'Screens distract students from deep reading',
    sentenceIndex: 1, atMs: 4_000, confidence: 0.6, parentId: null, targets: [], status: 'open',
  },
];

const speech = [
  '[00:00] The proposition claims that AI tutoring improves access because specialist teachers are scarce.',
  '[00:06] Because rural districts cannot staff every subject, the model fills an actual gap.',
  '[00:12] This means rural students can study subjects their school cannot staff.',
  '[00:20] However, on their first point, they ignore the cost of devices.',
  '[00:30] Even if you buy their access impact, it outweighs on magnitude because adoption is faster.',
  '[00:40] On a point of information: does the plan fund hardware?',
].join('\n');

test('a speech becomes claim, warrant, impact, rebuttal, weighing and POI units', () => {
  const result = extractFlowUnits(speech, { seatId: 'seat-prop', side: 'proposition', priorUnits: prior(), durationMs: 50_000 });
  const kinds = new Set(result.units.map(unit => unit.kind));
  for (const kind of ['claim', 'warrant', 'impact', 'rebuttal', 'weighing', 'poi'] as const) assert.ok(kinds.has(kind), `missing ${kind}`);
  for (const unit of result.units) {
    assert.ok(unit.confidence >= 0.05 && unit.confidence <= 0.95);
    assert.equal(unit.seatId, 'seat-prop');
  }
  // Time markers are honoured, not estimated.
  assert.equal(result.units[0].atMs, 0);
  assert.equal(result.units.find(unit => unit.kind === 'rebuttal')?.atMs, 20_000);
});

test('a warrant and an impact attach to the claim they follow', () => {
  const result = extractFlowUnits('We should adopt AI tutoring because it scales. Therefore it reaches rural students.', { side: 'proposition' });
  const claim = result.units.find(unit => unit.kind === 'claim');
  assert.ok(claim);
  const children = result.units.filter(unit => unit.parentId === claim!.id);
  assert.ok(children.length >= 1, 'at least one child points at the claim');
  assert.ok(result.edges.some(edge => edge.kind === 'supports' && edge.from === claim!.id));
});

test('an ordinal signpost links the rebuttal to the matching opposing claim', () => {
  const result = extractFlowUnits('On their first point, the cost argument, they never explain who pays. However, that is a strawman.', {
    side: 'proposition', priorUnits: prior(),
  });
  const rebuttal = result.units.find(unit => unit.kind === 'rebuttal');
  assert.ok(rebuttal);
  assert.ok(rebuttal!.targets.includes('opp-1'));
  assert.ok(result.answered.includes('opp-1'));
  assert.ok(result.edges.some(edge => edge.from === 'opp-1' && edge.to === rebuttal!.id && edge.kind === 'rebuts'));
  assert.ok(result.signposts.some(entry => entry.cue === 'ordinal' && entry.ordinal === 1));
});

test('summary speeches flag untouched opposing claims as dropped', () => {
  const result = extractFlowUnits('On their first point, nobody funds the devices. That is a real cost.', {
    side: 'proposition', priorUnits: prior(), isSummary: true,
  });
  assert.deepEqual(result.dropped, ['opp-2']);
});

test('a constructive speech does not accuse the opponent of dropping points', () => {
  const result = extractFlowUnits('We propose a national tutoring corps because teachers are unevenly distributed.', {
    side: 'proposition', priorUnits: prior(),
  });
  assert.deepEqual(result.dropped, []);
  assert.deepEqual(result.answered, []);
});

test('concessions are marked on the target claim', () => {
  const result = extractFlowUnits('I concede that their second point about distraction is true.', {
    side: 'proposition', priorUnits: prior(), isSummary: true,
  });
  assert.ok(result.conceded.includes('opp-2'));
  assert.equal(result.units.find(unit => unit.kind === 'rebuttal')?.status, 'conceded');
});

test('the same speech always yields the same ids', () => {
  const first = extractFlowUnits(speech, { seatId: 'seat-prop', side: 'proposition', priorUnits: prior() });
  const second = extractFlowUnits(speech, { seatId: 'seat-prop', side: 'proposition', priorUnits: prior() });
  assert.deepEqual(first.units.map(unit => unit.id), second.units.map(unit => unit.id));
});

test('merging is idempotent and a later non-open status wins', () => {
  const first = extractFlowUnits(speech, { seatId: 'seat-prop', side: 'proposition', priorUnits: prior() });
  const again = extractFlowUnits(speech, { seatId: 'seat-prop', side: 'proposition', priorUnits: prior() });
  const merged = mergeFlowUnits(first.units, again.units);
  assert.equal(merged.length, first.units.length);
  const target = merged[0].id;
  const answered = mergeFlowUnits(merged, [{ ...merged[0], status: 'answered' }]);
  assert.equal(answered.find(unit => unit.id === target)?.status, 'answered');
  // Replaying the older open packet cannot reopen it.
  const replayed = mergeFlowUnits(answered, [merged[0]]);
  assert.equal(replayed.find(unit => unit.id === target)?.status, 'answered');
});

test('a refiner cannot mint ids or links, and hostile values stay bounded', () => {
  const result = extractFlowUnits('We should fund tutoring because it works.', {
    side: 'proposition',
    refine: units => [
      ...units.map(unit => ({ ...unit, confidence: 99 })),
      { id: 'invented', kind: 'claim', side: 'proposition', seatId: 'x', text: 'invented', sentenceIndex: 0, atMs: 0, confidence: 1, parentId: null, targets: [], status: 'open' },
    ],
  });
  assert.equal(result.units.some(unit => unit.id === 'invented'), false);
  assert.ok(result.units.every(unit => unit.confidence <= 0.95));
});

test('junk input is total and the summary counts what was found', () => {
  for (const junk of ['', '   ', '\n\n', '?!']) {
    const result = extractFlowUnits(junk, { durationMs: Number.NaN, startMs: -5 });
    assert.deepEqual(result.units, []);
    assert.equal(result.durationMs, 0);
    assert.equal(summarizeSpeechFlow(result).units, 0);
  }
  const summary = summarizeSpeechFlow(extractFlowUnits(speech, { side: 'proposition', priorUnits: prior() }));
  assert.ok(summary.units > 0);
  assert.ok(summary.averageConfidence > 0 && summary.averageConfidence <= 0.95);
});
