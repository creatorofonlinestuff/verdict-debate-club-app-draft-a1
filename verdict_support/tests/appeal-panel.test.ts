import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  adjudicateAppeal, selectAppealPanel,
  type Appeal, type AppealVote, type JudgeProfile,
} from '../src/lib/math/appealPanel.ts';

const appeal: Appeal = {
  id: 'AP-1',
  roundId: 'R5',
  appellantId: 'student-a',
  teamId: 'team-a',
  originalJudge: 'judge-1',
  school: 'Cathedral',
  club: 'Northside',
  ground: 'scoring',
  citations: [
    { criterion: 'matter', awarded: 18, maxScore: 30, comment: 'Impact weighing was credited to the other bench.', disputed: true },
    { criterion: 'style', awarded: 22, maxScore: 30, comment: 'The delivery penalty is not in the rubric.', disputed: true },
  ],
};

const candidates: JudgeProfile[] = [
  { id: 'judge-1', school: 'Elsewhere', reliability: 0.9 },
  { id: 'judge-2', school: 'Cathedral', reliability: 0.9 },
  { id: 'judge-3', school: 'Riverside', reliability: 0.8 },
  { id: 'judge-4', school: 'Hillview', reliability: 0.7, coached: ['student-a'] },
  { id: 'judge-5', school: 'Lakeview', reliability: 0.6, judgedTeams: ['team-a'] },
  { id: 'judge-6', school: 'Westgate', reliability: 0.5, declaredConflicts: ['R5'] },
  { id: 'judge-7', school: 'Eastfield', reliability: 0.4 },
  { id: 'student-a', school: 'Cathedral', reliability: 1 },
  { id: 'judge-8', school: 'Westhill', club: 'Northside', reliability: 0.95 },
  { id: 'judge-9', school: 'Southside', reliability: 0.3 },
];

test('COI screening isolates the appellant: no conflicted judge reaches the panel', () => {
  const selection = selectAppealPanel(appeal, candidates);
  const seated = new Set(selection.panel.map(judge => judge.id));
  for (const excluded of selection.excluded) assert.ok(!seated.has(excluded.judge), `${excluded.judge} is both excluded and seated`);
  for (const forbidden of ['judge-1', 'judge-2', 'judge-4', 'judge-5', 'judge-6', 'student-a', 'judge-8']) {
    assert.ok(!seated.has(forbidden), `${forbidden} must be excluded`);
  }
  assert.equal(selection.panel.length, 3);
  assert.deepEqual(selection.panel.map(judge => judge.id), ['judge-3', 'judge-7', 'judge-9']);
  assert.equal(selection.shortage, false);
  assert.equal(selection.clean, false, 'the pool did contain conflicts, even though none were seated');
  const reasons = new Set(selection.excluded.map(finding => finding.reason));
  for (const reason of ['self', 'original-judge', 'school', 'club', 'coach', 'prior-round', 'declared']) assert.ok(reasons.has(reason as never), `missing ${reason}`);
});

test('a thin clean pool is reported as a shortage instead of being filled with conflicts', () => {
  const selection = selectAppealPanel(appeal, [candidates[1], candidates[2], candidates[3]]);
  assert.equal(selection.panel.length, 1);
  assert.equal(selection.shortage, true);
  assert.equal(selection.clean, false);
  assert.ok(selection.excluded.length >= 2);
});

test('panel balance keeps at most one judge per school', () => {
  const selection = selectAppealPanel(appeal, [
    { id: 'j1', school: 'Riverside', reliability: 0.9 },
    { id: 'j2', school: 'Riverside', reliability: 0.8 },
    { id: 'j3', school: 'Hillview', reliability: 0.7 },
    { id: 'j4', school: 'Lakeview', reliability: 0.6 },
  ], { size: 3 });
  const schools = selection.panel.map(judge => judge.school);
  assert.equal(new Set(schools).size, schools.length);
  assert.ok(selection.excluded.some(finding => finding.reason === 'panel-balance' && finding.judge === 'j2'));
  assert.equal(selection.clean, true);
});

const panel = selectAppealPanel(appeal, [
  { id: 'p1', school: 'Riverside', reliability: 0.9 },
  { id: 'p2', school: 'Hillview', reliability: 0.8 },
  { id: 'p3', school: 'Lakeview', reliability: 0.6 },
]);

const vote = (judge: string, ranking: AppealVote['ranking'], extra: Partial<AppealVote> = {}): AppealVote => ({ judge, ranking, ...extra });

test('reliability-weighted Schulze consensus recalibrates an outlier ballot', () => {
  const decision = adjudicateAppeal({
    appeal,
    panel,
    originalScore: 60,
    votes: [
      vote('p1', ['recalibrate', 'uphold', 'rejudge'], { proposedScore: 72, criterionLabels: { matter: 1, style: 1 } }),
      vote('p2', ['recalibrate', 'rejudge', 'uphold'], { proposedScore: 74, criterionLabels: { matter: 1, style: 0 } }),
      vote('p3', ['recalibrate', 'uphold', 'rejudge'], { proposedScore: 70, criterionLabels: { matter: 0, style: 0 } }),
    ],
  });
  assert.equal(decision.condorcetWinner, 'recalibrate');
  assert.equal(decision.outcome, 'recalibrate');
  assert.ok(decision.calibratedScore !== null && decision.calibratedScore > 60);
  assert.ok((decision.discrepancy ?? 0) > 5);
  assert.equal(decision.reliability.length, 3);
  assert.ok(decision.reliability.every(row => row.weight >= 1 && row.weight <= 5));
  assert.ok(decision.ballots.length >= 3);
});

test('a recalibration inside the materiality band upholds the original result', () => {
  const decision = adjudicateAppeal({
    appeal,
    panel,
    originalScore: 71,
    materiality: 0.5,
    votes: [
      vote('p1', ['recalibrate'], { proposedScore: 71.1 }),
      vote('p2', ['recalibrate'], { proposedScore: 71.2 }),
      vote('p3', ['recalibrate'], { proposedScore: 71.15 }),
    ],
  });
  assert.equal(decision.outcome, 'uphold');
  assert.ok(Math.abs(decision.discrepancy ?? 0) < 0.5);
});

test('votes from outside the seated panel are ignored', () => {
  const decision = adjudicateAppeal({
    appeal,
    panel,
    originalScore: 60,
    votes: [
      vote('p1', ['uphold']),
      vote('p2', ['uphold']),
      vote('p3', ['uphold']),
      vote('outsider', ['recalibrate', 'uphold', 'rejudge'], { proposedScore: 95 }),
    ],
  });
  assert.equal(decision.outcome, 'uphold');
  assert.equal(decision.ballots.length >= 3, true);
  assert.ok(decision.rationale.some(line => /outside the seated panel/i.test(line)));
});

test('a Condorcet cycle is reported as a Smith set rather than broken silently', () => {
  const decision = adjudicateAppeal({
    appeal,
    panel,
    votes: [
      vote('p1', ['uphold', 'recalibrate', 'rejudge'], { criterionLabels: { matter: 0, style: 0 } }),
      vote('p2', ['recalibrate', 'rejudge', 'uphold'], { criterionLabels: { matter: 0, style: 0 } }),
      vote('p3', ['rejudge', 'uphold', 'recalibrate'], { criterionLabels: { matter: 0, style: 0 } }),
    ],
  });
  assert.equal(decision.condorcetWinner, null);
  assert.equal(decision.smithSet.length, 3);
  assert.ok(decision.consensusRanking.length >= 1);
});

test('an empty clean panel produces an explicit no-panel outcome', () => {
  const empty = selectAppealPanel(appeal, [candidates[1]]);
  const decision = adjudicateAppeal({ appeal, panel: empty, votes: [vote('judge-2', ['uphold'])] });
  assert.equal(decision.outcome, 'no-panel');
  assert.deepEqual(decision.ballots, []);
});
