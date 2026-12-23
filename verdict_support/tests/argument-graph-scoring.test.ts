import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  RUBRIC_PRESETS, evaluateDebateRound,
  type DebateFlowEdge, type DebateFlowNode, type FormatRubricConfig,
} from '../src/lib/debateMath/argumentGraphScoring.ts';

const makeNode = (overrides: Partial<DebateFlowNode> & { id: string }): DebateFlowNode => ({
  seatId: 'seat-1',
  teamId: 'team-a',
  side: 'proposition',
  speechIndex: 0,
  kind: 'claim',
  text: 'A distinct argument about renewable energy storage',
  confidence: 0.9,
  ...overrides,
});

const makeEdge = (fromNodeId: string, toNodeId: string, kind: DebateFlowEdge['kind'], weight?: number): DebateFlowEdge => ({
  id: `${fromNodeId}~${kind}~${toNodeId}`,
  fromNodeId,
  toNodeId,
  kind,
  ...(weight === undefined ? {} : { weight }),
});

test('survival propagates along a DAG: a response weakens its attacker', () => {
  const a = makeNode({ id: 'a', speechIndex: 0, text: 'Renewable storage lowers grid costs during peak demand' });
  const b = makeNode({ id: 'b', side: 'opposition', teamId: 'team-b', speechIndex: 1, kind: 'rebuttal', text: 'Storage batteries lose capacity in cold weather and cost too much' });
  const c = makeNode({ id: 'c', speechIndex: 2, kind: 'rebuttal', text: 'Modern batteries retain capacity and prices fell sharply' });

  const base = evaluateDebateRound([a, b], [makeEdge('b', 'a', 'rebuts')]);
  const chained = evaluateDebateRound([a, b, c], [makeEdge('b', 'a', 'rebuts'), makeEdge('c', 'b', 'rebuts')]);

  // c weakens b, so b survives less and puts less pressure back on a.
  assert.ok(chained.nodeEvaluations.b.survival < base.nodeEvaluations.b.survival);
  assert.ok(chained.nodeEvaluations.a.survival > base.nodeEvaluations.a.survival);
  for (const evaluation of Object.values(chained.nodeEvaluations)) {
    assert.ok(evaluation.survival >= 0 && evaluation.survival <= 1);
  }
});

test('a rebutted warrant scores lower than an unaddressed dropped impact', () => {
  const warrant = makeNode({ id: 'w', seatId: 'seat-w', speechIndex: 1, kind: 'warrant', text: 'Automation raises output because machines run every shift' });
  const rebuttal = makeNode({ id: 'r', seatId: 'seat-r', teamId: 'team-b', side: 'opposition', speechIndex: 2, kind: 'rebuttal', text: 'Machines need operators and maintenance so the output gain disappears' });
  const impact = makeNode({ id: 'i', seatId: 'seat-i', speechIndex: 1, kind: 'impact', text: 'Higher output reduces waiting lists for patients' });

  const result = evaluateDebateRound([warrant, rebuttal, impact], [makeEdge('r', 'w', 'rebuts')]);

  assert.equal(result.nodeEvaluations.w.isDropped, false);
  assert.equal(result.nodeEvaluations.i.isDropped, true);
  assert.ok(result.nodeEvaluations.w.survival < result.nodeEvaluations.i.survival);
});

test('dropped-argument flagging only marks unengaged constructive nodes', () => {
  const claim = makeNode({ id: 'c0', speechIndex: 0, text: 'The plan funds rural clinics' });
  const warrant = makeNode({ id: 'w1', side: 'opposition', teamId: 'team-b', speechIndex: 1, kind: 'warrant', text: 'The budget cannot cover staffing' });
  const rebuttal = makeNode({ id: 'r2', speechIndex: 2, kind: 'rebuttal', text: 'Their budget figure omits provincial grants' });

  const lonely = evaluateDebateRound([claim], []);
  assert.equal(lonely.nodeEvaluations.c0.isDropped, true);

  const supported = evaluateDebateRound([claim, warrant], [makeEdge('w1', 'c0', 'supports')]);
  assert.equal(supported.nodeEvaluations.c0.isDropped, true, 'same-side support is not opposing engagement');

  const engaged = evaluateDebateRound(
    [claim, warrant, rebuttal],
    [makeEdge('w1', 'c0', 'rebuts'), makeEdge('r2', 'w1', 'rebuts')],
  );
  assert.equal(engaged.nodeEvaluations.c0.isDropped, false);
  assert.equal(engaged.nodeEvaluations.w1.isDropped, false);
  assert.equal(engaged.nodeEvaluations.r2.isDropped, false, 'rebuttals are never flagged as dropped constructives');
});

test('novelty rewards a fresh mechanism over repeated boilerplate', () => {
  const boilerplate = 'The same generic cost argument repeats the status quo framing without evidence';
  const first = makeNode({ id: 's0', speechIndex: 0, text: boilerplate });
  const repeated = makeNode({ id: 's1', speechIndex: 1, text: `${boilerplate} again` });
  const fresh = makeNode({ id: 's2', speechIndex: 2, text: 'Quantum annealing folds proteins through spin glass energy landscapes' });

  const result = evaluateDebateRound([first, repeated, fresh], []);

  assert.ok(result.nodeEvaluations.s1.novelty < 0.5, 'repeated boilerplate is not novel');
  assert.ok(result.nodeEvaluations.s2.novelty > 0.5, 'a fresh mechanism is novel');
  assert.ok(result.nodeEvaluations.s2.novelty > result.nodeEvaluations.s1.novelty);
  assert.ok(result.nodeEvaluations.s0.novelty >= 0.05, 'the first speech gets a richness baseline');
});

test('whip new-matter penalty reduces the speaker total and survival', () => {
  const whipNodes = (tagged: boolean): DebateFlowNode[] => [
    makeNode({ id: 'w-claim', seatId: 'seat-gw', teamId: 'team-gov', speechIndex: 4, kind: 'claim', text: 'Public transit funding cuts rural emissions', isJudgeTaggedNewMatter: tagged }),
    makeNode({ id: 'w-impact', seatId: 'seat-gw', teamId: 'team-gov', speechIndex: 4, kind: 'impact', text: 'Cleaner air reduces childhood asthma admissions', isJudgeTaggedNewMatter: tagged }),
    makeNode({ id: 'w-rebut', seatId: 'seat-gw', teamId: 'team-gov', speechIndex: 4, kind: 'rebuttal', text: 'Their cost estimate ignores avoided hospital spending', isJudgeTaggedNewMatter: tagged }),
  ];

  const clean = evaluateDebateRound(whipNodes(false), []);
  const dirty = evaluateDebateRound(whipNodes(true), []);
  const cleanCard = clean.speakerScorecards[0];
  const dirtyCard = dirty.speakerScorecards[0];

  assert.equal(cleanCard.newMatterPenalty, 0);
  assert.equal(dirtyCard.newMatterPenalty, RUBRIC_PRESETS.bp.newMatterPenaltyPoints * 3);
  assert.ok(dirtyCard.total < cleanCard.total);
  assert.equal(dirty.nodeEvaluations['w-claim'].isRestrictedNewMatter, true);
  assert.ok(dirty.nodeEvaluations['w-claim'].survival < clean.nodeEvaluations['w-claim'].survival);

  // New matter in a constructive speech is not a violation.
  const early = evaluateDebateRound([makeNode({ id: 'early', speechIndex: 0, isJudgeTaggedNewMatter: true })], []);
  assert.equal(early.speakerScorecards[0].newMatterPenalty, 0);
});

test('repeated calls are deterministic', () => {
  const nodes = [
    makeNode({ id: 'a', speechIndex: 0, text: 'Automation raises output because machines run every shift' }),
    makeNode({ id: 'b', side: 'opposition', teamId: 'team-b', speechIndex: 1, kind: 'rebuttal', text: 'Machines need operators and maintenance' }),
    makeNode({ id: 'c', speechIndex: 2, kind: 'weighing', text: 'Even with maintenance the output gain outweighs the cost' }),
    makeNode({ id: 'd', teamId: 'team-b', side: 'opposition', speechIndex: 3, kind: 'impact', text: 'Displaced workers lose income' }),
  ];
  const edges = [makeEdge('b', 'a', 'rebuts'), makeEdge('c', 'b', 'weighs_against'), makeEdge('d', 'a', 'rebuts', 0.6)];

  assert.deepEqual(evaluateDebateRound(nodes, edges), evaluateDebateRound(nodes, edges));
});

test('totality on junk input: no throw, no NaN', () => {
  const junkNodes = [
    { id: 'n1', seatId: '', teamId: '', side: 'nonsense', speechIndex: Number.NaN, kind: 'bogus', text: 42, confidence: Number.NaN },
    { id: 'n1', seatId: 'duplicate', speechIndex: 2, confidence: 0.5 },
    { id: 'n2', speechIndex: -3, confidence: 99 },
    null,
    'string',
  ] as unknown as DebateFlowNode[];
  const junkEdges = [
    { id: 'e1', fromNodeId: 'missing', toNodeId: 'n1', kind: 'rebuts' },
    { id: 'e2', fromNodeId: 'n1', toNodeId: 'n1', kind: 'rebuts' },
    { id: 'e3', fromNodeId: 'n2', toNodeId: 'n1', kind: 'rebuts', weight: Number.NaN },
    { id: 'e4', fromNodeId: 'n2', toNodeId: 'n1', kind: 'rebuts' },
    { id: 'e5', fromNodeId: 'n1', toNodeId: 'n2', kind: 'weighs_against', weight: -4 },
    null,
  ] as unknown as DebateFlowEdge[];
  const junkRubric = {
    ...RUBRIC_PRESETS.bp,
    minSpeakerScore: Number.NaN,
    maxSpeakerScore: -5,
    newMatterPenaltyPoints: Number.NaN,
    restrictedNewMatterSpeechIndices: [Number.NaN, 4],
  } as FormatRubricConfig;

  const result = evaluateDebateRound(junkNodes, junkEdges, junkRubric);

  assert.deepEqual(Object.keys(result.nodeEvaluations).sort(), ['n1', 'n2']);
  for (const evaluation of Object.values(result.nodeEvaluations)) {
    for (const value of [evaluation.survival, evaluation.novelty, evaluation.pressure, evaluation.priorSurvival, evaluation.supportBoost]) {
      assert.ok(Number.isFinite(value));
    }
    assert.ok(evaluation.survival >= 0 && evaluation.survival <= 1);
  }
  for (const card of result.speakerScorecards) {
    assert.ok(Number.isFinite(card.total));
    // The junk rubric collapses to the range [-5, 50].
    assert.ok(card.total >= -5 && card.total <= 50);
    for (const value of [card.contentAndOriginality, card.clashAndWeighing, card.roleAndPoi, card.structureAndClarity, card.newMatterPenalty]) {
      assert.ok(Number.isFinite(value));
    }
  }

  const empty = evaluateDebateRound([], []);
  assert.deepEqual(empty, { nodeEvaluations: {}, speakerScorecards: [], teamRankings: [] });

  const nothing = evaluateDebateRound(undefined as unknown as DebateFlowNode[], undefined as unknown as DebateFlowEdge[]);
  assert.deepEqual(nothing.speakerScorecards, []);
});

test('speaker totals stay in the rubric range and teams rank by total', () => {
  const strong = [
    makeNode({ id: 'a1', seatId: 'seat-a1', teamId: 'team-a', speechIndex: 0, kind: 'claim', text: 'Solar microgrids cut rural outages', confidence: 1 }),
    makeNode({ id: 'a2', seatId: 'seat-a2', teamId: 'team-a', speechIndex: 2, kind: 'impact', text: 'Reliable power lifts clinic throughput', confidence: 1 }),
  ];
  const weak = [
    makeNode({ id: 'b1', seatId: 'seat-b1', teamId: 'team-b', side: 'opposition', speechIndex: 1, kind: 'claim', text: 'Solar is intermittent', confidence: 0.1 }),
    makeNode({ id: 'b2', seatId: 'seat-b2', teamId: 'team-b', side: 'opposition', speechIndex: 3, kind: 'warrant', text: 'Batteries are expensive', confidence: 0.1 }),
  ];

  const result = evaluateDebateRound([...strong, ...weak], [makeEdge('b1', 'a1', 'rebuts')]);

  for (const card of result.speakerScorecards) {
    assert.ok(card.total >= RUBRIC_PRESETS.bp.minSpeakerScore && card.total <= RUBRIC_PRESETS.bp.maxSpeakerScore);
    assert.equal(card.total, Math.round(card.total * 10) / 10);
  }
  assert.equal(result.teamRankings[0].teamId, 'team-a');
  assert.deepEqual(result.teamRankings.map(team => team.rank), [1, 2]);
  assert.ok(result.teamRankings[0].total >= result.teamRankings[1].total);
});
