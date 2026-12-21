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

## Resilience and grading transport

- `src/lib/auth-continuity.ts` resolves three auth tiers: primary cloud auth, a signed local JWT cached on the device, then a longer-lived offline token that is read-only by policy. Tokens are HMAC-SHA256, JWT-shaped and never contain a password; a blocked storage API degrades to "no session" instead of throwing.
- `src/lib/failover.ts` is the dual-write adapter: primary database first, replica as a mirror, then a write-ahead queue. Replays carry a stable idempotency key, retries use capped exponential backoff with jitter, and `PersistentQueueStorage` keeps the log across reloads (healing corrupt JSON and mirroring quota failures). The queue exposes a Sparse Merkle root so the pending set can be compared between sessions.
- `src/lib/grading-stream.ts` is the browser codec: a criterion bitmask, sparse score/rationale deltas, an NDJSON parser that survives arbitrary chunk boundaries, and a bounded LRU cache keyed by `SHA-256(normalisedArgument + rubricHash)`.
- `src/lib/math/simhash.ts` is the 64-bit SimHash fingerprint and banded index. The grading cache resolves the exact SHA-256 key first and then a rubric-scoped SimHash neighbour, so a one-word edit resolves in milliseconds without a model call. Hamming distance runs on two 32-bit halves with SWAR popcount.
- `src/lib/math/argument-graph.ts` compresses argument trees: one bitmask per node packs kind, rubric flags, parent and citation presence, while CSR offsets/neighbours and per-edge relation masks carry the rebuttal graph. Citations are dictionary-deduplicated; decoding validates every offset and index.
- `src/lib/sync/verdictQueue.ts` is the durable IndexedDB write-ahead log: sealed Delta-CRDT deltas (LWW registers ordered by Lamport clock and actor), a materialised view updated in the same transaction, SHA-256 checksums, a Sparse Merkle root, `verify()`/`rebuild()`/`compact()`, and bounded exponential backoff before dead-lettering. Idempotency keys make repeated submissions no-ops.
- `shared/grading-frames.mjs` is the same frame protocol for the server. `POST /api/debate/grade` accepts `stream: true` and answers `application/x-ndjson` (`meta`, sparse `update` frames, `done`) while a warm-instance `BoundedGradeCache` (`api/_lib/grading.ts`) skips model calls for identical re-submissions. Without a streaming writer the route falls back to one JSON document.
- `src/components/FailoverHealth.tsx` surfaces the auth tier, database mode, Merkle root, queue replay, IndexedDB WAL controls, argument-graph badges and the live rubric stream in the arena.
- `tests/chaos-failover.test.ts` injects flapping auth providers, database outages across a storage reload, truncated/corrupt slow-3G streams and cache stampedes; `tests/grading-frames.test.ts` checks the server frames against the browser decoder and the >65% payload reduction.

## Argument mathematics and bundle budget

- `src/lib/math/argumentSemantics.ts` encodes AF = (A, R) as bitmask + CSR (outgoing and reverse rows) and solves Dung semantics exactly: the grounded extension is the least fixed point of F(S) = { a | every attacker of a is attacked by S }; admissible, preferred, complete and stable sets enumerate subsets up to 18 arguments and degrade to the grounded result beyond the cap. The gradual H-categorizer iterates v_i = w_i / (1 + Σ attacker values) and reports convergence.
- `src/lib/math/judgeConsensus.ts` aggregates multi-persona rubric vectors with a Huber M-estimator over robust (MAD-scaled) Mahalanobis distances, so a hallucinated judge is down-weighted instead of averaged in. Glicko-2 stays in its native (mu, phi, sigma) scale using the canonical Glickman update, and Bradley-Terry strengths are fitted with the MM algorithm.
- `src/lib/math/evidenceGraph.ts` runs Personalized PageRank with the audited claim as the reset vector and names circular citations with Tarjan SCC plus reachability closure over adjacency bitmasks. `analyzeEvidenceGraph` also reports unsupported leaps and authority ranks.
- `src/components/ArgumentMathPanel.tsx` renders the four views (semantics, judge consensus, evidence authority, ratings) in the arena; `FailoverHealth.tsx` keeps the streaming rubric and IndexedDB WAL controls.
- Bundle budget: `src/main.tsx` lazy-loads the arena route and `vite.config.ts` splits Supabase, Firebase, React, crypto, UI, icons and data vendors into separate chunks. The production build has no chunk above 500 kB (entry ~477 kB).
- Tests: `tests/argument-semantics.test.ts`, `tests/judge-consensus.test.ts` and `tests/evidence-graph.test.ts` cover fixed-point convergence, cyclic attacks, H-categorizer monotonicity, Byzantine outlier rejection, Glicko-2 updates, Bradley-Terry fitting, circular citations and the <2 ms evidence analysis.

## Trust and deployment boundaries

The local server includes input validation, role checks, scoped student reads, expiring one-time invitation codes, HTTP-only sessions and basic per-process rate limits. This is a development/evaluation service, not an internet deployment service. It lacks account recovery mail, account verification, persistent rate limiting, a managed database, encrypted backups, security monitoring and an audited club-administration process.

Before school deployment, move club provisioning, invitations, rubric writes and assessments to trusted server functions; add PostgreSQL migrations and adversarial RLS tests; configure Supabase Auth and provider clients; then complete privacy, retention, consent, accessibility and threat-model reviews.

## Product status

Implemented locally: account creation/sign-in/out; student, mentor and organiser workspaces; club setup; invitation codes; custom criteria; mentor assignments; persistent student records; criteria-based feedback and grades; adaptive recommendations; five saved low-glare themes; optional speech-to-text entry.

Still partial or not implemented: Supabase rubric/invitation support, email recovery in local mode, profile editing, assignment scheduling, AI coach, research retrieval, academy discovery, resource library, integrity workflow, notification delivery, analytics charts and production deployment.
