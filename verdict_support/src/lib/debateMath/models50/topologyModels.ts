// Models 1-10 - argument-graph topology and structural vulnerability.
//
// Equations (implemented once in shared/models50/topology.mjs, re-exported here
// so the browser and the Vercel serverless bundle run identical mathematics):
//
//  1. spectral centrality   x = A^T x (dominant eigenvector, L1-normalised)
//  2. PageRank              x = alpha A^T D^-1 x + (1 - alpha)/n
//  3. Katz                  x_i = sum_k beta^k (A^k)_ij + 1, beta < 1/lambda_max
//  4. HITS                  a = A^T h, h = A a
//  5. Tarjan SCC            O(V + E); cycle-internal edges are zeroed
//  6. min cut               Edmonds-Karp max flow = min cut; weakest frontier warrant
//  7. Laplacian coherence   lambda_2(L) = min_{x ⟂ 1} x^T L x / x^T x (Fiedler)
//  8. clash entropy         H = -sum p_i ln p_i, p_i ∝ w_i exp(-decay (t_max - t_i))
//  9. rebuttal elasticity   I(P) = I_0 exp(-kappa P); elasticity = -kappa P
// 10. counterfactual drop  Delta S_i = S(G) - S(G \ {i})

export {
  spectralCentrality,
  dampedPageRank,
  katzAttenuation,
  hitsDecomposition,
  tarjanStronglyConnected,
  minCutBottleneck,
  laplacianCoherence,
  clashEntropy,
  rebuttalElasticity,
  counterfactualDrop,
  graphVitality,
} from '../../../../shared/debate-models-50.mjs';

export type {
  ArgumentGraphInput,
  GraphEdgeInput,
  NormalizedGraphEdge,
  NumericMap,
} from '../../../../shared/debate-models-50.mjs';
