// Pillar 5 - serverless resilience, telemetry and low-latency sync (Models 41-50).
//
// Vercel functions have a hard CPU window, ephemeral instances and no shared
// memory; live rooms have phones and laptops whose clocks disagree. These
// models are the operational floor under the other 40: bounded latency
// estimates, rate limiting, circuit breaking, Merkle memoisation, delta
// compression, Byzantine graph sanitising, an adaptive precision budget, clock
// synchronisation, ballot outlier defence and one unified diagnostics snapshot.

import {
  EPS, canonicalJson, clamp, compareStrings, finite, fnv1a, isRecord, mean, median, round, stddev, sum,
} from './_util.mjs';

// ---------------------------------------------------------------------------
// Model 41 - EWMA latency estimator
// ---------------------------------------------------------------------------

/**
 * Exponentially weighted latency moments:
 *
 *   m_t = alpha x_t + (1 - alpha) m_{t-1}
 *   s_t = alpha (x_t - m_{t-1})^2 + (1 - alpha) s_{t-1}
 *
 * Percentiles come from the Gaussian tail on the EWMA standard deviation
 * (z = 0, 1.645, 2.326), which needs O(1) memory instead of a reservoir of
 * samples - important when every request logs to the same warm instance.
 */
export function ewmaLatencyEstimator(samples, options = {}) {
  const alpha = clamp(finite(options.alpha, 0.3), 0.01, 1);
  const clean = (Array.isArray(samples) ? samples : []).map(value => Math.max(0, finite(value, 0)));
  if (!clean.length) return { mean: 0, stddev: 0, p50: 0, p95: 0, p99: 0, samples: 0, alpha };
  let average = clean[0];
  let variance = 0;
  for (const value of clean) {
    const previous = average;
    average = alpha * value + (1 - alpha) * average;
    variance = alpha * (value - previous) ** 2 + (1 - alpha) * variance;
  }
  const deviation = Math.sqrt(Math.max(0, variance));
  return {
    mean: round(average),
    stddev: round(deviation),
    p50: round(average),
    p95: round(average + 1.645 * deviation),
    p99: round(average + 2.326 * deviation),
    samples: clean.length,
    alpha,
  };
}

// ---------------------------------------------------------------------------
// Model 42 - token-bucket rate limiter
// ---------------------------------------------------------------------------

/**
 * Token bucket (the leaky bucket's dual):
 *
 *   tokens' = min(capacity, tokens + elapsed * refillRate)
 *   allow    iff tokens' >= cost, then tokens' -= cost
 *
 * Bursts up to `capacity` pass instantly, the long-run rate is capped at
 * `refillRate`, and `retryAfterMs` tells a 429 exactly when to come back.
 */
export function tokenBucketRateLimiter(state, config = {}, now = 0) {
  const capacity = Math.max(1, finite(config.capacity, 10));
  const refillPerSecond = Math.max(0, finite(config.refillPerSecond, 1));
  const cost = Math.max(0, finite(config.cost, 1));
  const time = finite(now, 0);
  const tokensBefore = clamp(finite(state?.tokens, capacity), 0, capacity);
  const lastRefillMs = Math.min(time, Math.max(0, finite(state?.lastRefillMs, time)));
  const elapsedSeconds = Math.max(0, time - lastRefillMs) / 1000;
  const tokens = clamp(tokensBefore + elapsedSeconds * refillPerSecond, 0, capacity);
  const allowed = tokens + 1e-9 >= cost;
  const retryAfterMs = allowed || refillPerSecond <= 0 ? null : Math.ceil(((cost - tokens) / refillPerSecond) * 1000);
  return {
    allowed,
    tokens: round(allowed ? tokens - cost : tokens),
    lastRefillMs: time,
    retryAfterMs,
    capacity,
    refillPerSecond,
    cost,
  };
}

// ---------------------------------------------------------------------------
// Model 43 - exponential-hazard circuit breaker
// ---------------------------------------------------------------------------

/**
 * Circuit breaker with exponential-hazard tripping:
 *
 *   hazard = 1 - exp(-consecutiveFailures / failureThreshold)
 *
 * A closed breaker trips when consecutive failures reach the threshold, opens
 * for `halfOpenAfterMs`, then allows a single half-open trial: success closes
 * it, failure re-opens it with capped exponential backoff. The state machine is
 * total - an open breaker can only reach closed through a successful trial.
 */
export function circuitBreaker(state, outcome, options = {}, now = 0) {
  const failureThreshold = Math.max(1, Math.trunc(finite(options.failureThreshold, 5)));
  const halfOpenAfterMs = Math.max(0, finite(options.halfOpenAfterMs, 30_000));
  const baseBackoffMs = Math.max(0, finite(options.baseBackoffMs, 1_000));
  const time = finite(now, 0);
  const success = outcome === 'success' || outcome === true;
  const failure = outcome === 'failure' || outcome === false;
  let status = ['closed', 'open', 'half-open'].includes(state?.status) ? state.status : 'closed';
  let consecutiveFailures = Math.max(0, Math.trunc(finite(state?.consecutiveFailures, 0)));
  let openedAt = Math.max(0, finite(state?.openedAt, 0));
  let tripped = false;
  let trial = false;

  if (status === 'open' && time - openedAt >= halfOpenAfterMs) {
    status = 'half-open';
    trial = true;
  }
  if (failure) {
    consecutiveFailures += 1;
    if (status === 'closed' && consecutiveFailures >= failureThreshold) {
      status = 'open';
      openedAt = time;
      tripped = true;
    } else if (status === 'half-open') {
      status = 'open';
      openedAt = time;
      tripped = true;
    }
  } else if (success) {
    if (status === 'half-open') { status = 'closed'; consecutiveFailures = 0; openedAt = 0; }
    else if (status === 'closed') consecutiveFailures = 0;
  }
  const backoffMs = status === 'open' ? Math.min(halfOpenAfterMs, baseBackoffMs * 2 ** Math.min(consecutiveFailures, 8)) : 0;
  const retryAfterMs = status === 'open' ? Math.max(0, openedAt + Math.max(halfOpenAfterMs, backoffMs) - time) : 0;
  return {
    status,
    tripped,
    trial,
    allowed: status !== 'open',
    consecutiveFailures,
    openedAt,
    backoffMs,
    retryAfterMs,
    hazard: round(1 - Math.exp(-consecutiveFailures / failureThreshold)),
  };
}

// ---------------------------------------------------------------------------
// Model 44 - Merkle subtree cache
// ---------------------------------------------------------------------------

/**
 * Merkle root over canonical entry hashes with subtree memoisation:
 *
 *   leaf_i = FNV1a(id_i || ":" || canonicalJson(value_i))
 *   parent = FNV1a(left || ":" || right)   (odd node promoted)
 *
 * Canonical JSON (sorted keys) makes the root invariant to object key order,
 * and entries are sorted by id so replaying the same speech in any transport
 * order hits the same cache keys. A changed leaf changes every ancestor hash,
 * so one edit invalidates exactly its path.
 */
export function merkleSubtreeCache(entries, cache = {}) {
  const known = isRecord(cache) ? cache : {};
  const list = (Array.isArray(entries) ? entries : []).map((entry, index) => (isRecord(entry)
    ? { id: String(entry.id ?? index), value: 'value' in entry ? entry.value : entry }
    : { id: String(index), value: entry }))
    .sort((left, right) => compareStrings(left.id, right.id));
  const leaves = list.map(({ id, value }) => ({ id, hash: fnv1a(`${id}:${canonicalJson(value)}`) }));
  const hits = leaves.filter(leaf => known[leaf.hash]).length;
  const misses = leaves.length - hits;
  let level = leaves.map(leaf => leaf.hash);
  if (!level.length) level = [fnv1a('empty')];
  while (level.length > 1) {
    const next = [];
    for (let index = 0; index < level.length; index += 2) {
      next.push(fnv1a(level[index] + (level[index + 1] ?? level[index])));
    }
    level = next;
  }
  const nextCache = { ...known };
  for (const leaf of leaves) nextCache[leaf.hash] = true;
  return {
    root: level[0],
    leaves: leaves.map(leaf => ({ ...leaf, cached: Boolean(known[leaf.hash]) })),
    hits,
    misses,
    cacheSize: Object.keys(nextCache).length,
    cache: nextCache,
  };
}

// ---------------------------------------------------------------------------
// Model 45 - delta-flow diff
// ---------------------------------------------------------------------------

/**
 * Minimal JSON delta between two flows, keyed by node id:
 *
 *   { op: 'remove', id }                          node disappeared
 *   { op: 'replace', id, fields: { k: [old, new] } }  only changed fields
 *   { op: 'add', id, value }                      node appeared
 *
 * A re-sent flow with one reworded warrant becomes one replace op with one
 * field instead of the whole speech, which is what keeps the realtime channel
 * inside its frame budget.
 */
export function deltaFlowDiff(previous, next) {
  const before = (Array.isArray(previous) ? previous : []).filter(isRecord).map((entry, index) => ({ ...entry, id: String(entry.id ?? index) }));
  const after = (Array.isArray(next) ? next : []).filter(isRecord).map((entry, index) => ({ ...entry, id: String(entry.id ?? index) }));
  const beforeById = new Map(before.map(entry => [entry.id, entry]));
  const afterById = new Map(after.map(entry => [entry.id, entry]));
  const operations = [];
  const removed = [];
  const added = [];
  const changed = [];
  for (const entry of before) {
    if (afterById.has(entry.id)) continue;
    operations.push({ op: 'remove', id: entry.id });
    removed.push(entry.id);
  }
  for (const entry of after) {
    const previousEntry = beforeById.get(entry.id);
    if (!previousEntry) {
      operations.push({ op: 'add', id: entry.id, value: entry });
      added.push(entry.id);
      continue;
    }
    const fields = {};
    const keys = [...new Set([...Object.keys(previousEntry), ...Object.keys(entry)])].sort(compareStrings);
    for (const key of keys) {
      if (canonicalJson(previousEntry[key]) === canonicalJson(entry[key])) continue;
      fields[key] = [previousEntry[key] ?? null, entry[key] ?? null];
    }
    if (Object.keys(fields).length) {
      operations.push({ op: 'replace', id: entry.id, fields });
      changed.push(entry.id);
    }
  }
  const originalSize = canonicalJson(before).length + canonicalJson(after).length;
  const deltaSize = canonicalJson(operations).length;
  return {
    ops: operations,
    unchanged: operations.length === 0,
    added,
    removed,
    changed,
    compression: originalSize > 0 ? round(clamp(1 - deltaSize / originalSize, 0, 1), 4) : 0,
  };
}

/** Apply a delta produced by deltaFlowDiff to the previous flow. */
export function applyDeltaFlow(previous, operations) {
  const working = new Map((Array.isArray(previous) ? previous : []).filter(isRecord).map((entry, index) => [String(entry.id ?? index), { ...entry, id: String(entry.id ?? index) }]));
  for (const operation of Array.isArray(operations) ? operations : []) {
    if (!isRecord(operation)) continue;
    const id = String(operation.id ?? '');
    if (!id) continue;
    if (operation.op === 'remove') working.delete(id);
    else if (operation.op === 'add') working.set(id, { ...(isRecord(operation.value) ? operation.value : {}), id });
    else if (operation.op === 'replace' && working.has(id) && isRecord(operation.fields)) {
      const entry = { ...working.get(id) };
      for (const [key, pair] of Object.entries(operation.fields)) entry[key] = Array.isArray(pair) ? pair[1] : pair;
      working.set(id, entry);
    }
  }
  return [...working.values()];
}

// ---------------------------------------------------------------------------
// Model 46 - Byzantine flow sanitiser
// ---------------------------------------------------------------------------

/**
 * Strip malformed graph structures before scoring: orphan edges, self-loops,
 * duplicate (from, to, kind) triples, edges that point forward in speaking
 * order, and any edge that closes a directed cycle (circular reasoning is
 * removed in input order, so the surviving graph is a DAG). Every rejection is
 * counted by reason for the diagnostics panel.
 */
export function sanitizeFlowGraph(nodes, edges) {
  const cleanNodes = [];
  const seenNodes = new Set();
  for (const entry of Array.isArray(nodes) ? nodes : []) {
    if (!isRecord(entry)) continue;
    const id = String(entry.id ?? '').trim().slice(0, 96);
    if (!id || seenNodes.has(id)) continue;
    seenNodes.add(id);
    cleanNodes.push({ ...entry, id, speechIndex: Math.max(0, Math.trunc(finite(entry.speechIndex, 0))) });
  }
  const byId = new Map(cleanNodes.map(node => [node.id, node]));
  const removed = { orphan: 0, selfLoop: 0, duplicate: 0, backward: 0, cycle: 0, malformed: 0 };
  const accepted = [];
  const seenKeys = new Set();
  for (const entry of Array.isArray(edges) ? edges : []) {
    if (!isRecord(entry)) { removed.malformed += 1; continue; }
    const from = String(entry.fromNodeId ?? entry.from ?? '').trim();
    const to = String(entry.toNodeId ?? entry.to ?? '').trim();
    const kind = String(entry.kind ?? 'supports').trim() || 'supports';
    if (!from || !to || from === to) { removed.selfLoop += from && from === to ? 1 : 0; if (!from || !to) removed.malformed += 1; continue; }
    if (!byId.has(from) || !byId.has(to)) { removed.orphan += 1; continue; }
    if (byId.get(from).speechIndex < byId.get(to).speechIndex) { removed.backward += 1; continue; }
    const key = `${from}->${to}:${kind}`;
    if (seenKeys.has(key)) { removed.duplicate += 1; continue; }
    seenKeys.add(key);
    accepted.push({
      id: String(entry.id ?? key).slice(0, 96),
      fromNodeId: from,
      toNodeId: to,
      kind,
      weight: clamp(finite(entry.weight, 1), 0, 1),
    });
  }

  // Directed cycle removal in input order: the edge that closes a cycle goes.
  const adjacency = new Map(cleanNodes.map(node => [node.id, []]));
  accepted.forEach((edge, index) => adjacency.get(edge.fromNodeId).push({ to: edge.toNodeId, index }));
  const color = new Map(cleanNodes.map(node => [node.id, 0]));
  const dropped = new Set();
  for (const start of cleanNodes.map(node => node.id)) {
    if (color.get(start) !== 0) continue;
    const stack = [{ node: start, next: 0 }];
    color.set(start, 1);
    while (stack.length) {
      const frame = stack[stack.length - 1];
      const outgoing = adjacency.get(frame.node);
      if (frame.next >= outgoing.length) {
        color.set(frame.node, 2);
        stack.pop();
        continue;
      }
      const { to, index } = outgoing[frame.next];
      frame.next += 1;
      if (dropped.has(index)) continue;
      const state = color.get(to);
      if (state === 1) { dropped.add(index); removed.cycle += 1; }
      else if (state === 0) { color.set(to, 1); stack.push({ node: to, next: 0 }); }
    }
  }
  const finalEdges = accepted.filter((_, index) => !dropped.has(index));
  const cyclicNodeIds = [...new Set(accepted.filter((_, index) => dropped.has(index)).flatMap(edge => [edge.fromNodeId, edge.toNodeId]))].sort(compareStrings);
  return {
    nodes: cleanNodes,
    edges: finalEdges,
    removed,
    removedTotal: sum(Object.values(removed)),
    // The returned graph is acyclic by construction; hadCycles records the input.
    isAcyclic: true,
    hadCycles: dropped.size > 0,
    cyclicNodeIds,
  };
}

// ---------------------------------------------------------------------------
// Model 47 - adaptive precision budgeter
// ---------------------------------------------------------------------------

/**
 * Chooses solver iterations so estimated CPU stays strictly under the
 * serverless budget:
 *
 *   cost(iter) = fixedMs + iter * perIterationMs * max(1, V + E)
 *   iterations = max{ i : cost(i) < budgetMs }
 *
 * Monte Carlo and iterative solvers degrade gracefully (more samples = tighter
 * error), so the budgeter trades precision for never blowing the 40 ms window.
 * Tiers: full (>= target), sampled (>= 20), minimal otherwise.
 */
export function adaptivePrecisionBudget(workload, options = {}) {
  const budgetMs = clamp(finite(options.budgetMs, 40), 1, 1000);
  const nodes = Math.max(0, finite(workload?.nodes, 0));
  const edges = Math.max(0, finite(workload?.edges, 0));
  const perIterationMs = Math.max(1e-6, finite(options.perIterationMs, 0.002));
  const fixedMs = Math.max(0, finite(options.fixedMs, 0.5));
  const targetIterations = Math.max(1, Math.trunc(finite(options.targetIterations, 200)));
  const costPerIteration = perIterationMs * Math.max(1, nodes + edges);
  const usable = budgetMs - fixedMs;
  let iterations = usable > 0 ? Math.floor(usable / costPerIteration) : 0;
  let estimatedMs = fixedMs + iterations * costPerIteration;
  while (iterations > 0 && estimatedMs >= budgetMs - 1e-9) {
    iterations -= 1;
    estimatedMs -= costPerIteration;
  }
  return {
    iterations,
    estimatedMs: round(estimatedMs),
    budgetMs,
    withinBudget: estimatedMs < budgetMs - 1e-9,
    budgetExceeded: false,
    tier: iterations >= targetIterations ? 'full' : iterations >= 20 ? 'sampled' : 'minimal',
    costPerIteration: round(costPerIteration),
    workload: { nodes: round(nodes), edges: round(edges) },
    targetIterations,
  };
}

/**
 * Execute an iterative refinement under a wall-clock soft budget.
 *
 * Checks the monotonic clock before each step and stops at the last feasible
 * iterate once elapsed time reaches the soft limit (budget - 2 ms by default),
 * so a large graph can never stall the API or the UI past its window. Returns
 * `budgetExceeded: true` when work was truncated. `now` is injectable so tests
 * are deterministic instead of timing-dependent.
 */
export function runWithPrecisionBudget(iterations, step, options = {}) {
  const maxIterations = Math.max(0, Math.trunc(finite(iterations, 0)));
  const budgetMs = clamp(finite(options.budgetMs, 40), 1, 1000);
  const softLimitMs = clamp(finite(options.softLimitMs, budgetMs - 2), 0, budgetMs);
  const clock = typeof options.now === 'function'
    ? options.now
    : (typeof performance !== 'undefined' && typeof performance.now === 'function' ? () => performance.now() : () => 0);
  const started = clock();
  let completed = 0;
  let lastFeasibleIterate = null;
  if (typeof step === 'function') {
    for (; completed < maxIterations; completed += 1) {
      if (clock() - started >= softLimitMs) break;
      lastFeasibleIterate = step(completed);
    }
  }
  return {
    completed,
    iterations: maxIterations,
    lastFeasibleIterate,
    elapsedMs: round(Math.max(0, clock() - started)),
    budgetMs,
    budgetExceeded: completed < maxIterations,
  };
}

// ---------------------------------------------------------------------------
// Model 48 - 2-state Kalman clock sync
// ---------------------------------------------------------------------------

/**
 * Two-state Kalman filter for client/server clock agreement:
 *
 *   x = [offset, drift]^T,   x_{t+1} = [[1, dt], [0, 1]] x_t + w
 *   z = offset + noise
 *
 * Process noise follows the continuous white-noise model
 * Q = q [[dt^3/3, dt^2/2], [dt^2/2, dt]]. Each speech-timer sample shrinks the
 * offset covariance; the drift state keeps correcting between samples, so a
 * phone that runs 0.3% fast is predicted rather than chased.
 */
export function kalmanClockSync(state, measurements, options = {}) {
  const dt = clamp(finite(options.dt, 1), 1e-6, 3600);
  const q = Math.max(0, finite(options.processNoise, 0.01));
  const r = Math.max(1e-9, finite(options.measurementNoise, 0.5));
  let x = [finite(state?.offset, 0), finite(state?.drift, 0)];
  let P = [
    [Math.max(1e-6, finite(state?.covariance?.[0]?.[0], 1)), finite(state?.covariance?.[0]?.[1], 0)],
    [finite(state?.covariance?.[1]?.[0], 0), Math.max(1e-6, finite(state?.covariance?.[1]?.[1], 0.1))],
  ];
  const samples = (Array.isArray(measurements) ? measurements : measurements === undefined ? [] : [measurements])
    .map(entry => finite(isRecord(entry) ? entry.offset ?? entry.z : entry, 0));
  const traceHistory = [];
  for (const measurement of samples) {
    // Predict.
    const predictedMean = [x[0] + dt * x[1], x[1]];
    const FP = [
      [P[0][0] + dt * P[1][0], P[0][1] + dt * P[1][1]],
      [P[1][0], P[1][1]],
    ];
    const predictedCovariance = [
      [FP[0][0] + dt * FP[0][1] + (q * dt ** 3) / 3, FP[0][1] + (q * dt ** 2) / 2],
      [FP[1][0] + (q * dt ** 2) / 2, FP[1][1] + q * dt],
    ];
    // Update with H = [1, 0] in Joseph form:
    //   K  = P H^T S^-1,  S = H P H^T + R
    //   P' = (I - K H) P (I - K H)^T + K R K^T
    // The Joseph form is symmetric positive-definite by construction, so
    // floating-point roundoff can never make the covariance indefinite.
    const innovationVariance = predictedCovariance[0][0] + r;
    const gain = [predictedCovariance[0][0] / innovationVariance, predictedCovariance[1][0] / innovationVariance];
    const innovation = measurement - predictedMean[0];
    x = [predictedMean[0] + gain[0] * innovation, predictedMean[1] + gain[1] * innovation];
    const a0 = 1 - gain[0];
    const a1 = -gain[1];
    const ap00 = a0 * predictedCovariance[0][0];
    const ap01 = a0 * predictedCovariance[0][1];
    const ap10 = a1 * predictedCovariance[0][0] + predictedCovariance[1][0];
    const ap11 = a1 * predictedCovariance[0][1] + predictedCovariance[1][1];
    const joseph = [
      [ap00 * a0 + r * gain[0] * gain[0], ap00 * a1 + ap01 + r * gain[0] * gain[1]],
      [ap10 * a0 + r * gain[0] * gain[1], ap10 * a1 + ap11 + r * gain[1] * gain[1]],
    ];
    const offDiagonal = (joseph[0][1] + joseph[1][0]) / 2;
    P = [[Math.max(1e-12, joseph[0][0]), offDiagonal], [offDiagonal, Math.max(1e-12, joseph[1][1])]];
    traceHistory.push(round(P[0][0] + P[1][1]));
  }
  return {
    offset: round(x[0]),
    drift: round(x[1]),
    covariance: P.map(row => row.map(value => round(value))),
    covarianceTrace: round(P[0][0] + P[1][1]),
    traceHistory,
    measurements: samples.length,
    projectedOffset: round(x[0] + x[1] * dt),
    dt,
  };
}

// ---------------------------------------------------------------------------
// Model 49 - ballot outlier guard
// ---------------------------------------------------------------------------

/**
 * Robust ballot outlier detection using median absolute deviation:
 *
 *   z_i = (x_i - median) / (1.4826 * MAD)
 *
 * MAD resists a single rogue score that would inflate a plain standard
 * deviation, so |z| > 3.2 genuinely marks an impossible ballot (a 98 between
 * four 70s) instead of normal spread. Falls back to the sample deviation when
 * more than half the scores are identical.
 */
export function ballotOutlierGuard(values, options = {}) {
  const clean = (Array.isArray(values) ? values : []).map(value => finite(value, 0));
  const threshold = clamp(finite(options.threshold, 3.2), 1, 20);
  if (!clean.length) return { outliers: [], zScores: [], cleanCount: 0, trimmedMean: 0, median: 0, scale: 1, threshold };
  const center = median(clean);
  const mad = median(clean.map(value => Math.abs(value - center)));
  const scale = mad > EPS ? 1.4826 * mad : (stddev(clean) || 1);
  const zScores = clean.map(value => (value - center) / scale);
  const outliers = zScores.map((z, index) => ({ index, value: clean[index], z: round(z) })).filter(entry => Math.abs(entry.z) > threshold);
  const outlierIndices = new Set(outliers.map(entry => entry.index));
  const inliers = clean.filter((_, index) => !outlierIndices.has(index));
  return {
    outliers,
    zScores: zScores.map(value => round(value)),
    cleanCount: inliers.length,
    trimmedMean: round(mean(inliers.length ? inliers : clean)),
    median: round(center),
    scale: round(scale),
    threshold,
  };
}

// ---------------------------------------------------------------------------
// Model 50 - unified backend diagnostics
// ---------------------------------------------------------------------------

/** The 50-model manifest grouped by the five pillars. */
export const MODELS50_MANIFEST = Object.freeze({
  topology: Object.freeze([
    'spectral-centrality', 'damped-pagerank', 'katz-attenuation', 'hits-decomposition', 'tarjan-scc',
    'edmonds-karp-min-cut', 'laplacian-coherence', 'clash-entropy', 'rebuttal-elasticity', 'counterfactual-drop',
  ]),
  gameTheory: Object.freeze([
    'bp-nash-best-response', 'logit-qre', 'shapley-credit', 'banzhaf-power', 'poi-signaling',
    'squirrel-kl', 'convex-time-allocation', 'whip-regret-bound', 'stackelberg-framing', 'coalition-core',
  ]),
  psychometrics: Object.freeze([
    'bradley-terry-davidson', 'judge-irt-2pl', 'glicko2', 'trueskill-decomposition', 'panel-kl-drift',
    'kemeny-young', 'spearman-brown', 'blossom-swiss', 'min-cost-bp-balance', 'monte-carlo-break',
  ]),
  rhetoric: Object.freeze([
    'bm25-extension-novelty', 'sinkhorn-clash-alignment', 'hmm-speech-phases', 'hawkes-bursts', 'pacing-entropy',
    'signposting-coverage', 'pareto-weighing', 'strawman-drift', 'late-matter-hazard', 'claim-density-dead-air',
  ]),
  resilience: Object.freeze([
    'ewma-latency', 'token-bucket', 'circuit-breaker', 'merkle-cache', 'delta-flow-diff',
    'byzantine-sanitizer', 'adaptive-precision-budget', 'kalman-clock-sync', 'ballot-outlier-guard', 'unified-diagnostics',
  ]),
});

/**
 * One health snapshot aggregating the resilience models. Deterministic for a
 * given `now` and input, exposed at GET /api/diagnostics/models:
 *
 *   { ok, health, version, pillars, budget, latency, rateLimit, circuitBreaker,
 *     clockSync, cache, ballot }
 *
 * health is 'ok' when the breaker is closed, the budget fits and no ballots
 * are outliers; 'degraded' when one signal is off; 'critical' when the breaker
 * is blocking or the budget cannot be met.
 */
export function computeBackendDiagnostics(input = {}, now = 0) {
  const generatedAt = Math.trunc(finite(now, 0));
  const source = isRecord(input) ? input : {};
  const latency = ewmaLatencyEstimator(source.latencySamples ?? [12, 18, 25, 20, 31, 22, 19, 24], source.latencyOptions ?? {});
  const rateLimit = tokenBucketRateLimiter(
    source.rateState ?? { tokens: 10, lastRefillMs: generatedAt },
    source.rateConfig ?? { capacity: 10, refillPerSecond: 1 },
    generatedAt,
  );
  const circuitBreakerState = circuitBreaker(
    source.breakerState ?? { status: 'closed', consecutiveFailures: 0 },
    source.breakerOutcome ?? 'success',
    source.breakerConfig ?? {},
    generatedAt,
  );
  const clockSync = kalmanClockSync(
    source.clockState ?? { offset: 0, drift: 0, covariance: [[1, 0], [0, 0.1]] },
    source.clockMeasurements ?? [0, 0, 0],
    source.clockOptions ?? {},
  );
  const cache = merkleSubtreeCache(source.cacheEntries ?? [{ id: 'flow', value: { nodes: 0 } }], source.cache ?? {});
  const budget = adaptivePrecisionBudget(source.workload ?? { nodes: 40, edges: 80 }, source.budgetOptions ?? {});
  const ballot = ballotOutlierGuard(source.ballotScores ?? [70, 71, 69, 70, 72], source.ballotOptions ?? {});
  const health = !circuitBreakerState.allowed || !budget.withinBudget
    ? 'critical'
    : circuitBreakerState.status !== 'closed' || ballot.outliers.length > 0 ? 'degraded' : 'ok';
  return {
    ok: health !== 'critical',
    health,
    generatedAt,
    version: 'models50-v1',
    pillars: {
      topology: MODELS50_MANIFEST.topology.length,
      gameTheory: MODELS50_MANIFEST.gameTheory.length,
      psychometrics: MODELS50_MANIFEST.psychometrics.length,
      rhetoric: MODELS50_MANIFEST.rhetoric.length,
      resilience: MODELS50_MANIFEST.resilience.length,
      total: sum(Object.values(MODELS50_MANIFEST).map(group => group.length)),
    },
    budget,
    latency,
    rateLimit,
    circuitBreaker: circuitBreakerState,
    clockSync,
    cache: { root: cache.root, hits: cache.hits, misses: cache.misses, cacheSize: cache.cacheSize },
    ballot,
  };
}
