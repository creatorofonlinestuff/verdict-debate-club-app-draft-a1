import assert from 'node:assert/strict';
import { test } from 'node:test';
import { resolveFlowRefinement, sanitizeFlowRefineRequest } from '../src/lib/debateMath/flowRefineHandler.ts';
import type { DebateFlowEdge, DebateFlowNode } from '../src/lib/debateMath/types.ts';

const pm: DebateFlowNode = {
  id: 'node_pm_1', seatId: 'seat_pm', teamId: 'team_og', side: 'proposition', speechIndex: 0,
  kind: 'claim', text: 'Domestic battery factories prevent supply chain bottlenecks.', confidence: 0.76,
};
const lo: DebateFlowNode = {
  id: 'node_lo_1', seatId: 'seat_lo', teamId: 'team_oo', side: 'opposition', speechIndex: 1,
  kind: 'rebuttal', text: 'Subsidies distort capital allocation toward obsolete chemistries.', confidence: 0.81,
};
const edge: DebateFlowEdge = { id: 'edge_1', fromNodeId: 'node_lo_1', toNodeId: 'node_pm_1', kind: 'rebuts', weight: 0.9 };
const request = { motion: 'This House would subsidise grid batteries', baselineNodes: [pm, lo], baselineEdges: [edge] };

test('a valid refinement applies while hallucinated ids and acausal edges are stripped', async () => {
  const result = await resolveFlowRefinement(request, async () => ({
    provider: 'gemini',
    refinement: JSON.stringify({
      refinedNodes: [
        { id: 'node_pm_1', kind: 'warrant', text: 'Domestic manufacturing insulates grid transitions from chokepoints.', confidence: 0.93 },
        { id: 'invented_404', kind: 'impact', text: 'Hallucinated.', confidence: 0.99 },
      ],
      refinedEdges: [
        { fromNodeId: 'node_pm_1', toNodeId: 'node_lo_1', kind: 'rebuts' },
        { fromNodeId: 'node_lo_1', toNodeId: 'missing', kind: 'rebuts' },
      ],
    }),
  }));
  assert.equal(result.source, 'ai-refined');
  assert.equal(result.provider, 'gemini');
  assert.equal(result.nodes.length, 2);
  assert.equal(result.nodes.find(node => node.id === 'node_pm_1')?.kind, 'warrant');
  assert.equal(result.nodes.find(node => node.id === 'node_pm_1')?.confidence, 0.93);
  assert.equal(result.audit.rejectedNodeCount, 1);
  assert.equal(result.audit.rejectedEdgeCount, 2);
});

test('a provider that ignores the deadline still falls back in bounded time', async () => {
  const started = Date.now();
  const result = await resolveFlowRefinement(request, async ({ signal }) => new Promise((_resolve, reject) => {
    signal.addEventListener('abort', () => reject(new Error('aborted')));
  }), 250);
  assert.ok(Date.now() - started < 2_000);
  assert.equal(result.source, 'deterministic-fallback');
  assert.deepEqual(result.nodes, [pm, lo]);
  assert.deepEqual(result.edges, [edge]);
});

test('provider errors and malformed JSON degrade without leaking their message', async () => {
  const failed = await resolveFlowRefinement(request, async () => { throw new Error('402 Payment Required: Bearer sk-secret-provider-token'); });
  assert.equal(failed.source, 'deterministic-fallback');
  assert.doesNotMatch(JSON.stringify(failed), /402|sk-secret/);

  const malformed = await resolveFlowRefinement(request, async () => ({ provider: 'openai', refinement: '```json\n{not json```' }));
  assert.equal(malformed.source, 'deterministic-fallback');
  assert.equal(malformed.nodes.length, 2);
});

test('the request sanitiser drops malformed nodes and dangling edges before any prompt', () => {
  const clean = sanitizeFlowRefineRequest({
    motion: '  A motion  ',
    baselineNodes: [pm, { id: 'broken' }, null, 42, { ...lo, confidence: 99, speechIndex: -3 }],
    baselineEdges: [edge, { id: 'e2', fromNodeId: 'node_pm_1', toNodeId: 'ghost', kind: 'rebuts' }],
  });
  assert.equal(clean.motion, 'A motion');
  assert.equal(clean.nodes.length, 2);
  assert.equal(clean.nodes[1].confidence, 1);
  assert.equal(clean.nodes[1].speechIndex, 0);
  assert.deepEqual(clean.edges, [edge]);
});
