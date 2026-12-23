// Bounded AI flow refinement.
//
// The deterministic extractor is the source of truth. A model may only reword
// or re-classify existing units and adjust their confidence; the validator
// strips anything else. A provider timeout, quota error or malformed JSON
// always resolves to the deterministic baseline with HTTP 200 - the room never
// waits on a model to keep flowing.

import type { DebateFlowEdge, DebateFlowNode, FlowUnitKind } from './types';
import { validateAndApplyFlowRefinement, type RawAiFlowRefinement } from './flowRefinerValidator';

export type FlowRefineRequest = { motion?: unknown; baselineNodes?: unknown; baselineEdges?: unknown };

export type FlowRefineResponse = {
  ok: true;
  source: 'ai-refined' | 'deterministic-fallback';
  provider: string;
  nodes: DebateFlowNode[];
  edges: DebateFlowEdge[];
  audit: { rejectedNodeCount: number; rejectedEdgeCount: number };
};

export type MultiProviderFlowInvoker = (params: {
  motion: string;
  nodes: readonly DebateFlowNode[];
  edges: readonly DebateFlowEdge[];
  signal: AbortSignal;
}) => Promise<{ provider: string; refinement: RawAiFlowRefinement | string }>;

const KIND: readonly FlowUnitKind[] = ['claim', 'warrant', 'impact', 'rebuttal', 'poi', 'weighing'];
const SIDES = ['proposition', 'opposition'] as const;
const EDGE_KINDS = ['rebuts', 'weighs_against', 'concedes', 'supports'] as const;

const text = (value: unknown, max: number): string => (typeof value === 'string' ? value.trim().slice(0, max) : '');
const finite = (value: unknown, fallback: number): number => (Number.isFinite(Number(value)) ? Number(value) : fallback);
const clamp = (value: number, min: number, max: number): number => Math.max(min, Math.min(max, value));

/** Clamp a room payload before it reaches a prompt or a validator. */
export function sanitizeFlowRefineRequest(raw: unknown): { motion: string; nodes: DebateFlowNode[]; edges: DebateFlowEdge[] } {
  const body = (raw && typeof raw === 'object' ? raw : {}) as FlowRefineRequest;
  const motion = text(body.motion, 400) || 'Debate motion';
  const nodes: DebateFlowNode[] = [];
  for (const item of (Array.isArray(body.baselineNodes) ? body.baselineNodes : []).slice(0, 160)) {
    if (!item || typeof item !== 'object') continue;
    const node = item as Partial<DebateFlowNode>;
    const id = text(node.id, 96);
    const seatId = text(node.seatId, 64);
    const teamId = text(node.teamId, 64);
    const kind = KIND.includes(node.kind as FlowUnitKind) ? node.kind as FlowUnitKind : 'claim';
    const side = SIDES.includes(node.side as typeof SIDES[number]) ? node.side as DebateFlowNode['side'] : 'proposition';
    const bodyText = text(node.text, 800);
    if (!id || !seatId || !teamId || !bodyText) continue;
    nodes.push({
      id, seatId, teamId, side, kind, text: bodyText,
      speechIndex: clamp(Math.floor(finite(node.speechIndex, 0)), 0, 20),
      confidence: clamp(finite(node.confidence, 0.75), 0.05, 1),
      ...(node.isJudgeTaggedNewMatter === true ? { isJudgeTaggedNewMatter: true } : {}),
      ...(node.poiAccepted === true ? { poiAccepted: true } : {}),
    });
  }
  const known = new Set(nodes.map(node => node.id));
  const edges: DebateFlowEdge[] = [];
  for (const item of (Array.isArray(body.baselineEdges) ? body.baselineEdges : []).slice(0, 320)) {
    if (!item || typeof item !== 'object') continue;
    const edge = item as Partial<DebateFlowEdge>;
    const id = text(edge.id, 96);
    const fromNodeId = text(edge.fromNodeId, 96);
    const toNodeId = text(edge.toNodeId, 96);
    const kind = EDGE_KINDS.includes(edge.kind as typeof EDGE_KINDS[number]) ? edge.kind as DebateFlowEdge['kind'] : null;
    if (!id || !kind || !known.has(fromNodeId) || !known.has(toNodeId) || fromNodeId === toNodeId) continue;
    edges.push({ id, fromNodeId, toNodeId, kind, weight: clamp(finite(edge.weight, 1), 0.1, 1) });
  }
  return { motion, nodes, edges };
}

/** Parse a model reply that may be wrapped in a markdown code fence. */
export function parseFlowRefinement(raw: RawAiFlowRefinement | string): RawAiFlowRefinement {
  if (raw && typeof raw === 'object') return raw;
  if (typeof raw !== 'string') return {};
  try {
    const cleaned = raw.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '');
    const parsed: unknown = JSON.parse(cleaned);
    return parsed && typeof parsed === 'object' ? parsed as RawAiFlowRefinement : {};
  } catch {
    return {};
  }
}

const fallback = (nodes: DebateFlowNode[], edges: DebateFlowEdge[]): FlowRefineResponse => ({
  ok: true,
  source: 'deterministic-fallback',
  provider: 'speech-to-flow-deterministic',
  nodes,
  edges,
  audit: { rejectedNodeCount: 0, rejectedEdgeCount: 0 },
});

/**
 * Resolve one refinement request inside a hard deadline. The response is
 * always a complete node/edge set, never an error and never a partial graph.
 */
export async function resolveFlowRefinement(
  rawBody: unknown,
  invokeMultiProvider?: MultiProviderFlowInvoker,
  timeoutMs = 3200,
): Promise<FlowRefineResponse> {
  const { motion, nodes, edges } = sanitizeFlowRefineRequest(rawBody);
  if (!invokeMultiProvider || nodes.length === 0) return fallback(nodes, edges);

  const controller = new AbortController();
  const deadline = clamp(finite(timeoutMs, 3200), 250, 3400);
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(new Error('deadline'));
      }, deadline);
    });
    const result = await Promise.race([
      invokeMultiProvider({ motion, nodes, edges, signal: controller.signal }),
      timeout,
    ]);
    const refinement = parseFlowRefinement(result.refinement);
    // A reply with neither table is not a refinement: keep the baseline.
    if (!Array.isArray(refinement.refinedNodes) && !Array.isArray(refinement.refinedEdges)) return fallback(nodes, edges);
    const validated = validateAndApplyFlowRefinement(nodes, edges, refinement);
    return {
      ok: true,
      source: 'ai-refined',
      provider: text(result.provider, 40) || 'multi-provider-router',
      nodes: validated.nodes,
      edges: validated.edges,
      audit: { rejectedNodeCount: validated.rejectedNodeCount, rejectedEdgeCount: validated.rejectedEdgeCount },
    };
  } catch {
    // Timeout, provider error, quota or malformed JSON: deterministic baseline.
    return fallback(nodes, edges);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
