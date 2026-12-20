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

## Latest capture (auto-extract, grading guide, crypto popovers)

- `screens/arena-extract-desktop.png` - the Speech Editor after
  "Auto-extract claims & warrants" (5 points in the matrix, synchronised
  Prime Minister flow column and Dung graph).
- `screens/arena-grading-mobile.png` - the Grading guide at 390x844; the
  speaker-role column keeps full names ("Prime Minister", "Leader of
  Opposition" for AP) and the table scrolls instead of truncating.
- `screens/arena-graph-mobile.png` - the 13-node Dung graph at 390x844 with
  wrapped labels and a portrait ellipse layout.
- `screens/tournament-crypto-popover-desktop.png` - the Integrity tab with a
  "How ring signatures are calculated" popover open.
- `screens/tournament-merkle-mobile.png` - the Merkle ledger at 390x844 after
  the overflow fixes, with the tabulation-root popover open.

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

Notes: the Playwright MCP server was not available in this session, so the same
matrix was captured with the Playwright CLI library; the shadcn MCP server was
not available either, so the shadcn-style primitives were composed locally from
Radix packages, `cmdk` and `lucide-react` (see `src/components/ui/`).

The latest pass was driven live through the Playwright MCP browser against
`localhost:3000` at 1440x900 and 390x844, with the shadcn MCP registry consulted
for the Tabs and Badge primitives.
