// Forgetting Curve statistics and daily upload nudge system.
// Based on replicated Ebbinghaus Forgetting Curve research and
// Case Western Reserve retention benchmarks.
//
// These benchmarks are used in onboarding and AI nudges so students
// see the concrete math behind uploading every evening.

export type ForgettingCurveMilestone = {
  minutes: number;
  label: string;
  retentionPercent: number;
  forgottenPercent: number;
};

export const FORGETTING_CURVE: ForgettingCurveMilestone[] = [
  { minutes: 20, label: '20 minutes', retentionPercent: 58, forgottenPercent: 42 },
  { minutes: 60, label: '1 hour', retentionPercent: 44, forgottenPercent: 56 },
  { minutes: 1440, label: '24 hours', retentionPercent: 33, forgottenPercent: 67 },
  { minutes: 8640, label: '6 days', retentionPercent: 15, forgottenPercent: 85 },
];

export const FORGETTING_CURVE_STATS = {
  twentyMin: 'You forget 42% of a lecture within 20 minutes.',
  oneHour: 'Within 1 hour, 56% is gone.',
  twentyFourHour: 'Without same-day review, 67% of today\'s lesson is lost within 24 hours.',
  sixDay: 'Within 6 days, up to 90% is gone.',
  tenMinuteReview: 'A 10-minute review within 24 hours restores recall to 100% and saves 40-50 minutes of re-learning per hour of class.',
  day30: 'By day 30, reactivating saved material takes just 2-4 minutes.',
  tuitionSplitIndia: '27% of Indian school students take private coaching — up to 78.6% in high-coaching states — maintaining split notebooks for the same syllabus.',
};

/** Generate an evening nudge message based on forgetting curve math. */
export function eveningNudge(subject?: string, chapter?: string): string {
  const subjectPhrase = subject ? ` for ${subject}` : '';
  const chapterPhrase = chapter ? ` — ${chapter}` : '';
  return [
    `Lock today's page into your Vault${chapterPhrase} now — it takes 5 seconds today and saves you 45+ minutes of re-learning during exam week.`,
    `Without same-day review, you lose 67% of today's lesson${subjectPhrase} by tomorrow.`,
    'Upload a photo of your school or tuition page before closing your bag.',
  ].join(' ');
}

/** Generate a post-upload confirmation with auto-detected metadata. */
export function uploadConfirmation({
  subject,
  chapter,
  source,
  uploadCount,
}: {
  subject: string;
  chapter: string;
  source: 'school' | 'tuition';
  uploadCount: number;
}): string {
  const sourceLabel = source === 'tuition' ? 'Tuition Notes' : 'School Notes';
  return [
    `Saved permanently: ${subject} → ${chapter} [${sourceLabel}].`,
    `That's upload #${uploadCount} this week. Keep the streak going — 10 minutes of review now prevents hours of cramming later.`,
  ].join(' ');
}

/** Generate the instant exam artifact prompt for the AI coach. */
export function instantExamArtifactPrompt(content: string): string {
  return [
    `From this uploaded page, deliver ONE crisp study artifact — choose EITHER:`,
    `1) A 3-bullet 60-Second Summary, OR`,
    `2) 2 high-probability exam questions pulled directly from the content.`,
    `Content: ${content}`,
    `Do not ask the student to name files or pick folders. Auto-detect Subject, Chapter, Source (School vs Tuition), and Date.`,
    `End with a structured JSON badge tag: {"badge_seed": "<subject>-<topic>-<upload_count>", "mood": "<focused|streak|mastery>"}`,
  ].join('\n');
}
