# Flow-grounded debate coach (`POST /api/debate-coach`)

Live multi-provider coaching for three modes, with a deterministic engine that
keeps the feature useful when no key is configured or every provider fails.
The pure engine lives in `shared/debate-coach.mjs`; the serverless handler is in
`api/_lib/routes.ts` and the local mirror in `server.mjs`.

## Request

```json
{
  "mode": "rebuttal",
  "motion": "This House would make AI tutoring compulsory",
  "side": "proposition",
  "formatId": "bp",
  "nodes": [
    { "id": "n1", "side": "proposition", "kind": "argument", "claim": "…", "warrant": "…", "impact": "…", "status": "open", "segmentIndex": 0 }
  ],
  "focusNodeId": "n1",
  "message": "optional learner note",
  "transcript": "optional latest speech"
}
```

Limits: 40 flow nodes, 400/600/400 chars per claim/warrant/impact, 300-char
motion, 2 000-char message, 8 000-char transcript. Unknown ids are regenerated,
duplicate ids get a suffix and empty claims are discarded.

## Modes

| Mode | What comes back |
| --- | --- |
| `sparring` | 3 ranked counter-cases (`counterClaim`, `warrant`, `impact`, `poi`), 2 POIs and any dropped node to press. |
| `rebuttal` | One node, then **Signpost → Counter-warrant + illustrative example → Comparative weighing** on magnitude, probability and timeframe, plus a POI and next action. |
| `rfd` | Hybrid reason for decision: deterministic winner, margin, drops and bounded speaker scores; model prose only for the clash synthesis and next argument. |

## Grounding invariants

1. The prompt contains only the nodes supplied, each with a label (`P1`, `O1`, `N1`).
2. The parser maps every `nodeId`/`[label]` back to a real node and **drops** unknown ones (`rejectedCitations` in the reply).
3. RFD paragraphs that cite an unknown label are rejected whole.
4. The deterministic RFD owns the winner, margin, drop list and speaker scores. A model paragraph can never move them.
5. Speaker scores are clamped to the format band: BP 50–100, WSDC 60–80, Public Forum and Lincoln-Douglas 25–30.

## Provider cascade

`configuredAiProviders` in `api/_lib/ai.ts` builds the order Gemini → OpenAI →
Anthropic → Mistral → OpenRouter from whichever keys exist. `askAi` tries each
provider with the same prompt and reports the surviving provider. If every
provider fails, `/api/debate-coach` returns the deterministic reply with
`offline: true` and `degraded: true` instead of a 502, so the round never stalls.

Anonymous sandbox requests (no bearer token) always receive the deterministic
reply with `sandbox: true`: a try-it round must not spend model tokens or bypass
the signed-in rate limit (40 requests/hour per user, 20/hour per IP sandbox).

## Observability

Every successful response carries safe, non-sensitive headers:

| Header | Meaning |
| --- | --- |
| `X-Verdict-Coach-Mode` | `sparring`, `rebuttal` or `rfd` |
| `X-Verdict-Coach-Provider` | surviving provider name, `deterministic` or `cache` |
| `X-Verdict-Citations-Pruned` | number of unknown node citations the grounding filter removed |

## Hardening

- All learner/model text passes `sanitizeCoachText`: control characters and
  null bytes become spaces, HTML tags are removed, `javascript:` / `data:` /
  `vbscript:` schemes are neutralised, and every field is length-bounded.
- Each upstream provider aborts after **4.5 s** (`AbortSignal.timeout`), not the
  whole function budget. A rolling circuit breaker opens after a provider
  failure and bypasses it for 30 s, so a five-provider outage falls through to
  the deterministic coach in under 500 ms once tripped.
- Format paradigms are injected into both the prompt and the deterministic
  fallback: BP extension originality and diagonal engagement, WSDC role
  fulfilment / POI engagement / holistic balance, PF and LD framework clash,
  turn versus mitigation, and four-dimension weighing.
- The 120-case adversarial suite asserts that prompt injections, fake node
  ids, XSS payloads, null bytes, truncated JSON and 50 KB flows never move the
  deterministic winner, drop list or score bounds.

## Tests

`tests/debate-coach.test.ts` covers node sanitisation, request validation,
prompt grounding, the three-step rebuttal, dropped-point sparring, per-format
score bounds, unknown-citation rejection, hybrid RFD authority, degraded
fallback, the offline route and multi-provider failover/502 with a stubbed
`fetch`.
