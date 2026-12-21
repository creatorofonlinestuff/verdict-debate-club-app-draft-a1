// Evidence citation graph: Personalized PageRank authority plus bitmask
// structural invariants.
//
// Evidence cards form a directed graph (claim cites evidence, evidence is
// supported by a source, rebuttal attacks a claim). Two questions matter:
//   1. Which evidence actually carries weight for *this* claim? That is the
//      Personalized PageRank with the claim as the reset vector.
//   2. Which citations are circular or unsupported? For frameworks that fit a
//      machine word, reachability closure over adjacency bitmasks marks every
//      node that can reach itself; Tarjan SCC then names the cycle groups.
//
// The whole analysis is bounded and sync: a 30-node graph runs in well under
// two milliseconds on the edge/client.

export const EVIDENCE_NODE_KINDS = ['claim', 'evidence', 'source', 'rebuttal'] as const;
export type EvidenceNodeKind = typeof EVIDENCE_NODE_KINDS[number];

export const EVIDENCE_RELATIONS = ['cites', 'supports', 'attacks'] as const;
export type EvidenceRelation = typeof EVIDENCE_RELATIONS[number];

export type EvidenceNode = { id: string; kind: EvidenceNodeKind; weight?: number };
export type EvidenceEdge = { from: string; to: string; relation: EvidenceRelation };
export type EvidenceGraphInput = { nodes: EvidenceNode[]; edges?: EvidenceEdge[] };

export const MAX_INVARIANT_NODES = 30;

export type EncodedEvidenceGraph = {
  v: 1;
  id: string[];
  k: number[];
  w?: number[];
  r: number[];
  a: number[];
  rel: number[];
  rr: number[];
  ra: number[];
  rrel: number[];
  m?: number[];
  am?: number[];
};

export type PersonalizedPageRankResult = {
  scores: Record<string, number>;
  iterations: number;
  converged: boolean;
};

export type GraphInvariants = {
  nodes: number;
  edges: number;
  sources: number;
  sinks: number;
  selfLoops: number;
  mutualPairs: number;
  cyclicNodes: number;
  maxInDegree: number;
  maxOutDegree: number;
  reachablePairs: number;
  maskExact: boolean;
};

export type CircularCitations = {
  cycles: string[][];
  selfCitations: string[];
  truncated: boolean;
};

export type UnsupportedLeap = {
  node: string;
  kind: EvidenceNodeKind;
  reason: 'orphan-evidence' | 'unsupported-claim' | 'dangling-source' | 'self-citation';
};

const oneBit = (index: number): number => (1 << index) >>> 0;

/** Validate and encode into CSR (forward and reverse) plus adjacency masks. */
export function encodeEvidenceGraph(input: EvidenceGraphInput): EncodedEvidenceGraph {
  const nodes = Array.isArray(input?.nodes) ? input.nodes : [];
  const index = new Map<string, number>();
  const ids: string[] = [];
  const kinds: number[] = [];
  const weights: number[] = [];
  let customWeights = false;
  nodes.forEach((node, position) => {
    const id = String(node?.id ?? '').trim();
    if (!id) throw new Error(`Evidence node ${position} needs a non-empty id.`);
    if (index.has(id)) throw new Error(`Duplicate evidence node id: ${id}`);
    const kind = EVIDENCE_NODE_KINDS.indexOf(node.kind);
    if (kind < 0) throw new Error(`Unknown evidence node kind: ${String(node.kind)}`);
    index.set(id, ids.length);
    ids.push(id);
    kinds.push(kind);
    const weight = Number(node.weight ?? 1);
    if (Number.isFinite(weight) && weight !== 1) customWeights = true;
    weights.push(Number.isFinite(weight) && weight > 0 ? weight : 1);
  });
  const seen = new Set<string>();
  const outgoing: Array<Array<{ to: number; relation: number }>> = ids.map(() => []);
  const incoming: Array<Array<{ from: number; relation: number }>> = ids.map(() => []);
  for (const edge of Array.isArray(input?.edges) ? input.edges : []) {
    const from = index.get(String(edge?.from ?? ''));
    const to = index.get(String(edge?.to ?? ''));
    if (from === undefined) throw new Error(`Evidence edge names an unknown source: ${String(edge?.from)}`);
    if (to === undefined) throw new Error(`Evidence edge names an unknown target: ${String(edge?.to)}`);
    const relation = EVIDENCE_RELATIONS.indexOf(edge.relation);
    if (relation < 0) throw new Error(`Unknown evidence relation: ${String(edge.relation)}`);
    const key = `${from}:${to}:${relation}`;
    if (seen.has(key)) continue;
    seen.add(key);
    outgoing[from].push({ to, relation });
    incoming[to].push({ from, relation });
  }

  const offsets: number[] = [0];
  const columns: number[] = [];
  const relations: number[] = [];
  const reverseOffsets: number[] = [0];
  const reverseColumns: number[] = [];
  const reverseRelations: number[] = [];
  for (let node = 0; node < ids.length; node += 1) {
    outgoing[node].sort((left, right) => left.to - right.to || left.relation - right.relation);
    incoming[node].sort((left, right) => left.from - right.from || left.relation - right.relation);
    for (const edge of outgoing[node]) { columns.push(edge.to); relations.push(edge.relation); }
    for (const edge of incoming[node]) { reverseColumns.push(edge.from); reverseRelations.push(edge.relation); }
    offsets.push(columns.length);
    reverseOffsets.push(reverseColumns.length);
  }

  const encoded: EncodedEvidenceGraph = {
    v: 1, id: ids, k: kinds, r: offsets, a: columns, rel: relations,
    rr: reverseOffsets, ra: reverseColumns, rrel: reverseRelations,
  };
  if (customWeights) encoded.w = weights;
  if (ids.length <= MAX_INVARIANT_NODES) {
    const masks = new Array<number>(ids.length).fill(0);
    const incomingMasks = new Array<number>(ids.length).fill(0);
    for (let node = 0; node < ids.length; node += 1) {
      for (let cursor = offsets[node]; cursor < offsets[node + 1]; cursor += 1) {
        masks[node] = (masks[node] | oneBit(columns[cursor])) >>> 0;
        incomingMasks[columns[cursor]] = (incomingMasks[columns[cursor]] | oneBit(node)) >>> 0;
      }
    }
    encoded.m = masks;
    encoded.am = incomingMasks;
  }
  return encoded;
}

export function decodeEvidenceGraph(encoded: EncodedEvidenceGraph): EvidenceGraphInput {
  const edges: EvidenceEdge[] = [];
  for (let node = 0; node < encoded.id.length; node += 1) {
    for (let cursor = encoded.r[node]; cursor < encoded.r[node + 1]; cursor += 1) {
      edges.push({ from: encoded.id[node], to: encoded.id[encoded.a[cursor]], relation: EVIDENCE_RELATIONS[encoded.rel[cursor]] });
    }
  }
  return { nodes: encoded.id.map((id, position) => ({ id, kind: EVIDENCE_NODE_KINDS[encoded.k[position]], ...(encoded.w ? { weight: encoded.w[position] } : {}) })), edges };
}

/** Seed vector from names, normalised; unknown seeds are ignored. */
function seedVector(encoded: EncodedEvidenceGraph, seeds: string[]): Float64Array {
  const vector = new Float64Array(encoded.id.length);
  let total = 0;
  for (const seed of seeds) {
    const position = encoded.id.indexOf(seed);
    if (position >= 0) { vector[position] += 1; total += 1; }
  }
  if (total === 0) { vector.fill(1 / Math.max(1, vector.length)); return vector; }
  for (let index = 0; index < vector.length; index += 1) vector[index] /= total;
  return vector;
}

/**
 * Personalized PageRank by power iteration. Dangling mass returns to the seed
 * vector, so authority never leaks out of the audited claim's neighbourhood.
 */
export function personalizedPageRank(
  encoded: EncodedEvidenceGraph,
  seeds: string[],
  options: { damping?: number; iterations?: number; tolerance?: number } = {},
): PersonalizedPageRankResult {
  const count = encoded.id.length;
  const damping = Math.max(0, Math.min(0.99, options.damping ?? 0.85));
  const maxIterations = Math.max(1, Math.min(1000, options.iterations ?? 200));
  const tolerance = Math.max(1e-14, options.tolerance ?? 1e-9);
  if (!count) return { scores: {}, iterations: 0, converged: true };
  const seed = seedVector(encoded, seeds);
  let rank = seed.slice();
  let iterations = 0;
  let converged = false;
  for (; iterations < maxIterations; iterations += 1) {
    const next = new Float64Array(count);
    let dangling = 0;
    for (let node = 0; node < count; node += 1) {
      const degree = encoded.r[node + 1] - encoded.r[node];
      if (degree === 0) { dangling += rank[node]; continue; }
      const share = (damping * rank[node]) / degree;
      for (let cursor = encoded.r[node]; cursor < encoded.r[node + 1]; cursor += 1) next[encoded.a[cursor]] += share;
    }
    let difference = 0;
    for (let node = 0; node < count; node += 1) {
      next[node] += (1 - damping) * seed[node] + damping * dangling * seed[node];
      difference += Math.abs(next[node] - rank[node]);
    }
    rank = next;
    if (difference < tolerance) { iterations += 1; converged = true; break; }
  }
  const scores: Record<string, number> = {};
  encoded.id.forEach((id, position) => { scores[id] = Math.round(rank[position] * 1e6) / 1e6; });
  return { scores, iterations, converged };
}

/** Authority ranking seeded at one or more nodes. */
export function authorityRanking(
  encoded: EncodedEvidenceGraph,
  seeds: string[],
  options: { damping?: number; iterations?: number } = {},
): Array<{ id: string; kind: EvidenceNodeKind; authority: number; rank: number }> {
  const { scores } = personalizedPageRank(encoded, seeds, options);
  return encoded.id
    .map((id, position) => ({ id, kind: EVIDENCE_NODE_KINDS[encoded.k[position]], authority: scores[id] ?? 0 }))
    .sort((left, right) => right.authority - left.authority || left.id.localeCompare(right.id))
    .map((row, position) => ({ ...row, rank: position + 1 }));
}

/**
 * Bitmask invariants: out/in adjacency, self loops, mutual pairs, and the
 * transitive closure (a node is cyclic when it can reach itself).
 */
export function graphInvariants(encoded: EncodedEvidenceGraph): GraphInvariants {
  const count = encoded.id.length;
  const maskExact = Boolean(encoded.m) && count <= MAX_INVARIANT_NODES;
  const outMasks = encoded.m ?? new Array<number>(count).fill(0);
  let selfLoops = 0;
  let mutualPairs = 0;
  let maxInDegree = 0;
  let maxOutDegree = 0;
  let sources = 0;
  let sinks = 0;
  const edgeKeys = new Set<string>();
  for (let node = 0; node < count; node += 1) {
    const outDegree = encoded.r[node + 1] - encoded.r[node];
    const inDegree = encoded.rr[node + 1] - encoded.rr[node];
    if (outDegree === 0) sinks += 1;
    if (inDegree === 0) sources += 1;
    for (let cursor = encoded.r[node]; cursor < encoded.r[node + 1]; cursor += 1) edgeKeys.add(`${node}:${encoded.a[cursor]}`);
    if (outMasks[node] & oneBit(node)) selfLoops += 1;
    if (maskExact) {
      let others = outMasks[node] & ~oneBit(node);
      while (others) {
        const bit = others & -others;
        const target = 31 - Math.clz32(bit);
        if (outMasks[target] & oneBit(node)) mutualPairs += 1;
        others ^= bit;
      }
    }
    maxInDegree = Math.max(maxInDegree, inDegree);
    maxOutDegree = Math.max(maxOutDegree, outDegree);
  }
  mutualPairs = Math.floor(mutualPairs / 2);
  if (!maskExact) for (const key of edgeKeys) { const [from, to] = key.split(':'); if (edgeKeys.has(`${to}:${from}`)) mutualPairs += 1; }
  if (!maskExact) mutualPairs = Math.floor(mutualPairs / 2);

  const reach = new Array<number>(count);
  for (let node = 0; node < count; node += 1) reach[node] = outMasks[node] ?? 0;
  if (maskExact) {
    for (let pivot = 0; pivot < count; pivot += 1) {
      const pivotBit = oneBit(pivot);
      for (let node = 0; node < count; node += 1) {
        if (reach[node] & pivotBit) reach[node] = (reach[node] | reach[pivot]) >>> 0;
      }
    }
  }
  let reachablePairs = 0;
  let cyclicNodes = 0;
  if (maskExact) {
    for (let node = 0; node < count; node += 1) {
      const bits = reach[node] & ~oneBit(node);
      let remaining = bits;
      while (remaining) { remaining &= remaining - 1; reachablePairs += 1; }
      if (reach[node] & oneBit(node)) cyclicNodes += 1;
    }
  } else {
    // CSR fallback: breadth-first reachability per node.
    for (let root = 0; root < count; root += 1) {
      const visited = new Uint8Array(count);
      const stack = [root];
      while (stack.length) {
        const node = stack.pop()!;
        for (let cursor = encoded.r[node]; cursor < encoded.r[node + 1]; cursor += 1) {
          const target = encoded.a[cursor];
          if (visited[target]) continue;
          visited[target] = 1;
          stack.push(target);
        }
      }
      if (visited[root]) cyclicNodes += 1;
      for (let node = 0; node < count; node += 1) if (node !== root && visited[node]) reachablePairs += 1;
    }
  }
  return {
    nodes: count,
    edges: encoded.a.length,
    sources,
    sinks,
    selfLoops,
    mutualPairs,
    cyclicNodes,
    maxInDegree,
    maxOutDegree,
    reachablePairs,
    maskExact,
  };
}

/** Tarjan SCC over the CSR adjacency, iterative to keep the stack bounded. */
function stronglyConnected(encoded: EncodedEvidenceGraph): number[][] {
  const count = encoded.id.length;
  const indexOf = new Int32Array(count).fill(-1);
  const low = new Int32Array(count);
  const onStack = new Uint8Array(count);
  const stack: number[] = [];
  const components: number[][] = [];
  let counter = 0;
  for (let root = 0; root < count; root += 1) {
    if (indexOf[root] !== -1) continue;
    const work: Array<{ node: number; cursor: number }> = [{ node: root, cursor: encoded.r[root] }];
    indexOf[root] = counter;
    low[root] = counter;
    counter += 1;
    stack.push(root);
    onStack[root] = 1;
    while (work.length) {
      const frame = work[work.length - 1];
      if (frame.cursor < encoded.r[frame.node + 1]) {
        const target = encoded.a[frame.cursor];
        frame.cursor += 1;
        if (indexOf[target] === -1) {
          indexOf[target] = counter;
          low[target] = counter;
          counter += 1;
          stack.push(target);
          onStack[target] = 1;
          work.push({ node: target, cursor: encoded.r[target] });
        } else if (onStack[target]) {
          low[frame.node] = Math.min(low[frame.node], indexOf[target]);
        }
      } else {
        work.pop();
        if (work.length) low[work[work.length - 1].node] = Math.min(low[work[work.length - 1].node], low[frame.node]);
        if (low[frame.node] === indexOf[frame.node]) {
          const component: number[] = [];
          while (stack.length) {
            const member = stack.pop()!;
            onStack[member] = 0;
            component.push(member);
            if (member === frame.node) break;
          }
          components.push(component);
        }
      }
    }
  }
  return components;
}

/** Cycle groups (SCCs larger than one node) and self-citations. */
export function detectCircularCitations(encoded: EncodedEvidenceGraph, limit = 20): CircularCitations {
  const selfCitations = encoded.id.filter((_, node) => encoded.m ? Boolean(encoded.m[node] & oneBit(node)) : encoded.a.slice(encoded.r[node], encoded.r[node + 1]).includes(node));
  const cycles = stronglyConnected(encoded)
    .filter(component => component.length > 1)
    .map(component => component.map(node => encoded.id[node]).sort());
  return { cycles: cycles.slice(0, Math.max(0, limit)), selfCitations, truncated: cycles.length > limit };
}

/** Structural problems that make a citation chain unsupported. */
export function unsupportedLeaps(encoded: EncodedEvidenceGraph): UnsupportedLeap[] {
  const leaps: UnsupportedLeap[] = [];
  for (let node = 0; node < encoded.id.length; node += 1) {
    const kind = EVIDENCE_NODE_KINDS[encoded.k[node]];
    const outDegree = encoded.r[node + 1] - encoded.r[node];
    const inDegree = encoded.rr[node + 1] - encoded.rr[node];
    const selfLoop = encoded.a.slice(encoded.r[node], encoded.r[node + 1]).includes(node);
    if (selfLoop) leaps.push({ node: encoded.id[node], kind, reason: 'self-citation' });
    else if (kind === 'evidence' && inDegree === 0) leaps.push({ node: encoded.id[node], kind, reason: 'orphan-evidence' });
    else if (kind === 'claim' && outDegree === 0) leaps.push({ node: encoded.id[node], kind, reason: 'unsupported-claim' });
    else if (kind === 'source' && inDegree === 0) leaps.push({ node: encoded.id[node], kind, reason: 'dangling-source' });
  }
  return leaps;
}

/** One compact analysis for the UI. */
export function analyzeEvidenceGraph(encoded: EncodedEvidenceGraph, seeds: string[]): {
  invariants: GraphInvariants;
  circular: CircularCitations;
  leaps: UnsupportedLeap[];
  ranking: ReturnType<typeof authorityRanking>;
  iterations: number;
  converged: boolean;
} {
  const ppr = personalizedPageRank(encoded, seeds);
  const ranking = encoded.id
    .map((id, position) => ({ id, kind: EVIDENCE_NODE_KINDS[encoded.k[position]], authority: ppr.scores[id] ?? 0 }))
    .sort((left, right) => right.authority - left.authority || left.id.localeCompare(right.id))
    .map((row, position) => ({ ...row, rank: position + 1 }));
  return {
    invariants: graphInvariants(encoded),
    circular: detectCircularCitations(encoded),
    leaps: unsupportedLeaps(encoded),
    ranking,
    iterations: ppr.iterations,
    converged: ppr.converged,
  };
}
