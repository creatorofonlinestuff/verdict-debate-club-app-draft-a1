# Explainable learner evidence and motion recommendations

This file documents the model implemented in `src/lib/adaptive.ts` and
`src/lib/recommendation.ts`. It is a transparent product heuristic, not a
validated assessment instrument or a claim about a student's ability.

## Skill estimates

Each saved assessment remains a separate record. The estimate for one skill
uses only that skill's evidence. For observation `i`, the current prototype
weight is:

`W_i = source_i × 0.5^(age_days / 120) × confidence_i`

Source factors are student self-assessment `1.0`, structured observation
`1.25`, and mentor assessment `1.5`. Confidence is clamped to `0.50–1.00`.
The weighted mean is shrunk toward the midpoint of the 1–5 scale:

`mean = sum(W_i × score_i) / sum(W_i)`

`estimate = 3 + (mean - 3) × n / (n + 2)`

No evidence produces “not assessed,” never an assumed low score. The interface
shows the estimate, number of records, source/recency explanation and a
confidence label. A trend appears only with at least four records: the older
and newer halves are compared using source and confidence factors. A change
smaller than 0.35 points is described as steady. This is a reflection aid and
can move as the evidence changes.

Debate difficulty never multiplies, raises, or lowers a skill estimate. The
initial source, confidence, recency and trend thresholds are design assumptions
that should be reviewed with debate educators before any high-stakes use.

## Motion recommendation inputs

The catalogue is shared by the local server and preview mode in
`motion-catalog.js`; a Supabase migration adds the same prompts and metadata to
the cloud catalogue. Each prompt has skill links, category and interest tags,
format, stakeholder perspectives, research demand, context and six separate
1–5 challenge factors. Learner inputs include active goals, observations for
each skill, the four most recent debates and saved preferences for topic,
format, focus skills, preparation time and challenge level. Preferences are
stored per account in this browser.

The engine excludes exact past motions while unseen catalogue options remain.
It then returns the best fit and two alternatives. If every prompt has been
used, it returns familiar motions as deliberate practice and says so in the
interface. Recent category and skill history shape topic and skill variety.

The 100-point candidate model uses these transparent product weights:

- Active goal match: up to 20 points, shared across the active goal skills.
- Learner-selected skill focus: up to 17 points, shared across selected skills.
- Skill-specific evidence opportunity: up to 13 points. No observations,
  limited evidence, older evidence and a cautious repeated low estimate can
  make a skill a candidate for further practice. An unobserved skill is not
  described as a weakness.
- Preparation and challenge fit: up to 16 points. The difficulty estimate is
  `0.62 × mean(factors) + 0.23 × highest(factor) + 0.15 × research(factor)`.
  Preparation time sets the base target (15 minutes: 2.35; 30 minutes: 3.05;
  60 minutes: 3.65). A learner's gentle or stretch preference adjusts it by
  0.45. High research demand slightly lowers fit for shorter preparation.
- Selected topic: up to 11 points; preferred format: up to 6 points. With no
  format selected, half of those points are neutral rather than a reward for
  an arbitrary default.
- Topic variety: up to 7 points; skill variety: up to 5 points; first-time
  practice: up to 5 points. Recent repeats are avoided when fresh options
  exist.

The interface uses current learner data to explain the match and displays the
challenge dimensions that matter; it does not show a student-facing grade or
leaderboard. A learner can ignore every suggestion and pick any library motion.
Debate difficulty never changes a skill estimate, and AI conversation text is
not assessment evidence.

These weights and challenge ratings are adjustable product assumptions, not
validated learning science. Mentor-specific preferences and club-level
recommendation overrides are not stored in the current schema, so the engine
does not claim to use them. Club organisers can set assessment criteria, but
those criteria do not silently alter a student's suggestions.
