// The 50-model debate-math kernel, grouped into five pillars.
//
// These facades are the browser-facing surface; the implementation lives once
// in shared/debate-models-50.mjs so the Vercel serverless layer (which may only
// import plain JS from shared/) executes exactly the same code.

export * from './topologyModels';
export * from './gameTheoryModels';
export * from './psychometricsAndPairing';
export * from './rhetoricAndFlowModels';
export * from './backendResilienceModels';

/** Total number of models in the kernel (5 pillars x 10). */
export const MODELS50_COUNT = 50;
