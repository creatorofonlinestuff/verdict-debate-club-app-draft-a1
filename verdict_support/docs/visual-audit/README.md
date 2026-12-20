# Visual audit checklist

The Playwright MCP server was **not available** in the session that produced this
milestone, so no screenshots are stored here yet. This checklist is the exact
route × viewport matrix to capture once it is:

| Route | 1440×900 | 390×844 | What to check |
| --- | --- | --- | --- |
| `/` (sign-in) | ☐ | ☐ | Two-panel layout collapses to one column; auth card fits; no horizontal scroll |
| `/arena/DEMO-ROOM` | ☐ | ☐ | Floor timer digits do not wrap; segment strip scrolls; panels stack |
| Arena → Clash graph | ☐ | ☐ | SVG scales; IN/OUT/UNDEC colours legible on all four themes; detail panel opens |
| Arena → Round intelligence | ☐ | ☐ | Flow matrix scrolls horizontally; metric grid becomes 2 columns on mobile |
| Arena → Sparring room | ☐ | ☐ | Clock and POI column stack; drill cards fit |
| Flow Lab (workspace) | ☐ | ☐ | Split screen with dossier; dossier becomes static below the flow on narrow screens |
| Evidence dossier | ☐ | ☐ | Brief columns stack; tables scroll; YouTube embeds keep 16:9 |
| Tournament Command Center | ☐ | ☐ | Command grid one column; printable ballots keep the print-only visibility rule |

Also verify each of the four themes (`parchment`, `velvet`, `linen`,
`espresso`) on Home and Arena, and confirm no control is a dead button.
