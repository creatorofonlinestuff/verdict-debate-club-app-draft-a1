// Types for shared/debate-models-50.mjs.
//
// The runtime is plain JS (one implementation shared by the Vercel serverless
// bundle and the browser); these declarations give the TypeScript facades in
// src/lib/debateMath/models50/ their exact signatures.

export type NumericMap = Record<string, number>;

export type GraphEdgeInput = {
  from?: string;
  to?: string;
  fromNodeId?: string;
  toNodeId?: string;
  weight?: number;
  kind?: string;
};

export type ArgumentGraphInput = {
  nodes?: Array<{ id?: string } | string>;
  edges?: GraphEdgeInput[];
};

export type NormalizedGraphEdge = {
  from: string;
  to: string;
  weight: number;
  kind: string;
  originalWeight?: number;
  zeroed?: boolean;
};

// ---------------------------------------------------------------------------
// Pillar 1 - topology
// ---------------------------------------------------------------------------

export function spectralCentrality(graph: ArgumentGraphInput): {
  scores: NumericMap; topNodeId: string | null; iterations: number; converged: boolean; basis: 'eigenvector' | 'in-degree' | 'uniform';
};

export function dampedPageRank(graph: ArgumentGraphInput, damping?: number): {
  scores: NumericMap; iterations: number; converged: boolean; damping: number; total: number; residual: number;
};

export function katzAttenuation(graph: ArgumentGraphInput, beta?: number): {
  scores: NumericMap; beta: number; iterations: number; converged: boolean;
};

export function hitsDecomposition(graph: ArgumentGraphInput): {
  hubs: NumericMap;
  authorities: NumericMap;
  classification: Record<string, 'framing-hub' | 'impact-authority' | 'balanced'>;
  iterations: number;
  converged: boolean;
};

export function tarjanStronglyConnected(graph: ArgumentGraphInput): {
  components: string[][];
  cyclicComponents: string[][];
  cyclicNodeIds: string[];
  adjustedEdges: NormalizedGraphEdge[];
  isAcyclic: boolean;
};

export function minCutBottleneck(graph: ArgumentGraphInput, sourceIds: string | string[], sinkIds: string | string[]): {
  maxFlow: number;
  minCutValue: number;
  cutEdges: NormalizedGraphEdge[];
  bottleneckEdge: NormalizedGraphEdge | null;
  connected: boolean;
  reachableIds: string[];
  iterations: number;
};

export function laplacianCoherence(graph: ArgumentGraphInput): {
  fiedlerValue: number; normalizedCohesion: number; connected: boolean; iterations: number; converged?: boolean;
};

export function clashEntropy(events: Array<{ t?: number; speechIndex?: number; atSeconds?: number; weight?: number; side?: string }>, options?: { decay?: number }): {
  entropy: number;
  normalizedEntropy: number;
  effectiveClashes: number;
  distribution: Array<{ index: number; t: number; side?: string; probability: number }>;
};

export function rebuttalElasticity(graph: ArgumentGraphInput, nodeId: string, options?: { kappa?: number }): {
  nodeId: string;
  known: boolean;
  impact: number;
  baselineImpact: number;
  pressure: number;
  elasticity: number;
  marginalReturn: number;
};

export function graphVitality(graph: ArgumentGraphInput, decay?: number): number;

export function counterfactualDrop(graph: ArgumentGraphInput, scoreFn?: (graph: ArgumentGraphInput) => number): {
  baseline: number;
  drops: Array<{ nodeId: string; drop: number; normalizedDrop: number; rank: number }>;
  mostCriticalNodeId: string | null;
  leastCriticalNodeId: string | null;
};

// ---------------------------------------------------------------------------
// Pillar 2 - game theory
// ---------------------------------------------------------------------------

export const BP_TEAMS: readonly string[];
export const EXACT_COALITION_PLAYER_LIMIT: number;
export const MAX_COALITION_PLAYERS: number;

export function bpNashBestResponse(pairwiseScores: Record<string, Record<string, number> | number> | Record<string, number>): {
  scores: Record<string, Record<string, number>>;
  utilities: NumericMap;
  trajectory: Array<{ step: number; ranking: string[] }>;
  equilibria: string[][];
  cycle: string[][] | null;
  isNash: boolean;
  iterations: number;
  finalRanking: string[];
};

export function logitQRE(utilities: Record<string, number[]> | number[][], lambda?: number, options?: { collisionPenalty?: number }): {
  teams: string[];
  probabilities: Record<string, number[]>;
  expectedRanks: NumericMap;
  lambda: number;
  iterations: number;
  converged: boolean;
};

export function shapleyValue(playerCount: number, valueFn: (mask: number) => number, options?: { samples?: number; seed?: number }): {
  players: number; values: number[]; total: number; grandCoalition?: number; exact: boolean; samples?: number;
};

export function speakerShapleyCredit(unitValues: number[], synergy?: number): ReturnType<typeof shapleyValue> & {
  synergy: number; inputTotal: number;
};

export function banzhafPower(weights: number[], threshold?: number, options?: { samples?: number; seed?: number }): {
  swings: number[]; absolute: number[]; normalized: number[]; threshold: number; totalWeight: number; exact: boolean;
};

export function poiSignalingThreshold(input?: {
  expectedDisruption?: number; successProbability?: number; timeCostPerSecond?: number; poiSeconds?: number;
  priorRattled?: number; likelihoodRattled?: number; likelihoodCalm?: number;
}): {
  accept: boolean; expectedGain: number; cost: number; surplus: number; threshold: number; posteriorRattled: number; poiSeconds: number;
};

export function squirrelDivergence(motionEmbedding: number[], definitionEmbedding: number[], threshold?: number): {
  kl: number; flagged: boolean; threshold: number; cosine: number;
};

export function convexTimeAllocation(weights: number[], totalSeconds?: number, options?: { minSeconds?: number }): {
  allocations: number[]; lambda: number; objective: number; total: number; feasible: boolean; kktResidual: number;
};

export function whipRegretBound(concessionLosses: number[], options?: { actions?: number }): {
  totalRegret: number; averageRegret: number; bound: number; bounded: boolean; worstConcession: number; regrets: number[];
};

export function stackelbergAdvantage(leaderPayoffs: number[][], followerPayoffs: number[][]): {
  leaderAction: number;
  followerAction: number;
  leaderPayoff: number;
  followerPayoff: number;
  nashEquilibria: Array<{ leaderAction: number; followerAction: number; leaderPayoff: number }>;
  simultaneousPayoff?: number;
  advantage: number;
};

export function coalitionCoreStability(
  payoffs: number[] | Record<string, number>,
  coalitionValues?: ((mask: number) => number) | number[] | Record<string | number, number>,
): {
  teams: string[];
  stable: boolean;
  efficient: boolean;
  blocking: Array<{ mask: number; teams: string[]; value: number; promised: number; excess: number }>;
  totalPayoff: number;
  grandCoalitionValue: number;
  benches: Array<{ team: string; bench: string; side: string; payoff: number }>;
};

// ---------------------------------------------------------------------------
// Pillar 3 - psychometrics and pairing
// ---------------------------------------------------------------------------

export function bradleyTerryDavidson(matches: Array<{ a?: string; b?: string; winner?: string; loser?: string; outcome?: string; result?: string }>, options?: { tieNu?: number; learningRate?: number; l2?: number }): {
  ratings: NumericMap; logLikelihood: number; iterations: number; converged: boolean; monotone: boolean; players?: number;
};

export function judgeIrt2pl(responses: Array<{ judgeId?: string; judge?: string; teamId?: string; team?: string; subject?: string; score?: number; correct?: number; win?: number }>, options?: { learningRate?: number; l2?: number }): {
  ability: NumericMap; harshness: NumericMap; discrimination: NumericMap; logLikelihood: number; iterations: number; monotone: boolean;
};

export function glicko2Update(player: { rating?: number; rd?: number; volatility?: number }, opponents: Array<{ rating?: number; rd?: number; score?: number }>, options?: { tau?: number }): {
  rating: number; rd: number; volatility: number; ratingDelta: number; rdDelta: number; games: number;
};

export function trueSkillDecomposition(matches: Array<{ teamA?: string[] | string; teamB?: string[] | string; score?: number; outcome?: number }>, options?: {
  mu?: number; sigma?: number; beta?: number; tau?: number; synergySigma?: number; iterations?: number; drawMargin?: number;
}): {
  speakers: Record<string, { mu: number; sigma: number; games: number }>;
  synergy: Record<string, { mu: number; sigma: number; games: number }>;
  matches: number;
};

export function panelKlDivergence(judgeScores: number[], panelScores: number[], options?: {
  bins?: number; smoothing?: number; klThreshold?: number; jsThreshold?: number;
}): {
  kl: number; reverseKl?: number; js: number; flagged: boolean; klThreshold?: number; jsThreshold?: number;
  judgeDistribution: number[]; panelDistribution: number[];
};

export function kemenyYoung(ballots: string[][]): {
  ranking: string[] | null;
  score: number;
  tiedRankings: number;
  alternatives?: string[][];
  pairwise: Record<string, Record<string, number>>;
  candidates: string[];
  reason?: string;
};

export function spearmanBrownReliability(singleRaterReliability: number, panelSize: number): number;

export function blossomMaximumMatching(vertexCount: number, edges: Array<{ a?: number; b?: number; u?: number; v?: number; from?: number; to?: number }>): {
  pairs: Array<{ a: number; b: number }>; unmatched: number[]; cardinality: number; edges: number;
};

export function swissBlossomPairing(teams: Array<{ id?: string; teamId?: string; power?: number; points?: number; score?: number }>, options?: { byeId?: string; previousPairs?: Array<[string, string] | { a?: string; b?: string; teamA?: string; teamB?: string }>; previousByes?: string[] }): {
  pairs: Array<{ a: string; b: string; spread: number }>; bye: string | null; threshold: number; maxSpread: number; perfect?: boolean; repeatPairings?: number;
};

export function minCostAssignment(costMatrix: number[][], options?: { columnCapacity?: number[] }): {
  assignment: Array<{ row: number; column: number; cost: number }>; totalCost: number; flow: number;
};

export function balanceBpRooms(teams: Array<{ id?: string; teamId?: string; power?: number; points?: number; club?: string; institution?: string; previousPositions?: string[] }>, options?: {
  teamsPerRoom?: number; positions?: string[];
}): {
  rooms: Array<{
    room: number;
    teams: Array<{ teamId: string; club: string; power: number; position: string }>;
    powerSpread: number;
    clubCollisions: number;
  }>;
  totalCost: number;
  assigned: number;
  unassigned: string[];
};

export function monteCarloBreakBubble(teams: Array<{ id?: string; teamId?: string; points?: number; teamPoints?: number; power?: number; rating?: number; speaker?: number; speakerPoints?: number }>, options?: {
  trials?: number; seed?: number; breakSize?: number;
}): {
  teams: Array<{ teamId: string; breakProbability: number; expectedSeed: number | null; breaks: number }>;
  trials: number;
  seed: number;
  breakSize: number;
  expectedBreakers?: number;
};

// ---------------------------------------------------------------------------
// Pillar 4 - rhetoric and flow dynamics
// ---------------------------------------------------------------------------

export const SPEECH_PHASES: readonly string[];

export function bm25ExtensionNovelty(newText: string, priorTexts: Array<string | { text?: string }>, options?: { k1?: number; b?: number }): {
  novelty: number; bestMatchIndex: number; scores: number[]; maxNormalizedScore: number; queryTerms: number;
};

export function sinkhornClashAlignment(rebuttalEmbeddings: number[][], warrantEmbeddings: number[][], options?: {
  epsilon?: number; iterations?: number; alignmentThreshold?: number;
}): {
  plan: number[][];
  emd: number;
  bestMatches: number[];
  bestProbabilities?: number[];
  aligned: boolean;
  iterations?: number;
  cost?: number[][];
};

export function hmmSpeechPhaseSegmentation(features: Array<Partial<Record<'lexicalDensity' | 'clash' | 'weighing' | 'crystallization' | 'rebuttal', number>>>, options?: { sigma?: number }): {
  states: string[];
  stateIndices: number[];
  lateCrystallized: boolean;
  phaseCounts: Record<string, number>;
  logLikelihood: number;
};

export function hawkesBurstIntensity(eventTimes: number[], parameters?: { mu?: number; alpha?: number; beta?: number }, atTime?: number): {
  intensity: number; mu: number; alpha: number; beta: number; branchingRatio: number; stable: boolean; expectedLongRunRate: number; eventCount: number;
};

export function pacingEntropy(claimsPerWindow: number[]): {
  entropy: number; normalizedEntropy: number; coefficientOfVariation: number; clarityIndex: number; deadWindows: number;
};

export function signpostingCoverage(markers: string[] | string | Record<string, boolean>): {
  score: number;
  coveredGroups: string[];
  missingGroups: string[];
  groups: Array<{ id: string; weight: number; covered: boolean; hits: string[] }>;
};

export function paretoWeighingDominance(options: Array<{ id?: string; magnitude?: number; probability?: number; reversibility?: number }>): {
  frontier: string[]; dominated: Record<string, string[]>; expectedValues: NumericMap; optionCount: number;
};

export function strawmanDrift(originalEmbedding: number[], quotedEmbedding: number[], threshold?: number): {
  cosine: number; drift: number; flagged: boolean; threshold: number;
};

export function lateMatterHazard(input?: {
  speechIndex?: number;
  restrictedIndices?: number[];
  newMatterEvents?: Array<{ atSeconds?: number; weight?: number } | number>;
  protectedUntil?: number;
  hazardBase?: number;
  kappa?: number;
  duration?: number;
}): {
  restricted: boolean;
  buckets: Array<{ start: number; hazard: number; cumulativeRisk: number; newMatterWeight: number }>;
  cumulativeRisk: number;
  flagged: boolean;
  expectedNewMatter: number;
  protectedUntil: number;
};

export function claimDensityAndDeadAir(units: Array<{ atSeconds?: number; t?: number } | number>, durationSeconds?: number): {
  buckets: Array<{ start: number; count: number; density: number }>;
  claimCount: number;
  densityPerMinute: number;
  deadAirEntropy: number;
  deadAirRatio: number;
  longestGap: number;
  duration: number;
  flags: string[];
};

// ---------------------------------------------------------------------------
// Pillar 5 - serverless resilience and telemetry
// ---------------------------------------------------------------------------

export function ewmaLatencyEstimator(samples: number[], options?: { alpha?: number }): {
  mean: number; stddev: number; p50: number; p95: number; p99: number; samples: number; alpha: number;
};

export function tokenBucketRateLimiter(state: { tokens?: number; lastRefillMs?: number } | undefined, config?: {
  capacity?: number; refillPerSecond?: number; cost?: number;
}, now?: number): {
  allowed: boolean; tokens: number; lastRefillMs: number; retryAfterMs: number | null; capacity: number; refillPerSecond: number; cost: number;
};

export function circuitBreaker(state: { status?: 'closed' | 'open' | 'half-open'; consecutiveFailures?: number; openedAt?: number } | undefined, outcome: 'success' | 'failure' | boolean, options?: {
  failureThreshold?: number; halfOpenAfterMs?: number; baseBackoffMs?: number;
}, now?: number): {
  status: 'closed' | 'open' | 'half-open'; tripped: boolean; trial: boolean; allowed: boolean;
  consecutiveFailures: number; openedAt: number; backoffMs: number; retryAfterMs: number; hazard: number;
};

export function merkleSubtreeCache(entries: Array<{ id?: string; value?: unknown } | unknown>, cache?: Record<string, boolean>): {
  root: string;
  leaves: Array<{ id: string; hash: string; cached: boolean }>;
  hits: number;
  misses: number;
  cacheSize: number;
  cache: Record<string, boolean>;
};

export type DeltaFlowOperation =
  | { op: 'remove'; id: string }
  | { op: 'add'; id: string; value: Record<string, unknown> }
  | { op: 'replace'; id: string; fields: Record<string, [unknown, unknown]> };

export function deltaFlowDiff(previous: Array<Record<string, unknown>>, next: Array<Record<string, unknown>>): {
  ops: DeltaFlowOperation[]; unchanged: boolean; added: string[]; removed: string[]; changed: string[]; compression: number;
};

export function applyDeltaFlow(previous: Array<Record<string, unknown>>, operations: DeltaFlowOperation[]): Array<Record<string, unknown>>;

export function sanitizeFlowGraph(nodes: Array<Record<string, unknown>>, edges: Array<Record<string, unknown>>): {
  nodes: Array<Record<string, unknown> & { id: string; speechIndex: number }>;
  edges: Array<{ id: string; fromNodeId: string; toNodeId: string; kind: string; weight: number }>;
  removed: { orphan: number; selfLoop: number; duplicate: number; backward: number; cycle: number; malformed: number };
  removedTotal: number;
  isAcyclic: boolean;
  hadCycles: boolean;
  cyclicNodeIds: string[];
};

export function adaptivePrecisionBudget(workload: { nodes?: number; edges?: number }, options?: {
  budgetMs?: number; perIterationMs?: number; fixedMs?: number; targetIterations?: number;
}): {
  iterations: number; estimatedMs: number; budgetMs: number; withinBudget: boolean; budgetExceeded: boolean;
  tier: 'full' | 'sampled' | 'minimal'; costPerIteration: number; workload: { nodes: number; edges: number }; targetIterations: number;
};

export function runWithPrecisionBudget<T>(iterations: number, step: (index: number) => T, options?: {
  budgetMs?: number; softLimitMs?: number; now?: () => number;
}): {
  completed: number; iterations: number; lastFeasibleIterate: T | null; elapsedMs: number; budgetMs: number; budgetExceeded: boolean;
};

export function kalmanClockSync(state: { offset?: number; drift?: number; covariance?: number[][] } | undefined, measurements: number[] | number, options?: {
  dt?: number; processNoise?: number; measurementNoise?: number;
}): {
  offset: number; drift: number; covariance: number[][]; covarianceTrace: number; traceHistory: number[];
  measurements: number; projectedOffset: number; dt: number;
};

export function ballotOutlierGuard(values: number[], options?: { threshold?: number }): {
  outliers: Array<{ index: number; value: number; z: number }>;
  zScores: number[];
  cleanCount: number;
  trimmedMean: number;
  median: number;
  scale: number;
  threshold: number;
};

export const MODELS50_MANIFEST: Readonly<{
  topology: readonly string[];
  gameTheory: readonly string[];
  psychometrics: readonly string[];
  rhetoric: readonly string[];
  resilience: readonly string[];
}>;

export function computeBackendDiagnostics(input?: Record<string, unknown>, now?: number): {
  ok: boolean;
  health: 'ok' | 'degraded' | 'critical';
  generatedAt: number;
  version: string;
  pillars: { topology: number; gameTheory: number; psychometrics: number; rhetoric: number; resilience: number; total: number };
  budget: ReturnType<typeof adaptivePrecisionBudget>;
  latency: ReturnType<typeof ewmaLatencyEstimator>;
  rateLimit: ReturnType<typeof tokenBucketRateLimiter>;
  circuitBreaker: ReturnType<typeof circuitBreaker>;
  clockSync: ReturnType<typeof kalmanClockSync>;
  cache: { root: string; hits: number; misses: number; cacheSize: number };
  ballot: ReturnType<typeof ballotOutlierGuard>;
};
