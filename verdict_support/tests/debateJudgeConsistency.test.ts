import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createFlowCard, type FlowCard } from '../src/lib/flow.ts';
import { ballotHeadline, buildBallot } from '../src/lib/adjudicator/ballot.ts';

const card = (id: string, overrides: Partial<FlowCard> = {}): FlowCard => createFlowCard({
  segmentIndex: 0,
  side: 'proposition',
  kind: 'argument',
  claim: 'Homework bans improve student rest because sleep debt lowers retention and millions of students benefit',
  warrant: 'A 2025 sleep study shows 2 million students gained an hour.',
  impact: 'The harm is immediate and irreversible for the poorest students.',
  createdAt: '2026-01-01T00:00:00.000Z',
  ...overrides,
}, id)!;

const motion = 'This House would ban mandatory homework.';

test('identical flow states never flip the winner or the margin', () => {
  const cards = [
    card('p1', { segmentIndex: 0 }),
    card('o1', { segmentIndex: 1, side: 'opposition', claim: 'Homework builds retrieval practice', warrant: 'Spaced practice is well evidenced.', impact: 'Short-term cost but long-term gain.' }),
    card('p2', { segmentIndex: 2, claim: 'The ban protects the least resourced', impact: 'Millions of students benefit.', status: 'answered' }),
    card('o2', { segmentIndex: 3, side: 'opposition', claim: 'A blanket ban is too blunt', warrant: 'Targeted limits preserve practice.', impact: 'A few students lose a little.' }),
  ];
  const first = buildBallot({ motion, cards });
  for (let run = 0; run < 25; run += 1) {
    const again = buildBallot({ motion, cards: [...cards].reverse() });
    assert.equal(again.winner, first.winner, `run ${run} winner`);
    assert.equal(again.decisionMargin, first.decisionMargin, `run ${run} margin`);
  }
  assert.equal(buildBallot({ motion, cards }).rfd, first.rfd, 'the written reason is deterministic for the same input');
  assert.match(ballotHeadline(first), /wins|Draw/);
});

test('speaker scores stay inside the declared band and the margin is non-negative', () => {
  const cards = [
    card('p1', { segmentIndex: 0 }),
    card('p2', { segmentIndex: 1, side: 'opposition', claim: 'Opposition answer with a mechanism', warrant: 'Because the policy is costly.', impact: 'Some students pay.' }),
  ];
  for (const formatId of ['wsdc', 'bp', 'pf', 'ld']) {
    const ballot = buildBallot({ motion, formatId, cards });
    assert.ok(ballot.decisionMargin >= 0);
    assert.equal(ballot.formatId, formatId);
    for (const score of ballot.speakerScores) {
      const [min, max] = score.scale === 'bp' ? [50, 100] : [60, 80];
      assert.ok(score.points >= min && score.points <= max, `${formatId}: ${score.points} outside ${min}-${max}`);
      assert.ok(score.rubric.total >= 0 && score.rubric.total <= 100);
    }
  }
});

test('drop detection matches exactly the cards marked dropped', () => {
  const cards = [
    card('kept', { segmentIndex: 0 }),
    card('dropped-1', { segmentIndex: 1, side: 'opposition', status: 'dropped' }),
    card('dropped-2', { segmentIndex: 2, status: 'dropped' }),
  ];
  const ballot = buildBallot({ motion, cards });
  assert.deepEqual(ballot.clash.dropped.map(entry => entry.id).sort(), ['dropped-1', 'dropped-2']);
  assert.ok(ballot.clash.dropped.every(entry => entry.claim.length > 0 && entry.side));
  assert.ok(ballot.votingIssues.length <= 3);
  assert.ok(ballot.votingIssues.every(issue => issue.weight >= 0 && issue.title.length > 0));
});

test('the better-next-argument drill targets the losing side with the winning mechanism', () => {
  const cards = [
    card('strong-prop', { segmentIndex: 0 }),
    card('weak-opp', { segmentIndex: 1, side: 'opposition', claim: 'Maybe it is expensive', warrant: 'Costs exist.', impact: 'A few people pay.' }),
  ];
  const ballot = buildBallot({ motion, cards });
  assert.equal(ballot.winner, 'proposition');
  assert.ok(ballot.drill);
  assert.equal(ballot.drill?.side, 'opposition');
  assert.match(ballot.drill?.target ?? '', /Homework bans/);
  assert.match(ballot.drill?.rebuttal ?? '', /Your strongest material/);
  assert.match(ballot.drill?.weighing ?? '', /(magnitude|probability|timeframe|reversibility)/);
  assert.match(ballot.drill?.poi ?? '', /\?$/);
});

test('an empty flow is a draw with no invented drill', () => {
  const ballot = buildBallot({ motion, cards: [] });
  assert.equal(ballot.winner, 'tie');
  assert.equal(ballot.decisionMargin, 0);
  assert.equal(ballot.drill, null);
  assert.equal(ballot.votingIssues.length, 0);
  assert.equal(ballot.speakerScores.length, 0);
  assert.match(ballot.rfd, /draw/i);
});
