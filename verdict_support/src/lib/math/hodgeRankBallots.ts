// Combinatorial Hodge decomposition of ballot preference flows.
//
// Pairwise ballot margins form a 1-cochain Y on a comparison graph G=(V,E,w):
// Y_ij is the weighted margin of i over j (antisymmetric). Discrete exterior
// calculus splits it into three orthogonal pieces:
//
//   Y = delta_0 s*  +  delta_1^* Phi*  +  h*
//       gradient       curl             harmonic
//
// delta_0 is the coboundary from vertices to edges, (delta_0 s)(i,j)=s_j-s_i;
// delta_1 sends an edge flow to the curl around each oriented triangle,
// (delta_1 Y)(i,j,k) = Y_ij + Y_jk - Y_ik. With weighted inner products the
// adjoints satisfy <delta_0 s, Y>_W = <s, delta_0^* Y>_W and
// <delta_1 Y, Phi>_W = <Y, delta_1^* Phi>_W.
//
// The gradient is the best transitive rating: solve the weighted graph
// Laplacian Delta_0 s = delta_0^* Y. The residual is divergence-free, and its
// curl part is the best local 3-way inconsistency: minimize ||delta_1^* Phi - r||
// by the normal equations (delta_1 delta_1^*) Phi = delta_1 r. The harmonic
// remainder is the global cycle no vertex potential and no triangle curl can
// explain. Both systems are solved by conjugate gradients with gauge fixing
// (zero-sum for the Laplacian, ridge for the triangle system).
//
// Global Cyclic Ratio: eta = (||curl||^2 + ||harmonic||^2) / ||Y||^2 in [0,1].
// A perfectly transitive tournament gives eta = 0; a pure Condorcet cycle gives
// eta = 1. The Pythagorean identity is exact up to solver tolerance, so the
// ratio is a genuine energy share, not a heuristic score.

export type BallotComparison = {
  /** First team/speaker. */
  i: string;
  /** Second team/speaker. */
  j: string;
  /** Margin of i over j (speaker points or win votes). May be negative. */
  margin: number;
  /** Reliability/multiplicity weight; defaults to 1. */
  weight?: number;
};

export type HodgeInput = {
  /** Optional vertex order; otherwise first appearance. */
  nodes?: string[];
  comparisons: BallotComparison[];
  /** Explicit triangle weights keyed "a~b~c" (index order); default min edge weight. */
  triangleWeights?: Record<string, number>;
  /** Include 3-cycles over every triple (default true when |V| <= 64). */
  enumerateTriangles?: boolean;
};

export type HodgeEdge = { i: string; j: string; flow: number; weight: number; gradient: number; curl: number; harmonic: number };

export type HodgeTriangle = { vertices: [string, string, string]; weight: number; curl: number; flux: number; energy: number };

export type HodgeResult = {
  nodes: string[];
  edges: HodgeEdge[];
  triangles: HodgeTriangle[];
  /** Transitive rating per node (higher is stronger): -potential, centred. */
  ratings: Record<string, number>;
  potential: Record<string, number>;
  norms: { total: number; gradient: number; curl: number; harmonic: number };
  etaCycle: number;
  orthogonality: { gradientCurl: number; gradientHarmonic: number; curlHarmonic: number };
  pythagoreanError: number;
  topCurlTriangles: HodgeTriangle[];
  /** A cycle is present when the harmonic part carries energy. */
  condorcetCycle: boolean;
  iterations: { laplacian: number; triangle: number };
  converged: boolean;
  exact: boolean;
};

export type CgOptions = { tolerance?: number; maxIterations?: number; project?: (vector: number[]) => number[] };

export type CgResult = { x: number[]; iterations: number; residualNorm: number; converged: boolean };

const dot = (first: number[], second: number[]): number => first.reduce((total, value, index) => total + value * second[index], 0);
const weightedDot = (first: number[], second: number[], weights: number[]): number => first.reduce((total, value, index) => total + weights[index] * value * second[index], 0);

/** Conjugate gradients for a symmetric positive (semi-)definite operator. */
export function conjugateGradient(matvec: (vector: number[]) => number[], b: number[], options: CgOptions = {}): CgResult {
  const size = b.length;
  const tolerance = Math.max(1e-14, options.tolerance ?? 1e-11);
  const maxIterations = Math.max(1, Math.min(size * 20 + 100, options.maxIterations ?? size * 10 + 200));
  const project = options.project ?? ((vector: number[]) => vector);
  const target = Math.sqrt(Math.max(0, dot(b, b)));
  let x = new Array<number>(size).fill(0);
  let residual = project([...b]);
  let direction = [...residual];
  let residualSquared = dot(residual, residual);
  if (target <= 1e-15) return { x, iterations: 0, residualNorm: 0, converged: true };
  let iterations = 0;
  for (; iterations < maxIterations; iterations += 1) {
    const product = project(matvec(direction));
    const denominator = dot(direction, product);
    if (!(Math.abs(denominator) > 1e-30)) break;
    const alpha = residualSquared / denominator;
    x = x.map((value, index) => value + alpha * direction[index]);
    residual = project(residual.map((value, index) => value - alpha * product[index]));
    const nextSquared = dot(residual, residual);
    if (Math.sqrt(nextSquared) <= tolerance * Math.max(1, target)) {
      residualSquared = nextSquared;
      iterations += 1;
      break;
    }
    const beta = nextSquared / Math.max(1e-30, residualSquared);
    direction = residual.map((value, index) => value + beta * direction[index]);
    residualSquared = nextSquared;
  }
  return { x, iterations, residualNorm: Math.sqrt(residualSquared), converged: Math.sqrt(residualSquared) <= tolerance * Math.max(1, target) };
}

export function hodgeDecompose(input: HodgeInput): HodgeResult {
  const comparisons = (Array.isArray(input?.comparisons) ? input.comparisons : [])
    .filter(row => row && String(row.i ?? '').trim() && String(row.j ?? '').trim() && String(row.i) !== String(row.j) && Number.isFinite(Number(row.margin)));
  const nodes: string[] = [];
  const index = new Map<string, number>();
  const addNode = (id: unknown): void => {
    const key = String(id ?? '').trim();
    if (!key || index.has(key)) return;
    index.set(key, nodes.length);
    nodes.push(key);
  };
  for (const row of Array.isArray(input?.nodes) ? input.nodes : []) addNode(row);
  for (const row of comparisons) { addNode(row.i); addNode(row.j); }
  const size = nodes.length;

  // Aggregate antisymmetric edge flows. Orientation is low index -> high index.
  const edgeMap = new Map<string, { a: number; b: number; weightedFlow: number; weight: number }>();
  for (const row of comparisons) {
    const first = index.get(String(row.i).trim()) as number;
    const second = index.get(String(row.j).trim()) as number;
    const weight = Number.isFinite(Number(row.weight)) && Number(row.weight) > 0 ? Number(row.weight) : 1;
    const a = Math.min(first, second);
    const b = Math.max(first, second);
    const signed = first === a ? Number(row.margin) : -Number(row.margin);
    const key = `${a}~${b}`;
    const current = edgeMap.get(key) ?? { a, b, weightedFlow: 0, weight: 0 };
    current.weightedFlow += weight * signed;
    current.weight += weight;
    edgeMap.set(key, current);
  }
  const edgeList = [...edgeMap.values()].sort((left, right) => left.a - right.a || left.b - right.b);
  const edgeIndex = new Map<string, number>();
  edgeList.forEach((edge, position) => edgeIndex.set(`${edge.a}~${edge.b}`, position));
  const flow = edgeList.map(edge => edge.weightedFlow / Math.max(1e-12, edge.weight));
  const edgeWeights = edgeList.map(edge => edge.weight);
  const edgeCount = edgeList.length;

  // Triangles over triples whose three edges all exist.
  const triangles: { a: number; b: number; c: number; weight: number; edges: [number, number, number] }[] = [];
  const enumerate = input?.enumerateTriangles ?? size <= 64;
  if (enumerate && size >= 3) {
    for (let a = 0; a < size; a += 1) {
      for (let b = a + 1; b < size; b += 1) {
        const ab = edgeIndex.get(`${a}~${b}`);
        if (ab === undefined) continue;
        for (let c = b + 1; c < size; c += 1) {
          const bc = edgeIndex.get(`${b}~${c}`);
          const ac = edgeIndex.get(`${a}~${c}`);
          if (bc === undefined || ac === undefined) continue;
          const key = `${nodes[a]}~${nodes[b]}~${nodes[c]}`;
          const explicit = Number(input.triangleWeights?.[key]);
          const weight = Number.isFinite(explicit) && explicit > 0 ? explicit : Math.min(edgeWeights[ab], edgeWeights[bc], edgeWeights[ac]);
          triangles.push({ a, b, c, weight, edges: [ab, bc, ac] });
        }
      }
    }
  }
  const triangleCount = triangles.length;

  // ---- delta_0^* Y: weighted divergence at each vertex ---------------------
  const divergence = new Array<number>(size).fill(0);
  edgeList.forEach((edge, position) => {
    const value = edgeWeights[position] * flow[position];
    divergence[edge.a] += value;
    divergence[edge.b] -= value;
  });

  // ---- Delta_0 = delta_0^* delta_0 (weighted graph Laplacian) --------------
  const laplacian = (vector: number[]): number[] => {
    const result = new Array<number>(size).fill(0);
    edgeList.forEach((edge, position) => {
      const difference = vector[edge.b] - vector[edge.a];
      const weighted = edgeWeights[position] * difference;
      result[edge.a] += weighted;
      result[edge.b] -= weighted;
    });
    return result;
  };
  const zeroSum = (vector: number[]): number[] => {
    const mean = vector.reduce((left, right) => left + right, 0) / Math.max(1, vector.length);
    return vector.map(value => value - mean);
  };
  const potentialSolve = conjugateGradient(laplacian, zeroSum([...divergence]), { project: zeroSum, tolerance: 1e-12 });
  const potential = potentialSolve.x;
  const gradient = edgeList.map(edge => potential[edge.b] - potential[edge.a]);
  const residual = flow.map((value, position) => value - gradient[position]);

  // ---- delta_1 r: curl of the residual on each triangle --------------------
  const deltaOne = (edgeVector: number[]): number[] => triangles.map(triangle =>
    edgeVector[triangle.edges[0]] + edgeVector[triangle.edges[1]] - edgeVector[triangle.edges[2]]);
  const triangleRhs = deltaOne(residual);

  // ---- M_1 = delta_1 delta_1^* on triangle coordinates ---------------------
  const triangleWeights = triangles.map(triangle => triangle.weight);
  const triangleMatvec = (phi: number[]): number[] => {
    const edgeAccumulator = new Array<number>(edgeCount).fill(0);
    triangles.forEach((triangle, position) => {
      const value = triangleWeights[position] * phi[position];
      edgeAccumulator[triangle.edges[0]] += value;
      edgeAccumulator[triangle.edges[1]] += value;
      edgeAccumulator[triangle.edges[2]] -= value;
    });
    for (let edge = 0; edge < edgeCount; edge += 1) edgeAccumulator[edge] /= Math.max(1e-12, edgeWeights[edge]);
    const result = new Array<number>(triangleCount).fill(0);
    triangles.forEach((triangle, position) => {
      result[position] = edgeAccumulator[triangle.edges[0]] + edgeAccumulator[triangle.edges[1]] - edgeAccumulator[triangle.edges[2]] + 1e-10 * phi[position];
    });
    return result;
  };
  const triangleSolve = triangleCount
    ? conjugateGradient(triangleMatvec, triangleRhs, { tolerance: 1e-12 })
    : { x: [] as number[], iterations: 0, residualNorm: 0, converged: true };
  const flux = triangleSolve.x;

  // ---- curl = delta_1^* Phi, harmonic = residual - curl --------------------
  const curl = new Array<number>(edgeCount).fill(0);
  triangles.forEach((triangle, position) => {
    const value = triangleWeights[position] * flux[position] / Math.max(1e-12, edgeWeights[triangle.edges[0]]);
    curl[triangle.edges[0]] += value;
    curl[triangle.edges[1]] += triangleWeights[position] * flux[position] / Math.max(1e-12, edgeWeights[triangle.edges[1]]);
    curl[triangle.edges[2]] -= triangleWeights[position] * flux[position] / Math.max(1e-12, edgeWeights[triangle.edges[2]]);
  });
  const harmonic = residual.map((value, position) => value - curl[position]);

  const totalNorm = weightedDot(flow, flow, edgeWeights);
  const gradientNorm = weightedDot(gradient, gradient, edgeWeights);
  const curlNorm = weightedDot(curl, curl, edgeWeights);
  const harmonicNorm = weightedDot(harmonic, harmonic, edgeWeights);
  const etaCycle = totalNorm > 1e-15 ? Math.max(0, Math.min(1, (curlNorm + harmonicNorm) / totalNorm)) : 0;

  const ratingsRaw = potential.map(value => -value);
  const ratingMean = ratingsRaw.reduce((left, right) => left + right, 0) / Math.max(1, size);
  const ratings = Object.fromEntries(nodes.map((node, position) => [node, ratingsRaw[position] - ratingMean]));

  const triangleRows: HodgeTriangle[] = triangles.map((triangle, position) => ({
    vertices: [nodes[triangle.a], nodes[triangle.b], nodes[triangle.c]] as [string, string, string],
    weight: triangleWeights[position],
    curl: triangleRhs[position],
    flux: flux[position],
    energy: triangleWeights[position] * triangleRhs[position] ** 2,
  })).sort((left, right) => right.energy - left.energy);

  return {
    nodes,
    edges: edgeList.map((edge, position) => ({
      i: nodes[edge.a],
      j: nodes[edge.b],
      flow: flow[position],
      weight: edgeWeights[position],
      gradient: gradient[position],
      curl: curl[position],
      harmonic: harmonic[position],
    })),
    triangles: triangleRows,
    ratings,
    potential: Object.fromEntries(nodes.map((node, position) => [node, potential[position]])),
    norms: { total: totalNorm, gradient: gradientNorm, curl: curlNorm, harmonic: harmonicNorm },
    etaCycle,
    orthogonality: {
      gradientCurl: weightedDot(gradient, curl, edgeWeights),
      gradientHarmonic: weightedDot(gradient, harmonic, edgeWeights),
      curlHarmonic: weightedDot(curl, harmonic, edgeWeights),
    },
    pythagoreanError: Math.abs(totalNorm - (gradientNorm + curlNorm + harmonicNorm)),
    topCurlTriangles: triangleRows.slice(0, 5),
    condorcetCycle: harmonicNorm > 1e-8 * Math.max(1, totalNorm),
    iterations: { laplacian: potentialSolve.iterations, triangle: triangleSolve.iterations },
    converged: potentialSolve.converged && triangleSolve.converged,
    exact: enumerate,
  };
}

/** Transitive Hodge ranking, strongest first. */
export function hodgeRanking(result: HodgeResult): { node: string; rating: number }[] {
  return Object.entries(result.ratings)
    .map(([node, rating]) => ({ node, rating }))
    .sort((left, right) => right.rating - left.rating || left.node.localeCompare(right.node));
}

/** Build comparisons from a head-to-head results list. */
export function comparisonsFromResults(results: { winner: string; loser: string; margin?: number; weight?: number }[]): BallotComparison[] {
  return (Array.isArray(results) ? results : [])
    .filter(row => row && row.winner && row.loser && row.winner !== row.loser)
    .map(row => ({ i: String(row.winner), j: String(row.loser), margin: Number.isFinite(Number(row.margin)) ? Number(row.margin) : 1, weight: row.weight }));
}
