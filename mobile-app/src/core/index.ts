// The mobile fairness core is the web fairness core.
//
// Every export here points at the exact module the web app ships
// (verdict_support/src/lib/math). Metro watches the repository root so these
// files are bundled from their original location; nothing is copied or
// re-implemented. tests/core-parity.test.ts asserts the function identities and
// the numerical outputs, so the two clients cannot drift.

export * from '../../../verdict_support/src/lib/math/trueskill2';
export * from '../../../verdict_support/src/lib/math/mfrm';
export * from '../../../verdict_support/src/lib/math/mfrmCalibration';
export * from '../../../verdict_support/src/lib/math/socialChoice';
export * from '../../../verdict_support/src/lib/math/swissPairing';
export * from '../../../verdict_support/src/lib/math/swissBlossom';
export * from '../../../verdict_support/src/lib/math/judgeAllocation';
export * from '../../../verdict_support/src/lib/math/argumentGraph';
export * from '../../../verdict_support/src/lib/math/fairnessReceipt';
export * from '../../../verdict_support/src/lib/math/dawidSkene';
export * from '../../../verdict_support/src/lib/math/blindBallot';
export * from '../../../verdict_support/src/lib/math/appealPanel';
export * from '../../../verdict_support/src/lib/math/judgeConsensus';
export * from '../../../verdict_support/src/lib/math/sha256';
