import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createFlowCard, type FlowCard } from '../src/lib/flow.ts';
import {
  ballotHeadline,
  buildBallot,
  compareImpacts,
  decomposeArgument,
  decomposeCase,
  impactScore,
  normalizeSide,
  parseImpactCalculus,
  speakerScale,
} from '../src/lib/adjudicator/ballot.ts';

const strong = 'This policy will save 2 million lives. The harm is immediate and irreversible: entire communities collapse without it.';
const weak = 'The other side may perhaps help a few people in the long term, and any cost is reversible.';

const card = (id: string, overrides: Partial<FlowCard> = {}): FlowCard => createFlowCard({
  segmentIndex: 0,
  side: 'proposition',
  kind: 'argument',
  claim: strong,
  warrant: 'Because the mechanism is proven by the evidence.',
  impact: 'Millions of lives are at stake.',
  ...overrides,
}, id)!;

test('impact calculus reads magnitude, probability, timeframe and reversibility cues', () => {
  const high = parseImpactCalculus(strong);
  const low = parseImpactCalculus(weak);
  assert.ok(high.magnitude > low.magnitude);
  assert.ok(high.probability > low.probability, 'will beats may');
  assert.ok(high.timeframe > low.timeframe, 'immediate beats long term');
  assert.ok(high.reversibility > low.reversibility, 'irreversible beats reversible');
  for (const value of [...Object.values(high), ...Object.values(low)]) {
    assert.ok(value >= 0 && value <= 1);
  }
  assert.ok(impactScore(high) > impactScore(low));
  assert.equal(impactScore({ magnitude: 0, probability: 1, timeframe: 1, reversibility: 1 }), 0);
});

test('comparing impacts explains each dimension and names a winner', () => {
  const comparison = compareImpacts(parseImpactCalculus(strong), parseImpactCalculus(weak));
  assert.equal(comparison.winner, 'proposition');
  assert.ok(comparison.margin > 0);
  assert.ok(comparison.propositionScore > comparison.oppositionScore);
  assert.equal(comparison.explanation.length, 5);
  assert.ok(comparison.explanation.some(line => /magnitude/.test(line)));
  const tie = compareImpacts(parseImpactCalculus(weak), parseImpactCalculus(weak));
  assert.equal(tie.winner, 'tie');
  assert.equal(tie.margin, 0);
});

test('an argument decomposes into claim, warrant, data and impact', () => {
  const parsed = decomposeArgument('We should fund tutoring. Because tutoring works. A 2025 study shows 2 million students gained a year. Therefore the harm of lost learning falls on the poorest children.', { side: 'proposition', sourceSpeech: 3, id: 'arg-1' });
  assert.equal(parsed.id, 'arg-1');
  assert.equal(parsed.side, 'proposition');
  assert.equal(parsed.sourceSpeech, 3);
  assert.match(parsed.claim, /fund tutoring/);
  assert.match(parsed.warrant, /Because/);
  assert.match(parsed.data, /2 million|study/);
  assert.match(parsed.impact, /poorest children/);
  assert.ok(parsed.calculus.magnitude > 0.35);
  const empty = decomposeArgument('', {});
  assert.equal(empty.claim, '');
});

test('a case decomposes into bounded arguments', () => {
  const longCase = Array.from({ length: 20 }, (_, index) => `We should act because reason ${index + 1} protects students. This will affect 10 million children and the harm is irreversible.`).join(' ');
  const arguments_ = decomposeCase(longCase, 'opposition', 2);
  assert.ok(arguments_.length > 0 && arguments_.length <= 8);
  assert.ok(arguments_.every(argument => argument.side === 'opposition' && argument.sourceSpeech === 2));
  assert.deepEqual(decomposeCase('', 'proposition'), []);
});

test('the ballot picks the heavier bench, writes an RFD and scores speakers', () => {
  const ballot = buildBallot({
    motion: 'This House would fund universal tutoring.',
    formatId: 'wsdc',
    roundLabel: 'Round 2',
    cards: [
      card('prop-1', { segmentIndex: 0 }),
      card('opp-1', { segmentIndex: 1, side: 'opposition', claim: weak, warrant: 'Perhaps the cost is high.', impact: 'A few people pay.' }),
    ],
  });
  assert.equal(ballot.winner, 'proposition');
  assert.ok(ballot.decisionMargin > 0);
  assert.match(ballot.rfd, /universal tutoring/);
  assert.match(ballot.rfd, /proposition/);
  assert.equal(ballot.rfdParagraphs.length >= 5, true);
  assert.equal(ballot.speakerScores.length, 2);
  for (const score of ballot.speakerScores) {
    assert.ok(score.points >= 60 && score.points <= 80, `WSDC points ${score.points}`);
    assert.equal(score.scale, 'wsdc');
  }
  assert.match(ballotHeadline(ballot), /Proposition wins/);
});

test('BP uses the 50-100 speaker band and a tie writes a draw', () => {
  const ballot = buildBallot({
    motion: 'THW ban private cars.',
    formatId: 'bp',
    cards: [card('bp-prop', { segmentIndex: 0 })],
  });
  assert.equal(speakerScale('bp'), 'bp');
  assert.ok(ballot.speakerScores.every(score => score.points >= 50 && score.points <= 100 && score.scale === 'bp'));
  const empty = buildBallot({ motion: 'THW do nothing.', cards: [] });
  assert.equal(empty.winner, 'tie');
  assert.equal(empty.speakerScores.length, 0);
  assert.match(ballotHeadline(empty), /Draw/);
  assert.match(empty.rfd, /draw/);
});

test('dropped arguments are discounted and surfaced in the reason', () => {
  const open = buildBallot({
    motion: 'THW regulate AI.',
    cards: [
      card('prop-open', { segmentIndex: 0 }),
      card('opp-open', { segmentIndex: 1, side: 'opposition', claim: weak }),
    ],
  });
  const dropped = buildBallot({
    motion: 'THW regulate AI.',
    cards: [
      card('prop-dropped', { segmentIndex: 0, status: 'dropped' }),
      card('opp-open', { segmentIndex: 1, side: 'opposition', claim: weak }),
    ],
  });
  assert.ok(dropped.decisionMargin !== open.decisionMargin);
  assert.match(dropped.rfd, /Dropped arguments/);
  assert.equal(dropped.clash.dropped.length, 1);
  assert.equal(dropped.clash.dropped[0].id, 'prop-dropped');
});

test('possible fallacies ride along with the ballot as review prompts', () => {
  const ballot = buildBallot({
    motion: 'THW teach argumentation.',
    cards: [card('fallacy', { claim: 'You are wrong because you are too young to understand the economy.' })],
  });
  assert.ok(ballot.fallacyAlerts.length >= 1);
  assert.equal(ballot.fallacyAlerts[0].flag.id, 'ad-hominem');
  assert.match(ballot.rfd, /Argument hygiene/);
});

test('sides normalize and unknown values stay neutral', () => {
  assert.equal(normalizeSide('PROPOSITION'), 'proposition');
  assert.equal(normalizeSide('opposition'), 'opposition');
  assert.equal(normalizeSide('judge'), 'neutral');
  assert.equal(normalizeSide(undefined), 'neutral');
});
