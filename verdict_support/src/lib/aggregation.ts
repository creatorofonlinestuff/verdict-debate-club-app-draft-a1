// Programmable aggregation engine: pure functions that turn raw assessment
// telemetry into a proficiency result under whichever rule set a framework
// defines. No database access here, so a board's rules can be simulated or
// replayed (the "what-if" view) without touching stored grades.

export type AggregationMethod = 'weighted_mean' | 'best_fit_mode' | 'conjunctive_hurdle' | 'decaying_avg' | 'narrative_only';

export type TelemetryPoint = {
  nodeId: string;
  normalizedScore: number;
  timestamp: number;
  weight?: number;
};

export type AggregationRule = {
  method: AggregationMethod;
  recencyBias?: number;
  minimumThresholdPerNode?: number;
  requireAllNodes?: boolean;
};

export type ProficiencyResult = {
  method: AggregationMethod;
  proficiency: number;
  passedHurdle: boolean;
  diagnostic: string;
  evidenceCount: number;
  blockingNodeId?: string;
};

const clamp = (value: number, min = 0, max = 1): number => Math.min(max, Math.max(min, value));

function cleanEvents(events: TelemetryPoint[]): TelemetryPoint[] {
  return (Array.isArray(events) ? events : [])
    .filter(event => event && typeof event.nodeId === 'string' && event.nodeId.trim() && Number.isFinite(event.normalizedScore) && Number.isFinite(event.timestamp))
    .map(event => ({
      ...event,
      normalizedScore: clamp(event.normalizedScore),
      weight: Number.isFinite(event.weight) && (event.weight ?? 0) > 0 ? event.weight as number : 1,
    }))
    .sort((a, b) => a.timestamp - b.timestamp);
}

function weightedMean(events: TelemetryPoint[]): number {
  const totalWeight = events.reduce((sum, event) => sum + (event.weight ?? 1), 0);
  if (totalWeight <= 0) return events.reduce((sum, event) => sum + event.normalizedScore, 0) / events.length;
  return events.reduce((sum, event) => sum + event.normalizedScore * (event.weight ?? 1), 0) / totalWeight;
}

function meanByNode(events: TelemetryPoint[]): { nodeId: string; mean: number }[] {
  const grouped = new Map<string, TelemetryPoint[]>();
  for (const event of events) grouped.set(event.nodeId, [...(grouped.get(event.nodeId) ?? []), event]);
  return [...grouped].map(([nodeId, points]) => ({ nodeId, mean: weightedMean(points) }));
}

/**
 * Apply one framework rule to one competency node's telemetry. Unknown or
 * malformed methods fall back to a weighted mean instead of throwing, because
 * rule sets arrive as user-editable JSON.
 */
export function computeNodeProficiency(events: TelemetryPoint[], rule: AggregationRule = { method: 'weighted_mean' }): ProficiencyResult {
  const sorted = cleanEvents(events);
  const method = (rule?.method ?? 'weighted_mean') as AggregationMethod;
  if (!sorted.length) return { method, proficiency: 0, passedHurdle: false, diagnostic: 'No telemetry recorded', evidenceCount: 0 };

  switch (method) {
    case 'weighted_mean': {
      return {
        method,
        proficiency: weightedMean(sorted),
        passedHurdle: true,
        diagnostic: 'Weighted mean across all recorded evidence',
        evidenceCount: sorted.length,
      };
    }

    case 'decaying_avg': {
      // Later evidence counts more; alpha is how much the newest point matters.
      const alpha = clamp(Number.isFinite(rule.recencyBias) ? rule.recencyBias as number : 0.6);
      let current = sorted[0].normalizedScore;
      for (let index = 1; index < sorted.length; index += 1) {
        current = alpha * sorted[index].normalizedScore + (1 - alpha) * current;
      }
      return {
        method,
        proficiency: clamp(current),
        passedHurdle: true,
        diagnostic: `Decaying average (alpha=${alpha.toFixed(2)}), newest evidence weighted most`,
        evidenceCount: sorted.length,
      };
    }

    case 'conjunctive_hurdle': {
      // Every competency node must clear the threshold: a high average cannot
      // mask one weak node. Nodes are judged on their own mean evidence, so a
      // single early low attempt does not permanently block a learner who has
      // since improved.
      const threshold = clamp(Number.isFinite(rule.minimumThresholdPerNode) ? rule.minimumThresholdPerNode as number : 0.75);
      const nodes = meanByNode(sorted);
      const blocking = nodes.reduce((lowest, node) => (node.mean < lowest.mean ? node : lowest), nodes[0]);
      const passed = blocking.mean >= threshold;
      const average = nodes.reduce((sum, node) => sum + node.mean, 0) / nodes.length;
      return {
        method,
        proficiency: clamp(passed ? average : blocking.mean),
        passedHurdle: passed,
        diagnostic: passed
          ? `All ${nodes.length} competency ${nodes.length === 1 ? 'hurdle' : 'hurdles'} cleared`
          : `Blocked by ${blocking.nodeId}: lowest node evidence ${(blocking.mean * 100).toFixed(0)}% < ${(threshold * 100).toFixed(0)}%`,
        evidenceCount: sorted.length,
        ...(passed ? {} : { blockingNodeId: blocking.nodeId }),
      };
    }

    case 'best_fit_mode': {
      // IB-style holistic best fit: the recent plateau matters more than an
      // early dip. Inconsistent recent evidence is surfaced, not averaged away.
      const window = sorted.slice(-3);
      const alpha = clamp(Number.isFinite(rule.recencyBias) ? rule.recencyBias as number : 0.65);
      let plateau = window[0].normalizedScore;
      for (let index = 1; index < window.length; index += 1) {
        plateau = alpha * window[index].normalizedScore + (1 - alpha) * plateau;
      }
      const scores = window.map(event => event.normalizedScore);
      const spread = Math.max(...scores) - Math.min(...scores);
      return {
        method,
        proficiency: clamp(plateau),
        passedHurdle: true,
        diagnostic: spread > 0.3
          ? `Best fit over the last ${window.length} evidence points, but they vary widely (${(spread * 100).toFixed(0)}% spread) - collect more consistent evidence`
          : `Best fit from a consistent recent plateau of ${window.length} evidence point${window.length === 1 ? '' : 's'}`,
        evidenceCount: sorted.length,
      };
    }

    case 'narrative_only': {
      return {
        method,
        proficiency: weightedMean(sorted),
        passedHurdle: true,
        diagnostic: 'Narrative board: the mean is shown for reference only, no grade is enforced',
        evidenceCount: sorted.length,
      };
    }

    default: {
      return {
        method: 'weighted_mean',
        proficiency: weightedMean(sorted),
        passedHurdle: true,
        diagnostic: `Unknown aggregation method "${String(method)}" - used a weighted mean instead`,
        evidenceCount: sorted.length,
      };
    }
  }
}

export type FrameworkAggregation = {
  nodes: { nodeId: string; result: ProficiencyResult }[];
  overallProficiency: number;
  passedAll: boolean;
  diagnostic: string;
};

/**
 * Apply a rule across every node in a framework and combine the per-node
 * results. `nodeWeights` comes from competency_nodes.weight_multiplier.
 */
export function aggregateFramework(events: TelemetryPoint[], rule: AggregationRule, nodeWeights: Record<string, number> = {}): FrameworkAggregation {
  const sorted = cleanEvents(events);
  const nodeIds = [...new Set(sorted.map(event => event.nodeId))];
  const nodes = nodeIds.map(nodeId => ({
    nodeId,
    result: computeNodeProficiency(sorted.filter(event => event.nodeId === nodeId), rule),
  }));
  if (!nodes.length) return { nodes, overallProficiency: 0, passedAll: false, diagnostic: 'No telemetry recorded' };
  const totalWeight = nodes.reduce((sum, node) => sum + (nodeWeights[node.nodeId] ?? 1), 0);
  const overallProficiency = clamp(nodes.reduce((sum, node) => sum + node.result.proficiency * (nodeWeights[node.nodeId] ?? 1), 0) / (totalWeight || 1));
  const passedAll = nodes.every(node => node.result.passedHurdle);
  const blocked = nodes.filter(node => !node.result.passedHurdle).map(node => node.nodeId);
  return {
    nodes,
    overallProficiency,
    passedAll,
    diagnostic: passedAll
      ? `All ${nodes.length} competency nodes satisfied`
      : `Unmet hurdle${blocked.length === 1 ? '' : 's'}: ${blocked.join(', ')}`,
  };
}
