// Shared numeric and graph helpers for the 50-model debate-math kernel.
//
// Everything here is pure, deterministic and dependency-free so the browser
// library (through src/lib/debateMath/models50) and the Vercel serverless
// bundle (api/_lib) run byte-identical mathematics. Functions never throw on
// malformed input: untrusted room payloads are sanitised into finite numbers.

export const EPS = 1e-12;

export const isRecord = value => typeof value === 'object' && value !== null && !Array.isArray(value);

export const finite = (value, fallback = 0) => (Number.isFinite(Number(value)) ? Number(value) : fallback);

export const clamp = (value, min, max) => Math.min(max, Math.max(min, finite(value, min)));

export const text = (value, max = 200) => (typeof value === 'string' ? value.trim().slice(0, max) : '');

export const round = (value, places = 6) => {
  if (!Number.isFinite(value)) return 0;
  const scale = 10 ** places;
  return Math.round(value * scale) / scale;
};

export const compareStrings = (left, right) => (left < right ? -1 : left > right ? 1 : 0);

export const sum = values => values.reduce((total, value) => total + value, 0);

export const mean = values => (values.length ? sum(values) / values.length : 0);

export const variance = values => {
  if (values.length < 2) return 0;
  const mu = mean(values);
  return sum(values.map(value => (value - mu) ** 2)) / (values.length - 1);
};

export const stddev = values => Math.sqrt(variance(values));

export const median = values => {
  if (!values.length) return 0;
  const sorted = [...values].sort((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
};

/** Deterministic 32-bit PRNG (mulberry32); the same seed yields the same stream. */
export function mulberry32(seed) {
  let state = (Math.trunc(finite(seed, 1)) >>> 0) || 0x9e3779b9;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

/** Dot product of two equal-length numeric arrays (shorter one is zero-padded). */
export function dot(left, right) {
  const length = Math.min(left.length, right.length);
  let total = 0;
  for (let index = 0; index < length; index += 1) total += finite(left[index]) * finite(right[index]);
  return total;
}

export const l2Norm = vector => Math.sqrt(dot(vector, vector));

/** Unit vector, or all zeros when the input has no magnitude. */
export function l2Normalize(vector) {
  const norm = l2Norm(vector);
  if (norm <= EPS) return vector.map(() => 0);
  return vector.map(value => finite(value) / norm);
}

/** Normalise to a probability distribution; all-zero input becomes uniform. */
export function l1Normalize(vector) {
  const nonNegative = vector.map(value => Math.max(0, finite(value)));
  const total = sum(nonNegative);
  if (total <= EPS) return nonNegative.map(() => (nonNegative.length ? 1 / nonNegative.length : 0));
  return nonNegative.map(value => value / total);
}

export function cosineSimilarity(left, right) {
  const a = l2Normalize(left.map(value => finite(value)));
  const b = l2Normalize(right.map(value => finite(value)));
  const denom = l2Norm(a) * l2Norm(b);
  return denom <= EPS ? 0 : clamp(dot(a, b) / denom, -1, 1);
}

/** Numerically stable softmax over finite values. */
export function softmax(values) {
  if (!values.length) return [];
  const clean = values.map(value => finite(value));
  const max = Math.max(...clean);
  const exps = clean.map(value => Math.exp(value - max));
  const total = sum(exps);
  return total <= EPS ? exps.map(() => 1 / exps.length) : exps.map(value => value / total);
}

/** Shannon entropy in nats of a probability vector (zero terms ignored). */
export function shannonEntropy(probabilities) {
  let entropy = 0;
  for (const p of probabilities) {
    if (p > EPS) entropy -= p * Math.log(p);
  }
  return entropy;
}

/** Apply a square matrix to a vector: result[i] = sum_j matrix[i][j] * vector[j]. */
export function matVec(matrix, vector) {
  return matrix.map(row => dot(row, vector));
}

export function transpose(matrix) {
  const rows = matrix.length;
  const cols = rows ? matrix[0].length : 0;
  return Array.from({ length: cols }, (_, column) => Array.from({ length: rows }, (_, row) => matrix[row][column]));
}

export const identity = n => Array.from({ length: n }, (_, row) => Array.from({ length: n }, (_, column) => (row === column ? 1 : 0)));

export function matMul(left, right) {
  const lRows = left.length;
  const lCols = lRows ? left[0].length : 0;
  const rCols = right.length ? right[0].length : 0;
  const out = Array.from({ length: lRows }, () => new Array(rCols).fill(0));
  for (let row = 0; row < lRows; row += 1) {
    for (let inner = 0; inner < lCols; inner += 1) {
      const value = left[row][inner];
      if (!value) continue;
      for (let column = 0; column < rCols; column += 1) out[row][column] += value * right[inner][column];
    }
  }
  return out;
}

/** Power iteration returning the dominant eigenpair estimate of a square matrix. */
export function powerIteration(matrix, options = {}) {
  const n = matrix.length;
  const maxIterations = Math.max(1, Math.trunc(finite(options.maxIterations, 200)));
  const tolerance = Math.max(EPS, finite(options.tolerance, 1e-10));
  const project = typeof options.project === 'function' ? options.project : null;
  let vector = Array.from({ length: n }, (_, index) => finite(options.start?.[index], (index + 1) / n));
  if (project) vector = project(vector);
  vector = l2Normalize(vector);
  if (!n) return { vector: [], eigenvalue: 0, iterations: 0, converged: true };
  let eigenvalue = 0;
  let converged = false;
  let iterations = 0;
  for (; iterations < maxIterations; iterations += 1) {
    let next = matVec(matrix, vector);
    if (project) next = project(next);
    const norm = l2Norm(next);
    if (norm <= EPS) { vector = next; eigenvalue = 0; converged = true; break; }
    next = next.map(value => value / norm);
    const delta = Math.max(...next.map((value, index) => Math.abs(value - vector[index])));
    eigenvalue = dot(next, matVec(matrix, next));
    vector = next;
    if (delta < tolerance) { converged = true; iterations += 1; break; }
  }
  return { vector, eigenvalue, iterations, converged };
}

// ---------------------------------------------------------------------------
// Argument graph normalisation
// ---------------------------------------------------------------------------

/**
 * Sanitise an argument graph into a deterministic shape.
 *
 * Accepts `{ nodes, edges }`, a bare edge list, or `{ ids, edges }`. Nodes are
 * de-duplicated and sorted by id; edges keep the first occurrence of each
 * ordered pair (the larger weight wins), drop unknown endpoints, self-loops and
 * non-finite / non-positive capacities, and are sorted for order-independent
 * results. An optional `kind` on an edge is preserved as a short string.
 */
export function normalizeGraph(raw) {
  const source = isRecord(raw) ? raw : {};
  const rawNodes = Array.isArray(source.nodes) ? source.nodes : Array.isArray(source.ids) ? source.ids : [];
  const ids = new Set();
  for (const entry of rawNodes) {
    const id = text(isRecord(entry) ? entry.id : entry, 96);
    if (id) ids.add(id);
  }
  const rawEdges = Array.isArray(source.edges) ? source.edges : [];
  const byPair = new Map();
  for (const entry of rawEdges) {
    if (!isRecord(entry)) continue;
    const from = text(entry.from ?? entry.fromNodeId, 96);
    const to = text(entry.to ?? entry.toNodeId, 96);
    if (!from || !to || from === to || !ids.has(from) || !ids.has(to)) continue;
    // Reject NaN, Infinity, negative and zero capacities: a malformed edge must
    // never poison a spectral iteration or a min-cut residual.
    const raw = Number(entry.weight ?? 1);
    if (!Number.isFinite(raw) || raw <= 0) continue;
    const weight = Math.min(1, raw);
    const key = `${from}->${to}`;
    const existing = byPair.get(key);
    if (existing) {
      existing.weight = Math.max(existing.weight, weight);
      continue;
    }
    byPair.set(key, {
      from,
      to,
      weight,
      kind: text(entry.kind, 24) || 'supports',
    });
  }
  const nodeIds = [...ids].sort(compareStrings);
  const index = new Map(nodeIds.map((id, position) => [id, position]));
  const edges = [...byPair.values()].sort((left, right) => compareStrings(left.from, right.from) || compareStrings(left.to, right.to));
  return { ids: nodeIds, index, edges };
}

/** Dense adjacency matrix in normalized graph order: A[i][j] = weight of i -> j. */
export function adjacencyMatrix(graph) {
  const n = graph.ids.length;
  const matrix = Array.from({ length: n }, () => new Array(n).fill(0));
  for (const edge of graph.edges) matrix[graph.index.get(edge.from)][graph.index.get(edge.to)] += edge.weight;
  return matrix;
}

/** Undirected symmetrisation W = A + A^T (used by the Laplacian models). */
export function symmetrizedAdjacency(matrix) {
  return matrix.map((row, i) => row.map((value, j) => value + matrix[j][i]));
}

/** Breadth-first reachability over the directed graph. */
export function reachableFrom(graph, startIds) {
  const seen = new Set(startIds.filter(id => graph.index.has(id)));
  const queue = [...seen];
  const outgoing = new Map(graph.ids.map(id => [id, []]));
  for (const edge of graph.edges) outgoing.get(edge.from).push(edge.to);
  while (queue.length) {
    const current = queue.shift();
    for (const next of outgoing.get(current) ?? []) {
      if (seen.has(next)) continue;
      seen.add(next);
      queue.push(next);
    }
  }
  return seen;
}

/** Max-plus closure: best product path between every ordered pair (0 when unreachable). */
export function maxProductClosure(graph, decay = 1) {
  const n = graph.ids.length;
  const best = Array.from({ length: n }, (_, i) => Array.from({ length: n }, (_, j) => (i === j ? 1 : 0)));
  for (const edge of graph.edges) {
    const i = graph.index.get(edge.from);
    const j = graph.index.get(edge.to);
    best[i][j] = Math.max(best[i][j], edge.weight * decay);
  }
  for (let k = 0; k < n; k += 1) {
    for (let i = 0; i < n; i += 1) {
      for (let j = 0; j < n; j += 1) {
        const through = best[i][k] * best[k][j];
        if (through > best[i][j]) best[i][j] = through;
      }
    }
  }
  return best;
}

/** Canonical JSON with sorted object keys, so hashes are order-independent. */
export function canonicalJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  const keys = Object.keys(value).sort(compareStrings);
  return `{${keys.map(key => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`;
}

/** FNV-1a 32-bit over the UTF-8 bytes of a string, as 8 hex characters. */
export function fnv1a(value) {
  const bytes = new TextEncoder().encode(String(value));
  let hash = 0x811c9dc5;
  for (const byte of bytes) {
    hash ^= byte;
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}

// Lightweight English stopword set shared by the rhetoric models.
export const STOPWORDS = new Set([
  'the', 'and', 'that', 'this', 'with', 'from', 'they', 'their', 'there', 'because',
  'would', 'could', 'should', 'about', 'which', 'when', 'what', 'have', 'has', 'had',
  'will', 'been', 'being', 'into', 'than', 'then', 'them', 'these', 'those', 'for',
  'are', 'was', 'were', 'not', 'but', 'you', 'your', 'our', 'ours', 'its', 'can',
  'may', 'might', 'must', 'does', 'did', 'doing', 'done', 'also', 'just', 'more',
  'most', 'some', 'such', 'only', 'very', 'much', 'many', 'any', 'all', 'each',
  'other', 'both', 'either', 'neither', 'same', 'so', 'if', 'of', 'to', 'in', 'on',
  'at', 'by', 'as', 'is', 'be', 'or', 'an', 'we', 'he', 'she', 'his', 'her', 'him',
  'us', 'my', 'me', 'no', 'yes', 'do', 'up', 'out', 'off', 'over', 'under', 'again',
  'further', 'once', 'here', 'where', 'why', 'how', 'own', 'too', 'it',
]);

/** Lowercase word tokens of length >= 3 with stopwords removed. */
export function tokenize(value) {
  const tokens = [];
  for (const raw of String(value ?? '').toLowerCase().split(/[^a-z0-9]+/)) {
    if (raw.length < 3 || STOPWORDS.has(raw)) continue;
    tokens.push(raw);
  }
  return tokens;
}

/** Embedding coercion: finite numbers only, capped in length. */
export const numericVector = (value, max = 512) => (Array.isArray(value) ? value.slice(0, max).map(item => finite(item)) : []);
