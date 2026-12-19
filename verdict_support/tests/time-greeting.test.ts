import assert from 'node:assert/strict';
import { test } from 'node:test';
import { dayPartOf, daysSinceDate, greetingFor, isSameLocalDay } from '../src/lib/time-greeting.ts';

const at = (hour: number, minute = 0): Date => new Date(2026, 11, 19, hour, minute, 0);

test('day parts cover every hour without gaps', () => {
  assert.deepEqual([0, 4, 5, 7, 10, 11, 13, 14, 17, 18, 21, 22, 23].map(hour => dayPartOf(hour)), [
    'late-night', 'late-night', 'early-morning', 'morning', 'morning', 'midday', 'midday',
    'afternoon', 'afternoon', 'evening', 'evening', 'night', 'night',
  ]);
  assert.equal(dayPartOf(Number.NaN), 'afternoon');
  assert.equal(dayPartOf(25), 'afternoon');
});

test('the greeting adapts its opening to the time of day and the learner', () => {
  assert.equal(greetingFor({ now: at(8), displayName: 'Riley Morgan' }).salutation, 'Good morning, Riley.');
  assert.equal(greetingFor({ now: at(16), displayName: 'Riley' }).salutation, 'Good afternoon, Riley.');
  assert.equal(greetingFor({ now: at(19), displayName: 'Riley' }).salutation, 'Good evening, Riley.');
  assert.equal(greetingFor({ now: at(2), displayName: 'Riley' }).salutation, 'Still awake, Riley.');
  assert.equal(greetingFor({ now: at(2) }).salutation, 'Still awake.');
});

test('an active goal outranks a skill focus in the detail line', () => {
  const withGoal = greetingFor({ now: at(9), displayName: 'Riley', activeGoal: 'Structure my rebuttals', skillFocus: 'Rebuttal' });
  assert.match(withGoal.detail, /Structure my rebuttals/);
  const withSkill = greetingFor({ now: at(9), displayName: 'Riley', skillFocus: 'Rebuttal' });
  assert.match(withSkill.detail, /Rebuttal/);
  const plain = greetingFor({ now: at(9) });
  assert.match(plain.detail, /noticing what you are learning/);
});

test('the prompt reflects practice recency', () => {
  assert.match(greetingFor({ now: at(9), debatesToday: 1 }).prompt, /already practised today/);
  assert.match(greetingFor({ now: at(9), lastPracticeDaysAgo: null }).prompt, /first debate/);
  assert.match(greetingFor({ now: at(9), lastPracticeDaysAgo: 9 }).prompt, /9 days/);
  assert.match(greetingFor({ now: at(9), lastPracticeDaysAgo: 4 }).prompt, /4 days/);
  assert.match(greetingFor({ now: at(9), lastPracticeDaysAgo: 1 }).prompt, /fifteen focused minutes/);
});

test('headlines stay stable within a day and rotate across days', () => {
  const first = greetingFor({ now: at(9) }).headline;
  assert.equal(greetingFor({ now: at(10, 30) }).headline, first, 'same day part, same headline');
  const seen = new Set<string>();
  for (let day = 1; day <= 6; day += 1) seen.add(greetingFor({ now: new Date(2026, 11, day, 9) }).headline);
  assert.ok(seen.size > 1, 'headlines should vary across days');
});

test('relative day maths is timezone-safe around stored dates', () => {
  const now = new Date(2026, 11, 19, 0, 30);
  assert.equal(daysSinceDate('2026-12-19', now), 0);
  assert.equal(daysSinceDate('2026-12-16T23:45:00.000Z', now), 3);
  assert.equal(daysSinceDate('not a date', now), null);
  assert.equal(isSameLocalDay('2026-12-19', now), true);
  assert.equal(isSameLocalDay('2026-12-18', now), false);
});
