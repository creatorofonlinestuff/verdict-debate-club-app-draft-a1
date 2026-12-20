import assert from 'node:assert/strict';
import { test } from 'node:test';
import { breakPacketToMarkdown, feedbackPacketToMarkdown } from '../src/lib/exports.ts';
import { estimateFacets } from '../src/lib/models/mfrm.ts';
import type { TeamStanding } from '../src/lib/tournament.ts';

test('the break packet marks the break line and the bubble team', () => {
  const standings: TeamStanding[] = Array.from({ length: 10 }, (_, index) => ({
    team: `t${index}`, name: `Team ${index}`,
    wins: 5 - Math.floor(index / 2), points: 300 - index * 3, rankSum: 10 + index, ballots: 3, opponents: [],
  }));
  const packet = breakPacketToMarkdown(standings, { tournament: 'Test Cup', round: 4, breakSize: 4, generatedAt: '2026-12-20T00:00:00Z' });
  assert.match(packet, /# Break packet - Test Cup/);
  assert.match(packet, /\| 1 \| Team 0 \|/);
  assert.match(packet, /IN/);
  assert.match(packet, /Bubble/);
  assert.match(packet, /Bubble team:\*\* Team 4/);
  assert.match(packet, /Tie-breaks in order/);
});

test('the feedback packet carries a coaching note per judge', () => {
  const facets = estimateFacets([
    { judge: 'strict', speaker: 's1', score: 70 }, { judge: 'strict', speaker: 's2', score: 72 },
    { judge: 'lenient', speaker: 's1', score: 80 }, { judge: 'lenient', speaker: 's2', score: 82 },
  ]);
  const packet = feedbackPacketToMarkdown(facets, { tournament: 'Test Cup', generatedAt: '2026-12-20T00:00:00Z' });
  assert.match(packet, /# Adjudicator feedback packet - Test Cup/);
  assert.match(packet, /\| Judge \| Severity/);
  assert.match(packet, /Coaching note/);
  assert.match(packet, /strict/);
  assert.match(packet, /lenient/);
});
