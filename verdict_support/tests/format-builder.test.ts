import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  clampSegmentIndex,
  DEFAULT_DEBATE_RULES,
  describeFormat,
  formatFromJsonb,
  formatSlug,
  formatToJsonb,
  planRound,
  presetFormat,
  presetFormats,
  resolveFormat,
  segmentAtElapsed,
  segmentBellSchedule,
  validateCustomFormat,
} from '../src/lib/debate/formatBuilder.ts';

const goodFormat = {
  name: 'Friday Club Round',
  description: 'Fast classroom-style round',
  prepTimeSeconds: 180,
  teams: 2,
  speakersPerTeam: 2,
  segments: [
    { name: 'Opening', durationSeconds: 300, protectedTimeSeconds: 30, poiAllowed: true, poiCloseBeforeEndSeconds: 30, description: 'Case' },
    { name: 'Rebuttal', durationSeconds: 240, protectedTimeSeconds: 20, poiAllowed: true, poiCloseBeforeEndSeconds: 20 },
    { name: 'Reply', durationSeconds: 120, protectedTimeSeconds: 0, poiAllowed: false, poiCloseBeforeEndSeconds: 0 },
  ],
  rules: { ironPerson: false, replySpeeches: 1, graceSeconds: 10, prepPerTeam: true },
};

test('built-in formats convert into editable custom formats', () => {
  const bp = presetFormat('bp');
  assert.equal(bp.slug, 'bp');
  assert.equal(bp.segments.length, 6);
  assert.equal(bp.rules.replySpeeches, 0);
  const wsdc = presetFormat('wsdc');
  assert.equal(wsdc.segments.length, 8);
  assert.equal(wsdc.rules.replySpeeches, 2);
  const pf = presetFormat('pf');
  assert.equal(pf.segments.length, 11);
  const ld = presetFormat('ld');
  assert.equal(ld.segments.length, 7);
  assert.ok(presetFormats().length >= 5);
  assert.ok(presetFormats().some(format => format.slug === 'classroom'));
});

test('a valid custom format is normalized with defaults', () => {
  const result = validateCustomFormat(goodFormat);
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.format.slug, 'friday-club-round');
  assert.equal(result.format.id, 'friday-club-round');
  assert.equal(result.format.segments.length, 3);
  assert.equal(result.format.segments[1].description, '');
  assert.equal(result.format.rules.graceSeconds, 10);
  assert.equal(result.warnings.length, 0);
  assert.equal(formatSlug('  IB   MYP/DP! '), 'ib-myp-dp');
});

test('invalid formats return named errors instead of a partial object', () => {
  const empty = validateCustomFormat({});
  assert.equal(empty.ok, false);
  if (empty.ok) return;
  assert.ok(empty.errors.some(error => /name/.test(error)));
  assert.ok(empty.errors.some(error => /at least one speech/.test(error)));

  const badSegment = validateCustomFormat({
    name: 'Broken Round',
    segments: [{ name: 'X', durationSeconds: 120, protectedTimeSeconds: 90, poiAllowed: true, poiCloseBeforeEndSeconds: 40 }],
  });
  assert.equal(badSegment.ok, false);
  if (badSegment.ok) return;
  assert.ok(badSegment.errors.some(error => /half the speech/.test(error)));
  assert.ok(badSegment.errors.some(error => /leave speaking time/.test(error)));

  assert.equal(validateCustomFormat('not an object').ok, false);
  const tooMany = validateCustomFormat({ name: 'Long', segments: Array.from({ length: 25 }, (_, index) => ({ name: `Speech ${index}`, durationSeconds: 60 })) });
  assert.equal(tooMany.ok, false);
});

test('warnings flag unusual but legal formats', () => {
  const noPoi = validateCustomFormat({
    name: 'No POI Round',
    segments: [{ name: 'Speech', durationSeconds: 300, poiAllowed: false }],
    teams: 2,
  });
  assert.equal(noPoi.ok, true);
  if (!noPoi.ok) return;
  assert.ok(noPoi.warnings.some(warning => /POIs/.test(warning)));
  const replies = validateCustomFormat({
    name: 'Reply Round',
    segments: [{ name: 'Speech', durationSeconds: 300 }],
    rules: { replySpeeches: 2 },
  });
  assert.equal(replies.ok, true);
  if (!replies.ok) return;
  assert.ok(replies.warnings.some(warning => /Reply speeches/.test(warning)));
});

test('JSONB round-trips through objects and strings', () => {
  const result = validateCustomFormat(goodFormat);
  assert.equal(result.ok, true);
  if (!result.ok) return;
  const jsonb = formatToJsonb(result.format);
  assert.equal(JSON.stringify(jsonb).includes('undefined'), false);
  const fromObject = formatFromJsonb(jsonb);
  assert.equal(fromObject.ok, true);
  if (fromObject.ok) assert.deepEqual(fromObject.format, result.format);
  const fromString = formatFromJsonb(JSON.stringify(jsonb));
  assert.equal(fromString.ok, true);
  const broken = formatFromJsonb('{not json');
  assert.equal(broken.ok, false);
  if (!broken.ok) assert.match(broken.errors[0], /not valid JSON/);
  assert.equal(resolveFormat(jsonb).slug, 'friday-club-round');
  assert.equal(resolveFormat({ nonsense: true }, 'bp').slug, 'bp');
});

test('the bell schedule follows protected time, the final minute and grace', () => {
  const result = validateCustomFormat(goodFormat);
  assert.equal(result.ok, true);
  if (!result.ok) return;
  const opening = segmentBellSchedule(result.format, 0);
  assert.deepEqual(opening.map(cue => [cue.atSeconds, cue.kind]), [[30, 'protected-end'], [240, 'one-minute'], [300, 'time'], [310, 'grace-end']]);
  const reply = segmentBellSchedule(result.format, 2, 0);
  assert.deepEqual(reply.map(cue => [cue.atSeconds, cue.kind]), [[60, 'one-minute'], [120, 'time']]);
  const short = validateCustomFormat({ name: 'Short', segments: [{ name: 'One minute', durationSeconds: 60 }] });
  assert.equal(short.ok, true);
  if (short.ok) assert.deepEqual(segmentBellSchedule(short.format, 0, 0).map(cue => cue.kind), ['time']);
});

test('the round plan lays speeches end to end and finds the live segment', () => {
  const result = validateCustomFormat(goodFormat);
  assert.equal(result.ok, true);
  if (!result.ok) return;
  const plan = planRound(result.format);
  assert.deepEqual(plan.segments.map(segment => [segment.startSeconds, segment.endSeconds]), [[0, 300], [300, 540], [540, 660]]);
  assert.equal(plan.totalSpeechSeconds, 660);
  assert.equal(plan.totalPrepSeconds, 180);
  assert.equal(plan.totalSeconds, 840);
  assert.equal(segmentAtElapsed(plan, 0)?.name, 'Opening');
  assert.equal(segmentAtElapsed(plan, 300)?.name, 'Rebuttal');
  assert.equal(segmentAtElapsed(plan, 659)?.name, 'Reply');
  assert.equal(segmentAtElapsed(plan, 660), null);
  assert.equal(segmentAtElapsed(plan, -5)?.name, 'Opening');
});

test('defaults, descriptions and segment clamps are honest', () => {
  assert.deepEqual({ ...DEFAULT_DEBATE_RULES }, { ironPerson: false, replySpeeches: 0, graceSeconds: 15, prepPerTeam: true });
  const result = validateCustomFormat(goodFormat);
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.match(describeFormat(result.format), /Friday Club Round · 3 speeches · 11 min speaking · 3 min prep/);
  assert.equal(clampSegmentIndex(result.format, -10), 0);
  assert.equal(clampSegmentIndex(result.format, 99), 2);
  assert.equal(clampSegmentIndex(result.format, Number.NaN), 0);
});
