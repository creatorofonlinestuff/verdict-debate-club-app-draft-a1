# Auth setup: fixing the confirmation link, Microsoft sign-in and club mail

## Why the confirmation email opens paper-trail-assessment

The sign-up email is sent by **Supabase Auth**, and Supabase builds the link from
the project's **Site URL** - not from the app that requested it. The Supabase
project in `.env` (`lxrrvbdrhpfikbhmickj.supabase.co`) is shared with
Papertrail, and its Site URL is still the Papertrail deployment, so every
confirmation link lands there with `otp_expired` / `access_denied`.

`emailRedirectTo` is already sent by the app (`src/lib/auth.ts` →
`authRedirectUrl(window.location.origin)`), but Supabase **ignores it unless the
URL is on the redirect allow-list** and falls back to the Site URL.

### Fix (Supabase dashboard, 2 minutes)

1. Open <https://supabase.com/dashboard/project/lxrrvbdrhpfikbhmickj/auth/url-configuration>.
2. Set **Site URL** to `https://verdict-debate-lab.vercel.app`.
3. Under **Redirect URLs** add:
   - `https://verdict-debate-lab.vercel.app/**`
   - `http://localhost:3000/**` (local dev)
4. Save, then request a fresh confirmation email (old links expire and cannot be reused).

This cannot be done from the code: it needs dashboard (or a Supabase access
token, which is not in either `.env`).

## Identity creation waits for confirmation

`supabase/migrations/202612200001_confirm_before_profile.sql` changes the
`handle_new_user` trigger so an unconfirmed email identity gets **no profile
row**; the profile is created when `email_confirmed_at` is set. Apply it with
`supabase db push` or by pasting it into the SQL editor. OAuth users are
unaffected (their address is already verified).

## Alternatives to email IDs that work permanently

| Option | Where it works | What it needs |
| --- | --- | --- |
| Email + password | Local server and cloud | Supabase email confirmation correctly configured (above) |
| Google / Microsoft OAuth | Cloud only | Provider enabled in Supabase (no email confirmation involved) |
| Club invite code | Local and cloud | A club organiser's code; the code is the proof of identity |
| Guest device ID | Local server | Nothing - progress stays on the device |
| Local Verdict ID (SQLite) | Local server only | Nothing; not available on Vercel because the filesystem is serverless |

The local server accounts are permanent on that machine and never need an
email round-trip; on the deployed app the OAuth and invite-code paths are the
ways to sign in without a confirmation email.

## Microsoft sign-in

The app already implements it twice: Supabase OAuth (`startOAuth('azure')`) and
the Firebase popup bridge when Firebase is configured. To make it work:

1. **Azure app registration** (<https://portal.azure.com> → App registrations):
   - Redirect URI (Web): `https://lxrrvbdrhpfikbhmickj.supabase.co/auth/v1/callback`
   - Certificates & secrets → new client secret.
2. **Supabase** → Authentication → Providers → Azure:
   - Paste the Application (client) ID and the secret value.
   - Authorised client IDs stay empty unless you restrict tenants.
3. In the app the Microsoft button now calls Supabase directly (the
   `oauthEnabled` state flips on once `VITE_SUPABASE_URL`/`ANON_KEY` exist).

Only the public Supabase URL and anon key were copied into `.env`. The
service-role key, JWT secret and database URLs were deliberately **not** copied:
they are server secrets and must never sit in a browser-exposed `VITE_` value.
Firebase was not copied either - Papertrail's `.env` has only
`VITE_FIREBASE_API_KEY`, while this app needs the API key, auth domain,
project id and app id together (`src/lib/firebase.ts`).

## Mail from the Verdict Debate Club domain

Supabase sends the confirmation mail itself (`noreply@mail.app.supabase.io`).
To send from the club's own address:

1. Get SMTP credentials for the club domain (e.g. Resend, Postmark, or the
   club's Google Workspace SMTP).
2. Supabase dashboard → Authentication → Emails → **SMTP settings**: host,
   port, user, password, sender address (`auth@verdictdebateclub...`),
   sender name `Verdict Debate Club`.
3. Edit the confirmation template so the copy names Verdict Support, and keep
   `{{ .ConfirmationURL }}` as the only link.

No SMTP credentials are present in either `.env`, so this is the one step that
needs you to supply them.
