// Types for shared/flow-refine.mjs (the runtime module is plain JS so the
// Vercel serverless bundle and the browser library share one implementation).

export type SharedFlowUnitKind = 'claim' | 'warrant' | 'impact' | 'rebuttal' | 'poi' | 'weighing';
export type SharedFlowEdgeKind = 'rebuts' | 'weighs_against' | 'concedes' | 'supports';

export type SharedDebateFlowNode = {
  id: string;
  seatId: string;
  teamId: string;
  side: 'proposition' | 'opposition';
  speechIndex: number;
  kind: SharedFlowUnitKind;
  text: string;
  confidence: number;
  isJudgeTaggedNewMatter?: boolean;
  poiAccepted?: boolean;
};

export type SharedDebateFlowEdge = {
  id: string;
  fromNodeId: string;
  toNodeId: string;
  kind: SharedFlowEdgeKind;
  weight?: number;
};

export type SharedRefinementResult = {
  nodes: SharedDebateFlowNode[];
  edges: SharedDebateFlowEdge[];
  rejectedNodeCount: number;
  rejectedEdgeCount: number;
};

export type SharedRefineResponse = {
  ok: true;
  source: 'ai-refined' | 'deterministic-fallback';
  provider: string;
  nodes: SharedDebateFlowNode[];
  edges: SharedDebateFlowEdge[];
  audit: { rejectedNodeCount: number; rejectedEdgeCount: number };
};

export const FLOW_UNIT_KINDS: readonly SharedFlowUnitKind[];
export const FLOW_EDGE_KINDS: readonly SharedFlowEdgeKind[];
export const MIN_REFINED_CONFIDENCE: number;
export const MAX_REFINED_CONFIDENCE: number;
export const MIN_REFINED_NODE_TEXT: number;
export const MAX_REFINED_NODE_TEXT: number;
export const MIN_REFINED_EDGE_WEIGHT: number;
export const MAX_REFINED_EDGE_WEIGHT: number;
export const MAX_REFINED_EDGES: number;

export function sanitizeFlowRefineRequest(raw: unknown): { motion: string; nodes: SharedDebateFlowNode[]; edges: SharedDebateFlowEdge[] };
export function parseFlowRefinement(raw: unknown): { refinedNodes?: unknown[]; refinedEdges?: unknown[] };
export function validateAndApplyFlowRefinement(baselineNodes: readonly SharedDebateFlowNode[], baselineEdges: readonly SharedDebateFlowEdge[], rawAiPayload: unknown): SharedRefinementResult;
export function resolveFlowRefinement(
  rawBody: unknown,
  invokeMultiProvider?: (params: { motion: string; nodes: readonly SharedDebateFlowNode[]; edges: readonly SharedDebateFlowEdge[]; signal?: AbortSignal }) => Promise<{ provider: string; refinement: unknown }>,
  timeoutMs?: number,
): Promise<SharedRefineResponse>;
