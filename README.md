# Verdict Support

This is the launch folder for the Verdict Support web app. The React, TypeScript, Vite and Node project is in `verdict_support/`.

## Run on Windows

Open PowerShell in `C:\Users\DELL\Downloads\Verdict_Support_Web_App` and run:

```powershell
npm run setup
npm run dev
```

Open the localhost address printed in PowerShell (normally [http://localhost:5173](http://localhost:5173)). Leave PowerShell open while you use the app; press `Ctrl+C` there to stop the server. Changes are saved directly in this folder. Local accounts and club data are stored in the ignored `verdict_support/.local-data/` SQLite file.

You can create and sign in to a local email/password account without external credentials. Register as a student, or choose **Club organiser** and name a club. Organisers can create one-time student and mentor invitation codes, define assessment criteria, and assign mentors. Google and Microsoft sign-in appear when a Supabase project and those providers are configured; they cannot be activated without provider credentials.

For the full run guide, product boundaries and Supabase setup, see [the application README](verdict_support/README.md) and [the OAuth guide](verdict_support/SUPABASE_OAUTH_SETUP.md). Do not paste private keys into chat or place service-role keys in browser variables.

## Build and checks

```powershell
npm run build
npm test
```
