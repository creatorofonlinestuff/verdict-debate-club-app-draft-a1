# Verdict Support

An adaptive debate-learning and adjudication platform for students, mentors, club organisers and administrators - with AI coaching, framework-agnostic assessment boards, a flowing workspace, live debate rounds and a polyglot engine layer.

The React app lives in [`verdict_support/`](verdict_support/); this workspace root also hosts the shared tooling and the Git repository GitHub displays.

## What it does

- **Learn and practise** - a curated motion library with personalised recommendations, a nuanced AI debate coach, format-aware timers (WSDC, BP, LD, PF, WSC, MUN, Indian Parliamentary, classroom), a flow sheet, clash graph, fallacy review and delivery analytics.
- **Assess fairly** - IB / Cambridge / CBSE and fully experimental boards sharing one rules engine, teacher-authored tests with unique anti-cheat variants, returnable papers with annotations and teacher overrides, and raw-only telemetry so grades recalculate instead of being rewritten.
- **Compete and adjudicate** - tournament tabulation with speaker points and power pairing (Go ballot engine with a TypeScript mirror), live debate rooms with sealed motions, POI windows and server-authoritative clocks.
- **Stay private** - mentor-only access to assigned students, no public rankings, guest IDs without an email, IP/device abuse limits stored only as salted hashes, and an AI-reviewed appeal flow.

## Quick start (Windows)

```powershell
npm run setup     # installs the app in verdict_support/
npm run dev       # local server on http://localhost:5173
```

Local accounts need no external credentials: register as a student, or choose **Club organiser** to create a club and invite members. Data lives in the git-ignored `verdict_support/.local-data/` SQLite file. Supabase and Firebase keys unlock cloud sign-in; AI features need a provider key (see below).

## Build, test and deploy

```powershell
cd verdict_support
npm run build            # TypeScript validation + production build
npm test                 # Node test suite (tsx --test)
npm run typecheck:api    # strict check of the Vercel serverless layer
python -m unittest discover -s python_tests   # Python analyzer tests
vercel deploy --prod     # deploy to the verdict-debate-lab project
```

## Architecture

```
React 19 + Vite frontend (verdict_support/src)
├── pure engines: aggregation, assessment, flow, tournament, board framework,
│   resilient storage (+ encrypted exam drafts), time greeting, guest identity
└── components: workspace, coach, papers, boards, tests, flow lab, tournament,
    admin & roles

Node server (server.mjs, local dev)  ·  SQLite + Vite middleware
Vercel serverless API (/api on verdict-debate-lab)
├── api/index.ts + api/_lib   TypeScript router, Supabase auth/DB, AI adapters
├── api/py/debate_analyzer.py native Python function (fallacies, clash, graphs)
└── api/go/*.go              native Go functions (ballot tabulation, fingerprint
                             similarity), with a TypeScript mirror for fallback

Shared rules: shared/ (RBAC, guest firewall, formats, round integrity, motion vault)
Database: supabase/migrations (PostgreSQL + RLS) or local SQLite
```

## Configuration

Copy `.env.example` to `.env` and fill what you need. Nothing is required for local mode.

| Variable | Purpose |
| --- | --- |
| `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY` | Cloud auth and data (browser-safe) |
| `SUPABASE_SERVICE_ROLE_KEY` | Serverless API only - never in a `VITE_` variable |
| `VITE_FIREBASE_*` | Optional Google/Microsoft social sign-in bridge |
| `GEMINI_API_KEY`, `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `MISTRAL_API_KEY`, `OPENROUTER_API_KEY` | AI providers (any one is enough; the server ranks them per task) |
| `OWNER_EMAIL` / `OWNER_USER_ID` | The protected root admin |
| `GUEST_ACCOUNT_CAP`, `ABUSE_HASH_SALT` | Guest firewall tuning |
| `AI_TIMEOUT_MS`, `PYTHON_BIN` | Upstream AI timeout and Python interpreter |

Never put a service-role key or provider key in a `VITE_` variable: those ship to the browser.

## Documentation

- [Assessment platform](verdict_support/ASSESSMENT_PLATFORM.md) - teacher-first architecture, failover, API contracts
- [Application README](verdict_support/README.md) - detailed local run guide
- [Architecture](verdict_support/ARCHITECTURE.md) · [Database schema](verdict_support/DATABASE_SCHEMA.md) · [Security](verdict_support/SECURITY.md) · [Privacy](verdict_support/PRIVACY.md)
- [Adaptive model](verdict_support/ADAPTIVE_ALGORITHM.md) · [Motion system](verdict_support/MOTION_SYSTEM.md) · [Testing](verdict_support/TESTING.md)

## Status

This is an active prototype for development and evaluation, not a production school data service. Skill estimates and AI feedback are developmental aids, never validated grades; a teacher or administrator makes every final decision.
