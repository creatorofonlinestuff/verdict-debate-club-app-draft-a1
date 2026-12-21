import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as core from '../src/core/index.ts';
import * as mfrm from '../../verdict_support/src/lib/math/mfrm.ts';
import * as social from '../../verdict_support/src/lib/math/socialChoice.ts';
import * as trueskill from '../../verdict_support/src/lib/math/trueskill2.ts';
import * as swiss from '../../verdict_support/src/lib/math/swissPairing.ts';
import * as receipt from '../../verdict_support/src/lib/math/fairnessReceipt.ts';
import * as blind from '../../verdict_support/src/lib/math/blindBallot.ts';
import * as appealPanel from '../../verdict_support/src/lib/math/appealPanel.ts';
import * as sha from '../../verdict_support/src/lib/math/sha256.ts';

test('the mobile facade re-exports the exact web modules, not copies', () => {
  assert.equal(core.fitMfrm, mfrm.fitMfrm);
  assert.equal(core.schulzeRank, social.schulzeRank);
  assert.equal(core.rateTrueSkill2Match, trueskill.rateTrueSkill2Match);
  assert.equal(core.swissPair, swiss.swissPair);
  assert.equal(core.shapleyValues, receipt.shapleyValues);
  assert.equal(core.buildFairnessReceipt, receipt.buildFairnessReceipt);
  assert.equal(core.createBlindRound, blind.createBlindRound);
  assert.equal(core.adjudicateAppeal, appealPanel.adjudicateAppeal);
  assert.equal(core.sha256Hex, sha.sha256Hex);
});

test('MFRM output is identical on both clients', () => {
  const responses = [
    { speaker: 'a', judge: 'harsh', criterion: 'matter', score: 6 },
    { speaker: 'a', judge: 'lenient', criterion: 'matter', score: 8 },
    { speaker: 'b', judge: 'harsh', criterion: 'matter', score: 4 },
    { speaker: 'b', judge: 'lenient', criterion: 'matter', score: 6 },
    { speaker: 'a', judge: 'harsh', criterion: 'style', score: 7 },
    { speaker: 'b', judge: 'lenient', criterion: 'style', score: 5 },
  ];
  assert.deepEqual(core.fitMfrm(responses, { minScore: 0, maxScore: 10 }), mfrm.fitMfrm(responses, { minScore: 0, maxScore: 10 }));
});

test('Schulze beatpaths are identical on both clients', () => {
  const ballots = [['a', 'b', 'c'], ['b', 'c', 'a'], ['c', 'a', 'b'], ['a', 'c', 'b']];
  assert.deepEqual(core.schulzeRank(ballots), social.schulzeRank(ballots));
  assert.deepEqual(core.pairwiseMatrix(ballots), social.pairwiseMatrix(ballots));
});

test('TrueSkill-2 EP output is identical on both clients', () => {
  const match = {
    teams: [
      { id: 'A', players: ['a1', 'a2'], synergy: [[1, 0.3], [0.3, 1]] },
      { id: 'B', players: ['b1', 'b2'] },
      { id: 'C', players: ['c1', 'c2'] },
    ],
    ranks: [1, 2, 3],
  };
  assert.deepEqual(core.rateTrueSkill2Match(match), trueskill.rateTrueSkill2Match(match));
});

test('Swiss blossom pairing is identical on both clients', () => {
  const entrants = [
    { id: 'a', points: 3, propCount: 1, oppCount: 0 },
    { id: 'b', points: 3, propCount: 0, oppCount: 1, pastOpponents: ['a'] },
    { id: 'c', points: 2, propCount: 1, oppCount: 1 },
    { id: 'd', points: 2, propCount: 1, oppCount: 0 },
    { id: 'e', points: 1, propCount: 0, oppCount: 2 },
  ];
  assert.deepEqual(core.swissPair(entrants), swiss.swissPair(entrants));
});

test('Shapley fairness receipts are identical on both clients', () => {
  const value = (subset: Set<string>): number => (subset.has('a') ? 1 : 0) + (subset.has('b') ? 2 : 0) + (subset.has('a') && subset.has('b') ? 3 : 0);
  assert.deepEqual(core.shapleyValues(['a', 'b', 'c'], value), receipt.shapleyValues(['a', 'b', 'c'], value));
  const input = {
    criteria: [{ id: 'matter', raw: 18, weight: 1, maxScore: 30 }, { id: 'style', raw: 24, weight: 1, maxScore: 30 }],
    judgeSeverity: 0.4,
    winProbability: 0.55,
    outcome: 1,
  };
  assert.deepEqual(core.buildFairnessReceipt(input), receipt.buildFairnessReceipt(input));
});

test('blind aliases and appeal consensus are identical on both clients', () => {
  const input = {
    roundId: 'R9',
    secret: 'parity-secret-2026',
    teams: [{ id: 't1', side: 'prop' as const }, { id: 't2', side: 'opp' as const }],
    participants: [{ id: 'p1', name: 'Ada', teamId: 't1' }, { id: 'p2', name: 'Grace', teamId: 't2' }],
  };
  assert.deepEqual(core.createBlindRound(input), blind.createBlindRound(input));

  const appeal = {
    id: 'AP-9', roundId: 'R9', appellantId: 'p1', teamId: 't1', originalJudge: 'j1', school: 'S', ground: 'scoring' as const,
    citations: [{ criterion: 'matter', awarded: 10, maxScore: 30, comment: 'contested' }],
  };
  const candidates = [
    { id: 'j1', school: 'X' }, { id: 'j2', school: 'Y' }, { id: 'j3', school: 'Z' }, { id: 'j4', school: 'W' }, { id: 'j5', school: 'S' },
  ];
  const panel = core.selectAppealPanel(appeal, candidates);
  assert.deepEqual(panel, appealPanel.selectAppealPanel(appeal, candidates));
  const votes = panel.panel.map((judge: { id: string }, index: number) => ({
    judge: judge.id,
    ranking: index === 2 ? ['uphold', 'recalibrate', 'rejudge'] as const : ['recalibrate', 'uphold', 'rejudge'] as const,
    proposedScore: 70 + index,
  }));
  const cleanVotes = votes.map(vote => ({ ...vote, ranking: [...vote.ranking] }));
  assert.deepEqual(
    core.adjudicateAppeal({ appeal, panel, votes: cleanVotes, originalScore: 60 }),
    appealPanel.adjudicateAppeal({ appeal, panel, votes: cleanVotes, originalScore: 60 }),
  );
});
