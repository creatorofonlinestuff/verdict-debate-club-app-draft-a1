# Google and Microsoft sign-in

The app uses Supabase Auth for Google and Microsoft OAuth. OAuth cannot be activated by frontend code alone: the Supabase project, provider application credentials, and redirect allowlists must all agree.

1. Create a Supabase project and apply the SQL migrations in `supabase/migrations/`.
2. Set `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` in the app's ignored `.env` file. Never put a service-role key in a `VITE_` variable.
3. In Supabase Auth, allow the local URL you actually use (`http://localhost:5173` by default; `http://localhost:4173` when launched with `PORT=4173`) and the deployed app URL.
4. For Google, create a Web application OAuth client. Add the app origin (for example `http://localhost:4173`) to Google's authorized JavaScript origins. Add the Supabase callback shown on the Google provider page (usually `https://<project-ref>.supabase.co/auth/v1/callback`) to Google's authorized redirect URIs. Enable Google in Supabase Auth and save that client ID and secret there. For Microsoft, enable the Azure provider and use its callback URL shown in Supabase. Keep both provider secrets in Supabase, never in this repository.
5. Restart `npm run dev` after updating `.env`. The provider buttons start the Supabase OAuth flow when configured. In local email-only mode they explain that Google and Microsoft sign-in are not connected; local email registration and sign-in continue to work.
6. Test callbacks in a non-production project. Microsoft tenant restrictions depend on the Entra app configuration.

The Supabase URL allowlist must also include the app URL used in `redirectTo`, such as `http://localhost:4173`. The Microsoft request asks for the `email` scope so the account can receive an email identity claim. See [Supabase Google provider docs](https://supabase.com/docs/guides/auth/social-sign-in/auth-google), [Supabase redirect URL docs](https://supabase.com/docs/guides/auth/redirect-urls) and [Supabase Azure provider docs](https://supabase.com/docs/guides/auth/social-sign-in/auth-azure).

Without Supabase configuration, the app uses its local email/password account service. Google and Microsoft accounts cannot be authenticated by the local SQLite server.

## Pushing the Google provider from `supabase/config.toml`

`supabase/config.toml` keeps the provider credentials as environment references
(`env(GOOGLE_CLIENT_ID)` and `env(GOOGLE_CLIENT_SECRET)`) - never literal values.
The app returns from Google on `/auth/callback`, so that URL must be in the
Supabase redirect allowlist (the config file lists the localhost variants).
The Capacitor shell returns through `verdictsupport://auth/callback` instead;
see `MOBILE.md`.

With the credentials in the shell, one command either patches the hosted
project through the Management API or prints the exact curl to run:

```powershell
$env:SUPABASE_PROJECT_REF = 'lxrrvbdrhpfikbhmickj'   # or leave VITE_SUPABASE_URL set
npm run oauth:google
```

When `SUPABASE_ACCESS_TOKEN`, `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`
are all present the script sends
`PATCH https://api.supabase.com/v1/projects/<ref>/config/auth` with
`external_google_enabled: true`. Otherwise it prints a one-line curl (with
shell variable references only) and the CLI alternative:

```powershell
npx supabase login                       # or set SUPABASE_ACCESS_TOKEN
npx supabase link --project-ref lxrrvbdrhpfikbhmickj
npx supabase config validate
npx supabase config push
```

The CLI needs an authenticated Supabase account for the link/push steps; the
app itself degrades to email, magic link or the offline demo when a provider
is not enabled. The client also probes the authorize URL before navigating, so
a disabled provider shows the in-app fallback Alert instead of Supabase's raw
JSON error page.
