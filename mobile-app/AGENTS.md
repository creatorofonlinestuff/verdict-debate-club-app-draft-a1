# Verdict Mobile - project agent notes

Expo / React Native (TypeScript) client for Verdict. Mobile-first patterns,
cross-platform compatibility, no native SDK required for CI verification.

## Shared core

- `src/core/index.ts` re-exports `../verdict_support/src/lib/math/*` - the exact
  web modules. Never copy a formula into this app: add or fix it in
  `verdict_support/src/lib/math/` and both clients get it.
- `metro.config.js` watches the repository root for that reason. Keep it in
  sync if the shared folder moves.
- `tests/core-parity.test.ts` asserts function identity and numerical parity.
  A change to the shared core must keep that test green.

## Expo has changed - do not trust training data

Expo ships breaking changes every SDK release. Read the `expo` major version in
`package.json` and fetch `https://docs.expo.dev/versions/v<major>.0.0/` before
touching Expo APIs. `npx expo install <package>` is the only supported way to
add SDK-compatible dependencies.

## Commands

```bash
npx expo install <package>   # SDK-compatible versions
npm start                   # dev server
npm run web                 # browser preview
npm test                    # tsx --test tests/*.test.ts
npm run typecheck           # tsc --noEmit
npm run export:web          # expo export --platform web
npm run export              # expo export (web + iOS + Android bundles)
npx expo export --platform android          # Android JS bundle (verified in CI)
npx expo prebuild --platform android        # regenerate the gitignored android/ Gradle project
```

Run typecheck, tests and an export before declaring a task done. The export
needs no Xcode or Android SDK; a real APK/AAB needs either the Android SDK + JDK
(`cd android && ./gradlew assembleRelease`) or EAS (`eas build -p android --profile preview`).

## Android app

- Package `com.verdict.debateclub`; deep links `verdict://room/*` and
  `verdictsupport://arena/*`; permissions CAMERA, VIBRATE, WAKE_LOCK,
  FOREGROUND_SERVICE(_MEDIA_PLAYBACK), POST_NOTIFICATIONS.
- `eas.json` holds the development / preview (APK) / production (AAB) profiles.
- The Expo config plugin list in `app.json` is the native source of truth:
  `android/` is generated (gitignored) by `expo prebuild`, never hand-edited.

## Layout

- `App.tsx` - state-based tab shell (Join / Timer / Ballot / Adjudicate / Swiss /
  MFRM / Clash / Fairness) and persisted room state.
- `src/screens/` - one screen per tab; `SwissScreen` simulates live rounds,
  `MfrmScreen` shows infit/outfit flags, `ClashScreen` the DF-QuAD clash map.
- `src/lib/` - pure logic: `timer.ts` (wall-clock state machine),
  `monotonic.ts` (drift-free anchor), `outbox.ts` (idempotent submission
  queue), `qr.ts` (room-card QR payloads), `chime.ts` (bell cues, lazy audio),
  `sqliteStore.ts` (SQLite with an AsyncStorage fallback), `storage.ts`,
  `haptics.ts`, `room.ts`, `ballot.ts`, `demo.ts`.
- `src/components/` - native primitives (`ui.tsx`), `QrGrid.tsx` and
  `QrScanner.tsx` (expo-camera).
- `tests/` - parity, timer, monotonic-drift, outbox-idempotency, QR and chime invariants.

## Rules

- No secrets in the app; room state and drafts live in AsyncStorage.
- Haptics must degrade silently on devices/web without an engine.
- The blind-ballot seal is a client privacy layer, not the server vault.
- Keep accessibility labels on interactive controls and progress bars.
