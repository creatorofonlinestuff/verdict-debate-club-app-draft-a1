// Models 31-40 - rhetorical cadence, semantic alignment and flow dynamics.
//
// Equations (implemented once in shared/models50/rhetoric.mjs):
//
// 31. BM25 novelty      score(D) = sum_q IDF(q) tf (k1+1) / (tf + k1(1-b+b|D|/avgdl))
// 32. Sinkhorn OT       K_ij = exp(-C_ij/epsilon), P = diag(u) K diag(v), EMD = <P, C>
// 33. HMM phases        Viterbi over Framing -> Constructive -> Rebuttal -> Weighing -> Crystallization
// 34. Hawkes            lambda(t) = mu + sum_{t_i < t} alpha exp(-beta (t - t_i))
// 35. Pacing entropy    H = -sum p_i ln p_i over 15 s claim windows
// 36. Signposting        weighted coverage of opening/mechanism/contrast/weighing/closing
// 37. Pareto weighing   a dominates b iff >= on magnitude & probability, <= reversibility
// 38. Strawman drift    1 - cos(original, quote)
// 39. Late matter       h(t) = h0 exp(kappa max(0, t - protected)/60)(1 + new matter)
// 40. Claim density     substantive claims / 15 s; dead-air entropy and longest gap

export {
  SPEECH_PHASES,
  bm25ExtensionNovelty,
  sinkhornClashAlignment,
  hmmSpeechPhaseSegmentation,
  hawkesBurstIntensity,
  pacingEntropy,
  signpostingCoverage,
  paretoWeighingDominance,
  strawmanDrift,
  lateMatterHazard,
  claimDensityAndDeadAir,
} from '../../../../shared/debate-models-50.mjs';
