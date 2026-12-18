# Database schema

The app currently has two separate persistence paths. The local SQLite database is created by `server.mjs` at startup. The Supabase PostgreSQL foundation is defined by `supabase/migrations/202611200001_initial_foundation.sql`.

## Local SQLite tables

| Table | Purpose | Access boundary |
|---|---|---|
| users | Local email account, role and club link | Password hash only; account row returned without hash/salt |
| sessions | Hashed local session token and expiry | HTTP-only same-origin cookie required |
| clubs | Organiser-created clubs | Organiser's own `club_id` |
| club_memberships | Club role association | Created by organiser signup, invitation or club setup |
| invitations | One-time student/mentor invite hash and expiry | Club organiser creates; code is shown once to share |
| mentor_assignments | Authorised mentor/student relation | Club organiser creates assignments |
| club_criteria | Club-defined observable criteria | Club organiser writes; assigned club mentors read |
| criterion_grades | Criteria grades and evidence | Assigned mentor writes; student and organiser read their own club scope |
| skill_observations | Student or mentor evidence by skill | Student self writes; mentor observation requires assignment |
| debates | Student's debate history | Student writes; assigned mentor reads |
| goals | Student development goals | Student writes; assigned mentor reads active goals |
| reflections | Student-written reflection | Student only in local APIs |
| mentor_feedback | Shared structured mentor feedback | Assigned mentor writes; learner reads their own feedback |

Skill and motion definitions are curated in `server.mjs` for the local path. They are reference data, not fictitious student history.

## Supabase PostgreSQL foundation

The existing migration defines:

| Table | Purpose |
|---|---|
| profiles | Supabase Auth profile and role |
| clubs, club_memberships, mentor_assignments | Club and authorised mentoring relationships |
| skills | Debate skill reference data |
| debates, skill_assessments, self_reflections, goals | Student learning records |
| mentor_feedback | Structured shared feedback |
| motions, motion_skill_map, motion_assignments | Curated motions and assignments |

RLS and constraints in that migration govern the listed PostgreSQL tables. Rubric criteria, criterion grades and local one-time invitations are not yet represented in Supabase; do not assume the SQLite access rules apply to the cloud schema.

## Before production

- Add migrations and RLS for rubric criteria, grades and invitation lifecycle.
- Add update/delete rules for criteria and grades where the product needs them.
- Test cross-student and assigned/unassigned mentor access in staging.
- Review reflection sharing, retention, school consent, export and deletion policies.
- Use a managed Supabase database for real school records; local SQLite is for development and evaluation only.
