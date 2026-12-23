import assert from 'node:assert/strict';
import { test } from 'node:test';
import { validateAndApplyFlowRefinement as validateTs } from '../src/lib/debateMath/flowRefinerValidator.ts';
import { resolveFlowRefinement as resolveTs, sanitizeFlowRefineRequest as sanitizeTs } from '../src/lib/debateMath/flowRefineHandler.ts';
import {
  resolveFlowRefinement as resolveShared,
  sanitizeFlowRefineRequest as sanitizeShared,
  validateAndApplyFlowRefinement as validateShared,
} from '../shared/flow-refine.mjs';
import type { DebateFlowEdge, DebateFlowNode } from '../src/lib/debateMath/types.ts';

// The API imports shared/flow-refine.mjs (plain JS) while the browser and its
// tests use the TypeScript wrappers. These fixtures pin both to the same answer.

const nodes: DebateFlowNode[] = [
  { id: 'pm1', seatId: 'seat-pm', teamId: 'og', side: 'proposition', speechIndex: 0, kind: 'claim', text: 'AI tutors widen access', confidence: 0.7 },
  { id: 'lo1', seatId: 'seat-lo', teamId: 'oo', side: 'opposition', speechIndex: 1, kind: 'rebuttal', text: 'Costs fall on rural districts', confidence: 0.8 },
];
const edges: DebateFlowEdge[] = [{ id: 'e1', fromNodeId: 'lo1', toNodeId: 'pm1', kind: 'rebuts', weight: 0.9 }];

const payload = {
  refinedNodes: [
    { id: 'pm1', kind: 'warrant', text: 'Mechanism: scarce specialists are replaced', confidence: 0.93 },
    { id: 'invented', kind: 'impact', text: 'Hallucinated', confidence: 0.99 },
    { id: 'lo1', confidence: 99 },
  ],
  refinedEdges: [
    { fromNodeId: 'lo1', toNodeId: 'pm1', kind: 'weighs_against', weight: 0.5 },
    { fromNodeId: 'pm1', toNodeId: 'lo1', kind: 'rebuts' },
    { fromNodeId: 'lo1', toNodeId: 'ghost', kind: 'rebuts' },
  ],
};

test('the shared validator and the browser validator agree on a hostile payload', () => {
  assert.deepEqual(validateShared(nodes, edges, payload), validateTs(nodes, edges, payload));
});

test('the shared and browser sanitisers agree on junk', () => {
  const junk = { motion: '  A motion  ', baselineNodes: [nodes[0], null, { id: 'broken' }, { ...nodes[1], confidence: 99, speechIndex: -2 }], baselineEdges: [edges[0], { id: 'e2', fromNodeId: 'pm1', toNodeId: 'ghost', kind: 'rebuts' }] };
  assert.deepEqual(sanitizeShared(junk), sanitizeTs(junk));
});

test('the shared and browser handlers agree on a valid refinement', async () => {
  const request = { motion: 'This House would tutor', baselineNodes: nodes, baselineEdges: edges };
  const invoke = async () => ({ provider: 'gemini', refinement: JSON.stringify(payload) });
  assert.deepEqual(await resolveShared(request, invoke, 500), await resolveTs(request, invoke, 500));
});

test('the shared and browser handlers agree on a provider failure', async () => {
  const request = { motion: 'This House would tutor', baselineNodes: nodes, baselineEdges: edges };
  const invoke = async () => { throw new Error('402 sk-secret'); };
  assert.deepEqual(await resolveShared(request, invoke, 500), await resolveTs(request, invoke, 500));
});
