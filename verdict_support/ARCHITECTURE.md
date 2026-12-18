# Architecture

## Local app

- `src/App.tsx` owns authentication routing, student workspace state, and student actions.
- `src/LocalWorkspaces.tsx` contains the local mentor and club organiser workflows.
- `src/ComfortTools.tsx` contains persistent colour choices and optional browser speech input.
- `src/lib/local-api.ts` sends same-origin requests to the local API.
- `server.mjs` runs the Node HTTP API and Vite middleware together, so browser sessions and application writes use the same origin.
- Node's built-in `node:sqlite` stores local users, sessions, clubs, memberships, invitations, assignments, criteria, observations, debates, goals, reflections, feedback and grades in `.local-data/`.
- `src/lib/adaptive.ts` estimates skills from recorded evidence; `src/lib/recommendation.ts` uses student records to choose a curated motion.

When Supabase URL/key values are configured, the app uses the Supabase client path. Without them, local email/password accounts are active. Local and Supabase data are separate stores; a local SQLite account does not become a Supabase account.

## Supabase path

`src/lib/supabase.ts` creates a browser client only from the public project URL and anon key. Supabase Auth owns sessions in this path. Google and Microsoft OAuth use Supabase provider redirects. PostgreSQL RLS is the data boundary; frontend routes alone are not security controls. No service-role key is used in the browser.

The existing foundation migration defines profiles, clubs, memberships, mentor assignments, skills, debates, skill assessments, feedback, goals, reflections, motions and motion assignments. The local rubric and invitation tables do not yet have Supabase migrations or RLS policies.

## Trust and deployment boundaries

The local server includes input validation, role checks, scoped student reads, expiring one-time invitation codes, HTTP-only sessions and basic per-process rate limits. This is a development/evaluation service, not an internet deployment service. It lacks account recovery mail, account verification, persistent rate limiting, a managed database, encrypted backups, security monitoring and an audited club-administration process.

Before school deployment, move club provisioning, invitations, rubric writes and assessments to trusted server functions; add PostgreSQL migrations and adversarial RLS tests; configure Supabase Auth and provider clients; then complete privacy, retention, consent, accessibility and threat-model reviews.

## Product status

Implemented locally: account creation/sign-in/out; student, mentor and organiser workspaces; club setup; invitation codes; custom criteria; mentor assignments; persistent student records; criteria-based feedback and grades; adaptive recommendations; five saved low-glare themes; optional speech-to-text entry.

Still partial or not implemented: Supabase rubric/invitation support, email recovery in local mode, profile editing, assignment scheduling, AI coach, research retrieval, academy discovery, resource library, integrity workflow, notification delivery, analytics charts and production deployment.
