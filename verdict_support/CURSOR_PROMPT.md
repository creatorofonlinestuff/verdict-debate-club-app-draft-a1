# Cursor implementation prompt — Verdict Support

Build and maintain **Verdict Support**, a responsive browser-based debate development prototype for MYP 3–4 students and mentors in a school debate club.

## Technology decision
- Replace the previous Lovable.dev implementation workflow with a locally developed project in Cursor.
- Use semantic HTML, CSS and vanilla JavaScript for the frontend.
- Use a small Node.js + Express backend only for server-side Gemini API requests and safe configuration delivery.
- Do not migrate the project to Python or introduce a database for this prototype.
- Keep the Gemini API key in `.env` on the server. Never hard-code it in HTML, CSS, frontend JavaScript, screenshots or GitHub.

## Product requirements
1. Dashboard: current goal, skill snapshot, latest feedback and practice motion.
2. Student profile: skills, interests, confidence, goals and recent reflections.
3. Self-assessment: five skill ratings (content, style, strategy, listening, teamwork) and three reflection prompts.
4. Mentor feedback: one strength, one improvement area and one specific next step.
5. Progress history: at least three debate records per sample student.
6. Motion library: difficulty 1–5, research demand and relevant skills; mentor retains final decision.
7. Debate resources: recommend resources by experience level and distinguish open-source software from free/proprietary resources accurately.
8. Debate map: allow a user to enter an area manually. Use Google Maps JavaScript API only if a browser key is configured and restricted to approved referrers and the Maps JavaScript API; otherwise provide an OpenStreetMap search fallback. Do not request location automatically.
9. AI debate coach: Gemini integration through `POST /api/chat`; age-appropriate debate-learning support; no personal-data collection; no message persistence.
10. Speech input: use browser speech recognition when supported, with typed input as a fallback and visible permission/status feedback.

## Design system
Use the palette #3E1D73, #8D6349, #DCCEF3 and #5E2BAD. Maintain readable contrast, clear focus states, text labels alongside icons, responsive layouts and reduced-motion support. Keep the interface calm, inclusive and non-competitive. Do not add public rankings or leaderboards.

## Privacy and scope
Use fictional sample data only. Do not implement fake authentication or imply that separate visual views are secure access control. Clearly label prototype limitations. Do not add a real student database unless the school/client approves a privacy and security design first.

## Development discipline
- Preserve the existing project structure unless a change is justified.
- Make small, testable changes and explain which B1 specification each change supports.
- Test navigation, forms, responsive behaviour, accessibility basics, Gemini error handling and optional map fallback.
- Do not claim a test passed unless it was actually run.
- Keep `.env` ignored by Git and commit only `.env.example`.
- Record meaningful Git commits after working features.
