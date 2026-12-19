# Teacher-first assessment platform

How the assessment vision is implemented in Verdict Support. Teachers (mentors and club
organisers) decide; the AI drafts, grades and recommends, and a human approves before
anything reaches a learner.

## 1. Architecture

```
Browser (React 19 + Vite)
├── Student workspace ── Test lab (TestLab.tsx)── Flow & delivery (FlowLab.tsx)── Board studio
├── Mentor / club workspace ── Test desk (TestDesk.tsx) ── feedback, criteria grades
└── Encrypted exam drafts ── offline-queue (AES-256-GCM, IndexedDB, key in sessionStorage)

Node server (server.mjs, local mode)
├── Auth: local SQLite sessions (HttpOnly cookie) ── Supabase Auth ── Firebase social bridge
├── Tests API       /api/tests*      variants, publish, submit, return, revision
├── Debate grading  /api/debate/grade
├── Boards API      /api/boards*     /api/telemetry*
├── Paper API       /api/paper/*     board-aligned generation and grading
└── AI router ─ askModel()
    ├── ai_gateway.py        redact identifiers/secrets, encrypted audit log
    ├── model_fit.py         rank configured providers per task
    ├── debate_nuance.py     argument nuance hints (+ optional corpus exemplars)
    └── Providers: Gemini · OpenAI · Anthropic · Mistral · OpenRouter

Data: SQLite (.local-data, local mode) with Supabase/PostgreSQL migrations for cloud mode.
```

## 2. Teacher sovereignty

| Decision | Who decides | How |
|---|---|---|
| Test questions | Teacher | AI drafts in `/api/tests/draft`; nothing is saved until the teacher edits and saves |
| Stakes and weights | Teacher | `StakesConfig` per test (diagnostic, mastery gate, GPA weighted, peer, custom multiplier) |
| Variants | Teacher approval | Publishing (`/api/tests/:id/publish`) is an explicit teacher action |
| Final marks | Teacher | Return endpoint carries an `overrideScore` that replaces the computed mark |
| Release to student | Teacher | A submission is invisible to the student until it is returned |
| AI recommendations | Teacher | Review cards are deterministic mark summaries; they are never auto-applied |

Students see only their own variant, with the answer key stripped until a paper is returned.

## 3. Failover

```
Auth attempt
  1. Supabase session (if configured)
  2. Local server session (/api/auth/session) if the cloud auth call throws
  3. Signed-out state (never a crash); Firebase bridge for social sign-in
Data
  Primary: Supabase/PostgreSQL (cloud)  ── Local: SQLite server database
  Drafts:  AES-256-GCM queue in IndexedDB, keyed per browser session, so a network
           loss or reload mid-exam never destroys answers
AI
  Provider order ranked per task; each failure falls through to the next provider;
  no provider => offline deterministic replies instead of an error page
```

`GET /api/health` reports which services are configured:
`{ ok, mode, services: { local, supabase, firebase, ai: ["Gemini", ...] } }`.

## 4. JSON API contracts

All responses are JSON with `no-store` caching. Errors use `{ "error": string }` with
`400` (invalid input), `401` (sign in), `403` (role/ownership), `404` (missing), `409`
(conflict), `429` (rate limit), `502/503` (AI/provider).

### Draft questions (teacher)

```
POST /api/tests/draft
{ "topic": "transport policy and fairness", "count": 5, "skills": ["Analysis"], "difficulty": "balanced" }
200 → { "questions": [ { "id": "q-1", "prompt": string, "options": [string], "correctIndex": number,
                         "skill": string, "marks": number, "explanation": string } ] }
```

### Create test (teacher)

```
POST /api/tests
{ "title": string, "description": string,
  "stakes": { "kind": "mastery", "multiplier": 1.5 },
  "questions": [ { "id": "q1", "prompt": string, "options": [string], "correctIndex": 0,
                   "skill": "Analysis", "marks": 3 } ],
  "variables": { "city": ["Oslo", "Bogotá"] } }
201 → { "test": { "id": uuid, "status": "draft", "stakes": {...}, "questions": [...] } }
```

### Publish (teacher)

```
POST /api/tests/:id/publish
{ "studentIds": [uuid] }          // optional; defaults to assigned learners / club students
200 → { "published": 12, "students": 12 }
```

### List and open

```
GET /api/tests
student → { "tests": [ { "id", "title", "stakes", "questionCount", "mySubmission": {...} | null } ] }
teacher → { "tests": [ { "id", "title", "status", "variantCount", "submissionCount", ... } ] }

GET /api/tests/:id
student → { "test": {...}, "variant": { "questions": [ ... ] }, "submission": {...} | null,
            "answerKey"?: [...], "revisions"?: [...] }   // answerKey only after a return
teacher → { "test": {...}, "variants": [...], "submissions": [ { ..., "returned": {...} | null } ] }
```

### Submit (student)

```
POST /api/tests/:id/submit
{ "answers": { "q1": 2, "q2": 0 } }
201 → { "submission": { "id", "score", "maxScore", "status": "submitted" } }
409 → already submitted
```

### Return (teacher)

```
POST /api/tests/:id/return
{ "submissionId": uuid, "summary": string, "overrideScore": 8,
  "annotations": [ { "questionId": "q1", "note": string, "marks": 1 } ],
  "revisionStatus": "open" }
200 → { "submission": { ..., "returned": { "id", "annotations", "overrideScore", "revisionStatus" } } }
```

### Revision (student)

```
POST /api/tests/:id/revision
{ "returnId": uuid, "rebuttal": "On Q2 I argued ..." }
201 → { "ok": true }
```

### Debate reasoning grade (student)

```
POST /api/debate/grade
{ "motion": string, "response": string, "stance": "proposition", "boardId": uuid | null }
200 → { "grade": { "criteria": [ { "id", "label", "score", "max", "rationale" } ],
                    "total": number, "maxTotal": number,
                    "strengths": [string], "improvements": [string], "fallacyFlags": [string] } }
```

The grading model is chosen per task by `python/model_fit.py` (`debate-grade` weights
nuance and structured output), so the strongest configured reasoning model is used
first with automatic fallback.

## 5. Folder map

```
src/
  lib/
    assessment.ts      contracts + variants, stakes, review cards, debate-grade normaliser
    aggregation.ts     programmable aggregation engine (weighted mean, best fit, hurdle…)
    board-framework.ts board parsing, grade bands, dynamic board prompt
    exam-drafts.ts     encrypted exam drafts over the offline queue
    offline-queue*.ts  AES-256-GCM IndexedDB queue and keyring
    time-greeting.ts   time-aware personalised greeting
  components/
    TestLab.tsx        student portal
    TestDesk.tsx       teacher portal
    BoardStudio.tsx    framework studio + what-if simulator
    FlowLab.tsx        flowing, argument map, fallacy review, delivery metrics
python/
  ai_gateway.py            ethical request gateway + encrypted audit log
  model_fit.py             per-task model ranking
  debate_nuance.py         nuance heuristics (+ corpus exemplars)
  ingest_debate_corpus.py  open-source corpus ingestion
supabase/migrations/       PostgreSQL schema + RLS for the cloud path
tests/                     unit tests for every pure module
```

## 6. Limits

- The Vercel deployment hosts the frontend only; the account/test APIs run on the
  Node server.
- The AI grader is developmental feedback, never an official grade; a teacher
  overrides it.
- The nuance analyser is deterministic text heuristics, not a validated assessment.
- Corpus ingestion never ships third-party text with the app: you point it at an
  openly licensed file you have the right to use.
