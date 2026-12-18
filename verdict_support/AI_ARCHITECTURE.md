# AI architecture status

No AI coach endpoint is wired into the current React application. The previous static prototype's Gemini files were removed as part of replacing its UI and server path; no placeholder response is shown as a working AI feature.

Planned architecture: a server-side provider adapter (initially Gemini), narrow input validation and rate limits, age-appropriate coaching prompts, no client-side secret, and explicit user notice before transmission. Retrieval citations must come from retrieved source records and must not be fabricated. AI messages must not become skill assessment observations.

Required before implementation: configure approved provider, retention and access policy; review data transfer and student privacy with the school; implement citations/retrieval and safety tests.
