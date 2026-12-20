// Live debate arena engine: format line-ups, floor-timer math (protected time
// and bell cues), room-code routing and Glicko-2 standings. Pure functions only,
// so the timer and standings can be tested without a browser.

import { DEBATE_FORMATS } from '../../shared/debate-formats.js';
import { glickoUpdate, newGlickoRating, type GlickoRating } from './tournament';

export type ArenaSegment = {
  name: string;
  durationSeconds: number;
  protectedTimeSeconds: number;
  poiAllowed: boolean;
  poiCloseBeforeEndSeconds: number;
  description?: string;
};

export type ArenaFormat = {
  id: string;
  name: string;
  description: string;
  segments: ArenaSegment[];
  teams: number;
  speakersPerTeam: number;
  prepTimeSeconds: number;
};

export type BellKind = 'protected-end' | 'one-minute' | 'time' | 'grace';

type LegacyFormat = { id: string; name: string; description: string; prepTimeSeconds: number; teams: number; speakersPerTeam: number; segments: ArenaSegment[] };

function fromShared(id: string): ArenaFormat | null {
  const format = (DEBATE_FORMATS as Record<string, LegacyFormat>)[id];
  if (!format) return null;
  return {
    id: format.id,
    name: format.name,
    description: format.description,
    prepTimeSeconds: format.prepTimeSeconds,
    teams: format.teams,
    speakersPerTeam: format.speakersPerTeam,
    segments: format.segments.map(segment => ({
      name: segment.name,
      durationSeconds: segment.durationSeconds,
      protectedTimeSeconds: segment.protectedTimeSeconds,
      poiAllowed: segment.poiAllowed,
      poiCloseBeforeEndSeconds: segment.poiCloseBeforeEndSeconds,
      description: segment.description,
    })),
  };
}

const segment = (name: string, minutes: number, options: Partial<ArenaSegment> = {}): ArenaSegment => ({
  name,
  durationSeconds: Math.round(minutes * 60),
  protectedTimeSeconds: options.protectedTimeSeconds ?? 0,
  poiAllowed: options.poiAllowed ?? false,
  poiCloseBeforeEndSeconds: options.poiCloseBeforeEndSeconds ?? 0,
  description: options.description,
});

const AP_FORMAT: ArenaFormat = {
  id: 'ap',
  name: 'Asian Parliamentary',
  description: '3 speakers a side, 7-minute constructive speeches, 4-minute replies, POIs after the first minute.',
  prepTimeSeconds: 900,
  teams: 2,
  speakersPerTeam: 3,
  segments: [
    segment('Prime Minister', 7, { poiAllowed: true, protectedTimeSeconds: 60, poiCloseBeforeEndSeconds: 60, description: 'Define the motion and present the proposition case.' }),
    segment('Leader of Opposition', 7, { poiAllowed: true, protectedTimeSeconds: 60, poiCloseBeforeEndSeconds: 60, description: 'Respond and present the opposition case.' }),
    segment('Deputy Prime Minister', 7, { poiAllowed: true, protectedTimeSeconds: 60, poiCloseBeforeEndSeconds: 60, description: 'Rebuild and extend the proposition.' }),
    segment('Deputy Leader of Opposition', 7, { poiAllowed: true, protectedTimeSeconds: 60, poiCloseBeforeEndSeconds: 60, description: 'Clash and extend the opposition.' }),
    segment('Government Whip', 7, { poiAllowed: true, protectedTimeSeconds: 60, poiCloseBeforeEndSeconds: 60, description: 'Summarise and crystallise the proposition.' }),
    segment('Opposition Whip', 7, { poiAllowed: true, protectedTimeSeconds: 60, poiCloseBeforeEndSeconds: 60, description: 'Summarise and crystallise the opposition.' }),
    segment('Government Reply', 4, { description: 'Biased summary from the proposition.' }),
    segment('Opposition Reply', 4, { description: 'Biased summary from the opposition.' }),
  ],
};

const MUN_FORMAT: ArenaFormat = {
  id: 'mun',
  name: 'Model United Nations',
  description: 'Roll call, moderated and unmoderated caucus, draft resolution and voting procedure.',
  prepTimeSeconds: 300,
  teams: 2,
  speakersPerTeam: 5,
  segments: [
    segment('Roll Call & Opening Speeches', 5, { description: 'Delegations introduce their position.' }),
    segment('Moderated Caucus', 10, { poiAllowed: true, protectedTimeSeconds: 20, description: 'Short interventions on a focused sub-topic.' }),
    segment('Unmoderated Caucus', 10, { description: 'Bloc formation and resolution drafting.' }),
    segment('Draft Resolution Presentation', 8, { poiAllowed: true, protectedTimeSeconds: 20, description: 'Sponsors present a working paper.' }),
    segment('Voting Procedure', 4, { description: 'Substantive and procedural votes.' }),
  ],
};

const LOKSABHA_FORMAT: ArenaFormat = {
  id: 'loksabha',
  name: 'Lok Sabha',
  description: 'Question hour, zero hour, motion debate and ministerial reply in the Indian parliamentary style.',
  prepTimeSeconds: 600,
  teams: 2,
  speakersPerTeam: 4,
  segments: [
    segment('Question Hour', 10, { poiAllowed: true, protectedTimeSeconds: 30, description: 'Minister answers starred questions.' }),
    segment('Zero Hour', 5, { poiAllowed: true, protectedTimeSeconds: 30, description: 'Members raise urgent matters.' }),
    segment('Motion Debate', 8, { poiAllowed: true, protectedTimeSeconds: 60, poiCloseBeforeEndSeconds: 60, description: 'For and against the motion.' }),
    segment('Minister Reply', 4, { description: 'The proposing minister sums up.' }),
  ],
};

const CUSTOM_DEFAULT: ArenaFormat = {
  id: 'custom',
  name: 'Custom Format',
  description: 'Your own speech line-up. Edit names and durations in the arena.',
  prepTimeSeconds: 300,
  teams: 2,
  speakersPerTeam: 2,
  segments: [
    segment('Opening Speech', 5),
    segment('Rebuttal', 4),
    segment('Reply', 3),
  ],
};

const builtIn: Record<string, ArenaFormat> = {
  wsdc: fromShared('wsdc')!,
  bp: fromShared('bp')!,
  ap: AP_FORMAT,
  pf: fromShared('pf')!,
  ld: fromShared('ld')!,
  mun: MUN_FORMAT,
  loksabha: LOKSABHA_FORMAT,
  custom: CUSTOM_DEFAULT,
};

export const ARENA_FORMAT_IDS = ['wsdc', 'bp', 'ap', 'pf', 'ld', 'mun', 'loksabha', 'custom'] as const;

export function arenaFormats(): ArenaFormat[] {
  return ARENA_FORMAT_IDS.map(id => builtIn[id]);
}

export function getArenaFormat(id: string): ArenaFormat {
  return builtIn[id] ?? builtIn.wsdc;
}

// ---- Floor clock ------------------------------------------------------------

export function formatClock(seconds: number): string {
  const safe = Math.max(-99, Math.round(seconds));
  const sign = safe < 0 ? '-' : '';
  const absolute = Math.abs(safe);
  const minutes = Math.floor(absolute / 60);
  const rest = absolute % 60;
  return `${sign}${minutes}:${String(rest).padStart(2, '0')}`;
}

export function protectedSecondsLeft(target: ArenaSegment, remainingSeconds: number): number {
  return Math.max(0, Math.min(target.protectedTimeSeconds, remainingSeconds - (target.durationSeconds - target.protectedTimeSeconds)));
}

export function isProtectedWindow(target: ArenaSegment, remainingSeconds: number): boolean {
  return target.protectedTimeSeconds > 0 && remainingSeconds > target.durationSeconds - target.protectedTimeSeconds;
}

/**
 * Bell cues crossed while the clock moves from previousRemaining to
 * nextRemaining: one bell when POIs open, two at one minute left, three at
 * time, and a grace bell 30 seconds into overtime.
 */
export function bellsBetween(target: ArenaSegment, previousRemaining: number, nextRemaining: number): BellKind[] {
  const crossed = (threshold: number) => previousRemaining > threshold && nextRemaining <= threshold;
  const bells: BellKind[] = [];
  const protectedEnd = target.durationSeconds - target.protectedTimeSeconds;
  if (target.protectedTimeSeconds > 0 && crossed(protectedEnd)) bells.push('protected-end');
  if (target.durationSeconds > 180 && crossed(60)) bells.push('one-minute');
  if (crossed(0)) bells.push('time');
  if (crossed(-30)) bells.push('grace');
  return bells;
}

export function totalFloorSeconds(format: ArenaFormat): number {
  return format.segments.reduce((sum, item) => sum + item.durationSeconds, 0);
}

// ---- Room codes and routes ---------------------------------------------------

export const ARENA_PATH_PATTERN = /^\/arena\/([A-Za-z0-9-]{3,24})\/?$/;

export function roomCodeFromPath(pathname: string): string | null {
  const match = String(pathname ?? '').match(ARENA_PATH_PATTERN);
  return match ? normalizeRoomCode(match[1]) : null;
}

export function normalizeRoomCode(code: string): string {
  return String(code ?? '').toUpperCase().replace(/[^A-Z0-9-]/g, '').slice(0, 24);
}

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export function generateRoomCode(random: () => number = Math.random, length = 6): string {
  const size = Math.max(4, Math.min(12, Math.round(length)));
  let code = '';
  for (let index = 0; index < size; index += 1) {
    code += CODE_ALPHABET[Math.floor(random() * CODE_ALPHABET.length) % CODE_ALPHABET.length];
  }
  return code;
}

// ---- Glicko-2 standings ------------------------------------------------------

export type ArenaTeam = { id: string; name: string; club?: string };
export type ArenaResult = { round: number; teamA: string; teamB: string; winner: 'A' | 'B' | 'draw'; judge?: string };
export type ArenaStanding = {
  team: string;
  name: string;
  played: number;
  wins: number;
  losses: number;
  draws: number;
  points: number;
  rating: number;
  deviation: number;
};

export function updateArenaRatings(
  ratings: Record<string, GlickoRating>,
  results: ArenaResult[],
  tau = 0.5,
): Record<string, GlickoRating> {
  const next: Record<string, GlickoRating> = { ...ratings };
  for (const result of Array.isArray(results) ? results : []) {
    if (!result || !result.teamA || !result.teamB || result.teamA === result.teamB) continue;
    const a = next[result.teamA] ?? newGlickoRating();
    const b = next[result.teamB] ?? newGlickoRating();
    if (result.winner === 'draw') {
      next[result.teamA] = glickoUpdate(a, [{ opponent: b, score: 0.5 }], tau);
      next[result.teamB] = glickoUpdate(b, [{ opponent: a, score: 0.5 }], tau);
    } else {
      const aWon = result.winner === 'A';
      next[result.teamA] = glickoUpdate(a, [{ opponent: b, score: aWon ? 1 : 0 }], tau);
      next[result.teamB] = glickoUpdate(b, [{ opponent: a, score: aWon ? 0 : 1 }], tau);
    }
  }
  return next;
}

export function arenaStandings(teams: ArenaTeam[], results: ArenaResult[], ratings: Record<string, GlickoRating>): ArenaStanding[] {
  const rows = new Map<string, ArenaStanding>();
  const get = (id: string): ArenaStanding => {
    const existing = rows.get(id);
    if (existing) return existing;
    const rating = ratings[id] ?? newGlickoRating();
    const created: ArenaStanding = {
      team: id,
      name: teams.find(team => team.id === id)?.name ?? id,
      played: 0, wins: 0, losses: 0, draws: 0, points: 0,
      rating: rating.rating, deviation: rating.deviation,
    };
    rows.set(id, created);
    return created;
  };
  for (const team of teams) get(team.id);
  for (const result of results) {
    if (!result || !result.teamA || !result.teamB) continue;
    const a = get(result.teamA);
    const b = get(result.teamB);
    a.played += 1; b.played += 1;
    if (result.winner === 'draw') { a.draws += 1; b.draws += 1; a.points += 1; b.points += 1; }
    else if (result.winner === 'A') { a.wins += 1; b.losses += 1; a.points += 3; }
    else { b.wins += 1; a.losses += 1; b.points += 3; }
  }
  return [...rows.values()].sort((left, right) => right.points - left.points || right.rating - left.rating || left.name.localeCompare(right.name));
}

/** Clamp a judge's speaker score to the standard 60-100 band. */
export function normalizeSpeakerScore(value: unknown): number {
  const number = Number(value);
  if (!Number.isFinite(number)) return 75;
  return Math.max(60, Math.min(100, Math.round(number)));
}
