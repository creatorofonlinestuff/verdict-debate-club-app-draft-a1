import assert from 'node:assert/strict';
import { test } from 'node:test';
import { gradeDebateArgument } from '../src/lib/grading-client.ts';
import { encodeGradingStream, type RubricEvaluation } from '../src/lib/grading-stream.ts';

const evaluation: RubricEvaluation = {
  rubricHash: 'rubric-client',
  criteria: [
    { id: 'mechanism', score: 3.5, max: 5, band: 'secure', note: 'The warrant names the actor and the effect.' },
    { id: 'impact', score: 4, max: 5, band: 'secure', note: 'The magnitude is bounded.' },
    { id: 'clash', score: 3, max: 5, band: 'developing', note: 'One extension is dropped.' },
  ],
  overall: 70,
  confidence: 0.8,
};

const fetchReturning = (body: string, contentType: string, status = 200): typeof fetch =>
  (async () => new Response(body, { status, headers: { 'content-type': contentType } })) as typeof fetch;

test('the client consumes a streamed NDJSON grade', async () => {
  const lines = encodeGradingStream(evaluation, { steps: 3, at: 0 });
  const seen: string[] = [];
  const result = await gradeDebateArgument({ motion: 'This House would test', response: 'Because it fails, we should stop.' }, {
    fetchImpl: fetchReturning(`${lines.join('\n')}\n`, 'application/x-ndjson; charset=utf-8'),
    onEvent: event => seen.push(event.type),
  });
  assert.equal(result.transport, 'ndjson');
  assert.equal(result.events[0].type, 'meta');
  assert.equal(result.final?.type, 'done');
  assert.ok(seen.includes('update'));
  assert.ok(seen.includes('done'));
});

test('the client falls back to one JSON grade', async () => {
  const result = await gradeDebateArgument({ motion: 'M', response: 'R' }, {
    fetchImpl: fetchReturning(JSON.stringify({ grade: { criteria: [{ id: 'c1', score: 3 }] }, provider: 'Offline' }), 'application/json'),
  });
  assert.equal(result.transport, 'json');
  assert.deepEqual(result.grade, { criteria: [{ id: 'c1', score: 3 }] });
  assert.equal(result.final, null);
});

test('a grader error surfaces the server message', async () => {
  await assert.rejects(
    gradeDebateArgument({ motion: 'M', response: 'R' }, {
      fetchImpl: fetchReturning(JSON.stringify({ error: 'Too many grading requests.' }), 'application/json', 429),
    }),
    /Too many grading requests/,
  );
});
