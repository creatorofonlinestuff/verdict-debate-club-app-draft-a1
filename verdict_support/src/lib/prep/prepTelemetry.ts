// Prep telemetry: the 50-model kernel applied to a live mind map.
//
// Every metric is deterministic and derived from the same graph the canvas
// renders, so the coaching readout can never disagree with the drawing:
//
//   claim:warrant ratio     unsupported breadth (more claims than warrants)
//   clash symmetry          1 - |supports - rebuts| / (supports + rebuts)
//   time allocation         Model 17 convex solver over 420 s of speech
//   bottleneck              Model 6 Edmonds-Karp weakest warrant
//   cohesion                Model 7 Fiedler algebraic connectivity
//   circular warrants       Model 5 Tarjan SCC
//   critical node           Model 10 leave-one-out counterfactual drop

import {
  convexTimeAllocation, counterfactualDrop, laplacianCoherence, minCutBottleneck, tarjanStronglyConnected,
} from '../debateMath/models50';
import type { PrepEdge, PrepNode } from './barnesHutMindMap';

export type PrepGraph = { nodes: PrepNode[]; edges: PrepEdge[] };

export type PrepTelemetry = {
  claimToWarrantRatio: number;
  clashCoverageSymmetry: number;
  timeAllocation: ReturnType<typeof convexTimeAllocation>;
  timeShares: Array<{ nodeId: string; label: string; seconds: number }>;
  bottleneck: { from: string; to: string; weight: number } | null;
  structural: {
    connected: boolean;
    cohesion: number;
    criticalNodeId: string | null;
    criticalDrop: number;
    circularWarrants: number;
  };
  warnings: string[];
  summary: string;
};

const CLAIM_KINDS = new Set(['contention', 'weighing']);
const WARRANT_KINDS = new Set(['warrant', 'evidence']);

/** Convert the canvas graph into the 50-model lab's framework shape. */
export function toMathLabFramework(graph: PrepGraph): { arguments: string[]; attacks: [string, string][] } {
  const nodes = Array.isArray(graph?.nodes) ? graph.nodes : [];
  const known = new Set(nodes.map(node => node.id));
  const edges = (Array.isArray(graph?.edges) ? graph.edges : []).filter(edge => known.has(edge.from) && known.has(edge.to) && edge.from !== edge.to);
  return { arguments: nodes.map(node => node.id), attacks: edges.map(edge => [edge.from, edge.to]) };
}

const ratio = (value: number): number => Math.round(value * 1000) / 1000;

/** Analyse one prepared argument graph. Pure; malformed graphs degrade gracefully. */
export function analyzePrepGraph(graph: PrepGraph): PrepTelemetry {
  const nodes = Array.isArray(graph?.nodes) ? graph.nodes.filter(node => node && typeof node.id === 'string') : [];
  const known = new Set(nodes.map(node => node.id));
  const edges = (Array.isArray(graph?.edges) ? graph.edges : []).filter(edge => known.has(edge.from) && known.has(edge.to) && edge.from !== edge.to);
  const byId = new Map(nodes.map(node => [node.id, node]));

  const claims = nodes.filter(node => CLAIM_KINDS.has(node.kind)).length;
  const warrants = nodes.filter(node => WARRANT_KINDS.has(node.kind)).length;
  const claimToWarrantRatio = ratio(claims / Math.max(1, warrants));

  const contentions = nodes.filter(node => node.kind === 'contention');
  const symmetries = (contentions.length ? contentions : nodes).map(node => {
    const incoming = edges.filter(edge => edge.to === node.id);
    const supports = incoming.filter(edge => (edge.kind ?? 'supports') === 'supports').length;
    const rebuts = incoming.filter(edge => (edge.kind ?? 'supports') !== 'supports').length;
    return supports + rebuts === 0 ? 0.5 : 1 - Math.abs(supports - rebuts) / (supports + rebuts);
  });
  const clashCoverageSymmetry = ratio(symmetries.length ? symmetries.reduce((sum, value) => sum + value, 0) / symmetries.length : 0.5);

  // Speech weight per contention: itself plus every reachable descendant.
  const outgoing = new Map<string, string[]>();
  for (const edge of edges) {
    const list = outgoing.get(edge.from) ?? [];
    list.push(edge.to);
    outgoing.set(edge.from, list);
  }
  const descendantCount = (start: string): number => {
    const seen = new Set<string>();
    const stack = [...(outgoing.get(start) ?? [])];
    while (stack.length) {
      const current = stack.pop()!;
      if (seen.has(current)) continue;
      seen.add(current);
      stack.push(...(outgoing.get(current) ?? []));
    }
    return seen.size;
  };
  const timeTargets = contentions.length ? contentions : nodes.filter(node => node.kind === 'motion');
  const weights = timeTargets.map(node => 1 + descendantCount(node.id));
  const timeAllocation = convexTimeAllocation(weights, 420);
  const timeShares = timeTargets.map((node, index) => ({ nodeId: node.id, label: node.label, seconds: timeAllocation.allocations[index] ?? 0 }));

  const incomingCount = new Map<string, number>();
  const outgoingCount = new Map<string, number>();
  for (const edge of edges) {
    incomingCount.set(edge.to, (incomingCount.get(edge.to) ?? 0) + 1);
    outgoingCount.set(edge.from, (outgoingCount.get(edge.from) ?? 0) + 1);
  }
  const motions = nodes.filter(node => node.kind === 'motion').map(node => node.id);
  const premises = motions.length ? motions : nodes.filter(node => !incomingCount.get(node.id)).map(node => node.id);
  const impacts = nodes.filter(node => !outgoingCount.get(node.id)).map(node => node.id);
  const cut = premises.length && impacts.length
    ? minCutBottleneck({ nodes: nodes.map(node => ({ id: node.id })), edges: edges.map(edge => ({ from: edge.from, to: edge.to, weight: 1 })) }, premises, impacts)
    : null;
  const bottleneck = cut?.bottleneckEdge ? { from: cut.bottleneckEdge.from, to: cut.bottleneckEdge.to, weight: cut.bottleneckEdge.weight } : null;

  const cohesion = laplacianCoherence({ nodes: nodes.map(node => ({ id: node.id })), edges: edges.map(edge => ({ from: edge.from, to: edge.to, weight: 1 })) });
  const circular = tarjanStronglyConnected({ nodes: nodes.map(node => ({ id: node.id })), edges: edges.map(edge => ({ from: edge.from, to: edge.to, weight: 1 })) });
  const sensitivity = counterfactualDrop({ nodes: nodes.map(node => ({ id: node.id })), edges: edges.map(edge => ({ from: edge.from, to: edge.to, weight: 1 })) });
  const critical = sensitivity.drops[0] ?? null;

  const warnings: string[] = [];
  if (claimToWarrantRatio > 1.5) warnings.push('Claims outnumber warrants: back each contention with at least one warrant.');
  if (clashCoverageSymmetry < 0.6) warnings.push('Clash is one-sided: balance your responses between supporting and rebutting.');
  const seconds = timeAllocation.allocations.filter(value => value > 0);
  if (seconds.length > 1 && Math.max(...seconds) / Math.max(1e-9, Math.min(...seconds)) > 4) warnings.push('Speech time is lopsided: one contention is starving the others.');
  if (bottleneck) warnings.push(`Single bottleneck warrant: ${bottleneck.from} → ${bottleneck.to}.`);
  if (nodes.length > 1 && !cohesion.connected) warnings.push('The case is disconnected: link the branches with explicit weighing.');
  if (circular.cyclicNodeIds.length) warnings.push('Circular warrant chain detected: break the loop before it reinforces itself.');
  if (critical && critical.normalizedDrop > 0.4) warnings.push(`Load-bearing claim "${byId.get(critical.nodeId)?.label || critical.nodeId}" carries most of the case.`);

  const summary = nodes.length
    ? `${nodes.length} nodes · ${edges.length} links · cohesion ${cohesion.fiedlerValue.toFixed(2)} · claim:warrant ${claimToWarrantRatio.toFixed(2)} · ${bottleneck ? 'bottleneck found' : 'no bottleneck'}`
    : 'Empty canvas.';

  return {
    claimToWarrantRatio,
    clashCoverageSymmetry,
    timeAllocation,
    timeShares,
    bottleneck,
    structural: {
      connected: cohesion.connected,
      cohesion: cohesion.fiedlerValue,
      criticalNodeId: critical?.nodeId ?? null,
      criticalDrop: critical?.normalizedDrop ?? 0,
      circularWarrants: circular.cyclicComponents.length,
    },
    warnings,
    summary,
  };
}
