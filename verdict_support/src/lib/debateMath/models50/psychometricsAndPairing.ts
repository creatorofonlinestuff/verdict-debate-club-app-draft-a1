// Models 21-30 - Bayesian judge calibration and tournament pairing.
//
// Equations (implemented once in shared/models50/psychometrics.mjs):
//
// 21. Bradley-Terry-Davidson  P(a beats b) = pi_a / (pi_a + pi_b + nu sqrt(pi_a pi_b))
// 22. 2PL judge IRT           P(Y_ij > s) = sigma(beta_j (theta_i - alpha_j - tau_s))
// 23. Glicko-2                phi' = 1 / sqrt(1/phi*^2 + 1/v), mu' = mu + phi'^2 sum g_j (s_j - E_j)
// 24. TrueSkill               c^2 = sum sigma_i^2 + 2 beta^2; mu_i += sigma_i^2/c v
// 25. Panel drift             D_KL(P_judge || P_panel), Jensen-Shannon
// 26. Kemeny-Young            pi* = argmax_pi sum_{a before b} margin(a, b)
// 27. Spearman-Brown          r_k = k r_1 / (1 + (k - 1) r_1)
// 28. Blossom Swiss           Edmonds blossom on the non-bipartite pairing graph
// 29. Min-cost BP balance     successive shortest augmenting paths assignment
// 30. Break bubble            seeded Bradley-Terry Monte Carlo, break probabilities

export {
  bradleyTerryDavidson,
  judgeIrt2pl,
  glicko2Update,
  trueSkillDecomposition,
  panelKlDivergence,
  kemenyYoung,
  spearmanBrownReliability,
  blossomMaximumMatching,
  swissBlossomPairing,
  minCostAssignment,
  balanceBpRooms,
  monteCarloBreakBubble,
} from '../../../../shared/debate-models-50.mjs';

export type { NumericMap } from '../../../../shared/debate-models-50.mjs';
