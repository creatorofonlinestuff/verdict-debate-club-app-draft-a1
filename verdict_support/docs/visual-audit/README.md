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
  "Auto-extract claims & warrants" (4 points in the matrix, 7 graph nodes).
- `screens/arena-grading-mobile.png` - the Grading guide at 390x844; the
  speaker-role column keeps full names ("Prime Minister", "Leader of
  Opposition" for AP) and the table scrolls instead of truncating.
- `screens/tournament-crypto-popover-desktop.png` - the Integrity tab with a
  "How ring signatures are calculated" popover open.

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

Notes: the Playwright MCP server was not available in this session, so the same
matrix was captured with the Playwright CLI library; the shadcn MCP server was
not available either, so the shadcn-style primitives were composed locally from
Radix packages, `cmdk` and `lucide-react` (see `src/components/ui/`).
