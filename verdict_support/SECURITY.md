# Security status

## Local development mode implemented

- Local email accounts use Argon2id (OWASP parameters: 64 MiB memory, 3 iterations, 4 lanes) with a random 16-byte per-account salt; plaintext passwords are not stored. Legacy scrypt hashes are verified once and transparently re-hashed on successful login.
- The private notes vault derives its 256-bit key with Argon2id and seals notes with AES-256-GCM (fresh 96-bit IV per call, 128-bit authentication tag, context-bound AAD, versioned envelope).
- The offline sync queue (`papertrail_sync_db` / `sync_queue`) stores only AES-256-GCM envelopes: the session key is HKDF-derived and non-extractable, each record gets a fresh 96-bit IV, and task id/idempotency key/store are bound as AAD. Records that fail authentication are quarantined, never executed; legacy plaintext rows are migrated or purged explicitly. The in-memory key is cleared on sign-out.
- The server issues a random, HTTP-only, same-site session cookie and stores only its SHA-256 hash. Sessions expire after 14 days.
- Same-origin API requests, server-side role checks, input length/score validation, one-use expiring invite codes and basic in-memory rate limits are implemented.
- Mentor data endpoints return records only for students assigned by a club organiser. Students can read and write their own records; club organisers can manage their own club.
- Local SQLite data is stored under `.local-data/`, ignored by Git, and stays on the machine.
- Tournament rooms use server-side RBAC (chair judge, wing judge, debater, spectator). Clocks are server-authoritative: clients submit actions only, never timestamps or elapsed time, and POI requests are window-checked plus rate-limited.
- Unreleased motions are sealed at rest with a layered vault: Argon2id-derived master material expanded per envelope with HKDF-SHA512 into 512-byte or 1024-byte key slices, inner AES-256-GCM, outer ChaCha20-Poly1305 with an independent nonce, an HMAC-SHA512 envelope seal, and chaff padding. The master secret comes from `MOTION_VAULT_KEY` (or a per-install key file in local mode). The sealed payload and motion text are never sent to debaters or spectators before their release time, and club organisers/judges only see them through role-checked endpoints.
- Round integrity modes (`OPEN`, `SOFT_LOCK_DETERRENT`, `STRICT_PROCTOR`) log visibility, blur, fullscreen and large-paste violations as strikes; soft-lock freezes the debater while the chair judge panel sees it live. Only chair judges or the tournament director can unlock, unlocks keep the strike badge, and every event and unlock is written to an audit log.
- Judge ballots are accepted only from assigned chairs/wings, one per judge, validated against the format schema, and frozen once the chair publishes them.

Local SQLite mode is intended for local development and product evaluation. It is not hardened for internet deployment or approved for real school records. The rate limiter is process-memory based; there is no email delivery, password recovery, account verification, backup, audit log, encrypted-at-rest database, or managed key rotation.

## Supabase mode implemented, not verified

- When configured, Supabase Auth handles sessions and the browser receives only the project URL and anon key.
- The foundation migration enables RLS and adds ownership/assignment policies for the tables it currently defines.
- Supabase password, Google and Microsoft authentication depend on project and provider configuration.

## Required before using real student data

- Configure a staging Supabase project and run cross-user RLS attack tests, including role escalation, invite reuse, assigned/unassigned mentor access, feedback sharing, and account switching.
- Review and extend the Supabase schema/RLS for criteria-based grades before using those workflows with Supabase. Those rubric APIs currently run in local SQLite mode.
- Configure password policy, email confirmation and recovery, redirect allowlists, provider tenant restrictions, monitoring, retention, backups and deletion procedures.
- Threat-model account creation and invitation delivery, add persistent rate limiting and audit controls, and review cookie and deployment settings for the target host.
- Complete independent privacy, security and age-appropriate-use review and obtain school approval.

Do not treat a successful TypeScript build as a security review. Never commit `.env` or expose Supabase service-role, Gemini, search or Maps secrets to the browser.
