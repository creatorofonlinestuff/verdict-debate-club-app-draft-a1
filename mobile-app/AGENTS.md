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
```

Run typecheck, tests and an export before declaring a task done. The export
needs no Xcode or Android SDK.

## Layout

- `App.tsx` - state-based tab shell (Join / Timer / Ballot / Adjudicate /
  Fairness) and persisted room state.
- `src/screens/` - one screen per tab.
- `src/lib/` - pure logic: `timer.ts` (wall-clock state machine), `formats.ts`,
  `storage.ts` (AsyncStorage + outbox), `haptics.ts`, `room.ts` (QR/code join),
  `ballot.ts`, `demo.ts`.
- `src/components/` - native primitives (`ui.tsx`) and `QrGrid.tsx`.
- `tests/` - parity, timer and ballot invariants.

## Rules

- No secrets in the app; room state and drafts live in AsyncStorage.
- Haptics must degrade silently on devices/web without an engine.
- The blind-ballot seal is a client privacy layer, not the server vault.
- Keep accessibility labels on interactive controls and progress bars.
