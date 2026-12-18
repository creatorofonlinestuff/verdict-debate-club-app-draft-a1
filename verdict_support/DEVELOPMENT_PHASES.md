# Development phases

| Phase | Status | Evidence and remaining work |
|---|---|---|
| 0. React/TypeScript/Vite foundation and design system | Implemented for local app | Responsive auth-first experience, five low-glare themes, accessible form labels, reduced-motion support inherited from CSS; production asset build passes. |
| 1. Authentication and access boundary | Local mode implemented; Supabase partially implemented | Local sign-up/sign-in/logout, session cookie, role routing, expiring one-use invitations and basic rate limits are in place. Google/Microsoft and recovery require a configured Supabase project. No staging RLS attack test has been run. |
| 2. Student and mentor portals | Partially implemented | Persistent learner activity, mentor assignments, feedback, rubric grades and club organiser workflows run in local SQLite. Profile editor, broader responsive QA and Supabase support for the new rubric tables remain. |
| 3. Debate records and reflection | Implemented in local mode and client/schema | Create/read paths save debates and reflections; local persistence and full account-switch checks remain to be verified. |
| 4. Mentor feedback and assessment | Local rubric workflow implemented | Organiser defines criteria; mentors record evidence and 1–5 grades for assigned learners. Grade edit/delete and Supabase migration/RLS are not implemented. |
| 5. Adaptive development | Prototype implemented | Source/confidence/recency model, evidence-aware display, explanations and unit tests. Weights are not validated. |
| 6. Motion library and recommendation | Partially implemented | Curated prompts, search/filters and goal/evidence/history-aware recommendation. External discovery and mentor motion assignment UI remain. |
| 7–8. AI coach and research retrieval | Planned | No provider endpoint or retrieval service is wired in this build. |
| 9. Academic integrity | Planned | No monitoring or integrity workflow is implemented. |
| 10. Academy discovery and resources | Planned | No map API or academy search is implemented. |
| 11. Production and security verification | Not complete | Local mode is development-only. Requires staging Supabase, rubric schema/RLS migration, access-control testing, accessibility/privacy review and school approval. |

`npm run build` validates TypeScript and bundles the frontend. `npm test` covers the adaptive model and recommendations. Neither check proves production security or institutional readiness.
