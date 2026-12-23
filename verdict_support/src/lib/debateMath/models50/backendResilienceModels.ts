// Models 41-50 - serverless resilience, telemetry and low-latency sync.
//
// Equations (implemented once in shared/models50/resilience.mjs):
//
// 41. EWMA latency     m_t = alpha x_t + (1-alpha) m_{t-1}; p95 = m + 1.645 s
// 42. Token bucket     tokens' = min(cap, tokens + elapsed * rate); allow iff tokens' >= cost
// 43. Circuit breaker  hazard = 1 - exp(-consecutiveFailures / threshold)
// 44. Merkle cache     leaf = FNV1a(id || canonicalJson(value)); parent = FNV1a(l || r)
// 45. Delta flow       remove / replace(changed fields) / add keyed by node id
// 46. Byzantine guard  drop orphans, loops, duplicates, backward and cycle-closing edges
// 47. Precision budget cost(i) = fixed + i * perIteration * max(1, V+E) < 40 ms
// 48. Kalman clock     x = [offset, drift]^T, F = [[1, dt], [0, 1]], z = offset + noise
// 49. Ballot guard     z_i = (x_i - median) / (1.4826 MAD); flag |z| > 3.2
// 50. Diagnostics      unified snapshot at GET /api/diagnostics/models

export {
  ewmaLatencyEstimator,
  tokenBucketRateLimiter,
  circuitBreaker,
  merkleSubtreeCache,
  deltaFlowDiff,
  applyDeltaFlow,
  sanitizeFlowGraph,
  adaptivePrecisionBudget,
  runWithPrecisionBudget,
  kalmanClockSync,
  ballotOutlierGuard,
  computeBackendDiagnostics,
  MODELS50_MANIFEST,
} from '../../../../shared/debate-models-50.mjs';

export type { DeltaFlowOperation } from '../../../../shared/debate-models-50.mjs';
