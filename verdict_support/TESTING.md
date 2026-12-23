# Testing status

## Automated checks run

- `node --check server.mjs` — passed.
- `npm run build` — passed; TypeScript validation and Vite production asset build succeeded.
- `npm test` — passed, 7 tests total. The suite covers adaptive/recommendation behavior and an isolated local-server integration flow: organiser account, one-use role invitations, student and mentor accounts, custom criterion, mentor assignment, debate and goal persistence, shared feedback, evidence grade, learner-visible grade/observation, role denial and logout.

The server integration test uses a temporary SQLite directory and removes it when complete. It does not touch the working `.local-data/` database.

## Manual browser checks run

- The authentication page loads first and supports local account creation and sign-in.
- Created a test club organiser, a student using a one-time invitation and a mentor using a one-time invitation in a temporary database.
- Organiser created a skill-linked criterion and assigned the mentor to the student.
- Student saved a self-observation, debate and goal. The motion recommendation adapted to saved evidence and goal.
- Mentor saw only the assigned learner, saved evidence-based feedback and a rubric grade.
- Student signed out and back in; debate, goal, feedback, grade evidence and mentor observation persisted.
- Switched between the garden and rose palettes; the selected palette updated the interface and remained selected during the session.
- Speech-input controls are present in student reflection, mentor feedback, grading and criteria-description forms. Microphone permission was not requested during this verification.

## Still unverified

- Google/Microsoft OAuth and password recovery: Supabase/provider credentials and redirect configuration are not present.
- Supabase signup, email confirmation, persistence, the PostgreSQL schema and RLS: no connected Supabase project is configured.
- Multi-device/cloud sync, production rate limiting, encryption at rest, account recovery mail, external speech-recognition privacy behavior, screen-reader review, WCAG 2.2 AA contrast audit and broad viewport testing.
- AI, search, academy maps, assignment scheduling and production deployment are not implemented.

Local integration success does not establish Supabase security or production readiness. Use synthetic data until a school-approved production service has completed its privacy and security review.

## Live security suites (opt-in)

The default `npm test` run stays hermetic. Three security layers opt in explicitly:

- `tests/rls-audit.test.ts` - always runs. It statically guards the RLS policy
  shape, the sealed-ballot trigger, the append-only ledger and the private
  Realtime panel policies.
- `tests/live-rls.test.ts` - real JWT-scoped Supabase queries. Set
  `VERDICT_LIVE_URL`, `VERDICT_TEST_AUTH_SECRET`, `VITE_SUPABASE_URL` and
  `VITE_SUPABASE_ANON_KEY`, then run `npx tsx --test tests/live-rls.test.ts`.
  The same variables point at local Supabase (`http://127.0.0.1:54321`) when the
  CLI/Docker stack is available, or at the deployed project. Fixtures are
  removed in `finally` through the gated `/api/tests/cleanup` route.
- `e2e/club-realtime-chaos.spec.ts` - four signed-in browser contexts, an
  offline partition and a reconnection audit. Set `VERDICT_TEST_AUTH_SECRET`
  and `VERDICT_CHAOS_E2E=1`, then run
  `npx playwright test e2e/club-realtime-chaos.spec.ts --project=chromium`.

Live tests need the deployed test-session route (it is 404 without the secret)
and, for cleanup, a service-role deployment. They never print a secret or a key.
