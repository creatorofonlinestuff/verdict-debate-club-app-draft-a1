// Shared bounded flow-refinement kernel.
//
// Pure JavaScript with no imports so both the Vercel serverless bundle
// (api/_lib) and the browser library (src/lib/debateMath) run the exact same
// validator. A model may only reword / re-classify existing nodes and adjust
// confidence; ids and speech provenance are copied from the baseline, and an
// edge is accepted only when both endpoints exist and it points backwards in
// speaking order (a response cannot come from an earlier speech).

export const FLOW_UNIT_KINDS = Object.freeze(['claim', 'warrant', 'impact', 'rebuttal', 'poi', 'weighing']);
export const FLOW_EDGE_KINDS = Object.freeze(['rebuts', 'weighs_against', 'concedes', 'supports']);

export const MIN_REFINED_CONFIDENCE = 0.1;
export const MAX_REFINED_CONFIDENCE = 1;
export const MIN_REFINED_NODE_TEXT = 4;
export const MAX_REFINED_NODE_TEXT = 600;
export const MIN_REFINED_EDGE_WEIGHT = 0.1;
export const MAX_REFINED_EDGE_WEIGHT = 1;
export const MAX_REFINED_EDGES = 320;

const isRecord = value => typeof value === 'object' && value !== null && !Array.isArray(value);
const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
const cleanId = value => (typeof value === 'string' ? value.trim() : '');
const finite = (value, fallback) => (Number.isFinite(Number(value)) ? Number(value) : fallback);
const text = (value, max) => (typeof value === 'string' ? value.trim().slice(0, max) : '');
const edgeKey = (fromNodeId, toNodeId, kind) => `${fromNodeId}->${toNodeId}:${kind}`;

/** Clamp an untrusted room payload before it reaches a prompt or a validator. */
export function sanitizeFlowRefineRequest(raw) {
  const body = isRecord(raw) ? raw : {};
  const motion = text(body.motion, 400) || 'Debate motion';
  const nodes = [];
  for (const item of (Array.isArray(body.baselineNodes) ? body.baselineNodes : []).slice(0, 160)) {
    if (!isRecord(item)) continue;
    const id = text(item.id, 96);
    const seatId = text(item.seatId, 64);
    const teamId = text(item.teamId, 64);
    const bodyText = text(item.text, 800);
    if (!id || !seatId || !teamId || !bodyText) continue;
    nodes.push({
      id, seatId, teamId, text: bodyText,
      side: item.side === 'opposition' ? 'opposition' : 'proposition',
      kind: FLOW_UNIT_KINDS.includes(item.kind) ? item.kind : 'claim',
      speechIndex: clamp(Math.floor(finite(item.speechIndex, 0)), 0, 20),
      confidence: clamp(finite(item.confidence, 0.75), 0.05, 1),
      ...(item.isJudgeTaggedNewMatter === true ? { isJudgeTaggedNewMatter: true } : {}),
      ...(item.poiAccepted === true ? { poiAccepted: true } : {}),
    });
  }
  const known = new Set(nodes.map(node => node.id));
  const edges = [];
  for (const item of (Array.isArray(body.baselineEdges) ? body.baselineEdges : []).slice(0, 320)) {
    if (!isRecord(item)) continue;
    const id = text(item.id, 96);
    const fromNodeId = text(item.fromNodeId, 96);
    const toNodeId = text(item.toNodeId, 96);
    const kind = FLOW_EDGE_KINDS.includes(item.kind) ? item.kind : null;
    if (!id || !kind || !known.has(fromNodeId) || !known.has(toNodeId) || fromNodeId === toNodeId) continue;
    edges.push({ id, fromNodeId, toNodeId, kind, weight: clamp(finite(item.weight, 1), MIN_REFINED_EDGE_WEIGHT, MAX_REFINED_EDGE_WEIGHT) });
  }
  return { motion, nodes, edges };
}

/** Parse a model reply that may be wrapped in a markdown code fence. */
export function parseFlowRefinement(raw) {
  if (raw && typeof raw === 'object') return raw;
  if (typeof raw !== 'string') return {};
  try {
    const cleaned = raw.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '');
    const parsed = JSON.parse(cleaned);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

/**
 * Apply a model's node/edge patches on top of a trusted baseline graph.
 * Returns `{ nodes, edges, rejectedNodeCount, rejectedEdgeCount }`.
 */
export function validateAndApplyFlowRefinement(baselineNodes, baselineEdges, rawAiPayload) {
  const payload = isRecord(rawAiPayload) ? rawAiPayload : {};
  const baseline = Array.isArray(baselineNodes) ? baselineNodes.filter(isRecord) : [];
  const baseEdges = Array.isArray(baselineEdges) ? baselineEdges.filter(isRecord) : [];
  const baselineById = new Map(baseline.map(node => [String(node.id), node]));

  let rejectedNodeCount = 0;
  const nodePatches = new Map();
  for (const entry of Array.isArray(payload.refinedNodes) ? payload.refinedNodes : []) {
    if (!isRecord(entry)) { rejectedNodeCount += 1; continue; }
    const id = cleanId(entry.id);
    if (!id || !baselineById.has(id)) { rejectedNodeCount += 1; continue; }
    const patch = {};
    if (FLOW_UNIT_KINDS.includes(entry.kind)) patch.kind = entry.kind;
    if (typeof entry.text === 'string') {
      const value = entry.text.trim();
      if (value.length >= MIN_REFINED_NODE_TEXT && value.length <= MAX_REFINED_NODE_TEXT) patch.text = value;
    }
    if (typeof entry.confidence === 'number' && Number.isFinite(entry.confidence)) {
      patch.confidence = clamp(entry.confidence, MIN_REFINED_CONFIDENCE, MAX_REFINED_CONFIDENCE);
    }
    if (patch.kind === undefined && patch.text === undefined && patch.confidence === undefined) { rejectedNodeCount += 1; continue; }
    nodePatches.set(id, { ...nodePatches.get(id), ...patch });
  }

  const nodes = baseline.map(node => {
    const patch = nodePatches.get(String(node.id));
    if (!patch) return node;
    // Spread the baseline first: provenance can never be overwritten.
    return {
      ...node,
      ...(patch.kind !== undefined ? { kind: patch.kind } : {}),
      ...(patch.text !== undefined ? { text: patch.text } : {}),
      ...(patch.confidence !== undefined ? { confidence: patch.confidence } : {}),
    };
  });

  const nodesById = new Map(nodes.map(node => [String(node.id), node]));
  const edges = baseEdges.map(edge => ({ ...edge }));
  const seenKeys = new Set(baseEdges.map(edge => edgeKey(String(edge.fromNodeId), String(edge.toNodeId), String(edge.kind))));
  const usedEdgeIds = new Set(baseEdges.map(edge => String(edge.id)));
  let rejectedEdgeCount = 0;
  let mintedEdgeIndex = 0;

  for (const entry of Array.isArray(payload.refinedEdges) ? payload.refinedEdges : []) {
    if (edges.length >= MAX_REFINED_EDGES) { rejectedEdgeCount += 1; continue; }
    if (!isRecord(entry)) { rejectedEdgeCount += 1; continue; }
    const fromNodeId = cleanId(entry.fromNodeId);
    const toNodeId = cleanId(entry.toNodeId);
    const kind = FLOW_EDGE_KINDS.includes(entry.kind) ? entry.kind : null;
    if (!fromNodeId || !toNodeId || !kind) { rejectedEdgeCount += 1; continue; }
    const source = nodesById.get(fromNodeId);
    const target = nodesById.get(toNodeId);
    if (!source || !target || fromNodeId === toNodeId) { rejectedEdgeCount += 1; continue; }
    if (Number(source.speechIndex) < Number(target.speechIndex)) { rejectedEdgeCount += 1; continue; }
    const key = edgeKey(fromNodeId, toNodeId, kind);
    if (seenKeys.has(key)) { rejectedEdgeCount += 1; continue; }
    let weight = 1;
    if (entry.weight !== undefined && entry.weight !== null) {
      if (typeof entry.weight !== 'number' || !Number.isFinite(entry.weight)) { rejectedEdgeCount += 1; continue; }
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

const fallback = (nodes, edges) => ({
  ok: true,
  source: 'deterministic-fallback',
  provider: 'speech-to-flow-deterministic',
  nodes,
  edges,
  audit: { rejectedNodeCount: 0, rejectedEdgeCount: 0 },
});

/**
 * Resolve one refinement request inside a hard deadline. The response is always
 * a complete node/edge set, never an error and never a partial graph.
 *
 * `invokeMultiProvider` receives `{ motion, nodes, edges, signal }` and returns
 * `{ provider, refinement }`; a missing invoker or any failure falls back.
 */
export async function resolveFlowRefinement(rawBody, invokeMultiProvider, timeoutMs = 3200) {
  const { motion, nodes, edges } = sanitizeFlowRefineRequest(rawBody);
  if (typeof invokeMultiProvider !== 'function' || nodes.length === 0) return fallback(nodes, edges);

  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const deadline = clamp(finite(timeoutMs, 3200), 250, 3400);
  let timer = null;
  try {
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => {
        controller?.abort();
        reject(new Error('deadline'));
      }, deadline);
    });
    const result = await Promise.race([
      invokeMultiProvider({ motion, nodes, edges, signal: controller?.signal }),
      timeout,
    ]);
    const refinement = parseFlowRefinement(result?.refinement);
    if (!Array.isArray(refinement.refinedNodes) && !Array.isArray(refinement.refinedEdges)) return fallback(nodes, edges);
    const validated = validateAndApplyFlowRefinement(nodes, edges, refinement);
    return {
      ok: true,
      source: 'ai-refined',
      provider: text(result?.provider, 40) || 'multi-provider-router',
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
