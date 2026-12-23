// Validates an AI flow-refinement payload against a trusted baseline graph.
//
// The model may only patch what already exists: node ids come from the
// baseline, immutable speech provenance (id / seat / team / side / speech
// index) is copied from the baseline node, and an edge is accepted only when
// both endpoints exist, it is not a self-loop, and it points backwards in
// speaking order (a response cannot come from an earlier speech). Every
// rejected entry is counted so the caller can surface model drift.

import type { DebateFlowEdge, DebateFlowNode, FlowEdgeKind, FlowUnitKind } from './types';

const FLOW_UNIT_KINDS: readonly FlowUnitKind[] = ['claim', 'warrant', 'impact', 'rebuttal', 'poi', 'weighing'];
const FLOW_EDGE_KINDS: readonly FlowEdgeKind[] = ['rebuts', 'weighs_against', 'concedes', 'supports'];

export const MIN_REFINED_CONFIDENCE = 0.1;
export const MAX_REFINED_CONFIDENCE = 1;
export const MIN_REFINED_NODE_TEXT = 4;
export const MAX_REFINED_NODE_TEXT = 600;
export const MIN_REFINED_EDGE_WEIGHT = 0.1;
export const MAX_REFINED_EDGE_WEIGHT = 1;
/** Hard ceiling on the refined graph size (baseline edges included). */
export const MAX_REFINED_EDGES = 320;

/** One AI node patch. Fields are untrusted, so they arrive as `unknown`. */
export type RawAiFlowNodePatch = {
  id?: unknown;
  kind?: unknown;
  text?: unknown;
  confidence?: unknown;
};

/** One AI edge proposal. Fields are untrusted, so they arrive as `unknown`. */
export type RawAiFlowEdgePatch = {
  id?: unknown;
  fromNodeId?: unknown;
  toNodeId?: unknown;
  kind?: unknown;
  weight?: unknown;
};

/** The happy-path shape of a model payload; callers still pass it as junk-safe `unknown`. */
export type RawAiFlowRefinement = {
  refinedNodes?: RawAiFlowNodePatch[];
  refinedEdges?: RawAiFlowEdgePatch[];
};

export type FlowRefinementResult = {
  nodes: DebateFlowNode[];
  edges: DebateFlowEdge[];
  rejectedNodeCount: number;
  rejectedEdgeCount: number;
};

type NodePatch = {
  kind?: FlowUnitKind;
  text?: string;
  confidence?: number;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function isFlowUnitKind(value: unknown): value is FlowUnitKind {
  return typeof value === 'string' && (FLOW_UNIT_KINDS as readonly string[]).includes(value);
}

function isFlowEdgeKind(value: unknown): value is FlowEdgeKind {
  return typeof value === 'string' && (FLOW_EDGE_KINDS as readonly string[]).includes(value);
}

function cleanId(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function edgeKey(fromNodeId: string, toNodeId: string, kind: FlowEdgeKind): string {
  return `${fromNodeId}->${toNodeId}:${kind}`;
}

/**
 * Applies a model's node/edge patches on top of a trusted baseline graph.
 *
 * Node patches can only change `kind`, `text` and `confidence`; the immutable
 * provenance fields are always the baseline values. Edges are additive: every
 * baseline edge survives, and an AI edge is kept only when it is well-formed,
 * connects two known nodes, is not a self-loop, respects speaking order, is not
 * a duplicate, and fits under the 320-edge ceiling.
 */
export function validateAndApplyFlowRefinement(
  baselineNodes: readonly DebateFlowNode[],
  baselineEdges: readonly DebateFlowEdge[],
  rawAiPayload: unknown,
): FlowRefinementResult {
  const payload: RawAiFlowRefinement = isRecord(rawAiPayload) ? rawAiPayload : {};
  const baselineById = new Map(baselineNodes.map(node => [node.id, node]));

  // ---- Node patches -------------------------------------------------------
  let rejectedNodeCount = 0;
  const nodePatches = new Map<string, NodePatch>();
  const rawNodes = Array.isArray(payload.refinedNodes) ? payload.refinedNodes : [];

  for (const entry of rawNodes as unknown[]) {
    if (!isRecord(entry)) {
      rejectedNodeCount += 1;
      continue;
    }
    const id = cleanId(entry.id);
    if (!id || !baselineById.has(id)) {
      // Unknown / hallucinated id.
      rejectedNodeCount += 1;
      continue;
    }

    const patch: NodePatch = {};
    if (isFlowUnitKind(entry.kind)) patch.kind = entry.kind;

    if (typeof entry.text === 'string') {
      const text = entry.text.trim();
      if (text.length >= MIN_REFINED_NODE_TEXT && text.length <= MAX_REFINED_NODE_TEXT) patch.text = text;
    }

    if (typeof entry.confidence === 'number' && Number.isFinite(entry.confidence)) {
      patch.confidence = clamp(entry.confidence, MIN_REFINED_CONFIDENCE, MAX_REFINED_CONFIDENCE);
    }

    if (patch.kind === undefined && patch.text === undefined && patch.confidence === undefined) {
      rejectedNodeCount += 1;
      continue;
    }
    nodePatches.set(id, { ...nodePatches.get(id), ...patch });
  }

  const nodes: DebateFlowNode[] = baselineNodes.map(node => {
    const patch = nodePatches.get(node.id);
    if (!patch) return node;
    // Spread the baseline first: id / seatId / teamId / side / speechIndex can
    // never be overwritten by a model patch.
    return {
      ...node,
      ...(patch.kind !== undefined ? { kind: patch.kind } : {}),
      ...(patch.text !== undefined ? { text: patch.text } : {}),
      ...(patch.confidence !== undefined ? { confidence: patch.confidence } : {}),
    };
  });

  // ---- Edge proposals -----------------------------------------------------
  const nodesById = new Map(nodes.map(node => [node.id, node]));
  const edges: DebateFlowEdge[] = baselineEdges.map(edge => ({ ...edge }));
  const seenKeys = new Set(baselineEdges.map(edge => edgeKey(edge.fromNodeId, edge.toNodeId, edge.kind)));
  const usedEdgeIds = new Set(baselineEdges.map(edge => edge.id));
  let rejectedEdgeCount = 0;
  let mintedEdgeIndex = 0;

  const rawEdges = Array.isArray(payload.refinedEdges) ? payload.refinedEdges : [];

  for (const entry of rawEdges as unknown[]) {
    if (edges.length >= MAX_REFINED_EDGES) {
      rejectedEdgeCount += 1;
      continue;
    }
    if (!isRecord(entry)) {
      rejectedEdgeCount += 1;
      continue;
    }

    const fromNodeId = cleanId(entry.fromNodeId);
    const toNodeId = cleanId(entry.toNodeId);
    const kind = isFlowEdgeKind(entry.kind) ? entry.kind : null;
    if (!fromNodeId || !toNodeId || !kind) {
      rejectedEdgeCount += 1;
      continue;
    }

    const source = nodesById.get(fromNodeId);
    const target = nodesById.get(toNodeId);
    if (!source || !target) {
      // Dangling endpoint.
      rejectedEdgeCount += 1;
      continue;
    }
    if (fromNodeId === toNodeId) {
      rejectedEdgeCount += 1;
      continue;
    }
    if (source.speechIndex < target.speechIndex) {
      // A response cannot come from an earlier speech.
      rejectedEdgeCount += 1;
      continue;
    }

    const key = edgeKey(fromNodeId, toNodeId, kind);
    if (seenKeys.has(key)) {
      rejectedEdgeCount += 1;
      continue;
    }

    let weight = 1;
    if (entry.weight !== undefined && entry.weight !== null) {
      if (typeof entry.weight !== 'number' || !Number.isFinite(entry.weight)) {
        rejectedEdgeCount += 1;
        continue;
      }
      weight = clamp(entry.weight, MIN_REFINED_EDGE_WEIGHT, MAX_REFINED_EDGE_WEIGHT);
    }

    let id = cleanId(entry.id);
    if (!id || usedEdgeIds.has(id)) {
      do {
        id = `ai-edge-${mintedEdgeIndex}`;
        mintedEdgeIndex += 1;
      } while (usedEdgeIds.has(id));
    }

    usedEdgeIds.add(id);
    seenKeys.add(key);
    edges.push({ id, fromNodeId, toNodeId, kind, weight });
  }

  return { nodes, edges, rejectedNodeCount, rejectedEdgeCount };
}
