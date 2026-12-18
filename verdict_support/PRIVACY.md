# Privacy notes

Verdict Support collects a display name and email for an account, then saves only learning records the student or mentor chooses to enter. The app has no public rankings, hidden keystroke logging, webcam monitoring, screen capture or background location collection.

## Local mode

Local accounts, club membership, invitations, debates, reflections, goals, observations, feedback and rubric grades are stored in `.local-data/verdict-support.sqlite` on this computer. They are not uploaded to Verdict Support or synced to another device. The local database is not encrypted at rest, backed up or governed by a school retention policy. Treat it as development data only; use synthetic accounts while evaluating the app.

## Speech input

Speech input is optional and begins only when the user presses **Speak** and grants the browser's microphone permission. Speech recognition is supplied by the browser and its configured recognition provider; that provider may process audio under its own policies. Verdict Support does not save microphone audio. Users can type instead, and can stop speech input at any time.

## Student records and mentors

Student self-assessments remain distinct from mentor observations. The local mentor workspace is limited to learners assigned by their club organiser. Shared feedback and grades appear to the student with the evidence that supports them. Reflections are private to the student in the local workspace; assigned mentors do not receive them through local APIs.

Supabase's current foundation migration allows assigned mentors to read reflections. Review this policy with the school and add an explicit student sharing control and a retention policy before using real records.

## Not completed

There is no production privacy assessment, school approval, retention automation, export/deletion workflow, guardian consent workflow, or independent accessibility/privacy review. Local mode is not an approved student information service.
