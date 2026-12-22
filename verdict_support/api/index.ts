import { handleRequest } from './_lib/routes.js';

// Single catch-all function: every /api request costs one invocation, and the
// router inside fails fast (400/401/429) before any database or AI work.
export default handleRequest;

// Auth-admin and AI calls can legitimately outlast the default budget; the
// platform still enforces its own plan maximum.
export const maxDuration = 60;
