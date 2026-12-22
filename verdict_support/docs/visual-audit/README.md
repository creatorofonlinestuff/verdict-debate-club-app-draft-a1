# Visual audit

Screenshots from the Playwright run are stored in `screens/` (desktop
`1440x900`, mobile `390x844`, plus the four themes on Home and Arena).

| Route | 1440x900 | 390x844 | What was checked |
| --- | --- | --- | --- |
| `/` (sign-in) | pass | pass | Two-panel layout collapses to one column; auth card fits; no horizontal scroll |
| `/arena/DEMO-ROOM` | pass | pass | Timer digits stay on one line (`tabular-nums`); segment tabs scroll; panels stack |
| Arena → Clash graph | pass | pass | SVG scales; IN emerald / OUT crimson / UNDEC amber legible on all four themes; detail panel opens |
| Arena → Round intelligence | pass | pass | Flow matrix scrolls horizontally; metric grid becomes 2 columns on mobile |
| Arena → Sparring room | pass | pass | Clock and POI column stack; drill cards fit |
| Flow Lab → Evidence dossier | pass | pass | Dossier tabs (Brief, Clips, Cards, Verify, Forge) fit; YouTube embeds keep 16:9 |
| Tournament Command Center | pass | pass | Tabs (Operations, Calibration, Leaderboard, Integrity) fit; printable ballots keep the print-only visibility rule |

Themes checked on Home and Arena: `parchment`, `velvet`, `linen`, `espresso`.

## Latest capture (live voice-to-flow, prep room, tournament analytics)

- `screens/live-voice-flow-desktop.png` - the Live voice-to-flow strip at
  1440x900 after dictating a speech into the Live transcript: 6 points in the
  clash matrix and the fallacy radar flagging False dilemma, Motte-and-bailey
  and Equivocation with timestamps.
- `screens/prep-room-desktop.png` - the Prep room studio at 1440x900 with the
  case tree for a motion, side/format switches and the contention blocks.
- `screens/tournament-analytics-mobile.png` - the speaker-point distribution,
  next Swiss round and packet downloads at 390x844 after tabulating ballots
  with speaker points.

## Flaws found and fixed in this audit

- On screens narrower than 560px the workspace nav hid every item after the
  fourth, so Flow, Tournament, Test lab and the rest were unreachable. The nav
  is now a horizontally scrollable strip with every route reachable.
- Dung graph node labels were white on light tinted fills (unreadable). Labels
  now use `--ink` with status-coloured captions, and the fills keep the
  emerald / crimson / amber coding.
- The home skills metric rendered literal `<i>` markup (`4 <i>/ 10</i>`).
- The document title contained a mis-encoded separator between the product name and tagline.
- A sealed-vault JSON payload widened the Tournament Command Center past the
  viewport; long payloads now wrap inside their panel.
- The Tournament Command Center source carried mojibake (`Â±`, `Î³`, `âˆ’`);
  the component was rewritten with correct UTF-8 and editorial components.
- Several single-column grids defaulted to a max-content track, so the
  argument-map forms, the tournament room and the command-center ballots
  pushed the page 20-35px past the viewport at 390x844. Every affected grid now
  declares `minmax(0, 1fr)` and the printable ballot table scrolls inside its
  own wrapper (with `overflow: visible` kept for print).
- Dung graph labels were cut to 18 characters on one line, and on a phone the
  whole 560-wide SVG shrank the text to about 5px. Labels now wrap to three
  lines inside the node, nodes are placed by arc length so they never collide
  as the graph grows, and the narrow layout uses a taller portrait ellipse with
  more vertical space per node. Status captions moved below the circle so they
  cannot collide with a neighbouring node.
- Browsers requested a missing `/favicon.ico` on every page; `index.html` now
  declares an inline SVG brand icon.
- The tournament room seeded teams under `team-1` ids while pasted ballots
  reference display names, so tabulating listed every team twice and React
  warned about duplicate keys. Team ids now equal the display names.
- Speaker points could never reach the analytics: the ballot parser only read
  rank order. `Name:75` and `Name (75)` are now parsed into speakerPoints (ranks
  unchanged), which feeds the standings tie-break and the distribution chart.

Notes: the Playwright MCP server was not available in this session, so the same
matrix was captured with the Playwright CLI library; the shadcn MCP server was
not available either, so the shadcn-style primitives were composed locally from
Radix packages, `cmdk` and `lucide-react` (see `src/components/ui/`).

The latest pass was driven live through the Playwright MCP browser against
`localhost:3000` at 1440x900 and 390x844, with the shadcn MCP registry consulted
for the Tabs and Badge primitives.

## Latest capture (debate-chamber auth and role-aware Arena)

- `screens/chamber-login-constructive-1440.png`,
  `chamber-login-rebuttal-1440.png`,
  `chamber-login-adjudication-1440.png` - the three login chambers at
  1440x900 after clicking Student, Mentor and Club organiser. The measured wipe
  starts at the pointer (for example `circle(0% at 83.26% 36.56%)`) and runs
  for 880ms; reduced motion collapses it to an effectively instant transition.
- `screens/chamber-login-mobile-390.png` - 390x844 login. The editorial
  highlights collapse by design; `documentElement.scrollWidth === clientWidth`
  (375) and the card has no horizontal overflow.
- `screens/chamber-login-oauth-fallback-1440.png` - what happens when the
  Supabase project has Google disabled: the login stays in place and shows the
  calm Alert with Email & password, Magic link and Offline demo actions. It does
  not navigate to a raw Supabase error page.
- `screens/arena-role-chamber-1440.png` and
  `arena-role-chamber-mobile-390.png` - the Arena header's role/chamber switcher,
  offline-mode toggle and sign-out affordance.

At 1440x900 the login now measures exactly 900px tall: all three pillars and the
`YOUR OWN PACE` progress pill are above the fold with zero bottom clipping.

**Open item:** Google OAuth could not be enabled live in this pass. The
Supabase CLI is not authenticated in the shell, so `config push` was not run;
the project's `/auth/v1/settings` currently reports Google as disabled. The
prepared `supabase/config.toml` references `env(GOOGLE_CLIENT_ID)` and
`env(GOOGLE_CLIENT_SECRET)` only. After `supabase login` (or setting
`SUPABASE_ACCESS_TOKEN`), run `npm run oauth:google` - it patches the Management
API when the credentials are present, otherwise it prints the exact curl - or
`supabase link --project-ref lxrrvbdrhpfikbhmickj` and
`supabase config push`.

## Latest capture (OAuth PKCE callback and Swiss pairing engine)

- Google sign-in now starts with `skipBrowserRedirect`, preflights the public
  `/auth/v1/settings` flag, then probes the authorize URL itself, and only
  navigates when that URL answers with a redirect. With Google disabled in the
  project, the click stays on the login screen and renders the shadcn `Alert`
  with Email & password, Magic link and Offline demo - zero console errors, no
  raw JSON text, measured at `localhost:3000`.
- `/auth/callback` owns the PKCE exchange (`exchangeCodeForSession`) and then
  reconciles the pending Student / Mentor / Club organiser role before the
  Arena header reads it. `supabase-js` auto-detection is disabled on that route
  only, so a code cannot be exchanged twice.
- The three radial wipes were measured at 1440x900 with pointer clicks: start
  `circle(0% at 100% 33.33%)`, mid-flight `circle(135.23% ...)`, settling on
  Deep Forest `#18392B`, Obsidian `#111315` and Deep Crimson `#5C1D24` with the
  `CONSTRUCTIVE · STUDENT`, `REBUTTAL · MENTOR` and `ADJUDICATION · ORGANISER`
  pills. `prefers-reduced-motion: reduce` collapses the 880ms morph to 1ms.
- At 1440x900 the login is exactly 900px tall (`scrollHeight === clientHeight`
  for the brand panel and the document): pillars `01`-`03` end at y=610 and the
  growth stamp at y=660, above the fold with zero clipping. At 390x844
  `scrollWidth === clientWidth` (375) and no card overflows.
- The Swiss pairing engine panel (Tournament Command Center → Leaderboard)
  pairs the four-team sample as Alpha-Beta / Delta-Gamma, badged
  "proven minimum" from the exact bitmask search. Verified at 1440x900 and
  390x844 with zero console errors; screenshots
  `screens/tournament-swiss-engine-desktop.png` and
  `screens/tournament-swiss-engine-mobile.png`.
- The local dev server has no Go engine route, so the tournament room now uses
  the TypeScript mirror outside production instead of logging a 404.

## Latest capture (formal argument mathematics)

- `screens/math-semantics-desktop.png`, `math-judges-desktop.png`,
  `math-evidence-desktop.png`, `math-ratings-desktop.png` - the four
  Argument mathematics tabs on `/arena/audit-room` at 1440x900, driven through
  the Playwright MCP browser.
- `screens/math-semantics-mobile.png`, `math-ratings-mobile.png` - the same
  panel at 390x844. Every tab was measured after switching:
  `documentElement.scrollWidth === clientWidth` (375) and the panel matches
  (341), with zero console errors.
- `screens/failover-grading-desktop.png` - the replayed Failover panel:
  streaming rubric (6/6 slots), SimHash near-duplicate hit (Δ 3 bits, 1.8ms),
  and the IndexedDB WAL after a verified Merkle root.

Fixed during this pass:

- The Glicko-2 table clipped its rating column at 390px; ratings are now a
  compact per-team list with the μ/φ/σ line beneath.
- The ratings forecast grid put the second select in the auto track, clipping
  the first team name. Both selects now share `minmax(0, 1fr)`.
- The multi-judge agreement metric was dominated by one outlier's raw
  Mahalanobis distance; it now reports the share of panel influence retained
  after Huber weighting (68% in the audited panel, with the erratic judge
  flagged at weight 0.03).

## Latest capture (authenticated Flow Room and four-client club chaos)

Automated by `e2e/` under `npm run verify:prod`; screenshots and traces are in
`test-results/` (gitignored) because they are regenerated on every run.

| Surface | Viewports | Result |
| --- | --- | --- |
| `/`, `/sandbox`, `/club` | 1440×900 and 390×844, light + dark | pass, no horizontal overflow, zero console errors |
| Four-tab club round (Chair / Prop / Wing / Spectator) | both viewports | seats converge; three flow cards appear once; wing draft absent from Prop and Spectator; chair release reaches both; reload converges |
| Authenticated Flow Room (`Map a point / Hygiene / Delivery`) | 1440×900 + 390×844 | 13 cards across 4+ speech columns, keyboard-only add and move, clash link, fallacy flags, delivery WPM/fillers, four-tab RFD drawer, Espresso reload persistence |

The Flow Room run authenticates through the gated `POST /api/auth/test-session`
harness (see `docs/production-verification.md`) instead of a human Google
session, so it is repeatable in CI.

## Latest capture (AI coach, club rooms and the guest sandbox)

Driven through the Playwright MCP browser against `localhost:5174` (the
existing `:3000` server belongs to a different Papertrail app) and against
`https://verdict-debate-lab.vercel.app`.

| Route | 1440x900 | 390x844 | What was checked |
| --- | --- | --- | --- |
| `/` (sign-in) | pass | pass | Sandbox CTA visible next to the other quick entries; `scrollWidth === clientWidth` (390) |
| `/sandbox` | pass | pass | Sample BP flow, counter-rebuttal, AI sparring, timer/POI, four-tab RFD drawer; `scrollWidth === clientWidth` (390); zero console errors |
| `/sandbox` → RFD | pass | - | Drawer opens with Decision, Drops (1), Rubric and Next argument; Espresso (dark) and Parchment (light) captured |
| `/club/JUPASS` | pass | pass | Two tabs joined the same room, one added a flow card and a judge ballot, the other received both live; `scrollWidth === clientWidth` (390) |
| live `/` | pass | pass | Production login before this deploy; `scrollWidth === clientWidth` (390); zero console errors |

Captures: `screens/login-sandbox-desktop-1440.png`,
`login-sandbox-mobile-390.png`, `sandbox-desktop-1440.png`,
`sandbox-mobile-390.png`, `sandbox-rfd-espresso-desktop-1440.png`,
`club-room-desktop-1440.png`, `club-room-mobile-390.png`,
`live-audit-login-1440.png`, `live-audit-login-390.png`.

Notes:

- The live login's Google button is enabled and labelled "via Supabase", so the
  Supabase project now has Google OAuth configured (the earlier open item
  reported it disabled). A full sign-in still needs a human Google account.
- Figma MCP was not called in this pass: the Starter plan's MCP quota is
  exhausted. The UI specs live in `docs/guest-sandbox.md`,
  `docs/live-club-rooms.md` and `docs/debate-coach.md` instead.
