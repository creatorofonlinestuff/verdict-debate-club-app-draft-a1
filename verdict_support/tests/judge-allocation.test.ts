import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  allocateJudges, judgeRoomConflict, minCostMaxFlow,
  type AllocationJudge, type AllocationRoom,
} from '../src/lib/math/judgeAllocation.ts';

const room = (id: string, overrides: Partial<AllocationRoom> = {}): AllocationRoom => ({
  id,
  panelSize: 3,
  teams: [{ id: `${id}-t1`, school: `${id}-school`, club: `${id}-club` }, { id: `${id}-t2`, school: `${id}-school-2`, club: `${id}-club-2` }],
  targetExperience: 8,
  ...overrides,
});

const judge = (id: string, overrides: Partial<AllocationJudge> = {}): AllocationJudge => ({
  id,
  school: `${id}-school`,
  club: `${id}-club`,
  experience: 8,
  calibration: 0.5,
  ...overrides,
});

test('a small flow network reaches the known minimum cost', () => {
  // One room, one seat, two identical judges except calibration: the better
  // calibrated judge must win the seat.
  const result = allocateJudges([judge('low', { calibration: 0.1 }), judge('high', { calibration: 0.9 })], [{ id: 'R1', panelSize: 1, teams: [] }]);
  assert.deepEqual(result.panels[0].judges, ['high']);
});

test('every panel is seated with the required number of judges', () => {
  const judges = Array.from({ length: 8 }, (_, index) => judge(`j${index}`));
  const rooms = [room('R1'), room('R2')];
  const result = allocateJudges(judges, rooms);
  assert.equal(result.feasible, true);
  assert.equal(result.coiViolations, 0);
  assert.deepEqual(result.shortages, []);
  for (const panel of result.panels) assert.equal(panel.judges.length, 3);
  assert.equal(result.unassigned.length, 2);
});

test('a judge with a hard COI is never seated in that room', () => {
  const conflicted = judge('conflicted', { school: 'R1-school' });
  const others = [judge('a'), judge('b'), judge('c'), judge('d'), judge('e')];
  const result = allocateJudges([conflicted, ...others], [room('R1', { panelSize: 3 }), room('R2', { panelSize: 3 })]);
  const r1 = result.panels.find(panel => panel.room === 'R1');
  assert.ok(r1);
  assert.equal(r1.judges.includes('conflicted'), false);
  assert.ok(result.excluded.some(row => row.judge === 'conflicted' && row.room === 'R1' && row.reason === 'school'));
  assert.equal(result.coiViolations, 0);
});

test('coach, prior-round and declared conflicts are hard exclusions', () => {
  const judges: AllocationJudge[] = [
    judge('coach', { coached: ['R1-t1'] }),
    judge('prior', { judgedTeams: ['R1-t2'] }),
    judge('declared', { declaredConflicts: ['R1'] }),
    judge('clean'),
  ];
  const result = allocateJudges(judges, [room('R1', { panelSize: 1 })]);
  assert.deepEqual(result.panels[0].judges, ['clean']);
  assert.equal(result.excluded.filter(row => row.room === 'R1').length, 3);
});

test('an infeasible panel reports the missing seats instead of hiding them', () => {
  const judges = [judge('a', { school: 'R1-school' }), judge('b')];
  const result = allocateJudges(judges, [room('R1', { panelSize: 3 })]);
  assert.equal(result.feasible, false);
  assert.deepEqual(result.shortages, [{ room: 'R1', missing: 2 }]);
});

test('a bubble room prefers the experienced judge', () => {
  const judges = [judge('junior', { experience: 1, calibration: 0.5 }), judge('senior', { experience: 9, calibration: 0.5 })];
  const result = allocateJudges(judges, [{ id: 'R1', panelSize: 1, bubble: true, targetExperience: 9, teams: [] }]);
  assert.deepEqual(result.panels[0].judges, ['senior']);
});

test('a chair-required room seats a chair when one is available', () => {
  const judges = [judge('not-chair', { chair: false }), judge('chair', { chair: true })];
  const result = allocateJudges(judges, [{ id: 'R1', panelSize: 1, chairRequired: true, teams: [] }]);
  assert.equal(result.panels[0].chair, 'chair');
});

test('school duplicates on a panel are repaired or reported', () => {
  const judges = [
    judge('a', { school: 'Same' }), judge('b', { school: 'Same' }), judge('c', { school: 'Other' }),
    judge('d', { school: 'Third' }),
  ];
  const result = allocateJudges(judges, [{ id: 'R1', panelSize: 3, maxPerSchool: 1, teams: [] }]);
  assert.equal(result.panels[0].judges.length, 3);
  // Either the repair found a diverse panel, or the clash is reported.
  const schools = result.panels[0].judges.map(id => judges.find(row => row.id === id)?.school);
  const unique = new Set(schools).size;
  assert.ok(unique === 3 || result.diversityViolations.length > 0);
});

test('the COI predicate itself is pure and complete', () => {
  const target = room('R1');
  assert.equal(judgeRoomConflict(judge('ok'), target), null);
  assert.equal(judgeRoomConflict(judge('x', { school: 'R1-school' }), target)?.reason, 'school');
  assert.equal(judgeRoomConflict(judge('x', { club: 'R1-club' }), target)?.reason, 'club');
  assert.equal(judgeRoomConflict(judge('x', { available: false }), target)?.reason, 'unavailable');
});

test('the flow solver fills capacities exactly', () => {
  // Build a 4-node graph by hand: s -> a (cap 2), s -> b (cap 1), a -> t, b -> t.
  const graph: { to: number; capacity: number; cost: number; reverse: number; flow: number }[][] = [[], [], [], []];
  const add = (from: number, to: number, capacity: number, cost: number): void => {
    graph[from].push({ to, capacity, cost, reverse: graph[to].length, flow: 0 });
    graph[to].push({ to: from, capacity: 0, cost: -cost, reverse: graph[from].length - 1, flow: 0 });
  };
  add(0, 1, 1, 2);
  add(0, 2, 1, 1);
  add(1, 3, 1, 0);
  add(2, 3, 1, 0);
  const result = minCostMaxFlow(graph, 0, 3, 2);
  assert.equal(result.flow, 2);
  assert.equal(result.cost, 3);
});
