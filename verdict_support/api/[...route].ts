import { handleRequest } from '../serverless/routes';

// Single catch-all function: every /api request costs one invocation, and the
// router inside fails fast (400/401/429) before any database or AI work.
export default handleRequest;
