# Criterion C1 — Construct a detailed and logical plan

## Product and target audience
Verdict Support is a responsive web prototype for MYP 3–4 students in the Verdict Debate Club and the club's mentors. Students need a low-pressure way to record reflections, goals and self-assessments. Mentors need a consistent structure for feedback and a compact view of development across debates. The interface therefore prioritises clear language, short forms, limited navigation depth and non-competitive progress information.

## Hardware and software

| Requirement | Planned resource | Purpose |
|---|---|---|
| Development hardware | Windows laptop, Intel Core i7, 16 GB RAM, integrated graphics | Run Cursor, browser testing and local Node server |
| Input | Keyboard, trackpad/mouse; optional microphone | Coding, testing forms and optional speech-to-text |
| Display | Laptop display; test at tablet/mobile widths | Check responsive layout and readability |
| Editor | Cursor | Edit HTML, CSS, JavaScript and server files |
| Frontend | HTML5, CSS3, vanilla JavaScript | Structure, visual design and client-side interactions |
| Backend | Node.js and Express | Serve the app and proxy Gemini requests securely |
| AI service | Gemini API via server-side SDK | Debate-learning chatbot only |
| Mapping | Google Maps JavaScript API if configured; OpenStreetMap search fallback | User-initiated search for debate-related venues |
| Design reference | Figma | Preserve the selected Reflection and Feedback Hub layout |
| Version control | Git and GitHub | Record actual development stages and revisions |
| Testing | Chrome/Edge, browser DevTools, keyboard-only checks | Functional, responsive and accessibility checks |

## Importance–difficulty matrix
Scores are planning judgements from 1 (low) to 5 (high), not test results.

| Feature | Importance | Difficulty | Planned response |
|---|---:|---:|---|
| Navigation and dashboard | 5 | 2 | Build first; all other pages depend on it |
| Student profile | 5 | 2 | Use structured fictional sample data |
| Self-assessment | 5 | 3 | Build labelled ratings and reflection fields |
| Mentor feedback | 5 | 3 | Use the three-part feedback structure |
| Progress history | 4 | 3 | Display records after reflection/feedback structures exist |
| Motion library | 4 | 3 | Use manually curated sample motions and difficulty labels |
| Gemini debate coach | 4 | 4 | Add server-side endpoint after core interface is stable |
| Speech input | 3 | 3 | Add as optional browser feature with typed fallback |
| Map search | 3 | 4 | Make optional; use restricted browser key or OSM fallback |
| Real authentication/database | 2 for prototype | 5 | Exclude from this prototype; requires school approval and security design |

## Dependency-based construction plan
The sequence is designed around dependencies: progress records need a consistent reflection/feedback structure, and the AI/map integrations should be added only after the core pages work.

1. **Set up the project (Lesson 1).** Create the folder structure, initialise the Node project, add `.gitignore` and `.env.example`, and run a blank Express server. Verify that the local page loads before building interface features.
2. **Build the application shell (Lesson 2).** Create semantic page structure, sidebar navigation, responsive header and palette tokens. Test that every page can be reached and that the layout collapses on a narrow screen.
3. **Build core information pages (Lesson 3).** Add the dashboard and student profile using fictional data. Check that all required profile categories and the dashboard overview are visible.
4. **Build reflection and feedback (Lesson 4).** Implement the five skill ratings, three reflection prompts and structured mentor feedback. Add required-field validation and visible success/error messages.
5. **Build progress and motions (Lesson 5).** Add at least three sample debate records and the motion library. Link motion selection to the reflection form; verify the difficulty filter and search.
6. **Add learning resources and map fallback (Lesson 6).** Add level-labelled resources, clearly identify the one open-source tool, and implement manual-area map search with an OSM fallback. Do not request geolocation automatically.
7. **Integrate Gemini (Lesson 7).** Add the server-side `/api/chat` endpoint, configure the key through `.env`, add short conversation context and friendly error handling. Verify that the key does not appear in browser source or Git history.
8. **Add speech input and map API option (Lesson 8).** Add optional browser speech recognition with typed fallback. If a Google Maps browser key is available, restrict it by website referrer and API; otherwise retain the OSM fallback.
9. **Test and refine (Lesson 9).** Test navigation, validation, filters, AI success/error states, map fallback, speech support, keyboard navigation, focus visibility, colour contrast and responsive widths. Record actual outcomes and fix issues.
10. **Finalise evidence (Lesson 10).** Review each B1 specification, capture genuine screenshots, check the README and `.env.example`, commit the final working version and export the project. Record any partially achieved specification honestly.

## Gantt chart — planned lesson allocation

| Task | L1 | L2 | L3 | L4 | L5 | L6 | L7 | L8 | L9 | L10 |
|---|:---:|:---:|:---:|:---:|:---:|:---:|:---:|:---:|:---:|:---:|
| Project setup and server | ■ |  |  |  |  |  |  |  |  |  |
| Navigation and responsive shell |  | ■ |  |  |  |  |  |  |  |  |
| Dashboard and student profile |  |  | ■ |  |  |  |  |  |  |  |
| Self-assessment and mentor feedback |  |  |  | ■ |  |  |  |  |  |  |
| Progress history and motion library |  |  |  |  | ■ |  |  |  |  |  |
| Resources and map fallback |  |  |  |  |  | ■ |  |  |  |  |
| Gemini API integration |  |  |  |  |  |  | ■ |  |  |  |
| Speech input and optional Google Maps |  |  |  |  |  |  |  | ■ |  |  |
| Functional/accessibility testing and fixes |  |  |  |  |  |  |  |  | ■ |  |
| Evidence, documentation and release |  |  |  |  |  |  |  |  |  | ■ |

This is a planned schedule. In the final submission, replace or supplement it with actual completion dates and explain any deviations.

## Testing and evidence plan
Capture evidence only after running the corresponding test: navigation click count; profile checklist; completed reflection; feedback completeness; three or more progress records; motion search/filter; AI response and error state; speech permission/transcription if supported; map fallback or configured map; keyboard focus and contrast review; mobile/tablet layout; and Git commit history. For each test, record expected result, actual result, pass/partial/fail and any modification made.

## Palette acknowledgement
The four-colour palette (#3E1D73, #8D6349, #DCCEF3 and #5E2BAD) was selected with assistance from the Figma AI generator and applied as the product's visual design system. Keep this acknowledgement only if it accurately reflects how the palette was created in the actual Figma workflow.
