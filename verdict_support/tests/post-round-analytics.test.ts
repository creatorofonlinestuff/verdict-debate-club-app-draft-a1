import assert from 'node:assert/strict';
import { test } from 'node:test';
import { clashBreakdown, divergenceAvailable, judgeDivergence, speakerPacing, type AnalyticsCard } from '../src/lib/analytics/postRound.ts';

const card = (overrides: Partial<AnalyticsCard> & { id: string }): AnalyticsCard => ({
  segmentIndex: 0,
  side: 'proposition',
  status: 'open',
  parentId: null,
  ...overrides,
});

test('clash breakdown is empty for an empty flow', () => {
  assert.deepEqual(clashBreakdown([]), []);
});

test('clash depth weights a dropped extension above a dropped root', () => {
  const rows = clashBreakdown([
    card({ id: 'root', status: 'dropped' }),
    card({ id: 'child', parentId: 'root', status: 'dropped' }),
    card({ id: 'grandchild', parentId: 'child', status: 'dropped' }),
  ]);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].dropped, 3);
  assert.equal(rows[0].weightedDrops, 1 + 2 + 3);
  assert.equal(rows[0].maxDepth, 2);
});

test('extended cards are counted separately from drops and contested cards need a response', () => {
  const rows = clashBreakdown([
    card({ id: 'a', status: 'extended' }),
    card({ id: 'b', status: 'open' }),
    card({ id: 'answer', parentId: 'b', status: 'answered' }),
    card({ id: 'c', status: 'open' }),
  ]);
  assert.equal(rows[0].extended, 1);
  assert.equal(rows[0].weightedExtensions, 1);
  assert.equal(rows[0].contested, 1, 'only the answered-but-open card is contested');
});

test('a cyclic parent chain terminates instead of recursing forever', () => {
  const rows = clashBreakdown([
    card({ id: 'a', parentId: 'b', status: 'dropped' }),
    card({ id: 'b', parentId: 'a', status: 'dropped' }),
  ]);
  assert.equal(rows[0].dropped, 2);
  assert.equal(rows[0].maxDepth, 0, 'a cycle has no meaningful clash depth');
});

test('clash rows group by speech column and side, in round order', () => {
  const rows = clashBreakdown([
    card({ id: 'a', segmentIndex: 2, side: 'opposition' }),
    card({ id: 'b', segmentIndex: 1, side: 'proposition' }),
    card({ id: 'c', segmentIndex: 1, side: 'proposition' }),
  ]);
  assert.deepEqual(rows.map(row => `${row.segmentIndex}:${row.side}`), ['1:proposition', '2:opposition']);
  assert.equal(rows[0].dropped + rows[0].extended + rows[0].contested, 0);
});

test('pacing derives WPM, filler density, utilisation and responsiveness from real text', () => {
  const rows = speakerPacing([
    { segmentIndex: 0, speaker: 'Prop One', side: 'proposition', transcript: 'Climate adaptation protects coastal cities from rising seas', durationSeconds: 60, capSeconds: 480 },
    { segmentIndex: 1, speaker: 'Opp One', side: 'opposition', transcript: 'Um, the coastal cities argument ignores, like, the cost of adaptation', durationSeconds: 120, capSeconds: 240 },
  ]);
  assert.equal(rows[0].wpm, 8);
  assert.equal(rows[0].fillerDensity, 0);
  assert.equal(rows[0].utilization, 0.125);
  assert.equal(rows[0].responsiveness, 0, 'the first speech has nothing to respond to');
  assert.ok(rows[1].fillerDensity > 0);
  assert.ok(rows[1].responsiveness > 0, 'shared coastal/adaptation vocabulary is a response signal');
});

test('pacing is total for zero-duration and zero-cap speeches', () => {
  const [row] = speakerPacing([{ segmentIndex: 0, speaker: '', side: 'neutral', transcript: '', durationSeconds: 0, capSeconds: 0 }]);
  assert.deepEqual({ wpm: row.wpm, fillerDensity: row.fillerDensity, utilization: row.utilization, responsiveness: row.responsiveness }, { wpm: 0, fillerDensity: 0, utilization: 0, responsiveness: 0 });
  assert.deepEqual(speakerPacing([]), []);
});

test('utilisation is clamped when a speech runs deep into overtime', () => {
  const [row] = speakerPacing([{ segmentIndex: 0, speaker: 'Long', side: 'proposition', transcript: 'word '.repeat(100), durationSeconds: 900, capSeconds: 300 }]);
  assert.equal(row.utilization, 1.5);
});

test('judge divergence is unavailable until every ballot is released', () => {
  const chair = { judgeLabel: 'Chair', role: 'chair' as const, ranks: { a: 1, b: 2 }, points: { a: 80, b: 78 }, released: true };
  const wing = { judgeLabel: 'Wing', role: 'wing' as const, ranks: { a: 2, b: 1 }, points: { a: 79, b: 79 }, released: false };
  assert.equal(judgeDivergence([chair, wing]), null);
  assert.equal(divergenceAvailable([chair, wing]), false);
  assert.equal(judgeDivergence([chair]), null, 'a single ballot is not a panel');
});

test('released panel ballots report rank and point spread without hiding outliers', () => {
  const result = judgeDivergence([
    { judgeLabel: 'Chair', role: 'chair', ranks: { a: 1, b: 2 }, points: { a: 80, b: 78 }, released: true },
    { judgeLabel: 'Wing 1', role: 'wing', ranks: { a: 2, b: 1 }, points: { a: 79, b: 79 }, released: true },
    { judgeLabel: 'Wing 2', role: 'wing', ranks: { a: 1, b: 2 }, points: { a: 81, b: 77 }, released: true },
  ]);
  assert.ok(result);
  assert.deepEqual(result.judges, ['Chair', 'Wing 1', 'Wing 2']);
  assert.equal(result.rows.length, 2);
  assert.equal(result.rows[0].rankSpread, 1);
  assert.equal(result.rows[0].pointSpread, 2);
  assert.equal(result.meanRankSpread, 1);
  assert.equal(divergenceAvailable([{ judgeLabel: 'A', role: 'chair', ranks: {}, points: {}, released: true }, { judgeLabel: 'B', role: 'wing', ranks: {}, points: {}, released: true }]), true);
});
