// Projection layer for the 50-model Math & Strategy Lab.
//
// The Arena already holds a Dung argumentation framework and Glicko standings.
// This module turns them into the small, human-readable view model the lab
// drawer renders - cohesion, the load-bearing claim, the bottleneck warrant,
// break probabilities - and collapses every equation into one plain-English
// coaching insight. Pure and deterministic, so it is unit tested without a
// browser.

import {
  adaptivePrecisionBudget,
  clashEntropy,
  counterfactualDrop,
  dampedPageRank,
  hitsDecomposition,
  laplacianCoherence,
  minCutBottleneck,
  monteCarloBreakBubble,
  spectralCentrality,
  tarjanStronglyConnected,
} from './index';
import type { ArgumentGraphInput } from './index';

export type MathLabFramework = { arguments: string[]; attacks: [string, string][] };

export type MathLabStanding = {
  team: string;
  name: string;
  points: number;
  rating: number;
  deviation?: number;
};

export type MathLabInput = {
  framework: MathLabFramework;
  standings?: MathLabStanding[];
  breakSize?: number;
  seed?: number;
};

export type MathLabProjection = {
  graph: { nodeCount: number; edgeCount: number; connected: boolean; cohesion: number };
  critical: { nodeId: string | null; normalizedDrop: number };
  bottleneck: { from: string; to: string; weight: number } | null;
  maxFlow: number;
  circularWarrants: number;
  clash: { entropy: number; normalizedEntropy: number };
  topClaims: Array<{ id: string; pageRank: number; authority: number; centrality: number }>;
  breakBubble: Array<{ teamId: string; name: string; breakProbability: number; expectedSeed: number | null }>;
  budget: { iterations: number; estimatedMs: number; withinBudget: boolean; tier: string };
  insights: string[];
};

const clamp = (value: number, min: number, max: number): number => Math.max(min, Math.min(max, value));

/** Build the directed claim graph: every attack is a weighted edge, self-attacks are dropped. */
export function labGraphFromFramework(framework: MathLabFramework): ArgumentGraphInput {
  const ids = [...new Set(framework.arguments.map(String).filter(Boolean))];
  const known = new Set(ids);
  return {
    nodes: ids.map(id => ({ id })),
    edges: framework.attacks
      .filter(([from, to]) => from !== to && known.has(from) && known.has(to))
      .map(([from, to]) => ({ from, to, weight: 1, kind: 'rebuts' })),
  };
}

/**
 * Project the framework and standings into the lab view model.
 *
 * Clash entropy treats attack order as time (each attack is one event), so a
 * case whose rebuttals all target the same exchange reads as concentrated
 * attention while an evenly contested case reads as high entropy.
 */
export function projectMathLab(input: MathLabInput): MathLabProjection {
  const framework = {
    arguments: Array.isArray(input.framework?.arguments) ? input.framework.arguments : [],
    attacks: Array.isArray(input.framework?.attacks) ? input.framework.attacks : [],
  };
  const graph = labGraphFromFramework(framework);
  const nodeCount = graph.nodes?.length ?? 0;
  const edgeCount = graph.edges?.length ?? 0;

  const cohesion = laplacianCoherence(graph);
  const pageRank = dampedPageRank(graph);
  const hits = hitsDecomposition(graph);
  const centrality = spectralCentrality(graph);
  const circular = tarjanStronglyConnected(graph);
  const sensitivity = counterfactualDrop(graph);
  const clash = clashEntropy(framework.attacks.map(([from], index) => ({ t: index, weight: 1, side: from })), { decay: 0.1 });

  const incoming = new Map<string, number>();
  const outgoing = new Map<string, number>();
  for (const [from, to] of framework.attacks) {
    if (from === to) continue;
    outgoing.set(from, (outgoing.get(from) ?? 0) + 1);
    incoming.set(to, (incoming.get(to) ?? 0) + 1);
  }
  const premises = framework.arguments.filter(id => !incoming.get(id));
  const impacts = framework.arguments.filter(id => !outgoing.get(id));
  const cut = premises.length && impacts.length
    ? minCutBottleneck(graph, premises, impacts)
    : { maxFlow: 0, bottleneckEdge: null };

  const topClaims = framework.arguments.map(id => ({
    id,
    pageRank: pageRank.scores[id] ?? 0,
    authority: hits.authorities[id] ?? 0,
    centrality: centrality.scores[id] ?? 0,
  })).sort((left, right) => right.pageRank - left.pageRank || left.id.localeCompare(right.id)).slice(0, 6);

  const standings = (input.standings ?? []).filter(entry => entry && entry.team);
  const breakSize = clamp(Math.trunc(input.breakSize ?? Math.min(8, standings.length)), 1, Math.max(1, standings.length));
  const bubble = standings.length
    ? monteCarloBreakBubble(standings.map(entry => ({
      id: entry.team,
      points: entry.points,
      power: entry.rating,
      speaker: 0,
    })), { trials: 2000, seed: input.seed ?? 20261224, breakSize })
    : null;
  const nameOf = new Map(standings.map(entry => [entry.team, entry.name]));
  const breakBubble = (bubble?.teams ?? []).map(entry => ({
    teamId: entry.teamId,
    name: nameOf.get(entry.teamId) ?? entry.teamId,
    breakProbability: entry.breakProbability,
    expectedSeed: entry.expectedSeed,
  }));

  const budget = adaptivePrecisionBudget({ nodes: nodeCount, edges: edgeCount });
  const criticalEntry = sensitivity.drops[0];
  const bottleneckEdge = cut.bottleneckEdge;

  const insights: string[] = [];
  if (!cohesion.connected && nodeCount > 1) {
    insights.push('The case splits into disconnected clusters. Add one weighing node that links them so the judge sees a single case, not a laundry list.');
  } else if (cohesion.fiedlerValue > 0 && cohesion.fiedlerValue < 0.75) {
    insights.push(`Case cohesion is low (Fiedler value ${cohesion.fiedlerValue.toFixed(2)}): the arguments barely interlock. Extend the weak branch instead of opening a new one.`);
  }
  if (criticalEntry && criticalEntry.normalizedDrop > 0.05) {
    insights.push(`"${criticalEntry.nodeId}" is load-bearing - removing it costs ${Math.round(criticalEntry.normalizedDrop * 100)}% of the case's reachability. Protect it with a pre-emptive rebuttal.`);
  }
  if (bottleneckEdge) {
    insights.push(`The path from premises to impacts narrows at ${bottleneckEdge.from} → ${bottleneckEdge.to}. One clean rebuttal there severs the case; a turn wins the round.`);
  }
  if (circular.cyclicNodeIds.length) {
    insights.push(`${circular.cyclicComponents.length} circular warrant chain${circular.cyclicComponents.length === 1 ? '' : 's'} detected. Internal cycle edges are zeroed before scoring, so the loop cannot reinforce itself.`);
  }
  if (clash.normalizedEntropy > 0 && clash.normalizedEntropy < 0.5) {
    insights.push('Clash is concentrated on one exchange. Spread responses across the whole case or the judge only hears one argument.');
  }
  if (breakBubble[0]) {
    insights.push(`Highest break probability: ${breakBubble[0].name} at ${Math.round(breakBubble[0].breakProbability * 100)}% over 2,000 seeded trials.`);
  }

  return {
    graph: {
      nodeCount,
      edgeCount,
      connected: cohesion.connected,
      cohesion: cohesion.fiedlerValue,
    },
    critical: { nodeId: criticalEntry?.nodeId ?? null, normalizedDrop: criticalEntry?.normalizedDrop ?? 0 },
    bottleneck: bottleneckEdge ? { from: bottleneckEdge.from, to: bottleneckEdge.to, weight: bottleneckEdge.weight } : null,
    maxFlow: cut.maxFlow,
    circularWarrants: circular.cyclicComponents.length,
    clash: { entropy: clash.entropy, normalizedEntropy: clash.normalizedEntropy },
    topClaims,
    breakBubble,
    budget: { iterations: budget.iterations, estimatedMs: budget.estimatedMs, withinBudget: budget.withinBudget, tier: budget.tier },
    insights: insights.slice(0, 5),
  };
}
