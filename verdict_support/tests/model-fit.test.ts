import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const script = path.resolve(here, '../python/model_fit.py');

type FitRow = { name: string; score: number; reason: string };
type FitResult = { best: string | null; ranking: FitRow[]; method: string };

function runFit(payload: unknown): FitResult | null {
  for (const command of ['python', 'python3']) {
    const result = spawnSync(command, [script], { input: JSON.stringify(payload), encoding: 'utf8', timeout: 10_000 });
    if (result.error) continue;
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout) as FitResult;
  }
  return null;
}

const probe = runFit({ task: 'motion-generate', models: [] });
const skip = probe === null;
const models = [
  { name: 'Gemini', model: 'gemini-2.5-flash' },
  { name: 'Mistral', model: 'mistral-small-latest' },
  { name: 'OpenAI', model: 'gpt-4o' },
  { name: 'Other', model: 'mystery-model-v1' },
];

test('model fit ranks every configured provider with bounded scores', { skip }, () => {
  const result = runFit({ task: 'motion-generate', models, promptChars: 4200 });
  assert.ok(result);
  assert.equal(result.method, 'heuristic-profile');
  assert.equal(result.ranking.length, models.length);
  assert.deepEqual(new Set(result.ranking.map(row => row.name)), new Set(models.map(entry => entry.name)));
  assert.equal(result.best, result.ranking[0].name);
  const scores = result.ranking.map(row => row.score);
  assert.deepEqual(scores, [...scores].sort((a, b) => b - a));
  for (const score of scores) assert.ok(score >= 0 && score <= 1, `score ${score} out of range`);
  for (const row of result.ranking) assert.ok(row.reason.length > 0, `${row.name} needs a reason`);
});

test('model fit handles empty and malformed model lists', { skip }, () => {
  assert.deepEqual(runFit({ task: 'coach', models: [] })?.ranking, []);
  assert.equal(runFit({ task: 'coach', models: [] })?.best, null);
  assert.deepEqual(runFit({ models: ['nope', 42, null] })?.ranking, []);
});

test('model fit matches the task: speed matters for short JSON work, nuance for long coaching', { skip }, () => {
  const shortJson = runFit({ task: 'palette', models, promptChars: 500 });
  const names = shortJson?.ranking.map(row => row.name) ?? [];
  assert.ok(names.indexOf('Mistral') < names.indexOf('OpenAI'), `expected the small fast model first, got ${names.join(', ')}`);
  const longCoach = runFit({ task: 'coach', models, promptChars: 9000 });
  const coachNames = longCoach?.ranking.map(row => row.name) ?? [];
  assert.ok(coachNames.indexOf('OpenAI') < coachNames.indexOf('Mistral'), `expected the nuanced model first, got ${coachNames.join(', ')}`);
});
