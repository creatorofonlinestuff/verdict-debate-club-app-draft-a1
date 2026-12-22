// Custom club formats as validated JSONB. A school can invent a speech
// line-up, protected-time windows, POI policy, grace period and BP iron-person
// or WSDC reply rules without a schema migration; the round timer reads the
// same shape from the database. Validation is total: malformed input returns
// named errors, never a half-built format.

import { DEBATE_FORMATS, getFormatConfig } from '../timers';

export type DebateRules = {
  /** BP Iron-Person: one speaker may cover both speeches of a team. */
  ironPerson: boolean;
  /** Number of reply speeches at the end of the round (WSDC uses 2). */
  replySpeeches: number;
  /** Seconds allowed after time before the speaker is cut off. */
  graceSeconds: number;
  /** Prep time is shared by the team rather than banked per speaker. */
  prepPerTeam: boolean;
};

export type CustomSegment = {
  name: string;
  durationSeconds: number;
  protectedTimeSeconds: number;
  poiAllowed: boolean;
  poiCloseBeforeEndSeconds: number;
  description: string;
};

export type CustomFormat = {
  id: string;
  slug: string;
  name: string;
  description: string;
  prepTimeSeconds: number;
  teams: number;
  speakersPerTeam: number;
  segments: CustomSegment[];
  rules: DebateRules;
};

export type FormatValidation =
  | { ok: true; format: CustomFormat; warnings: string[] }
  | { ok: false; errors: string[]; warnings: string[] };

export type BellCue = { atSeconds: number; kind: 'protected-end' | 'one-minute' | 'time' | 'grace-end'; label: string };

export type RoundPlanSegment = CustomSegment & { index: number; startSeconds: number; endSeconds: number };

export type RoundPlan = {
  format: CustomFormat;
  segments: RoundPlanSegment[];
  totalSpeechSeconds: number;
  totalPrepSeconds: number;
  totalSeconds: number;
};

export const DEFAULT_DEBATE_RULES: DebateRules = Object.freeze({
  ironPerson: false,
  replySpeeches: 0,
  graceSeconds: 15,
  prepPerTeam: true,
});

const isRecord = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const text = (value: unknown, max: number): string => typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max) : '';
const integer = (value: unknown, min: number, max: number, fallback: number): number => {
  const number = Number(value);
  return Number.isFinite(number) ? Math.max(min, Math.min(max, Math.round(number))) : fallback;
};
const clamp = (value: number, min: number, max: number): number => Math.max(min, Math.min(max, value));

/** Stable slug from any display name. */
export function formatSlug(name: string): string {
  return String(name ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60);
}

function normalizeSegment(raw: unknown, index: number, errors: string[]): CustomSegment | null {
  if (!isRecord(raw)) {
    errors.push(`Segment ${index + 1} must be an object.`);
    return null;
  }
  const name = text(raw.name, 80);
  if (name.length < 2) errors.push(`Segment ${index + 1} needs a name of at least 2 characters.`);
  const durationSeconds = integer(raw.durationSeconds, 30, 3_600, 300);
  const protectedTimeSeconds = integer(raw.protectedTimeSeconds, 0, durationSeconds, 0);
  const poiAllowed = raw.poiAllowed === true;
  const poiCloseBeforeEndSeconds = integer(raw.poiCloseBeforeEndSeconds, 0, durationSeconds, 0);
  if (poiAllowed && protectedTimeSeconds + poiCloseBeforeEndSeconds >= durationSeconds) {
    errors.push(`Segment "${name || index + 1}": protected time plus the POI close window must leave speaking time.`);
  }
  if (protectedTimeSeconds > durationSeconds / 2) {
    errors.push(`Segment "${name || index + 1}": protected time cannot exceed half the speech.`);
  }
  return {
    name: name || `Speech ${index + 1}`,
    durationSeconds,
    protectedTimeSeconds,
    poiAllowed,
    poiCloseBeforeEndSeconds,
    description: text(raw.description, 240),
  };
}

function normalizeRules(raw: unknown): DebateRules {
  if (!isRecord(raw)) return { ...DEFAULT_DEBATE_RULES };
  return {
    ironPerson: raw.ironPerson === true,
    replySpeeches: integer(raw.replySpeeches, 0, 4, 0),
    graceSeconds: integer(raw.graceSeconds, 0, 120, DEFAULT_DEBATE_RULES.graceSeconds),
    prepPerTeam: raw.prepPerTeam !== false,
  };
}

/** Validate and normalize a custom format payload (typically a JSONB row). */
export function validateCustomFormat(input: unknown): FormatValidation {
  const errors: string[] = [];
  const warnings: string[] = [];
  if (!isRecord(input)) return { ok: false, errors: ['A format must be a JSON object.'], warnings };
  const name = text(input.name, 120);
  if (name.length < 2) errors.push('The format needs a name of at least 2 characters.');
  const slug = text(input.slug, 60) || formatSlug(name);
  if (!/^[a-z0-9][a-z0-9-]{1,60}$/.test(slug)) errors.push('The slug must use lowercase letters, digits and dashes.');
  const rawSegments = Array.isArray(input.segments) ? input.segments : [];
  if (rawSegments.length < 1) errors.push('A format needs at least one speech segment.');
  if (rawSegments.length > 20) errors.push('A format can hold at most 20 speech segments.');
  const segments = rawSegments.slice(0, 20).flatMap((raw, index) => {
    const segment = normalizeSegment(raw, index, errors);
    return segment ? [segment] : [];
  });
  const teams = integer(input.teams, 1, 4, 2);
  const speakersPerTeam = integer(input.speakersPerTeam, 1, 5, 2);
  const prepTimeSeconds = integer(input.prepTimeSeconds, 0, 1_800, 300);
  const rules = normalizeRules(input.rules);
  const format: CustomFormat = {
    id: text(input.id, 60) || slug,
    slug,
    name: name || 'Custom format',
    description: text(input.description, 300),
    prepTimeSeconds,
    teams,
    speakersPerTeam,
    segments,
    rules,
  };

  const totalSpeechSeconds = segments.reduce((sum, segment) => sum + segment.durationSeconds, 0);
  if (totalSpeechSeconds > 7_200) warnings.push('This round is over two hours of speaking before prep and POIs.');
  if (!segments.some(segment => segment.poiAllowed) && teams > 1) warnings.push('No segment accepts POIs; check the rule if this is a competitive format.');
  if (prepTimeSeconds > 1_200) warnings.push('Prep time is over 20 minutes.');
  if (rules.replySpeeches > 0 && !segments.some(segment => /reply/i.test(segment.name))) warnings.push('Reply speeches are configured but no segment is named a reply.');
  if (rules.ironPerson && rules.replySpeeches > 0) warnings.push('Iron-person is unusual in a reply-speech format; confirm the club rules.');
  if (teams === 1) warnings.push('A one-team format is practice or MUN style; there is no opposing bench.');

  return errors.length ? { ok: false, errors, warnings } : { ok: true, format, warnings };
}

/** Parse a JSONB value that may arrive as a string from IndexedDB or a form. */
export function formatFromJsonb(raw: unknown): FormatValidation {
  if (typeof raw !== 'string') return validateCustomFormat(raw);
  try {
    return validateCustomFormat(JSON.parse(raw));
  } catch {
    return { ok: false, errors: ['The format is not valid JSON.'], warnings: [] };
  }
}

/** Plain JSONB-ready copy - no class instances, no functions. */
export function formatToJsonb(format: CustomFormat): Record<string, unknown> {
  return JSON.parse(JSON.stringify(format)) as Record<string, unknown>;
}

/** Convert a built-in shared format into the editable custom shape. */
export function presetFormat(formatId: string): CustomFormat {
  const shared = getFormatConfig(formatId);
  const validation = validateCustomFormat({
    id: shared.id,
    slug: shared.id,
    name: shared.name,
    description: shared.description,
    prepTimeSeconds: shared.prepTimeSeconds,
    teams: shared.teams,
    speakersPerTeam: shared.speakersPerTeam,
    segments: shared.segments.map(segment => ({ ...segment })),
    rules: {
      ...DEFAULT_DEBATE_RULES,
      replySpeeches: shared.segments.filter(segment => /reply/i.test(segment.name)).length,
    },
  });
  if (validation.ok) return validation.format;
  // Every built-in is valid by construction; this keeps a corrupt catalogue honest.
  return {
    id: shared.id, slug: shared.id, name: shared.name, description: shared.description,
    prepTimeSeconds: shared.prepTimeSeconds, teams: shared.teams, speakersPerTeam: shared.speakersPerTeam,
    segments: shared.segments.map(segment => ({ ...segment })), rules: { ...DEFAULT_DEBATE_RULES },
  };
}

export function presetFormats(): CustomFormat[] {
  return Object.keys(DEBATE_FORMATS).map(presetFormat);
}

/**
 * Cues the timekeeper should ring for one segment. Protected-time end only
 * exists when the segment has protected time; the one-minute bell only when
 * the speech is long enough to have a meaningful final minute.
 */
export function segmentBellSchedule(format: CustomFormat, segmentIndex: number, graceSeconds = format.rules.graceSeconds): BellCue[] {
  const segment = format.segments[Math.max(0, Math.min(format.segments.length - 1, Math.round(segmentIndex)))];
  if (!segment) return [];
  const cues: BellCue[] = [];
  if (segment.protectedTimeSeconds > 0) cues.push({ atSeconds: segment.protectedTimeSeconds, kind: 'protected-end', label: 'Protected time over' });
  if (segment.durationSeconds > 90) cues.push({ atSeconds: segment.durationSeconds - 60, kind: 'one-minute', label: 'One minute remaining' });
  cues.push({ atSeconds: segment.durationSeconds, kind: 'time', label: 'Time' });
  if (graceSeconds > 0) cues.push({ atSeconds: segment.durationSeconds + graceSeconds, kind: 'grace-end', label: 'Grace period over' });
  const seen = new Set<string>();
  return cues
    .filter(cue => {
      const key = `${cue.atSeconds}:${cue.kind}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .sort((left, right) => left.atSeconds - right.atSeconds);
}

/** Whole-round plan with running start times, used by the tab and the timer UI. */
export function planRound(format: CustomFormat): RoundPlan {
  let cursor = 0;
  const segments: RoundPlanSegment[] = format.segments.map((segment, index) => {
    const startSeconds = cursor;
    cursor += segment.durationSeconds;
    return { ...segment, index, startSeconds, endSeconds: cursor };
  });
  const totalSpeechSeconds = cursor;
  return {
    format,
    segments,
    totalSpeechSeconds,
    totalPrepSeconds: format.prepTimeSeconds,
    totalSeconds: totalSpeechSeconds + format.prepTimeSeconds,
  };
}

/** Shared helper for the UI: the segment that is currently on the floor. */
export function segmentAtElapsed(plan: RoundPlan, elapsedSeconds: number): RoundPlanSegment | null {
  const elapsed = Math.max(0, Number(elapsedSeconds) || 0);
  return plan.segments.find(segment => elapsed >= segment.startSeconds && elapsed < segment.endSeconds) ?? null;
}

/** Format a JSONB row for the timer, falling back to the built-in format. */
export function resolveFormat(formatJsonb: unknown, fallbackId = 'wsdc'): CustomFormat {
  const parsed = formatFromJsonb(formatJsonb);
  return parsed.ok ? parsed.format : presetFormat(fallbackId);
}

/** Human-readable summary for cards and exports. */
export function describeFormat(format: CustomFormat): string {
  const total = format.segments.reduce((sum, segment) => sum + segment.durationSeconds, 0);
  return `${format.name} · ${format.segments.length} speech${format.segments.length === 1 ? '' : 'es'} · ${Math.round(total / 60)} min speaking · ${Math.round(format.prepTimeSeconds / 60)} min prep`;
}

/** Clamp a raw segment index for the custom format. */
export function clampSegmentIndex(format: CustomFormat, index: number): number {
  return clamp(Math.round(Number(index) || 0), 0, Math.max(0, format.segments.length - 1));
}
