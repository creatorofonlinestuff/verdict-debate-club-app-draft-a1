# Verdict Support - project agent notes

Adaptive debate-learning platform for students, mentors, club organisers and
admins. React 19 + Vite frontend, a local Node/SQLite server, Supabase/Postgres
for the cloud path, and Python/Go helper runtimes.

## Layout

- `src/` - frontend: `lib/` pure engines (aggregation, assessment, flow, greeting, guest, motion generator, board framework), `components/` views, `styles/` layered CSS.
  - `src/styles/papertrail.css` is the single visual skin (Papertrail · TEA design language). The legacy `src/styles.css` and `src/comfort.css` are gone; add new rules to the layered files, never a second legacy sheet.
  - `src/lib/arena.ts`, `src/lib/dung.ts` - live-arena formats, floor clock, Glicko-2 standings and Dung grounded/preferred extensions.
  - `src/lib/math/` - exact solvers over bitmask + CSR graphs: `argumentSemantics.ts` (Dung grounded/admissible/preferred/complete/stable extensions and gradual H-categorizer), `judgeConsensus.ts` (Huber/Mahalanobis multi-judge consensus, Glicko-2 in mu/phi/sigma, Bradley-Terry MM), `evidenceGraph.ts` (Personalized PageRank authority, Tarjan citation cycles, reachability invariants), `simhash.ts` (64-bit near-duplicate fingerprints), `argument-graph.ts` (compact graph codec), `mfrm.ts` (Many-Facet Rasch judge calibration), `dawidSkene.ts` (latent-class judge reliability + Huber panel aggregation), `socialChoice.ts` (Schulze beatpaths, Condorcet/Smith), `swissPairing.ts` (exact bitmask + Edmonds blossom Swiss pairing), `swissBlossom.ts` (four-term power pairing with bracket integrity and side-balance invariants), `judgeAllocation.ts` (integer min-cost-flow judge panel assignment under hard COI constraints), `mfrmCalibration.ts` (MFRM fit with infit/outfit diagnostics and monotone Fisher-scoring refinement), `argumentGraph.ts` (weighted bipolar argument graphs with DF-QuAD gradual semantics and dropped-argument impact), `fairnessReceipt.ts` (exact Shapley rubric receipts), `trueskill2.ts` (factor-graph EP with speaker-level mu/sigma, squad synergy and tau^2 time decay), `blindBallot.ts` (salted aliases, sealed mappings, ballot commitments), `appealPanel.ts` (COI-filtered 3-judge peer review with Dawid-Skene weighting and Schulze consensus) and `sha256.ts` (portable FIPS 180-4 hash used by the seal). The Expo app in `../mobile-app/` imports these exact files, not a copy.
  - `src/lib/debateMath/` - pure debate-math kernels: argument-graph clash survival and rubric projection (`argumentGraphScoring.ts`), Plackett-Luce/Glicko ratings with deterministic Hungarian power pairing (`debateRatingAndPairing.ts`), strict AI-refiner post-validation (`flowRefinerValidator.ts`), seat-scoped private notes (`seatNotesSlice.ts`) and the bounded refinement handler. Shared graph shapes live in `types.ts`.
  - `src/lib/speechToFlow.ts` - deterministic transcript-to-flow kernel (claim/warrant/impact/rebuttal/POI/weighing units, ordinal + lexical clash links, dropped/conceded detection, idempotent merge).
  - `../mobile-app/` - Expo / React Native (TypeScript) client: offline-first speaker timer with haptic bells, live ballot and blind adjudication cards, QR room join, TrueSkill-2/Swiss/appeal views. Metro watches the repository root so its `src/core/` re-exports the web math modules above.
  - `src/lib/sync/verdictQueue.ts` - IndexedDB WAL + Delta-CRDT submission queue with idempotency keys, Sparse Merkle verification and bounded backoff.
  - `src/components/ArgumentMathPanel.tsx` - arena tabs for formal semantics, judge consensus, evidence authority and Glicko-2 telemetry; `FailoverHealth.tsx` covers auth/sync/WAL and the streaming rubric.
  - `src/lib/dossier.ts` - evidence dossier helpers (YouTube parsing, balanced briefs, excerpt-to-card forging).
  - `src/lib/client-rbac.ts` - offline RBAC sandbox persisted through `resilientStorage` with an outbox.
  - `src/lib/auth/` - `index.ts` unified cloud auth service (Supabase canonical + Firebase social), `policy.ts` pure credential/error policy, `callback.ts` OAuth return sanitising and pending-role reconciliation, `oauth.ts` PKCE start (authorize-URL interception) and `/auth/callback` code exchange, `oauth-health.ts` provider preflight, `management.ts` Management API config push helpers, `mobile.ts` pure Capacitor deep-link helpers and `native.ts` the lazily loaded browser/app bridge. `chamber-theme.ts` holds the shared Student/Mentor/Organiser chamber palettes used by login and the Arena header.
  - `capacitor.config.ts`, `android/`, `ios/` - Capacitor 9 mobile shell around the same Vite build; see `MOBILE.md` for the `verdictsupport://auth/callback` OAuth return trip and build commands.
  - `src/components/Arena.tsx` serves the standalone `/arena/:roomCode` route (resolved in `src/main.tsx`). It is lazy-loaded so the entry chunk stays below the bundle budget; `vite.config.ts` splits vendor code with `manualChunks`.
  - `src/components/ui/` - shadcn-style primitives (Tabs, Dialog/Sheet, Popover, Tooltip, Badge, Table, Command) built on Radix, `cmdk` and `lucide-react`; styles live in `src/styles/editorial.css`.
  - `src/components/CryptoIntegrityPanel.tsx` - the Tournament Command Center integrity tab: LSAG ring ballots, the ML-KEM-768 + X25519 motion vault, and the SHA3-256 sparse Merkle tabulation ledger.
  - `docs/visual-audit/` - the Playwright route x viewport checklist and captured screenshots.
- `server.mjs` - local dev server (SQLite + Vite middleware). Refuses to start when `VERCEL` is set.
- `api/index.ts` - Vercel serverless entry; routing and handlers in `api/_lib/routes.ts` (`core.ts` router, `supabase.ts` auth/DB, `ai.ts` providers, `engines.ts` Go client + TS fallback).
- `api/py/debate_analyzer.py` - native Vercel Python function (stdlib only; see `api/py/requirements.txt`).
- `api/go/ballot-engine.go`, `api/go/fingerprint-score.go` - Vercel Go functions (self-contained).
- `go-engine/` - canonical Go package with tests (keep `api/go/*.go` in sync).
- `python/` - local Python helpers: AI gateway with encrypted audit, model fit, nuance analyzer, corpus ingestion.
- `shared/` - pure JS rules shared by server, api and tests: `rbac.js`, `guest-guard.js`, `debate-formats.js`, `round-integrity.js`, `motion-vault.mjs`, `motion-synthesis.mjs` (combinatorial motion generator used by the keyless fallbacks).
- `supabase/migrations/` - Postgres schema + RLS (apply in timestamp order). `supabase/config.toml` references OAuth credentials as `env(GOOGLE_CLIENT_ID)` / `env(GOOGLE_CLIENT_SECRET)`; never inline them. `npx supabase config push` needs an authenticated CLI.
- `tests/` - Node test suite. `python_tests/` - Python analyzer tests.

## Commands

```powershell
npm run dev              # local server on http://localhost:5173
npm run build            # tsc -b && vite build
npm test                 # tsx --test tests/*.test.ts
npm run typecheck:api    # strict type check of the serverless layer
go test ./...            # inside go-engine/ (requires Go)
python -m unittest discover -s python_tests -v   # Python analyzer tests
pytest                   # same tests when pytest is installed
vercel deploy --prod --yes                      # deploy to verdict-debate-lab
```

## Rules

- Never hardcode secrets; every variable name lives in `.env.example`.
- Keep the mirrors in sync: `api/_lib/*` with `src/lib/*`, `go-engine/*.go` with `api/go/*.go`, and the serverless prompts with `server.mjs`.
- AI output is developmental feedback only; a teacher or admin makes the final decision.
- Guest/admin data is hashed or one-way salted; never store raw IPs or fingerprints.
