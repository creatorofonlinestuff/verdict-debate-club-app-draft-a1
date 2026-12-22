import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  buildCoachPrompt, clampSpeakerScore, deterministicRebuttal, deterministicRfd, deterministicSparring,
  finishCoachTurn, labelFlowNodes, mergeHybridRfd, normalizeCoachRequest, normalizeFlowNodes,
  parseCoachReply, prepareCoachTurn, speakerScoreBounds, unknownCitations,
} from '../shared/debate-coach.mjs';
import { askAi } from '../api/_lib/ai.ts';
import { handleRequest } from '../api/_lib/routes.ts';
import type { ApiRequest } from '../api/_lib/core.ts';

const nodes = [
  { id: 'n1', side: 'proposition', kind: 'argument', claim: 'Banning single-use plastics reduces ocean waste', warrant: 'Because alternatives exist', impact: 'Millions of marine animals are harmed', segmentIndex: 0 },
  { id: 'n2', side: 'opposition', kind: 'rebuttal', claim: 'The ban shifts cost to poor consumers', warrant: 'Prices rise for packaged goods', impact: 'Regressive burden on families', status: 'dropped', segmentIndex: 1 },
  { id: 'n3', side: 'opposition', kind: 'weighing', claim: 'Even if waste falls, the timeframe is decades', impact: 'Long-term benefit', segmentIndex: 1 },
];

const input = (overrides: Record<string, unknown> = {}) => ({
  mode: 'sparring', motion: 'This House would ban single-use plastics', side: 'proposition', formatId: 'bp',
  nodes, focusNodeId: '', message: '', transcript: '', history: [], ...overrides,
});

const fakeResponse = () => {
  const state = { status: 0, body: undefined as unknown, headers: {} as Record<string, string> };
  const response = {
    status(code: number) { state.status = code; return response; },
    json(value: unknown) { state.body = value; },
    setHeader(name: string, value: string) { state.headers[name] = value; },
    end() {},
  };
  return { response, state };
};

const call = async (request: Partial<ApiRequest>, env: Record<string, string | undefined> = {}) => {
  const { response, state } = fakeResponse();
  await handleRequest({ method: 'GET', url: '/', headers: {}, ...request }, response, env);
  return state;
};

test('flow nodes are sanitised, deduplicated and capped', () => {
  assert.deepEqual(normalizeFlowNodes([{ claim: 'ab' }, { claim: 'A real argument', side: 'sideways', id: 'x!', status: 'nonsense' }]), [
    { id: 'x', side: 'neutral', kind: 'argument', claim: 'A real argument', warrant: '', impact: '', status: 'open', segmentIndex: 0 },
  ]);
  const many = normalizeFlowNodes(Array.from({ length: 60 }, (_, index) => ({ claim: `Argument number ${index}`, id: `id-${index}` })));
  assert.equal(many.length, 40);
  const labelled = labelFlowNodes([{ side: 'proposition' }, { side: 'opposition' }, { side: 'proposition' }]);
  assert.deepEqual(labelled.map(node => node.label), ['P1', 'O1', 'P2']);
});

test('requests are validated before any model or database work', () => {
  assert.equal(normalizeCoachRequest({ mode: 'sparring', motion: 'This House would test', nodes: [] }).ok, false);
  assert.equal(normalizeCoachRequest({ mode: 'nope', motion: 'This House would test', nodes }).ok, false);
  const rfd = normalizeCoachRequest({ mode: 'rfd', motion: 'This House would test', nodes: [], formatId: 'lincoln-douglas' });
  assert.equal(rfd.ok, true);
  assert.equal(rfd.input.formatId, 'ld');
});

test('the prompt is grounded only in the supplied flow', () => {
  const prepared = prepareCoachTurn(input({ message: 'Pressure my case' }));
  assert.equal(prepared.ok, true);
  const prompt = buildCoachPrompt(prepared.input);
  assert.match(prompt.systemInstruction, /Never invent an argument/);
  assert.match(prompt.conversation, /\[P1\]/);
  assert.match(prompt.conversation, /\[O1\]/);
  assert.doesNotMatch(prompt.conversation, /\[O9\]/);
  assert.match(prompt.conversation, /Pressure my case/);
});

test('the deterministic rebuttal is a specific three-step answer', () => {
  const reply = deterministicRebuttal(input({ mode: 'rebuttal', focusNodeId: 'n2' }));
  assert.ok(reply);
  assert.equal(reply.nodeId, 'n2');
  assert.match(reply.signpost, /\[O1\]/);
  assert.ok(reply.counterWarrant.length > 80);
  assert.ok(reply.empiricalExample.length > 40);
  assert.match(reply.empiricalExample, /Illustrative example/);
  assert.ok(reply.weighing.magnitude && reply.weighing.probability && reply.weighing.timeframe);
});

test('sparring presses dropped nodes and only targets real labels', () => {
  const reply = deterministicSparring(input());
  assert.ok(reply.clashes.length > 0);
  assert.ok(reply.droppedExploits.some((entry: { label: string }) => entry.label === 'O1'));
  const known = new Set(labelFlowNodes(nodes).map(node => node.label));
  for (const clash of reply.clashes) assert.ok(known.has(clash.label));
});

test('speaker scores never leave the format band', () => {
  assert.deepEqual(speakerScoreBounds('bp'), { min: 50, max: 100 });
  assert.equal(clampSpeakerScore(140, 'bp'), 100);
  assert.equal(clampSpeakerScore(-3, 'wsdc'), 60);
  assert.equal(clampSpeakerScore(29.6, 'pf'), 30);
  for (const formatId of ['bp', 'wsdc', 'pf', 'ld']) {
    const rfd = deterministicRfd(input({ mode: 'rfd', formatId }));
    const bounds = speakerScoreBounds(formatId);
    assert.ok(rfd.speakerScores.length > 0);
    for (const score of rfd.speakerScores) {
      assert.ok(score.points >= bounds.min && score.points <= bounds.max, `${formatId} ${score.points}`);
    }
  }
});

test('a model cannot cite a node that is not on the flow', () => {
  const labelled = labelFlowNodes(nodes);
  assert.deepEqual(unknownCitations('Answer [P1] and [X9]', labelled), ['X9']);
  const parsed = parseCoachReply('sparring', JSON.stringify({
    mode: 'sparring',
    clashes: [
      { nodeId: 'X9', counterClaim: 'Invented target', warrant: 'nope', impact: 'nope', poi: 'nope' },
      { nodeId: 'P1', counterClaim: 'Real target', warrant: 'warrant', impact: 'impact', poi: 'question' },
    ],
    pois: [{ nodeId: 'Z2', question: 'Who?' }],
    droppedExploits: [],
    nextMove: 'Answer the real point.',
  }), labelled);
  assert.ok(parsed);
  assert.equal(parsed.reply.clashes.length, 1);
  assert.equal(parsed.reply.clashes[0].nodeId, 'n1');
  assert.deepEqual(parsed.rejected, ['X9']);
  assert.equal(parsed.reply.pois.length, 0);
});

test('hybrid RFD keeps the deterministic decision and rejects stray citations', () => {
  const prepared = prepareCoachTurn(input({ mode: 'rfd' }));
  const base = deterministicRfd(prepared.input);
  const merged = mergeHybridRfd(prepared.input, {
    mode: 'rfd',
    clashSynthesis: [
      { nodeId: 'n1', paragraph: 'The proposition wins [P1] on mechanism.' },
      { nodeId: 'n2', paragraph: 'A fabricated [X9] citation must be rejected.' },
    ],
    nextArgument: { target: 't', rebuttal: 'r', weighing: 'w', poi: 'p' },
  });
  assert.equal(merged.hybrid, true);
  assert.equal(merged.winner, base.winner);
  assert.deepEqual(merged.dropped.map(entry => entry.nodeId), base.dropped.map(entry => entry.nodeId));
  assert.equal(merged.rfdParagraphs.filter(paragraph => paragraph.includes('[X9]')).length, 0);
  assert.ok(merged.rfdParagraphs.some(paragraph => paragraph.startsWith('[P1]')));
});

test('an unusable model reply degrades to the deterministic coach', () => {
  const prepared = prepareCoachTurn(input({ mode: 'rebuttal' }));
  const finished = finishCoachTurn(prepared.input, 'I cannot answer that.', 'Gemini');
  assert.equal(finished.offline, true);
  assert.equal(finished.degraded, true);
  assert.equal(finished.provider, 'deterministic');
  assert.ok(finished.counterWarrant.length > 0);
});

test('the /api/debate-coach route works without keys and validates the body', async () => {
  const offline = await call({ method: 'POST', url: '/api/debate-coach', body: input() }, {});
  assert.equal(offline.status, 200);
  const body = offline.body as { offline: boolean; clashes: unknown[]; provider: string };
  assert.equal(body.offline, true);
  assert.equal(body.provider, 'deterministic');
  assert.ok(body.clashes.length > 0);

  const invalid = await call({ method: 'POST', url: '/api/debate-coach', body: { mode: 'sparring', motion: 'This House would test', nodes: [] } }, {});
  assert.equal(invalid.status, 400);

  const rfd = await call({ method: 'POST', url: '/api/debate-coach', body: input({ mode: 'rfd', formatId: 'wsdc' }) }, {});
  assert.equal(rfd.status, 200);
  const rfdBody = rfd.body as { speakerScores: { points: number }[] };
  assert.ok(rfdBody.speakerScores.every(score => score.points >= 60 && score.points <= 80));
});

test('the multi-provider router fails over and reports the surviving provider', async () => {
  const originalFetch = globalThis.fetch;
  const calls: string[] = [];
  globalThis.fetch = (async (url: string | URL | Request) => {
    calls.push(String(url));
    if (calls.length === 1) throw new Error('Gemini is down');
    return new Response(JSON.stringify({ choices: [{ message: { content: 'OpenAI fallback reply' } }] }), { status: 200, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
  try {
    const result = await askAi({ systemInstruction: 'Be brief.', conversation: 'Hello' }, { GEMINI_API_KEY: 'gemini-key', OPENAI_API_KEY: 'openai-key' });
    assert.equal(result.provider, 'OpenAI');
    assert.equal(result.reply, 'OpenAI fallback reply');
    assert.equal(calls.length, 2);
    assert.match(calls[0], /generativelanguage/);
    assert.match(calls[1], /api\.openai\.com/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('when every provider fails the router throws a typed 502', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async () => { throw new Error('network down'); }) as typeof fetch;
  try {
    await assert.rejects(
      () => askAi({ systemInstruction: 'Be brief.', conversation: 'Hello' }, { GEMINI_API_KEY: 'gemini-key' }),
      (error: Error & { status?: number }) => error.status === 502 && /Gemini/.test(error.message),
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});
