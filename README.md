# Verdict Support

> An adaptive debate-learning, coaching and adjudication platform for students, mentors, club organisers and administrators.

Verdict Support brings practice, evidence and feedback into one calm workspace: a live motion studio, an AI debate coach, a flow sheet with an evidence dossier, a full debate arena, tournament tabulation, assessment boards and a privacy-first admin layer. The React app lives in [`verdict_support/`](verdict_support/); this repository root also hosts the shared tooling and the Git history GitHub displays.

Live deployment: [verdict-debate-lab.vercel.app](https://verdict-debate-lab.vercel.app)

---

## Table of contents

- [What it does](#what-it-does)
- [Design language](#design-language)
- [Tech stack](#tech-stack)
- [Repository layout](#repository-layout)
- [Quick start](#quick-start)
- [Environment variables](#environment-variables)
- [Scripts](#scripts)
- [Testing](#testing)
- [Deployment](#deployment)
- [Privacy and safety](#privacy-and-safety)
- [Documentation](#documentation)
- [Status](#status)

---

## What it does

### Learn and practise
- **Dynamic motion studio** - AI + combinatorial motion generation is the default; the legacy curated prompts live in an opt-in **Reference Archive** so every new practice motion is freshly synthesised.
- **AI debate coach** - multi-turn coaching with personas, format awareness, goals and recent-practice context, plus keyless offline fallbacks so a missing provider key never blocks a learner.
- **Flow & delivery lab** - format-aware flow columns (WSDC, BP, PF, LD, classroom), claim/warrant/impact cards, clash graph, fallacy review, pace and filler analytics from a transcript.
- **Evidence & stimuli dossier** - split-screen beside the flow: balanced pro/con policy briefs, a comparative data table, embedded YouTube clips and one-click Claim → Warrant → Impact cards forged from highlighted excerpts.
- **Live debate arena** (`/arena/:roomCode`) - WSDC, British Parliamentary, Public Forum, MUN, Lok Sabha and custom formats with a floor timer, protected-time bells, POI/crossfire buzzer, Web Speech transcription, a Dung argumentation graph (grounded and preferred extensions) and Glicko-2 standings.
- **Tournament room** - tabulation, speaker points, power pairing and repeat-free matching (Go ballot engine with a TypeScript mirror).

### Assess fairly
- IB, Cambridge, CBSE and fully experimental boards sharing one grading engine.
- Teacher-authored tests with unique anti-cheat variants, returnable papers with annotations and teacher overrides.
- Raw-only telemetry, so grades recalculate instead of being silently rewritten.

### Organise and administer
- Hierarchical RBAC: Owner → Admin → Sub-admin → Member, with per-permission grants and protected owner accounts.
- An **offline RBAC sandbox** that persists role switches, permission toggles and appeal overrides in self-healing local storage with a sync outbox - so permissions can be tested before Supabase admin tables are migrated.
- Club creation, invitation codes, appeals, audit trail and restriction management.

### Stay private
- Mentor-only access to assigned students, no public rankings.
- Guest access without an email; IP/device abuse limits stored only as salted hashes.
- Reflections stay private to the learner and are not used as automatic assessment evidence.

---

## Design language

The interface follows **Papertrail · TEA**: Plus Jakarta Sans for UI, Lora for display, JetBrains Mono for data; 12px radii; a warm **parchment** canvas with **velvet midnight**, **espresso gold** and **linen navy** alternates; and burgundy primary actions. Every colour resolves through semantic tokens in `verdict_support/src/styles/themes.css`, so the whole app re-themes from one place - and learners can design their own palette from the appearance studio.

---

## Tech stack

| Layer | Technology |
| --- | --- |
| Frontend | React 19 + TypeScript + Vite 6 |
| Styling | Layered CSS with design tokens (no CSS framework) |
| Local server | Node + built-in `node:sqlite` + Vite middleware |
| Cloud API | Vercel Serverless Functions (TypeScript), Supabase auth/Postgres |
| Polyglot engines | Python (debate analysis), Go (ballot tabulation, fingerprint scoring), Rust integrity helper |
| AI | Any configured provider (Gemini, OpenAI, Anthropic, Mistral, OpenRouter) with deterministic offline fallbacks |
| Storage | Local SQLite, Supabase Postgres, IndexedDB sync queue, self-healing localStorage |

---

## Repository layout

```
Verdict_Support_Web_App/
├── verdict_support/          The web application
│   ├── src/                  React frontend
│   │   ├── lib/              Pure engines (arena, dung, dossier, rbac, flow, tournament, math…)
│   │   ├── components/       Views (Arena, FlowLab, StimuliDossier, AdminDashboard…)
│   │   └── styles/           tokens → themes → papertrail skin → feature layers
│   ├── api/                  Vercel serverless entry + Python and Go functions
│   ├── shared/               Rules shared by server, API and tests (RBAC, formats, synthesis)
│   ├── supabase/             Postgres schema and RLS migrations
│   ├── python/ python_tests/ Local Python helpers and their tests
│   ├── go-engine/            Canonical Go package with tests
│   └── tests/                Node test suite
├── mobile-app/               Expo / React Native client
│   ├── src/core/             Re-exports the web fairness core (one source of truth)
│   ├── src/screens/          Join · Timer · Ballot · Adjudicate · Fairness
│   └── tests/                Core-parity, timer and ballot invariants
├── crypto-engine/            Rust integrity helper
└── package.json              Workspace convenience scripts
```

---

## Quick start

Requirements: **Node 22.13+** (developed on Node 26), npm, and on Windows PowerShell. Python and Go are optional for their helper engines.

```powershell
npm run setup     # installs dependencies in verdict_support/
npm run dev       # local server on http://localhost:5173
```

No external credentials are needed for local mode: register as a student, or choose **Club organiser** to create a club and invite members. Local data lives in the git-ignored `verdict_support/.local-data/` SQLite file. Supabase and Firebase keys unlock cloud sign-in; AI features need any one provider key.

To open the arena directly: `http://localhost:5173/arena/DEMO-ROOM`.

---

## Environment variables

Copy `verdict_support/.env.example` to `verdict_support/.env` and fill only what you need. Nothing is required for local mode.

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

---

## Scripts

From the repository root:

| Command | Description |
| --- | --- |
| `npm run setup` | Install app dependencies |
| `npm run dev` / `npm start` | Local dev server (`server.mjs`) |
| `npm run build` | TypeScript validation + production build |
| `npm test` | Node test suite |
| `npm run mobile` | Expo dev server for `mobile-app/` |
| `npm run mobile:test` | Mobile core-parity, timer and ballot tests |
| `npm run mobile:typecheck` | Mobile TypeScript check |
| `npm run mobile:export` | Bundle web + iOS + Android JS (no native SDK) |

Inside `verdict_support/` you also get `npm run typecheck:api` (strict serverless check), `go test ./...` in `go-engine/`, and `python -m unittest discover -s python_tests -v`.

---

## Testing

```powershell
cd verdict_support
npm test                                        # 509 TypeScript tests
python -m unittest discover -s python_tests -v   # 9 Python analyzer tests
npx tsc -b                                      # frontend typecheck
npm run typecheck:api                           # serverless typecheck
npm run build                                   # production build

cd ../mobile-app
npm test                                        # shared-core parity + timer + ballot
npx tsc --noEmit                                # mobile typecheck
npx expo export                                 # web/iOS/Android JS bundles
```

The suite covers adaptive estimation, assessment aggregation, flow analysis, tournament and Glicko-2 maths, Dung argumentation, arena timing, RBAC mirrors, motion synthesis, dossier parsing, offline queues, crypto, integrity and the serverless router.

---

## Deployment

The app deploys to Vercel (Vite framework preset) with the API functions in `api/` and a SPA rewrite to `index.html`:

```powershell
cd verdict_support
vercel --prod --yes
```

Set the same environment variables in the Vercel project. The GitHub repository is a normal Git remote; deploy from `main`.

---

## Privacy and safety

- Students see their own records; mentors only assigned students.
- Reflections are private to the learner.
- Guest identities avoid collecting emails; abuse signals are salted hashes, never raw IPs or fingerprints.
- AI output is developmental feedback only - a teacher or administrator makes the final decision.

See [PRIVACY.md](verdict_support/PRIVACY.md) and [SECURITY.md](verdict_support/SECURITY.md).

---

## Documentation

- [Assessment platform](verdict_support/ASSESSMENT_PLATFORM.md) - teacher-first architecture, failover, API contracts
- [Application README](verdict_support/README.md) - detailed local run guide
- [Architecture](verdict_support/ARCHITECTURE.md) · [Database schema](verdict_support/DATABASE_SCHEMA.md) · [Security](verdict_support/SECURITY.md) · [Privacy](verdict_support/PRIVACY.md)
- [Adaptive model](verdict_support/ADAPTIVE_ALGORITHM.md) · [Motion system](verdict_support/MOTION_SYSTEM.md) · [Testing](verdict_support/TESTING.md)

---

## Status

An active prototype for development and evaluation, not a production school data service. Skill estimates and AI feedback are developmental aids, never validated grades; a teacher or administrator makes every final decision.
