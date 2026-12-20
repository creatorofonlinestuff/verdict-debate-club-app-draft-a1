import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  buildClashGraph,
  createFlowCard,
  deliveryMetrics,
  detectFallacies,
  extractClaimsFromSpeech,
  flowColumns,
  sideOfSegment,
  summarizeFlow,
  type FlowCard,
} from '../src/lib/flow.ts';

const card = (overrides: Partial<FlowCard>): FlowCard => createFlowCard({
  segmentIndex: 0, side: 'proposition', kind: 'argument', claim: 'Banning homework improves rest', ...overrides,
})!;

test('speech segments map to a side', () => {
  assert.equal(sideOfSegment('Opening Constructive (Prop 1)'), 'proposition');
  assert.equal(sideOfSegment('Affirmative Reply'), 'proposition');
  assert.equal(sideOfSegment('Opening Opposition (LO)'), 'opposition');
  assert.equal(sideOfSegment('Negative Constructive'), 'opposition');
  assert.equal(sideOfSegment('Crossfire 1'), 'neutral');
});

test('flow columns follow the chosen format', () => {
  const wsdc = flowColumns('wsdc');
  assert.equal(wsdc.length, 8);
  assert.deepEqual(wsdc.map(column => column.index), [0, 1, 2, 3, 4, 5, 6, 7]);
  assert.equal(wsdc[0].side, 'proposition');
  assert.equal(wsdc[1].side, 'opposition');
  assert.equal(flowColumns('bp').length, 6);
  assert.equal(flowColumns('not-a-format').length, flowColumns('classroom').length);
});

test('flow cards are validated and bounded', () => {
  assert.equal(createFlowCard({ segmentIndex: 0, claim: '  ' }), null);
  assert.equal(createFlowCard({ segmentIndex: 0, claim: 'ok' }), null);
  const parsed = createFlowCard({ segmentIndex: 2, claim: '  Cash bans hurt  ', kind: 'mystery' as never, status: 'nope' as never, warrant: 'w'.repeat(900) }, 'fixed-id');
  assert.ok(parsed);
  assert.equal(parsed.id, 'fixed-id');
  assert.equal(parsed.claim, 'Cash bans hurt');
  assert.equal(parsed.kind, 'argument');
  assert.equal(parsed.status, 'open');
  assert.equal(parsed.warrant.length, 600);
});

test('the flow summary tracks statuses, balance and dropped points', () => {
  const cards = [
    card({ segmentIndex: 0, side: 'proposition', status: 'open' }),
    card({ segmentIndex: 1, side: 'proposition', kind: 'rebuttal', status: 'answered' }),
    card({ segmentIndex: 2, side: 'opposition', status: 'dropped' }),
    card({ segmentIndex: 3, side: 'opposition', kind: 'extension', status: 'extended' }),
  ];
  const summary = summarizeFlow(cards);
  assert.equal(summary.total, 4);
  assert.deepEqual(summary.byStatus, { open: 1, answered: 1, dropped: 1, extended: 1 });
  assert.equal(summary.answerRate, 0.5);
  assert.equal(summary.droppedPoints.length, 1);
  assert.equal(summary.openPoints.length, 1);
  assert.equal(summary.clashBalance.leaning, 'balanced');
  assert.deepEqual(summary.byColumn, [{ index: 0, count: 1 }, { index: 1, count: 1 }, { index: 2, count: 1 }, { index: 3, count: 1 }]);

  const empty = summarizeFlow([]);
  assert.equal(empty.clashBalance.leaning, 'empty');
  assert.equal(empty.answerRate, 0);
});

test('possible fallacies are flagged with evidence, not verdicts', () => {
  const flags = detectFallacies('You are wrong because you are too young. So what you are really saying is we should ban everything. Next thing you know, there will be no freedom.');
  assert.deepEqual(flags.map(flag => flag.id).sort(), ['ad-hominem', 'slippery-slope', 'straw-man']);
  for (const flag of flags) {
    assert.ok(flag.evidence.length > 2);
    assert.ok(flag.hint.length > 0);
  }
  assert.deepEqual(detectFallacies('The proposition claims X; we answer with two mechanisms.'), []);
  assert.deepEqual(detectFallacies(''), []);
});

test('delivery metrics measure pace, fillers, hedges and sentence length', () => {
  const metrics = deliveryMetrics('I think we should, um, ban cars because, like, they are bad. Maybe we could, you know, invest in buses.', 30);
  assert.equal(metrics.words, 20);
  assert.equal(metrics.wordsPerMinute, 40);
  assert.equal(metrics.pace, 'slow');
  assert.equal(metrics.fillerTotal, 3);
  assert.deepEqual(metrics.fillers.map(filler => filler.word).sort(), ['like', 'um', 'you know']);
  assert.equal(metrics.fillersPerMinute, 6);
  assert.deepEqual(metrics.hedges.map(hedge => hedge.word).sort(), ['i think', 'maybe']);
  assert.equal(metrics.sentences, 2);
  assert.equal(metrics.longestSentenceWords, 12);
  assert.equal(metrics.longSentences, 0);

  const noSpeech = deliveryMetrics('', 0);
  assert.equal(noSpeech.pace, 'no speech');
  assert.equal(noSpeech.wordsPerMinute, 0);

  const quick = deliveryMetrics(Array.from({ length: 200 }, () => 'word').join(' '), 60);
  assert.equal(quick.wordsPerMinute, 200);
  assert.equal(quick.pace, 'very quick');
});

test('the clash graph links rebuttals to the opposing argument they answer', () => {
  const cards = [
    card({ segmentIndex: 0, side: 'proposition', kind: 'argument', claim: 'Free transit cuts congestion', createdAt: '2026-12-19T10:00:00Z' }),
    card({ segmentIndex: 1, side: 'opposition', kind: 'rebuttal', claim: 'Costs rise, so the plan is bad', status: 'dropped', createdAt: '2026-12-19T10:05:00Z' }),
    card({ segmentIndex: 2, side: 'proposition', kind: 'rebuttal', claim: 'Even if costs rise, access improves', createdAt: '2026-12-19T10:10:00Z' }),
  ];
  const graph = buildClashGraph(cards);
  assert.equal(graph.nodes.length, 3);
  assert.equal(graph.nodes.filter(node => node.card.side === 'opposition').length, 1);
  const dropped = graph.edges.find(edge => edge.to === cards[1].id);
  assert.equal(dropped?.kind, 'dropped');
  assert.equal(dropped?.from, cards[0].id);
  assert.equal(graph.edges.find(edge => edge.to === cards[2].id)?.from, cards[1].id, 'the reply answers the rebuttal');
});

test('speech extraction separates claims from their warrants', () => {
  const points = extractClaimsFromSpeech(
    'This House should ban single-use plastics. Because marine ecosystems absorb microplastics for decades. ' +
    'However the policy is costly for small vendors. The evidence from coastal surveys shows the cost is recoverable within three years.',
    { side: 'proposition' },
  );
  assert.ok(points.length >= 3);
  assert.equal(points[0].kind, 'claim');
  assert.equal(points[1].kind, 'warrant');
  assert.equal(points[1].supports, points[0].id, 'the warrant is linked to the claim it follows');
  assert.equal(points.find(point => point.text.includes('However'))?.side, 'opposition', 'opposition cues flip the side');
});

test('speech extraction is bounded and ignores fragments', () => {
  const speech = Array.from({ length: 40 }, (_, index) => `Argument ${index + 1} is that this policy improves the outcome for students.`).join(' ');
  assert.equal(extractClaimsFromSpeech(speech, { maxPoints: 5 }).length, 5);
  assert.deepEqual(extractClaimsFromSpeech('Too short. Yes. No.', { side: 'proposition' }), []);
  assert.deepEqual(extractClaimsFromSpeech('', {}), []);
});

test('the fallacy radar spots motte-and-bailey and equivocation', () => {
  const motte = detectFallacies('All I am saying is that we should protect children.');
  assert.ok(motte.some(flag => flag.id === 'motte-and-bailey'));
  const equivocation = detectFallacies('In one sense freedom means no rules at all.');
  assert.ok(equivocation.some(flag => flag.id === 'equivocation'));
  assert.deepEqual(detectFallacies('The motion asks whether subsidies improve access.'), []);
});
