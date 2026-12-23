// Pillar 1 - argument-graph topology and structural vulnerability (Models 1-10).
//
// A debate flow is a directed graph of speech units (claims, warrants,
// impacts, rebuttals, weighings) joined by support / clash edges. Flat clash
// survival answers "was this answered?" but not "does the case still stand if
// this warrant collapses?". These models treat the flow as a network and answer
// the structural questions:
//
//   spectral centrality  which claims carry the most downstream weight
//   PageRank             which claims are reinforced by the whole case
//   Katz attenuation     bounded multi-hop burden flow
//   HITS                 framing hubs vs. terminal impact authorities
//   Tarjan SCC           circular warrants that reinforce themselves
//   min-cut              the single weakest warrant severing premises -> ballot
//   Laplacian coherence  disconnected "laundry list" cases (Fiedler value)
//   clash entropy        how concentrated judge attention is over time
//   rebuttal elasticity  marginal impact loss per unit of incoming pressure
//   counterfactual drop  exact score swing from deleting one node
//
// Every model is deterministic, total and order-independent: the graph is
// normalised (ids sorted, duplicate edges collapsed) before any iteration.

import {
  EPS, adjacencyMatrix, clamp, compareStrings, finite, l1Normalize, l2Norm, l2Normalize,
  matVec, maxProductClosure, mean, normalizeGraph, powerIteration, round,
  shannonEntropy, sum, symmetrizedAdjacency,
} from './_util.mjs';

// ---------------------------------------------------------------------------
// Model 1 - spectral (eigenvector) centrality
// ---------------------------------------------------------------------------

/**
 * Eigenvector centrality of the influence graph: the dominant eigenvector of
 * A^T, i.e. x solves A^T x = lambda x.
 *
 * Power iteration on A^T is run in L2 and the result is L1-normalised so the
 * scores read as shares of total influence (they sum to 1). A nilpotent graph
 * (a DAG has lambda_max = 0) has no meaningful eigenvector, so it falls back
 * to in-degree centrality instead of returning a zero vector. On a graph with
 * no edges every node is equally central.
 */
export function spectralCentrality(rawGraph) {
  const graph = normalizeGraph(rawGraph);
  const n = graph.ids.length;
  if (!n) return { scores: {}, topNodeId: null, iterations: 0, converged: true, basis: 'uniform' };
  const adjacency = adjacencyMatrix(graph);
  const influence = adjacency.map((row, i) => row.map((_, j) => adjacency[j][i]));
  const { vector, eigenvalue, iterations, converged } = powerIteration(influence, { maxIterations: 300 });
  const hasEdges = graph.edges.length > 0;
  const inDegree = graph.ids.map((_, column) => sum(adjacency.map(row => row[column])));
  // lambda_max ~ 0 means the graph is nilpotent (DAG): the power iteration
  // vector is numerical noise, so use in-degree instead of 0/0.
  const hasSpectralSignal = hasEdges && Math.abs(eigenvalue) > 1e-9 && l2Norm(vector) > EPS;
  const basis = hasSpectralSignal ? 'eigenvector' : hasEdges ? 'in-degree' : 'uniform';
  const normalized = basis === 'eigenvector'
    ? l1Normalize(vector)
    : basis === 'in-degree' ? l1Normalize(inDegree) : graph.ids.map(() => 1 / n);
  const scores = Object.fromEntries(graph.ids.map((id, index) => [id, round(normalized[index])]));
  let topNodeId = graph.ids[0];
  for (const id of graph.ids) if (scores[id] > scores[topNodeId]) topNodeId = id;
  return { scores, topNodeId, iterations, converged, basis };
}

// ---------------------------------------------------------------------------
// Model 2 - damped PageRank
// ---------------------------------------------------------------------------

/**
 * Damped PageRank over the directed flow:
 *
 *   x = alpha * A^T D^-1 x + (1 - alpha) * (1/n) * 1
 *
 * with alpha = 0.85 and dangling mass redistributed uniformly. The vector is a
 * probability distribution (sum 1), so a claim's score is the share of random
 * attention it absorbs.
 */
export function dampedPageRank(rawGraph, damping = 0.85) {
  const graph = normalizeGraph(rawGraph);
  const n = graph.ids.length;
  if (!n) return { scores: {}, iterations: 0, converged: true, damping: 0, total: 0, residual: 0 };
  const alpha = clamp(damping, 0, 0.99);
  const adjacency = adjacencyMatrix(graph);
  const outDegree = adjacency.map(row => sum(row));
  let vector = new Array(n).fill(1 / n);
  let converged = false;
  let iterations = 0;
  for (; iterations < 200; iterations += 1) {
    const next = new Array(n).fill((1 - alpha) / n);
    let dangling = 0;
    for (let i = 0; i < n; i += 1) {
      if (outDegree[i] <= EPS) { dangling += vector[i]; continue; }
      for (let j = 0; j < n; j += 1) {
        if (adjacency[i][j]) next[j] += alpha * vector[i] * (adjacency[i][j] / outDegree[i]);
      }
    }
    for (let j = 0; j < n; j += 1) next[j] += alpha * dangling / n;
    const delta = Math.max(...next.map((value, index) => Math.abs(value - vector[index])));
    vector = next;
    if (delta < 1e-12) { converged = true; iterations += 1; break; }
  }
  const scores = Object.fromEntries(graph.ids.map((id, index) => [id, round(vector[index])]));
  const total = sum(vector);
  // residual is measured before rounding, so the sum-to-one invariant is exact.
  return { scores, iterations, converged, damping: alpha, total: round(total), residual: Math.abs(total - 1) };
}

// ---------------------------------------------------------------------------
// Model 3 - Katz attenuation
// ---------------------------------------------------------------------------

/**
 * Katz centrality sums every path length with geometric attenuation:
 *
 *   x_i = sum_k beta^k (A^k)_{ij} + 1,  beta < 1 / lambda_max
 *
 * beta defaults to 0.85 / max(1, max row sum), which Gershgorin guarantees is
 * inside the radius. A caller may lower beta but never raise it: larger values
 * converge too slowly for a bounded serverless solver. Scores are
 * L1-normalised; the iteration count records how many matrix-vector products
 * were needed.
 */
export function katzAttenuation(rawGraph, betaInput) {
  const graph = normalizeGraph(rawGraph);
  const n = graph.ids.length;
  if (!n) return { scores: {}, beta: 0, iterations: 0, converged: true };
  const adjacency = adjacencyMatrix(graph);
  const maxRowSum = Math.max(1, ...adjacency.map(row => sum(row)));
  const beta = clamp(finite(betaInput, 0.85 / maxRowSum), 0, 0.85 / maxRowSum);
  const influence = adjacency.map((row, i) => row.map((_, j) => adjacency[j][i]));
  let vector = new Array(n).fill(1);
  let converged = false;
  let iterations = 0;
  for (; iterations < 300; iterations += 1) {
    const next = matVec(influence, vector).map(value => beta * value + 1);
    const delta = Math.max(...next.map((value, index) => Math.abs(value - vector[index])));
    vector = next;
    if (delta < 1e-12) { converged = true; iterations += 1; break; }
  }
  const normalized = l1Normalize(vector);
  return {
    scores: Object.fromEntries(graph.ids.map((id, index) => [id, round(normalized[index])])),
    beta: round(beta),
    iterations,
    converged,
  };
}

// ---------------------------------------------------------------------------
// Model 4 - HITS framing hubs / impact authorities
// ---------------------------------------------------------------------------

/**
 * Kleinberg HITS on the flow:
 *
 *   a = A^T h,  h = A a
 *
 * Authorities are nodes many others point at (terminal impacts); hubs are
 * nodes that point at many authorities (framing / case-building). Each vector
 * is L2-normalised and every node is classified as a framing hub, an impact
 * authority or balanced.
 */
export function hitsDecomposition(rawGraph) {
  const graph = normalizeGraph(rawGraph);
  const n = graph.ids.length;
  if (!n) return { hubs: {}, authorities: {}, classification: {}, iterations: 0, converged: true };
  const adjacency = adjacencyMatrix(graph);
  const incoming = adjacency.map((row, i) => row.map((_, j) => adjacency[j][i]));
  let hub = new Array(n).fill(1 / Math.sqrt(n));
  let authority = new Array(n).fill(1 / Math.sqrt(n));
  let converged = false;
  let iterations = 0;
  for (; iterations < 300; iterations += 1) {
    const nextAuthority = l2Normalize(matVec(incoming, hub));
    let nextHub = l2Normalize(matVec(adjacency, nextAuthority));
    if (l2Norm(nextHub) <= EPS) nextHub = new Array(n).fill(0);
    const delta = Math.max(
      ...nextAuthority.map((value, index) => Math.abs(value - authority[index])),
      ...nextHub.map((value, index) => Math.abs(value - hub[index])),
    );
    authority = nextAuthority;
    hub = nextHub;
    if (delta < 1e-12) { converged = true; iterations += 1; break; }
  }
  const classification = {};
  for (let index = 0; index < n; index += 1) {
    const id = graph.ids[index];
    classification[id] = hub[index] - authority[index] > 0.05
      ? 'framing-hub'
      : authority[index] - hub[index] > 0.05 ? 'impact-authority' : 'balanced';
  }
  return {
    hubs: Object.fromEntries(graph.ids.map((id, index) => [id, round(hub[index])])),
    authorities: Object.fromEntries(graph.ids.map((id, index) => [id, round(authority[index])])),
    classification,
    iterations,
    converged,
  };
}

// ---------------------------------------------------------------------------
// Model 5 - Tarjan SCC circular-warrant penalty
// ---------------------------------------------------------------------------

/**
 * Tarjan strongly connected components in O(V + E).
 *
 * A component with more than one node is a circular warrant chain
 * (u reaches v and v reaches u), so its internal edges get zeroed weight
 * before scoring: a cycle must not reinforce itself. Returns the components
 * (deterministic order), the cyclic node ids and the adjusted edge list.
 */
export function tarjanStronglyConnected(rawGraph) {
  const graph = normalizeGraph(rawGraph);
  const n = graph.ids.length;
  const adjacency = graph.ids.map(() => []);
  for (const edge of graph.edges) adjacency[graph.index.get(edge.from)].push(graph.index.get(edge.to));
  for (const list of adjacency) list.sort((left, right) => left - right);

  const index = new Array(n).fill(-1);
  const low = new Array(n).fill(0);
  const onStack = new Array(n).fill(false);
  const stack = [];
  const rawComponents = [];
  let counter = 0;

  for (let start = 0; start < n; start += 1) {
    if (index[start] !== -1) continue;
    const frames = [{ node: start, next: 0 }];
    while (frames.length) {
      const frame = frames[frames.length - 1];
      const node = frame.node;
      if (frame.next === 0) {
        index[node] = counter;
        low[node] = counter;
        counter += 1;
        stack.push(node);
        onStack[node] = true;
      }
      if (frame.next < adjacency[node].length) {
        const next = adjacency[node][frame.next];
        frame.next += 1;
        if (index[next] === -1) frames.push({ node: next, next: 0 });
        else if (onStack[next]) low[node] = Math.min(low[node], index[next]);
      } else {
        frames.pop();
        if (frames.length) {
          const parent = frames[frames.length - 1].node;
          low[parent] = Math.min(low[parent], low[node]);
        }
        if (low[node] === index[node]) {
          const component = [];
          while (true) {
            const member = stack.pop();
            onStack[member] = false;
            component.push(member);
            if (member === node) break;
          }
          rawComponents.push(component.sort((left, right) => left - right));
        }
      }
    }
  }

  const components = rawComponents.map(component => component.map(indexValue => graph.ids[indexValue]));
  const componentOf = new Map();
  components.forEach((component, componentIndex) => {
    for (const id of component) componentOf.set(id, componentIndex);
  });
  const cyclic = components.filter(component => component.length > 1);
  const cyclicNodeIds = cyclic.flat().sort(compareStrings);
  const cyclicSet = new Set(cyclicNodeIds);
  const adjustedEdges = graph.edges.map(edge => (cyclicSet.has(edge.from) && cyclicSet.has(edge.to)
    ? { ...edge, originalWeight: edge.weight, weight: 0, zeroed: true }
    : { ...edge, zeroed: false }));
  return {
    components,
    cyclicComponents: cyclic,
    cyclicNodeIds,
    adjustedEdges,
    isAcyclic: cyclic.length === 0,
  };
}

// ---------------------------------------------------------------------------
// Model 6 - Edmonds-Karp min-cut bottleneck
// ---------------------------------------------------------------------------

/**
 * Edmonds-Karp maximum flow from a set of premise nodes to a set of ballot
 * nodes, then the exact minimum cut.
 *
 * Capacities are edge weights. The min cut is the cheapest set of warrants
 * whose removal severs every premise -> ballot path; `bottleneckEdge` is the
 * weakest surviving edge on that frontier, i.e. the single warrant whose
 * collapse costs the least to fully disconnect the case. Ties break by sorted
 * edge order so the result is deterministic.
 */
export function minCutBottleneck(rawGraph, sourceIdsInput, sinkIdsInput) {
  const graph = normalizeGraph(rawGraph);
  const n = graph.ids.length;
  const sources = (Array.isArray(sourceIdsInput) ? sourceIdsInput : [sourceIdsInput])
    .map(id => String(id ?? '')).filter(id => graph.index.has(id));
  const sinks = (Array.isArray(sinkIdsInput) ? sinkIdsInput : [sinkIdsInput])
    .map(id => String(id ?? '')).filter(id => graph.index.has(id));
  if (!n || !sources.length || !sinks.length || sources.some(id => sinks.includes(id))) {
    return { maxFlow: 0, minCutValue: 0, cutEdges: [], bottleneckEdge: null, connected: false, reachableIds: [], iterations: 0 };
  }
  const totalCapacity = graph.edges.reduce((total, edge) => total + edge.weight, 0) || 1;
  if (totalCapacity <= EPS) {
    return { maxFlow: 0, minCutValue: 0, cutEdges: [], bottleneckEdge: null, connected: false, reachableIds: [], iterations: 0 };
  }
  const size = n + 2;
  const source = n;
  const sink = n + 1;
  const capacity = Array.from({ length: size }, () => new Array(size).fill(0));
  for (const edge of graph.edges) {
    const i = graph.index.get(edge.from);
    const j = graph.index.get(edge.to);
    capacity[i][j] += edge.weight;
  }
  for (const id of sources) capacity[source][graph.index.get(id)] = totalCapacity;
  for (const id of sinks) capacity[graph.index.get(id)][sink] = totalCapacity;

  const residual = capacity.map(row => [...row]);
  let maxFlow = 0;
  let iterations = 0;
  while (iterations < 10000) {
    iterations += 1;
    const parent = new Array(size).fill(-1);
    parent[source] = source;
    const queue = [source];
    while (queue.length && parent[sink] === -1) {
      const current = queue.shift();
      for (let next = 0; next < size; next += 1) {
        if (parent[next] !== -1 || residual[current][next] <= EPS) continue;
        parent[next] = current;
        queue.push(next);
        if (next === sink) break;
      }
    }
    if (parent[sink] === -1) break;
    let pathFlow = Infinity;
    for (let node = sink; node !== source; node = parent[node]) pathFlow = Math.min(pathFlow, residual[parent[node]][node]);
    for (let node = sink; node !== source; node = parent[node]) {
      residual[parent[node]][node] -= pathFlow;
      residual[node][parent[node]] += pathFlow;
    }
    maxFlow += pathFlow;
  }

  const reachable = new Set([source]);
  const queue = [source];
  while (queue.length) {
    const current = queue.shift();
    for (let next = 0; next < size; next += 1) {
      if (reachable.has(next) || residual[current][next] <= EPS) continue;
      reachable.add(next);
      queue.push(next);
    }
  }
  const cutEdges = graph.edges.filter(edge => reachable.has(graph.index.get(edge.from)) && !reachable.has(graph.index.get(edge.to)))
    .map(edge => ({ ...edge, weight: round(edge.weight) }));
  let bottleneckEdge = null;
  for (const edge of cutEdges) {
    if (!bottleneckEdge || edge.weight < bottleneckEdge.weight
      || (edge.weight === bottleneckEdge.weight && compareStrings(`${edge.from}->${edge.to}`, `${bottleneckEdge.from}->${bottleneckEdge.to}`) < 0)) {
      bottleneckEdge = edge;
    }
  }
  const connected = reachable.has(sink) === false && maxFlow > EPS;
  return {
    maxFlow: round(maxFlow),
    minCutValue: round(cutEdges.reduce((total, edge) => total + edge.weight, 0)),
    cutEdges,
    bottleneckEdge,
    connected,
    reachableIds: [...reachable].filter(index => index < n).map(index => graph.ids[index]).sort(compareStrings),
    iterations,
  };
}

// ---------------------------------------------------------------------------
// Model 7 - graph Laplacian coherence (Fiedler value)
// ---------------------------------------------------------------------------

/**
 * Algebraic connectivity of the undirected flow graph:
 *
 *   L = D - W,  lambda_2(L) = min_{x != 0, x ⟂ 1} x^T L x / x^T x
 *
 * lambda_2 = 0 exactly when the case is disconnected (several unrelated
 * "laundry lists"); larger values mean a tightly interlocked case. The value
 * is extracted by deflated power iteration on B = I - L / scale: the constant
 * vector has eigenvalue 1, so the largest remaining eigenvalue mu of B maps
 * back as lambda_2 = scale * (1 - mu).
 */
export function laplacianCoherence(rawGraph) {
  const graph = normalizeGraph(rawGraph);
  const n = graph.ids.length;
  if (n <= 1) return { fiedlerValue: 0, normalizedCohesion: 0, connected: n === 1, iterations: 0 };
  const adjacency = symmetrizedAdjacency(adjacencyMatrix(graph));
  const degree = adjacency.map(row => sum(row));
  const laplacian = adjacency.map((row, i) => row.map((value, j) => (i === j ? degree[i] - value : -value)));

  // Connectivity check via BFS over the symmetrised graph.
  const seen = new Set([0]);
  const queue = [0];
  while (queue.length) {
    const current = queue.shift();
    for (let next = 0; next < n; next += 1) {
      if (adjacency[current][next] > EPS && !seen.has(next)) { seen.add(next); queue.push(next); }
    }
  }
  if (seen.size < n) return { fiedlerValue: 0, normalizedCohesion: 0, connected: false, iterations: 0 };

  const scale = Math.max(1, 2 * Math.max(...degree));
  const shift = laplacian.map((row, i) => row.map((value, j) => (i === j ? 1 - value / scale : -value / scale)));
  const project = vector => {
    const mu = mean(vector);
    return vector.map(value => value - mu);
  };
  const { eigenvalue, iterations, converged } = powerIteration(shift, { maxIterations: 500, project, start: Array.from({ length: n }, (_, i) => i + 1) });
  const fiedler = clamp(scale * (1 - eigenvalue), 0, 2 * scale);
  return {
    fiedlerValue: round(fiedler),
    normalizedCohesion: round(fiedler / n),
    connected: fiedler > 1e-9,
    iterations,
    converged,
  };
}

// ---------------------------------------------------------------------------
// Model 8 - time-decayed Shannon clash entropy
// ---------------------------------------------------------------------------

/**
 * Judge attention as a decaying distribution over clash events:
 *
 *   p_i ∝ w_i * exp(-decay * (t_max - t_i)),  H = -sum p_i ln p_i
 *
 * Recent clashes dominate, so a low entropy means the judge is hearing one
 * repeated exchange (attention concentrated) while a high entropy means the
 * clash is spread across the case. `effectiveClashes = exp(H)` is the
 * perplexity-style count of genuinely distinct exchanges.
 */
export function clashEntropy(events, options = {}) {
  const decay = Math.max(0, finite(options.decay, 0.2));
  const clean = (Array.isArray(events) ? events : []).map((event, index) => ({
    index,
    t: finite(event?.t ?? event?.speechIndex ?? event?.atSeconds, index),
    weight: clamp(finite(event?.weight, 1), 0, 1000),
    side: typeof event?.side === 'string' ? event.side : undefined,
  })).filter(event => event.weight > 0);
  if (!clean.length) return { entropy: 0, normalizedEntropy: 0, effectiveClashes: 0, distribution: [] };
  const latest = Math.max(...clean.map(event => event.t));
  const raw = clean.map(event => event.weight * Math.exp(-decay * (latest - event.t)));
  const total = sum(raw) || 1;
  const probabilities = raw.map(value => value / total);
  const entropy = shannonEntropy(probabilities);
  const normalized = clean.length > 1 ? entropy / Math.log(clean.length) : 0;
  return {
    entropy: round(entropy),
    normalizedEntropy: round(clamp(normalized, 0, 1)),
    effectiveClashes: round(Math.exp(entropy)),
    distribution: clean.map((event, index) => ({ index: event.index, t: event.t, side: event.side, probability: round(probabilities[index]) })),
  };
}

// ---------------------------------------------------------------------------
// Model 9 - asymmetric rebuttal elasticity
// ---------------------------------------------------------------------------

/**
 * Marginal impact decay of one node under incoming pressure:
 *
 *   I(P) = I_0 * exp(-kappa * P),  P = rebuttal + 1.8 * weighing - 0.5 * support
 *   elasticity = (dI/dP) * (P / I) = -kappa * P
 *
 * I_0 is the node's downstream reach (max-product closure, 0.5 decay per hop).
 * The elasticity is the percentage impact lost per percent more pressure, so
 * |elasticity| grows with P while impact itself shrinks - the asymmetry that
 * makes late rebuttals more valuable than early ones.
 */
export function rebuttalElasticity(rawGraph, nodeId, options = {}) {
  const graph = normalizeGraph(rawGraph);
  const id = String(nodeId ?? '');
  const kappa = clamp(finite(options.kappa, 0.75), 0.01, 10);
  if (!graph.index.has(id)) return { nodeId: id, known: false, impact: 0, baselineImpact: 0, pressure: 0, elasticity: 0, marginalReturn: 0 };
  const closure = maxProductClosure(graph, 0.5);
  const index = graph.index.get(id);
  const baselineImpact = sum(closure[index].filter((_, target) => target !== index));
  let pressure = 0;
  for (const edge of graph.edges) {
    if (edge.to !== id) continue;
    if (edge.kind === 'supports') pressure -= 0.5 * edge.weight;
    else if (edge.kind === 'weighs_against') pressure += 1.8 * edge.weight;
    else pressure += edge.weight;
  }
  pressure = Math.max(0, pressure);
  const attenuation = Math.exp(-kappa * pressure);
  const impact = baselineImpact * attenuation;
  const elasticity = pressure > EPS ? -kappa * pressure : 0;
  return {
    nodeId: id,
    known: true,
    impact: round(impact),
    baselineImpact: round(baselineImpact),
    pressure: round(pressure),
    elasticity: round(elasticity),
    marginalReturn: round(-kappa * impact),
  };
}

/** Total impact of a graph: sum of off-diagonal max-product paths with hop decay. */
export function graphVitality(rawGraph, decay = 0.5) {
  const graph = normalizeGraph(rawGraph);
  const closure = maxProductClosure(graph, decay);
  let vitality = 0;
  for (let i = 0; i < closure.length; i += 1) {
    for (let j = 0; j < closure.length; j += 1) if (i !== j) vitality += closure[i][j];
  }
  return vitality;
}

// ---------------------------------------------------------------------------
// Model 10 - leave-one-out counterfactual drop
// ---------------------------------------------------------------------------

/**
 * Exact leave-one-out sensitivity:
 *
 *   Delta S_i = S(G) - S(G \ { i })
 *
 * with S = graph vitality (sum of decayed max-product paths). The full sweep is
 * O(V * (V + E)^3) but V is a debate flow (tens of nodes), and the result names
 * the single node whose removal costs the case most - the structural MVP and,
 * read in reverse, its most load-bearing vulnerability.
 */
export function counterfactualDrop(rawGraph, scoreFn) {
  const graph = normalizeGraph(rawGraph);
  const score = typeof scoreFn === 'function' ? scoreFn : candidate => graphVitality(candidate);
  const baseline = finite(score(graph), 0);
  const entries = graph.ids.map(id => {
    const remaining = {
      nodes: graph.ids.filter(other => other !== id).map(other => ({ id: other })),
      edges: graph.edges.filter(edge => edge.from !== id && edge.to !== id),
    };
    const without = finite(score(remaining), 0);
    const drop = baseline - without;
    return { nodeId: id, drop: round(drop), normalizedDrop: baseline > EPS ? round(drop / baseline) : 0 };
  }).sort((left, right) => right.drop - left.drop || compareStrings(left.nodeId, right.nodeId));
  return {
    baseline: round(baseline),
    drops: entries.map((entry, index) => ({ ...entry, rank: index + 1 })),
    mostCriticalNodeId: entries.length ? entries[0].nodeId : null,
    leastCriticalNodeId: entries.length ? entries[entries.length - 1].nodeId : null,
  };
}
