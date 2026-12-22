// Multi-semantics gradual argument strength and Shapley clash attribution.
//
// DF-QuAD (argumentGraph.ts) is one gradual semantics among several that the
// literature defends. Running three on the same weighted bipolar graph makes
// disagreement visible instead of hiding it behind one formula:
//
//   DF-QuAD  product aggregation + the DF-QuAD combination (existing)
//   QEM      quadratic energy model:
//              sigma(a) = clamp(w0 + (1-w0)/2 * sum_sup w sigma
//                                          - w0/2 * sum_att w sigma)
//   EBS      Euler-based semantics:
//              sigma(a) = 1 - (1 - w0^2) /
//                         (1 + w0 exp(sum_sup w sigma - sum_att w sigma))
//
// Every formula maps [0,1] inputs into [0,1]: QEM is a clamped affine map, EBS
// lies in [w0^2, 1] because the exponential term is nonnegative. A node whose
// three values disagree by more than 0.15 is flagged as a fragile clash.
//
// Shapley attribution replaces the single-argument leave-one-out delta with a
// cooperative-game value: v(S) is the summed strength of the root motion(s)
// when only arguments in S are present. The exact value is computed for
// |A| <= 12 by enumerating all 2^n coalitions (one O(2^n) sweep with the
// standard marginal-contribution weights); larger graphs use antithetic
// stratified permutation sampling with a deterministic Mulberry32 stream. The
// efficiency axiom sum_i phi_i = v(A) - v(empty) is measured and reported.

import {
  dfQuadSemantics, type GradualSemanticsOptions, type NormalizedBipolarGraph,
} from './argumentGraph';
import { mulberry32, shuffled } from './prng';

export type GradualKind = 'dfquad' | 'qem' | 'ebs';

export type SingleSemanticsResult = {
  strength: Record<string, number>;
  iterations: number;
  converged: boolean;
  maxDelta: number;
};

export type MultiSemanticsResult = {
  values: Record<GradualKind, Record<string, number>>;
  /** max - min across the three semantics, per argument. */
  spread: Record<string, number>;
  fragile: string[];
  roots: string[];
  converged: Record<GradualKind, boolean>;
  agreement: number;
};

const clamp01 = (value: number): number => Math.min(1, Math.max(0, Number.isFinite(value) ? value : 0));
const round = (value: number, places = 6): number => Math.round(value * 10 ** places) / 10 ** places;

function influenceSums(graph: NormalizedBipolarGraph, index: number, strength: number[]): { attack: number; support: number } {
  let attack = 0;
  for (const edge of graph.attacks) if (edge.to === index) attack += edge.weight * (strength[edge.from] ?? 0);
  let support = 0;
  for (const edge of graph.supports) if (edge.to === index) support += edge.weight * (strength[edge.from] ?? 0);
  return { attack, support };
}

/** Quadratic Energy Model update for one node. */
export function qemUpdate(graph: NormalizedBipolarGraph, index: number, strength: number[]): number {
  const base = graph.base[index];
  const { attack, support } = influenceSums(graph, index, strength);
  return clamp01(base + ((1 - base) / 2) * support - (base / 2) * attack);
}

/** Euler-Based Semantics update for one node. */
export function ebsUpdate(graph: NormalizedBipolarGraph, index: number, strength: number[]): number {
  const base = graph.base[index];
  const { attack, support } = influenceSums(graph, index, strength);
  const denominator = 1 + base * Math.exp(support - attack);
  return clamp01(1 - (1 - base * base) / denominator);
}

function runFixedPoint(graph: NormalizedBipolarGraph, update: (index: number, strength: number[]) => number, options: GradualSemanticsOptions): SingleSemanticsResult {
  const epsilon = Math.max(1e-12, options.epsilon ?? 1e-9);
  const maxIterations = Math.max(1, Math.min(10_000, options.maxIterations ?? 500));
  const damping = Math.min(1, Math.max(0.05, options.damping ?? 1));
  let strength = [...graph.base];
  let maxDelta = 0;
  let converged = false;
  let iterations = 0;
  for (; iterations < maxIterations; iterations += 1) {
    const next = graph.ids.map((_, index) => update(index, strength));
    maxDelta = 0;
    strength = next.map((value, index) => {
      const damped = clamp01((1 - damping) * strength[index] + damping * value);
      maxDelta = Math.max(maxDelta, Math.abs(damped - strength[index]));
      return damped;
    });
    if (maxDelta < epsilon) { converged = true; iterations += 1; break; }
  }
  return {
    strength: Object.fromEntries(graph.ids.map((id, index) => [id, round(strength[index])])),
    iterations,
    converged,
    maxDelta: round(maxDelta, 8),
  };
}

export function qemSemantics(graph: NormalizedBipolarGraph, options: GradualSemanticsOptions = {}): SingleSemanticsResult {
  return runFixedPoint(graph, (index, strength) => qemUpdate(graph, index, strength), options);
}

export function ebsSemantics(graph: NormalizedBipolarGraph, options: GradualSemanticsOptions = {}): SingleSemanticsResult {
  return runFixedPoint(graph, (index, strength) => ebsUpdate(graph, index, strength), options);
}

export function dfQuad(graph: NormalizedBipolarGraph, options: GradualSemanticsOptions = {}): SingleSemanticsResult {
  const result = dfQuadSemantics(graph, options);
  return { strength: result.strength, iterations: result.iterations, converged: result.converged, maxDelta: result.maxDelta };
}

export function semanticsOf(graph: NormalizedBipolarGraph, kind: GradualKind, options: GradualSemanticsOptions = {}): SingleSemanticsResult {
  if (kind === 'qem') return qemSemantics(graph, options);
  if (kind === 'ebs') return ebsSemantics(graph, options);
  return dfQuad(graph, options);
}

/** Root motion nodes: explicit, else sinks (no outgoing relations), else the strongest base. */
export function rootNodes(graph: NormalizedBipolarGraph, explicit?: string[]): string[] {
  if (explicit?.length) return explicit.filter(id => graph.ids.includes(id));
  const outgoing = new Set<number>();
  for (const edge of [...graph.attacks, ...graph.supports]) outgoing.add(edge.from);
  const sinks = graph.ids.filter((_, index) => !outgoing.has(index));
  if (sinks.length) return sinks;
  let best = 0;
  graph.base.forEach((value, index) => { if (value > graph.base[best]) best = index; });
  return graph.ids.length ? [graph.ids[best]] : [];
}

export type MultiSemanticsOptions = GradualSemanticsOptions & {
  /** Nodes treated as the root motion for fragility checks. */
  roots?: string[];
  /** Disagreement above this spread flags a fragile clash (default 0.15). */
  fragileThreshold?: number;
};

/** Run DF-QuAD, QEM and EBS on one graph and report where they disagree. */
export function multiSemantics(graph: NormalizedBipolarGraph, options: MultiSemanticsOptions = {}): MultiSemanticsResult {
  const threshold = Math.max(0, Number(options.fragileThreshold ?? 0.15));
  const df = dfQuad(graph, options);
  const qem = qemSemantics(graph, options);
  const ebs = ebsSemantics(graph, options);
  const spread: Record<string, number> = {};
  for (const id of graph.ids) {
    const values = [df.strength[id] ?? 0, qem.strength[id] ?? 0, ebs.strength[id] ?? 0];
    spread[id] = round(Math.max(...values) - Math.min(...values));
  }
  const roots = rootNodes(graph, options.roots);
  const fragile = graph.ids.filter(id => spread[id] > threshold);
  const totalSpread = graph.ids.reduce((total, id) => total + spread[id], 0);
  return {
    values: { dfquad: df.strength, qem: qem.strength, ebs: ebs.strength },
    spread,
    fragile,
    roots,
    converged: { dfquad: df.converged, qem: qem.converged, ebs: ebs.converged },
    agreement: round(1 - totalSpread / Math.max(1, graph.ids.length), 4),
  };
}

// ---- Shapley attribution ---------------------------------------------------

export type ShapleyOptions = {
  semantics?: GradualKind;
  /** Root motion nodes whose strength defines the value function. */
  roots?: string[];
  /** Exact enumeration is used up to this many arguments (default 12). */
  exactLimit?: number;
  /** Permutation samples for larger graphs (default 2048, paired antithetically). */
  samples?: number;
  seed?: number;
  /** Iteration options for the underlying semantics. */
  semanticsOptions?: GradualSemanticsOptions;
};

export type ShapleyResult = {
  values: Record<string, number>;
  exact: boolean;
  samples: number;
  valueEmpty: number;
  valueAll: number;
  /** |sum(phi) - (v(A) - v(empty))| before any Monte-Carlo normalisation. */
  efficiencyError: number;
  ranking: { argument: string; value: number }[];
};

/** Induced subgraph on the arguments selected by a bitmask. */
export function restrictGraph(graph: NormalizedBipolarGraph, mask: number): NormalizedBipolarGraph {
  const keep = graph.ids.map((_, index) => (mask >>> index) & 1 ? true : false);
  const remap = new Map<number, number>();
  graph.ids.forEach((_, index) => { if (keep[index]) remap.set(index, remap.size); });
  const ids = graph.ids.filter((_, index) => keep[index]);
  const attacks = graph.attacks.filter(edge => remap.has(edge.from) && remap.has(edge.to)).map(edge => ({ from: remap.get(edge.from) as number, to: remap.get(edge.to) as number, weight: edge.weight }));
  const supports = graph.supports.filter(edge => remap.has(edge.from) && remap.has(edge.to)).map(edge => ({ from: remap.get(edge.from) as number, to: remap.get(edge.to) as number, weight: edge.weight }));
  const attackers = ids.map(() => [] as number[]);
  const supporters = ids.map(() => [] as number[]);
  for (const edge of attacks) attackers[edge.to].push(edge.from);
  for (const edge of supports) supporters[edge.to].push(edge.from);
  return { ids, base: ids.map(id => graph.base[graph.ids.indexOf(id)]), attacks, supports, attackers, supporters };
}

function binaryWeight(mask: number, size: number, factorials: number[]): number {
  let bits = 0;
  let value = mask;
  while (value) { bits += value & 1; value >>>= 1; }
  return factorials[bits] * factorials[size - bits - 1] / factorials[size];
}

/**
 * Exact Shapley values for a value function given as a table over all 2^n
 * coalitions (index = bitmask). One sweep applies the marginal weights.
 */
export function shapleyFromTable(table: number[], size: number): number[] {
  const factorials = [1];
  for (let index = 1; index <= size; index += 1) factorials.push(factorials[index - 1] * index);
  const values = new Array<number>(size).fill(0);
  const full = 1 << size;
  for (let mask = 0; mask < full; mask += 1) {
    const weight = binaryWeight(mask, size, factorials);
    for (let player = 0; player < size; player += 1) {
      if (mask & (1 << player)) continue;
      values[player] += weight * (table[mask | (1 << player)] - table[mask]);
    }
  }
  return values;
}

/**
 * Shapley clash attribution over the root-motion strength game.
 * Exact for small graphs, antithetic stratified permutation sampling above.
 */
export function shapleyClashAttribution(graph: NormalizedBipolarGraph, options: ShapleyOptions = {}): ShapleyResult {
  const semantics = options.semantics ?? 'dfquad';
  const roots = rootNodes(graph, options.roots);
  const rootSet = new Set(roots);
  const size = graph.ids.length;
  const exactLimit = Math.max(1, Math.min(18, Math.round(options.exactLimit ?? 12)));
  const cache = new Map<number, number>();
  const value = (mask: number): number => {
    const cached = cache.get(mask);
    if (cached !== undefined) return cached;
    const subgraph = restrictGraph(graph, mask);
    const result = semanticsOf(subgraph, semantics, options.semanticsOptions);
    let total = 0;
    for (const id of subgraph.ids) if (rootSet.has(id)) total += result.strength[id] ?? 0;
    cache.set(mask, total);
    return total;
  };
  const valueEmpty = value(0);
  const valueAll = value((1 << size) - 1);

  if (size <= exactLimit) {
    const table = new Array<number>(1 << size);
    for (let mask = 0; mask < table.length; mask += 1) table[mask] = value(mask);
    const phi = shapleyFromTable(table, size);
    const efficiencyError = Math.abs(phi.reduce((total, value) => total + value, 0) - (valueAll - valueEmpty));
    return {
      values: Object.fromEntries(graph.ids.map((id, index) => [id, round(phi[index])])),
      exact: true,
      samples: table.length,
      valueEmpty: round(valueEmpty),
      valueAll: round(valueAll),
      efficiencyError,
      ranking: graph.ids.map((argument, index) => ({ argument, value: round(phi[index]) })).sort((left, right) => right.value - left.value || left.argument.localeCompare(right.argument)),
    };
  }

  // Antithetic stratified permutations: each random order is paired with its
  // reverse, and consecutive pairs are rotated so every position is covered.
  const requested = Math.max(2, Math.min(20_000, Math.round(options.samples ?? 2048)));
  const random = mulberry32(options.seed ?? 20261222);
  const phi = new Array<number>(size).fill(0);
  let permutations = 0;
  const indices = Array.from({ length: size }, (_, index) => index);
  for (let sample = 0; sample < requested; sample += 2) {
    const order = shuffled(indices, random);
    const rotation = Math.floor(sample / 2) % size;
    const stratified = [...order.slice(rotation), ...order.slice(0, rotation)];
    for (const sequence of [stratified, [...stratified].reverse()]) {
      let mask = 0;
      let previous = valueEmpty;
      for (const player of sequence) {
        mask |= 1 << player;
        const next = value(mask);
        phi[player] += next - previous;
        previous = next;
      }
      permutations += 1;
    }
  }
  const averaged = phi.map(total => total / Math.max(1, permutations));
  const efficiencyError = Math.abs(averaged.reduce((total, value) => total + value, 0) - (valueAll - valueEmpty));
  // Renormalise so the efficiency axiom holds exactly for the sampled game.
  const residual = (valueAll - valueEmpty) - averaged.reduce((total, value) => total + value, 0);
  const corrected = averaged.map(value => value + residual / Math.max(1, size));
  return {
    values: Object.fromEntries(graph.ids.map((id, index) => [id, round(corrected[index])])),
    exact: false,
    samples: permutations,
    valueEmpty: round(valueEmpty),
    valueAll: round(valueAll),
    efficiencyError,
    ranking: graph.ids.map((argument, index) => ({ argument, value: round(corrected[index]) })).sort((left, right) => right.value - left.value || left.argument.localeCompare(right.argument)),
  };
}
