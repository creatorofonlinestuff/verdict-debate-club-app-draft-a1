// Entry point for the 50-model debate-math kernel.
//
// The implementation lives in five pillar modules under ./models50/, each
// mirrored by a TypeScript facade in src/lib/debateMath/models50/. This file is
// the single plain-JS surface the Vercel serverless bundle imports (api/_lib),
// so the serverless layer never touches TypeScript from src/lib.
//
// Pillars:
//   1. topology       argument-graph structure and vulnerability (Models 1-10)
//   2. game-theory    BP equilibria, POI economics, coalition power (11-20)
//   3. psychometrics  judge calibration, ratings, pairing (21-30)
//   4. rhetoric       cadence, semantics, flow dynamics (31-40)
//   5. resilience     serverless budget, telemetry, clock sync (41-50)

export * from './models50/topology.mjs';
export * from './models50/game-theory.mjs';
export * from './models50/psychometrics.mjs';
export * from './models50/rhetoric.mjs';
export * from './models50/resilience.mjs';
