// Models 11-20 - game theory, strategic equilibrium and POI economics.
//
// Equations (implemented once in shared/models50/game-theory.mjs):
//
// 11. BP Nash        u_t(ranking) = sum_s S[t][s] sign(rank(s) - rank(t))
// 12. Logit QRE      P_t(r) = exp(lambda EU_t(r)) / sum_r' exp(lambda EU_t(r'))
//                    EU_t(r) = U_t(r) - kappa sum_s P_s(r)
// 13. Shapley        phi_i = sum_S |S|!(n-|S|-1)!/n! [v(S u {i}) - v(S)]
// 14. Banzhaf        swing_i(S) iff w(S) < q <= w(S) + w_i
// 15. POI signal     accept iff E[disruption] P(success) > c_time * 15s
// 16. Squirrel       D_KL(P_motion || P_definition) after softmax
// 17. Time alloc     max sum w_i ln(1 + t_i) s.t. sum t_i = 420
// 18. Whip regret    R_i = loss_i - min_j loss_j; bound = maxLoss sqrt(2 ln A / T)
// 19. Stackelberg    advantage = u_leader(commit) - u_leader(simultaneous)
// 20. Core           S blocks iff v(S) > sum_{i in S} x_i

export {
  BP_TEAMS,
  EXACT_COALITION_PLAYER_LIMIT,
  MAX_COALITION_PLAYERS,
  bpNashBestResponse,
  logitQRE,
  shapleyValue,
  speakerShapleyCredit,
  banzhafPower,
  poiSignalingThreshold,
  squirrelDivergence,
  convexTimeAllocation,
  whipRegretBound,
  stackelbergAdvantage,
  coalitionCoreStability,
} from '../../../../shared/debate-models-50.mjs';

export type { NumericMap } from '../../../../shared/debate-models-50.mjs';
