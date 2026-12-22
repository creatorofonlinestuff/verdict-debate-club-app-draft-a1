# Production verification gate

`npm run verify:prod` runs the same sequence locally that a release must pass:

1. `npm run lint` - ESLint flat config over the serverless layer, shared pure
   modules, e2e specs and the sprint-owned React modules (0 errors).
2. `npm run typecheck:api` - strict TypeScript for `api/**`.
3. `npm test` - Node test suite (unit, property, RLS static audit, fuzz).
4. `npm run build` - `tsc -b && vite build` with zero warnings.
5. `node scripts/verify-dist.mjs` - audits the real `dist/`:
   - every initial JS/CSS asset referenced by `index.html` is ≤ 250 KB gzipped,
   - no source maps,
   - no server-only env names (`VERDICT_TEST_AUTH_SECRET`,
     `SUPABASE_SERVICE_ROLE_KEY`, AI keys, `x-verdict-test-secret`) and no
     matching secret values from `.env` / `.env.local`.
6. `playwright test` - serves the built `dist/` with `vite preview` pinned to
   **4189** (`strictPort`, `reuseExistingServer: false`) and proxies `/api` to a
   local Node API server on **4190**. A busy port fails the run instead of
   silently testing another app.

Projects: `1440×900` and `390×844`, light and dark. Specs:

- `public.spec.ts` - `/`, `/sandbox` (live coach call, RFD drawer, theme
  persistence) and `/club`, with viewport overflow assertions.
- `club-sync.spec.ts` - four tabs in one browser context (Chair, Prop, Wing,
  Spectator): seat convergence, three flow cards with no duplicates, wing ballot
  invisible to Prop/Spectator, chair release visible to all, spectator composer
  disabled, reload convergence.
- `authenticated-flow.spec.ts` - against the deployed site because the local
  preview has no Supabase session. `POST /api/auth/test-session` (gated by
  `VERDICT_TEST_AUTH_SECRET`, 404 when unset or wrong) mints a real session for
  `prop1@verdict.test`. The spec adds 12+ cards across speeches with keyboard
  flowing, links a clash, exercises Hygiene and Delivery, opens the four-tab RFD
  drawer, then repeats in Espresso after a reload.

## Test-session harness

`POST /api/auth/test-session` is implemented in both `api/_lib/routes.ts` and
`server.mjs`. It is hard-disabled unless:

- `VERDICT_TEST_AUTH_SECRET` is at least 32 characters, and
- the caller sends the same value in `x-verdict-test-secret` (constant-time hash
  comparison).

Otherwise it returns `404 Not Found` - indistinguishable from a missing route.
The secret exists only in gitignored `.env` files and Vercel's server-side
environment; the browser bundle is scanned for it by the dist audit. The
endpoint issues a normal Supabase session (or a local cookie session on the
Node server) for `@verdict.test` identities only.
