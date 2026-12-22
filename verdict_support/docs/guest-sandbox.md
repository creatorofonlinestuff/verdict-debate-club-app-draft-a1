# One-click guest sandbox

`/sandbox` is a complete round with no signup wall. It is reachable from the
login screen ("Try Live Sandbox Round") and survives a refresh through
`ResilientStorage` (`verdict-sandbox:guest`).

- **Default format: British Parliamentary.** The format selector switches
  between BP, World Schools, Public Forum and Lincoln-Douglas; the choice is
  saved with the rest of the round.
- The sample flow is a believable BP round with a dropped opposition point, a
  weighing card and a POI card, so the coach has real material to spar against.
- The flow sheet supports adding, editing status and removing cards.
- **AI rebuttal / AI sparring** call `POST /api/debate-coach`. Anonymous
  visitors receive the deterministic flow-grounded engine; signed-in users with
  a configured key get the multi-provider model. The UI labels which engine
  answered (`deterministic engine` or the provider name).
- Timer and POI queue use the same engines as the live round console
  (`shared/debate-formats.js`, `src/lib/debate/poi.ts`).
- The four-tab RFD drawer (`Decision | Drops | Rubric | Next argument`) is the
  shared `RfdDrawer` built on the deterministic `buildBallot`.
- Theme toggle switches Parchment (light) and Obsidian-equivalent Espresso
  (dark) and persists the choice in `verdict-color-theme`.
- Mobile: one column under 900 px, one card per row under 480 px, all buttons
  wrap; no horizontal overflow at 390×844.

Tests in `tests/sandbox.test.ts` cover the sample invariants, the save/load
round trip, unknown-format and corrupted-value healing, and reset.
