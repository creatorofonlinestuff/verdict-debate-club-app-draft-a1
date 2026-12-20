import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  ballotsToHtml, ballotsToJson, ballotsToMarkdown, calibrationToMarkdown, copyToClipboard, downloadTextFile,
  leaderboardToCsv, leaderboardToMarkdown, toJson, type ExportableBallot,
} from '../src/lib/exports.ts';
import { estimateFacets } from '../src/lib/models/mfrm.ts';
import { buildWhipDrill, generateLivePois, weakestLink } from '../src/lib/models/sparring.ts';

const ballot: ExportableBallot = {
  room: 3,
  judge: 'A. Judge',
  proposition: 'Alpha',
  opposition: 'Beta',
  motion: 'This House would ban phones in schools',
  scores: [{ speaker: 'A1', content: 25, style: 24, strategy: 12, total: 61 }, { speaker: 'B1', content: 26, style: 25, strategy: 13, total: 64 }],
  rfd: 'Proposition won on the enforcement mechanism.',
  bestSpeaker: 'B1',
  teamPoints: { proposition: 1, opposition: 2 },
};

test('ballot markdown carries the room, table rows and RFD', () => {
  const markdown = ballotsToMarkdown([ballot], { tournament: 'Winter Cup', round: 2 });
  assert.match(markdown, /# Adjudicator ballots - Winter Cup/);
  assert.match(markdown, /## Room 3 · Round 2/);
  assert.match(markdown, /\| A1 \| 25 \| 24 \| 12 \| 61 \|/);
  assert.match(markdown, /Reason for decision.*enforcement mechanism/);
});

test('printable HTML ballots escape content and include every room', () => {
  const html = ballotsToHtml([ballot], { tournament: 'Winter <Cup>' });
  assert.match(html, /<!doctype html>/);
  assert.match(html, /Room 3/);
  assert.match(html, /Winter &lt;Cup&gt;/);
  assert.match(html, /Reason for decision/);
});

test('ballot JSON is a versioned, parseable export', () => {
  const parsed = JSON.parse(ballotsToJson([ballot], { tournament: 'Winter Cup' })) as { version: number; ballots: ExportableBallot[] };
  assert.equal(parsed.version, 1);
  assert.equal(parsed.ballots.length, 1);
  assert.equal(parsed.ballots[0].room, 3);
});

test('calibration and leaderboard exports include every row', () => {
  const facets = estimateFacets([
    { judge: 'strict', speaker: 's1', score: 70 }, { judge: 'strict', speaker: 's2', score: 72 },
    { judge: 'lenient', speaker: 's1', score: 80 }, { judge: 'lenient', speaker: 's2', score: 82 },
  ]);
  const calibration = calibrationToMarkdown(facets);
  assert.match(calibration, /strict/);
  assert.match(calibration, /lenient/);
  const rows = [{ team: 'Alpha, "A"', rating: 1601.2, deviation: 80.4, wins: 3, losses: 1, draws: 0 }];
  assert.match(leaderboardToMarkdown(rows), /1601/);
  assert.equal(leaderboardToCsv(rows).split('\n')[1], '"Alpha, ""A""",1601,80,3,0,1');
});

test('browser-only helpers fail safely outside a browser', async () => {
  assert.equal(downloadTextFile('x.json', '{}', 'application/json'), false);
  assert.equal(await copyToClipboard('hello'), false);
  assert.equal(toJson({ ok: true }), '{\n  "ok": true\n}');
});

test('weakest link picks the vague sentence over a mechanism-rich one', () => {
  const result = weakestLink('Phones are clearly bad for everyone. Because sleep improves when screens stop, students focus more in class.');
  assert.ok(result);
  assert.match(result!.sentence, /clearly bad/);
  assert.match(result!.reason, /mechanism|stakeholder|link/);
});

test('live POIs target the weakest links with usable questions', () => {
  const pois = generateLivePois('We should ban phones because distraction is real. Everyone knows phones are bad. Sleep quality falls when screens stay on at night.', 2);
  assert.equal(pois.length, 2);
  assert.ok(pois.every(poi => poi.question.includes('"') && poi.at > 0));
  assert.ok(pois[0].target.length > 10);
});

test('whip drill turns unanswered claims into rebuttal cards', () => {
  const drills = buildWhipDrill('Phones reduce sleep quality for teenagers. Our opponents defend freedom of expression. The judge should weigh concentration carefully.', 'proposition');
  assert.ok(drills.length >= 1);
  assert.match(drills[0].dropped, /sleep/);
  assert.ok(drills[0].claim && drills[0].warrant && drills[0].impact);
  assert.match(drills[0].whipLine, /Extend|extend/);
});
