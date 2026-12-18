# Firebase + Supabase authentication

Verdict Support uses **Supabase Auth as the canonical identity/session
provider** and **Firebase Auth (optional) as the social sign-in front door**.
The local SQLite server (`server.mjs`) remains the zero-config fallback when
neither cloud service is configured. This document describes the split, the
setup checklists, and the hardening that shipped with it.

## How the pieces fit

| Concern | Owner |
|---|---|
| Email + password sign-up/sign-in | Supabase Auth |
| Email confirmation, password recovery, magic links | Supabase Auth |
| Google / Microsoft popup UX | Firebase Auth (when `VITE_FIREBASE_*` is set), otherwise Supabase OAuth |
| Sessions, token refresh | Supabase (`verdict-support-auth` storage key, PKCE flow) |
| Profiles, roles, clubs, all workspace data | Supabase Postgres + Row Level Security |
| Local (no cloud config) accounts | `server.mjs` SQLite + Argon2id, unchanged API |

Flow for social sign-in with Firebase configured (`src/lib/auth.ts`):

1. Firebase popup (`GoogleAuthProvider` / `OAuthProvider('microsoft.com')`)
   returns a provider credential (`src/lib/firebase.ts`, lazily loaded so the
   SDK is a separate chunk and costs nothing when unconfigured).
2. The credential's ID token is exchanged with
   `supabase.auth.signInWithIdToken({ provider, token })`, which creates a
   normal Supabase session. The `handle_new_user` trigger provisions the
   student profile exactly as for email sign-up.
3. If the Supabase project rejects the token audience (Firebase-issued OAuth
   clients differ from Supabase's own), the code falls back to Supabase's
   OAuth redirect. The user still ends up signed in; only the popup UX
   differs. The Firebase uid is recorded on `profiles.firebase_uid` when the
   auth-hardening migration has been applied.
4. Sign-out ends **both** sessions (`signOutEverywhere`) so a shared device
   cannot silently re-authenticate the previous person via Firebase.

Email/password deliberately lives in **one** store (Supabase). Running the
same passwords in Firebase *and* Supabase would mean two password databases
to keep in sync, two reset flows, and two breach surfaces — the bridge above
gets the Firebase UX benefit without that cost. If you later need
Firebase-only email accounts (e.g. a native mobile app), add an Edge
Function that verifies the Firebase ID token server-side and mints a
Supabase session with the service-role key (kept server-side only), rather
than duplicating passwords in the browser.

## What was hardened

- **Sign-up UX fixed for cloud mode**: the name field now renders for
  Supabase sign-up too (previously profiles fell back to the email prefix),
  plus a reachable “Create a student account” link from the cloud login
  screen (previously unreachable), confirm-password on sign-up/reset, and a
  live strength meter.
- **Shared password policy** (`src/lib/auth-policy.ts`, mirrored in
  `server.mjs`): minimum 8 characters, rejects single-repeated-character and
  common passwords. Enforced only when *saving* a password — never at login,
  so older accounts keep working. Set the same minimum in Supabase
  (Authentication → Passwords) and enable leaked-password protection there;
  Firebase Auth enforces its own policy for social accounts.
- **Confirmation rescue**: sign-up passes `emailRedirectTo` (the app origin),
  and the UI offers “Resend confirmation email” after sign-up or an
  unconfirmed-email login failure, instead of stranding the user.
- **Magic links**: “Email me a sign-in link instead” on the login screen
  (`signInWithOtp`, existing users only).
- **Friendly errors**: provider errors are mapped to calm copy
  (`friendlyAuthError`) — no raw Supabase/Firebase wording, API keys, or
  enumeration-friendly distinctions leak to learners. Unknown errors
  collapse to a generic message.
- **PKCE flow + stable storage key** for the Supabase browser client;
  OAuth `error_description` params are stripped from the URL after display,
  and recovery redirects are detected in both `?type=recovery` and
  `#type=recovery` forms.
- **Self-healing profiles**: migration `202612150001_auth_hardening.sql` adds
  `profiles.email`, `profiles.firebase_uid`, `auth_providers`, backfills them
  from `auth.users`, and adds an `ensure_my_profile()` RPC so a signed-in
  user whose profile row the trigger missed gets one created (always as
  `student` — roles remain administrator-provisioned; `protect_profile_role`
  is unchanged).
- **Local server**: same password policy on sign-up, and login spends equal
  Argon2id time for unknown emails (timing anti-enumeration), with an
  identical error message.

## Supabase setup checklist

1. Apply migrations in order, including `202612150001_auth_hardening.sql`.
2. Authentication → URL Configuration: add every app origin to the redirect
   allow-list (`http://localhost:5173/`, `http://localhost:4173/`, deployed
   URL). The app sends `redirectTo`/`emailRedirectTo` as `<origin>/`.
3. Authentication → Providers: enable **Email** (confirmations on), set the
   minimum password length to 8+, and enable leaked-password protection.
   Enable **Google**/**Azure** here too if you want the OAuth fallback.
4. Authentication → Passwords: require the policy above; consider enabling
   “Secure password change” (reauthentication) for future sensitive actions.

## Firebase setup checklist

1. Create a Firebase project (or reuse one) and add a **Web app**; copy its
   config into `.env` as `VITE_FIREBASE_API_KEY`, `VITE_FIREBASE_AUTH_DOMAIN`,
   `VITE_FIREBASE_PROJECT_ID`, `VITE_FIREBASE_APP_ID`. These values are
   browser-safe identifiers, not secrets — never add Admin SDK credentials
   to `VITE_` variables.
2. Authentication → Sign-in method: enable **Google** and **Microsoft**.
   For Microsoft, register an Azure AD app and paste its client ID/secret
   into Firebase (Firebase holds the secret, not this repo).
3. Authentication → Settings → Authorized domains: add every app origin
   (`localhost` ports above and the deployed domain).
4. In Google Cloud Console for the Firebase OAuth client, ensure the app
   origins are authorized JavaScript origins; Firebase manages the redirect
   URI (`https://<project>.firebaseapp.com/__/auth/handler`).
5. Restart `npm run dev` after changing `.env`. Buttons labelled
   “via Firebase · Google/Microsoft” confirm the bridge is active.

## Operating notes

- **Roles**: cloud sign-ups (email or social) always start as `student`.
  Mentors/club organisers are provisioned administrator-side (SQL/service
  role), as before; the login screen’s role tabs are a routing check, not a
  self-service role picker.
- **No service-role key in the browser**, ever. The only keys in `.env` for
  the frontend are the Supabase anon key and the Firebase web config.
- **Testing**: `npm test` covers the password/email policy, error mapping,
  redirect detection, Firebase config parsing (`tests/auth.test.ts`), and the
  local server end-to-end (`tests/local-server.test.ts`). Live Firebase ↔
  Supabase bridging must be verified in a staging project for each provider
  (popup blockers, tenant restrictions, and token-audience behaviour are
  environment-specific) — see also `SUPABASE_OAUTH_SETUP.md`.
