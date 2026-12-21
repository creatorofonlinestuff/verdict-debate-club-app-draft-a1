# Verdict Mobile

Expo / React Native (TypeScript) client for Verdict. It shares the web app's
fairness core instead of re-implementing it: `src/core/index.ts` re-exports the
exact modules from `../verdict_support/src/lib/math/` (MFRM, Schulze beatpaths,
TrueSkill-2 EP, Swiss blossom pairing, Shapley fairness receipts, Dawid-Skene,
blind ballots and appeal panels). Metro watches the repository root, so the
files are bundled from their original location and `tests/core-parity.test.ts`
asserts both the function identities and the numerical outputs.

## What is inside

- **Offline-first speaker timer** - wall-clock timing (`endsAt`, not a
  decremented counter), protected time, POI window, grace period, per-bell
  `rung` ledger so nothing double-rings, and haptic bell cues (`expo-haptics`
  with a `navigator.vibrate` web fallback). State persists through AsyncStorage.
- **Live ballot** - double-blind alias cards, drag-free ranking, speaker
  points, rubric, lock-and-submit with a per-ballot SHA-256 commitment and an
  offline outbox.
- **Blind adjudication** - alias-only rubric cards, robust multi-judge
  consensus, MFRM judge calibration with 95% intervals and a Shapley fairness
  receipt.
- **Fairness lab** - TrueSkill-2 leaderboard (mu/sigma and a conservative
  display), Swiss blossom pairing, and a student appeal routed to a
  COI-filtered peer panel with Dawid-Skene weights and Schulze consensus.
- **QR / code join** - a native QR grid for the room URL, plus a parser for
  bare codes, `/arena/CODE` links and `verdictsupport://arena/CODE`.

## Commands

```bash
npx expo install <package>   # always resolve SDK-compatible versions
npm start                   # Expo dev server
npm run web                 # run in the browser
npm test                    # node:test via tsx (parity, timer, ballot)
npm run typecheck           # tsc --noEmit
npm run export:web          # expo export --platform web
npm run export              # expo export (web + iOS + Android JS bundles)
```

The export commands only bundle JavaScript/Hermes bytecode; no Xcode or Android
SDK is needed. A device build still uses Expo/EAS (`eas build`).

## Layout

```
mobile-app/
├── App.tsx                 tab shell + persisted room state
├── src/
│   ├── core/index.ts       re-exports the shared web math modules
│   ├── lib/                timer, formats, storage/outbox, haptics, room, ballot, demo room
│   ├── components/         native UI primitives and the QR grid
│   └── screens/            Join, Timer, Ballot, Adjudicate, Fairness
└── tests/                  core parity, timer and ballot invariants
```

## Notes

- The demo room in `src/lib/demo.ts` is deterministic so every screen works
  before a real round is joined.
- The blind-ballot seal is a client-side privacy layer. The server-side motion
  vault remains the authoritative cryptographic boundary.
- No secrets are stored in the app; the room code and drafts live in
  AsyncStorage on the device.
