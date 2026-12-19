# Motion library and recommendations

The motion catalogue lives in `motion-catalog.js` and supplies the local app
and the sample student workspace. The second Supabase migration
(`supabase/migrations/202611220001_expand_motion_catalog.sql`) copies the same
38 practice prompts and attaches topic tags, debate skills, stakeholder
perspectives, format, context, research demand and six 1–5 planning factors.
They are curated practice prompts, not factual claims or external motion
records. The factor ratings are discussion guides, not validated difficulty
scores.

The recommendation engine is in `src/lib/recommendation.ts`. It uses each
motion's skill links and challenge factors along with active learning goals,
skill-specific evidence, recent debate history and learner preferences. The
learner can select topic interests, focus skills, debate format, preparation
time and challenge level. The engine presents the best fit plus two alternatives
and explains why each matches. Exact repeats are excluded while unseen prompts
are available. Once all are used, the app offers deliberate revisits.

The motion library also includes a personalised generator (`POST /api/motion/generate`
in `server.mjs`, UI in `src/components/MotionGenerator.tsx`). It combines the learner's
selected topics, skill focus, active goals, recent practice, format, preparation time and
challenge preference, plus an optional free-text idea, and returns up to three balanced
practice motions with context, perspectives, skill links and six 1–5 planning factors.
Model output is normalised and clamped on the server, and `src/lib/motion-generator.ts`
re-validates it before the UI renders it. Without an AI provider, or for a visitor who is
not signed in, a curated offline bank supplies the prompts instead. Generated motions are
practice ideas, not verified facts or real competition records, and nothing is saved
automatically.

The score weights and difficulty formula are product assumptions described in
`ADAPTIVE_ALGORITHM.md`; they are not validated learning science. The app does
not infer skill from AI conversation text or use motion difficulty to change an
assessment. Mentors can browse the same library and can grade against their
own club criteria, but mentor-specific recommendation preferences and motion
overrides are not yet part of the product data model.
