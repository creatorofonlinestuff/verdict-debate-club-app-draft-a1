import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as core from '../src/core/index.ts';
import * as swissBlossom from '../../verdict_support/src/lib/math/swissBlossom.ts';
import * as judgeAllocation from '../../verdict_support/src/lib/math/judgeAllocation.ts';
import * as mfrmCalibration from '../../verdict_support/src/lib/math/mfrmCalibration.ts';
import * as argumentGraph from '../../verdict_support/src/lib/math/argumentGraph.ts';

test('the new Android arena engines are the exact web modules, not copies', () => {
  assert.equal(core.powerPair, swissBlossom.powerPair);
  assert.equal(core.allocateJudges, judgeAllocation.allocateJudges);
  assert.equal(core.calibrateMfrm, mfrmCalibration.calibrateMfrm);
  assert.equal(core.dfQuadSemantics, argumentGraph.dfQuadSemantics);
  assert.equal(core.droppedArgumentImpact, argumentGraph.droppedArgumentImpact);
});

test('power pairing is numerically identical on both clients', () => {
  const field = [
    { id: 'a', points: 3, mu: 31, propCount: 1, club: 'N' },
    { id: 'b', points: 3, mu: 30, oppCount: 1, club: 'S', pastOpponents: ['c'] },
    { id: 'c', points: 2, mu: 28, propCount: 1, club: 'N' },
    { id: 'd', points: 2, mu: 27, club: 'E' },
    { id: 'e', points: 1, mu: 24, oppCount: 1, club: 'S' },
    { id: 'f', points: 1, mu: 23, club: 'E' },
    { id: 'g', points: 0, mu: 20, club: 'N', hadBye: true },
  ];
  assert.deepEqual(core.powerPair(field), swissBlossom.powerPair(field));
});

test('judge allocation is numerically identical on both clients', () => {
  const judges = ['j1', 'j2', 'j3', 'j4', 'j5', 'j6'].map((id, index) => ({
    id, school: `s${index % 3}`, experience: index, calibration: 0.2 + index * 0.1, chair: index === 2,
  }));
  const rooms = [
    { id: 'R1', panelSize: 3, bubble: true, targetExperience: 4, teams: [{ id: 't1', school: 's1' }] },
    { id: 'R2', panelSize: 3, targetExperience: 2, chairRequired: true, teams: [{ id: 't2', school: 's2' }] },
  ];
  assert.deepEqual(core.allocateJudges(judges, rooms), judgeAllocation.allocateJudges(judges, rooms));
});

test('MFRM calibration diagnostics are identical on both clients', () => {
  const responses = [
    { speaker: 'a', judge: 'harsh', criterion: 'matter', score: 6 },
    { speaker: 'a', judge: 'lenient', criterion: 'matter', score: 8 },
    { speaker: 'b', judge: 'harsh', criterion: 'matter', score: 4 },
    { speaker: 'b', judge: 'lenient', criterion: 'matter', score: 6 },
    { speaker: 'a', judge: 'harsh', criterion: 'style', score: 7 },
    { speaker: 'b', judge: 'lenient', criterion: 'style', score: 5 },
    { speaker: 'a', judge: 'lenient', criterion: 'style', score: 9 },
    { speaker: 'b', judge: 'harsh', criterion: 'style', score: 3 },
  ];
  assert.deepEqual(core.calibrateMfrm(responses, { minScore: 0, maxScore: 10 }), mfrmCalibration.calibrateMfrm(responses, { minScore: 0, maxScore: 10 }));
});

test('DF-QuAD strengths and dropped impacts are identical on both clients', () => {
  const input = {
    arguments: [{ id: 'a', base: 0.9 }, { id: 'b', base: 0.7 }, { id: 'c', base: 0.5 }, { id: 'd', base: 0.8 }],
    attacks: [['a', 'b'], ['b', 'c']] as [string, string][],
    supports: [['d', 'b']] as [string, string][],
  };
  assert.deepEqual(core.dfQuadSemantics(core.normalizeBipolarGraph(input)), argumentGraph.dfQuadSemantics(argumentGraph.normalizeBipolarGraph(input)));
  assert.deepEqual(core.droppedArgumentImpact(core.normalizeBipolarGraph(input)), argumentGraph.droppedArgumentImpact(argumentGraph.normalizeBipolarGraph(input)));
});
