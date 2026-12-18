# Verdict Support

Verdict Support is an adaptive debate-development workspace for students, authorised mentors and club organisers. New visitors start at sign-in; there is no automatic sample learner account.

## Run locally

Requirements: Node.js 22.13 or newer (the local server uses Node's built-in SQLite module).

From this folder:

```powershell
npm install
npm run dev
```

Or from the parent project folder, run `npm run setup` once and then `npm run dev`. Open the `http://localhost:5173` address printed in the terminal. Keep that terminal open. Press `Ctrl+C` to stop the server.

Local accounts use email and password. The server stores an Argon2id password hash (OWASP parameters: 64 MiB, 3 iterations, 4 lanes), an HTTP-only session cookie, and application records in `.local-data/verdict-support.sqlite`. That file is local to this computer and is ignored by Git. It is not cloud synced or backed up by the app. Local account recovery emails are not sent; do not use this local mode for real school records or production accounts.

### First club setup

1. Choose **Club organiser** on sign-in, open **Create a club**, and register with a club name. You become the organiser.
2. Create separate one-time invitation codes for students and mentors, then share each code with the intended member.
3. Each person creates their own email/password account with the invitation code. The code expires after seven days and can be used once.
4. Add observable criteria to the club rubric and optionally connect each criterion to one of the debate skills.
5. Assign a club mentor to a student. The mentor can then review that learner's records, share specific feedback, and save a 1–5 grade against a club criterion.
6. The learner sees shared feedback and the grade evidence in their own workspace. Grades linked to a skill also become a mentor observation in their adaptive skill estimate.

Students can also create a club from their workspace. That action changes their role to club organiser and opens the club setup view.

## Google and Microsoft sign-in

Google and Microsoft OAuth use Supabase Auth. This checkout currently has no Supabase project URL or public key, so Google and Microsoft sign-in cannot complete yet; local email accounts can still be created and used. To enable provider sign-in, add `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` to `.env`, apply every SQL migration in timestamp order, enable Google and Microsoft in Supabase, and register each provider's credentials and callback URLs. A provider client ID/secret is required; the local SQLite account service cannot authenticate a Google or Microsoft account. See [SUPABASE_OAUTH_SETUP.md](SUPABASE_OAUTH_SETUP.md).

Without Supabase, local email/password account creation and sign-in work. The UI does not display a pretend OAuth success state. Local password recovery is not available because no email delivery service is configured.

## AI debate coach

The student workspace includes six motion-specific drills: motion briefing, case building, rebuttal, cross-examination, speech draft feedback, and research planning. The coach uses the selected motion and side plus the learner's chosen skill, active goal, topic interests and recent practice. It asks focused follow-up questions and does not issue grades or ability labels.

The coach needs a server-side `GEMINI_API_KEY` in `.env`; `GEMINI_MODEL` is optional and defaults to `gemini-4-hydrogen`. Restart the server after changing either value. The key stays on the server and never enters the browser bundle. A coach conversation stays in page memory and is not saved by Verdict Support. Submitted text is sent to Google Gemini with interaction storage disabled. The speech button uses browser speech-to-text; the coach receives the resulting text, not audio, and does not assess vocal delivery.

Local email accounts can use the coach. If Supabase is configured later, cloud student accounts can also use it; the server checks their Supabase session and student role before handling a coach request.

## Implemented in this build

- Local account creation, login, logout and persistent same-origin sessions.
- Role-specific student, mentor and club organiser routes.
- One-time role invitations, club membership, custom club criteria and mentor-to-student assignments.
- Persistent student debate records, reflections, goals and self-observations.
- Mentor feedback and criteria-based grades with evidence.
- Adaptive skill estimates and a 38-prompt, searchable motion library. Recommendations use skill-specific evidence, active goals, recent practice, learner-selected interests and formats, preparation time and challenge level; the library displays two alternatives and explains the ranking signals.
- Server-backed AI debate coaching with six practice modes, personalized workspace context, speech-to-text entry and no conversation persistence in Verdict Support.
- Five stored, low-glare colour themes and optional browser speech input on reflection and feedback fields.
- Supabase Auth and OAuth paths when a Supabase project is configured. Apply the motion expansion migration to use the same catalogue in Supabase mode.

## Limitations to keep visible

- SQLite local mode is for local development and evaluation. It is not a cloud deployment or an approved school data service.
- Google/Microsoft OAuth and password reset require configured Supabase Auth providers and redirect settings.
- The adaptive model is an explainable prototype, not a validated assessment instrument.
- The AI coach does not retrieve live research or verify citations. It prompts learners to check facts and sources independently.
- Academy maps, assignment scheduling, analytics charts, and a full profile editor are not implemented in this build.
- Supabase policies have not been adversarially tested in a configured staging project. Do not use real student data until the security, privacy, school approval, retention and consent reviews are complete.

## Commands

```powershell
npm run dev       # local app and same-origin account/data API
npm run build     # TypeScript validation and production asset build
npm test          # adaptive model and recommendation unit tests
```

The development server creates `.local-data/` automatically. To use another local database directory for an isolated test, set `VERDICT_DATA_DIR` before starting the server.

## Documentation

- [Architecture](ARCHITECTURE.md)
- [Database schema](DATABASE_SCHEMA.md)
- [Security status](SECURITY.md)
- [Privacy notes](PRIVACY.md)
- [Adaptive model](ADAPTIVE_ALGORITHM.md)
- [Motion system](MOTION_SYSTEM.md)
- [Testing status](TESTING.md)
- [Development phases](DEVELOPMENT_PHASES.md)
