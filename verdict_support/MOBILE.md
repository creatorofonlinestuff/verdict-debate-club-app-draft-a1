# Mobile app (Capacitor)

The mobile app is the same React/Vite build wrapped in a Capacitor 9 shell -
no forked UI. `npm run build` produces `dist/`, and `cap sync` copies it into
the Android and iOS projects. All mobile-only code is imported lazily, so the
web entry chunk stays under the 500 kB budget.

## Auth on mobile

| Flow | Web | Native shell |
| --- | --- | --- |
| Google / Microsoft OAuth | redirect to `/auth/callback` | system browser, return via `verdictsupport://auth/callback` |
| Email confirmation / magic link / recovery | origin root | `verdictsupport://auth/callback` when opened on the same device |

- Google refuses embedded WebViews, so the native flow opens Chrome Custom
  Tabs / SFSafariViewController with `@capacitor/browser` and completes the
  PKCE exchange from the `appUrlOpen` deep link (`@capacitor/app`).
- The pure deep-link logic lives in `src/lib/auth/mobile.ts`; the Capacitor
  bridge is `src/lib/auth/native.ts` and is loaded only when
  `window.Capacitor.isNativePlatform()` is true.
- The scheme is declared in `android/app/src/main/AndroidManifest.xml`
  (intent filter) and `ios/App/App/Info.plist` (`CFBundleURLTypes`).

### Supabase redirect allowlist

Supabase Auth must allow every return URL:

- `http://localhost:5173/auth/callback` and the deployed web origin
- `verdictsupport://auth/callback` (native)

`supabase/config.toml` already lists them under
`[auth] additional_redirect_urls`. Push with `npx supabase config push`
(needs `SUPABASE_ACCESS_TOKEN`) or add them in the dashboard under
Authentication -> URL Configuration.

Google itself must also be enabled on the project (see
`SUPABASE_OAUTH_SETUP.md` and `npm run oauth:google`).

## Commands

```powershell
npm run mobile:sync      # build + copy the web bundle into both native projects
npm run mobile:android   # build + sync + open Android Studio
npm run mobile:ios       # build + sync + open Xcode (macOS only)
```

Native builds need a JDK + Android SDK for Android, and macOS + Xcode for iOS.
On this Windows machine neither is installed, so the native projects are
generated and kept in sync but the APK/IPA must be built on a configured
machine.

## Environment

`VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` are baked in at build time
(they are public project coordinates). Provider credentials
(`GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `SUPABASE_ACCESS_TOKEN`) are used
only by `npm run oauth:google` and must never be copied into the app.

## Verification without a device

- `node:test` covers the deep-link parsing, native detection, PKCE exchange
  and redirect-override logic (`tests/auth-mobile.test.ts`).
- The web UI is audited at 390x844 with Playwright (`docs/visual-audit/`).
- Device/emulator testing is the remaining manual step once Android Studio or
  Xcode is available.
