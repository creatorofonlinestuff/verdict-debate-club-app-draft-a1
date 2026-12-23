// Full-tournament exports: the Tabbycat import tables plus round results and
// standings, written as machine files.
//
// Everything here is a MACHINE path (see tournamentExport.ts for the split):
// text is only ever control-stripped, never formula-neutralised, so a team
// called "=SUM(A1)" or "'Twas" survives exactly as entered. Three shapes are
// produced from one bundle:
//
// - round_results.csv / standings.csv: RFC-4180 CSV via csvTable, with the
//   stable header names exported below.
// - a versioned JSON document (format "tabbycat-bundle", version 1) holding the
//   validated Tabbycat tables plus round_results and standings.
// - Calico/OpenTab-flavoured XML with escaped attributes and text nodes.
//
// Ordering: CSV and JSON keep the caller's row order (a machine consumer may
// rely on round/rank order). XML sorts every collection so the same bundle
// always serialises to the same bytes, regardless of input order.

import {
  CsvSchemaError,
  csvTable,
  stripControlCharacters,
  validateTabbycatDataset,
  type TabbycatAdjudicator,
  type TabbycatDataset,
  type TabbycatSpeaker,
  type TabbycatTeam,
  type TabbycatVenue,
} from './tournamentExport';

// ---- Bundle types -----------------------------------------------------------

/** One team's result in one round. `speakerPoints` is in speaking order. */
export type TabbycatRoundResult = {
  round: number;
  room: string | number;
  judge: string;
  teamId: string;
  teamName: string;
  position: string;
  rank: number;
  speakerPoints: number[];
  /** Optional win flag; omitted when the format does not decide a winner. */
  win?: boolean;
};

/** One row of the standings table. */
export type TabbycatStanding = {
  rank: number;
  teamId: string;
  teamName: string;
  wins: number;
  /** Team points (the tab's own total, e.g. wins plus judge points). */
  points: number;
  /** Sum of every speaker score on the team. */
  speakerTotal: number;
  /** Mean speaker score after dropping the best and worst speech. */
  trimmedMean?: number;
};

/** Everything needed to export a tournament in one object. */
export type TabbycatTournamentBundle = {
  tournament: string;
  dataset: TabbycatDataset;
  roundResults: TabbycatRoundResult[];
  standings: TabbycatStanding[];
};

/** The versioned JSON mirror of a bundle (written by tabbycatBundleJson). */
export type TabbycatBundleDocument = {
  format: 'tabbycat-bundle';
  version: 1;
  tournament: string;
  teams: TabbycatTeam[];
  speakers: TabbycatSpeaker[];
  adjudicators: TabbycatAdjudicator[];
  venues: TabbycatVenue[];
  round_results: TabbycatRoundResult[];
  standings: TabbycatStanding[];
};

export type BundleValidation = { ok: boolean; errors: string[] };

export const TABBYCAT_BUNDLE_FORMAT = 'tabbycat-bundle' as const;
export const TABBYCAT_BUNDLE_VERSION = 1 as const;

/**
 * round_results.csv headers. These names are stable: consumers key on them.
 * `speaker_points` holds each speaker's score in speaking order, joined with
 * ";". `win` is "true"/"false", or empty when unknown.
 */
export const ROUND_RESULTS_HEADERS = [
  'round',
  'room',
  'judge',
  'team_id',
  'team',
  'position',
  'rank',
  'speaker_points',
  'win',
] as const;

/**
 * standings.csv headers. `points` is team points, `speaker_total` the sum of
 * speaker scores, and `trimmed_mean` the trimmed average (empty when absent).
 */
export const STANDINGS_HEADERS = [
  'rank',
  'team_id',
  'team',
  'wins',
  'points',
  'speaker_total',
  'trimmed_mean',
] as const;

// ---- Shared helpers ---------------------------------------------------------

/** Machine-file text: strip C0/C1 controls (and line breaks), nothing else. */
const textCell = (value: unknown): string => stripControlCharacters(value);

const numberCell = (value: unknown): string => {
  const numeric = Number(value);
  return Number.isFinite(numeric) ? String(numeric) : '';
};

const flagCell = (value: boolean | undefined): string => (value === undefined ? '' : value ? 'true' : 'false');

const pointsCell = (points: readonly number[] | undefined): string =>
  (Array.isArray(points) ? points : []).map(numberCell).join(';');

function rowsOf<T>(value: readonly T[] | undefined | null): readonly T[] {
  return Array.isArray(value) ? value : [];
}

/** Codepoint comparison: deterministic across locales and platforms. */
function compareText(left: unknown, right: unknown): number {
  const a = textCell(left);
  const b = textCell(right);
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Numeric comparison that orders non-finite values last instead of returning NaN. */
function compareNumbers(left: number, right: number): number {
  if (left === right) return 0;
  if (!Number.isFinite(left)) return 1;
  if (!Number.isFinite(right)) return -1;
  return left - right;
}

/** Identity key for team ids: control-stripped, trimmed, case-insensitive. */
const idKey = (value: unknown): string => textCell(value).trim().toLowerCase();

// ---- Machine CSVs -----------------------------------------------------------

/** round_results.csv: one row per team per round, Tabbycat-safe (no neutralisation). */
export function roundResultsTabbycatCsv(rows: readonly TabbycatRoundResult[]): string {
  const records = rowsOf(rows).map(row => [
    numberCell(row.round),
    textCell(row.room),
    textCell(row.judge),
    textCell(row.teamId),
    textCell(row.teamName),
    textCell(row.position),
    numberCell(row.rank),
    pointsCell(row.speakerPoints),
    flagCell(row.win),
  ]);
  return csvTable(ROUND_RESULTS_HEADERS, records);
}

/** standings.csv: ranked team totals, Tabbycat-safe (no neutralisation). */
export function standingsTabbycatCsv(rows: readonly TabbycatStanding[]): string {
  const records = rowsOf(rows).map(row => [
    numberCell(row.rank),
    textCell(row.teamId),
    textCell(row.teamName),
    numberCell(row.wins),
    numberCell(row.points),
    numberCell(row.speakerTotal),
    row.trimmedMean === undefined ? '' : numberCell(row.trimmedMean),
  ]);
  return csvTable(STANDINGS_HEADERS, records);
}

// ---- Versioned JSON ---------------------------------------------------------

function roundResultRecord(row: TabbycatRoundResult): TabbycatRoundResult {
  const record: TabbycatRoundResult = {
    round: row.round,
    room: row.room,
    judge: row.judge,
    teamId: row.teamId,
    teamName: row.teamName,
    position: row.position,
    rank: row.rank,
    speakerPoints: [...rowsOf(row.speakerPoints)],
  };
  if (row.win !== undefined) record.win = row.win;
  return record;
}

function standingRecord(row: TabbycatStanding): TabbycatStanding {
  const record: TabbycatStanding = {
    rank: row.rank,
    teamId: row.teamId,
    teamName: row.teamName,
    wins: row.wins,
    points: row.points,
    speakerTotal: row.speakerTotal,
  };
  if (row.trimmedMean !== undefined) record.trimmedMean = row.trimmedMean;
  return record;
}

/**
 * One versioned JSON document with the validated Tabbycat import tables plus
 * round_results and standings. Throws CsvSchemaError when the dataset does not
 * validate, exactly like the other Tabbycat writers.
 */
export function tabbycatBundleJson(bundle: TabbycatTournamentBundle): string {
  const validation = validateTabbycatDataset(bundle.dataset);
  if (!validation.ok || !validation.data) throw new CsvSchemaError(validation.errors.join('; ') || 'invalid Tabbycat dataset');
  const data = validation.data;
  const document: TabbycatBundleDocument = {
    format: TABBYCAT_BUNDLE_FORMAT,
    version: TABBYCAT_BUNDLE_VERSION,
    tournament: String(bundle.tournament ?? ''),
    teams: data.teams,
    speakers: data.speakers ?? [],
    adjudicators: data.adjudicators ?? [],
    venues: data.venues ?? [],
    round_results: rowsOf(bundle.roundResults).map(roundResultRecord),
    standings: rowsOf(bundle.standings).map(standingRecord),
  };
  return JSON.stringify(document, null, 2);
}

// ---- XML --------------------------------------------------------------------

/**
 * Escape one XML attribute value or text node: strips C0/C1 controls first,
 * then escapes & < > " ' (ampersand first, so entities are never double-read).
 * Already-escaped input like "&amp;" is treated as plain text and re-escaped.
 */
export function xmlEscape(value: unknown): string {
  return stripControlCharacters(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');
}

function attribute(name: string, value: unknown): string {
  return `${name}="${xmlEscape(value)}"`;
}

function numericAttribute(name: string, value: number): string | null {
  return Number.isFinite(value) ? `${name}="${value}"` : null;
}

function attrs(...parts: readonly (string | null | undefined)[]): string {
  return parts.filter((part): part is string => typeof part === 'string' && part.length > 0).join(' ');
}

type RoundGroup = { round: number; results: TabbycatRoundResult[] };

function groupedRounds(rows: readonly TabbycatRoundResult[]): RoundGroup[] {
  const groups = new Map<number, TabbycatRoundResult[]>();
  for (const row of rows) {
    const key = Number.isFinite(row.round) ? row.round : 0;
    const list = groups.get(key) ?? [];
    list.push(row);
    groups.set(key, list);
  }
  return [...groups.entries()]
    .sort(([left], [right]) => compareNumbers(left, right))
    .map(([round, results]) => ({
      round,
      results: [...results].sort(
        (left, right) =>
          compareText(left.room, right.room) ||
          compareNumbers(left.rank, right.rank) ||
          compareText(left.teamId, right.teamId) ||
          compareText(left.teamName, right.teamName) ||
          compareText(left.judge, right.judge) ||
          compareText(left.position, right.position),
      ),
    }));
}

/**
 * Calico/OpenTab-flavoured XML archive for a whole tournament. Every
 * collection is sorted (teams by id, speakers by name/team, rounds by number,
 * results by room/rank/team, standings by rank/team) so the output is
 * deterministic, and every attribute and text node goes through xmlEscape.
 *
 * Speaker points are individual attributes: speaker_1, speaker_2, ... in
 * speaking order.
 */
export function calicoXml(bundle: TabbycatTournamentBundle): string {
  const lines: string[] = ['<?xml version="1.0" encoding="UTF-8"?>', `<tournament ${attribute('name', bundle.tournament)}>`];

  const teams = [...rowsOf(bundle.dataset?.teams)].sort(
    (left, right) => compareText(left.reference, right.reference) || compareText(left.institution, right.institution),
  );
  lines.push('  <teams>');
  for (const team of teams) {
    lines.push(
      `    <team ${attrs(
        attribute('id', team.reference),
        team.institution ? attribute('institution', team.institution) : null,
        team.seed !== undefined ? numericAttribute('seed', team.seed) : null,
        team.type ? attribute('type', team.type) : null,
      )}/>`,
    );
  }
  lines.push('  </teams>');

  const speakers = [...rowsOf(bundle.dataset?.speakers)].sort(
    (left, right) =>
      compareText(left.name, right.name) ||
      compareText(left.team_name, right.team_name) ||
      compareText(left.institution, right.institution),
  );
  lines.push('  <speakers>');
  for (const speaker of speakers) {
    lines.push(
      `    <speaker ${attrs(
        attribute('name', speaker.name),
        attribute('team', speaker.team_name),
        speaker.institution ? attribute('institution', speaker.institution) : null,
      )}/>`,
    );
  }
  lines.push('  </speakers>');

  lines.push('  <rounds>');
  for (const group of groupedRounds(rowsOf(bundle.roundResults))) {
    lines.push(`    <round ${attribute('number', group.round)}>`);
    for (const result of group.results) {
      const points = rowsOf(result.speakerPoints);
      const resultAttrs = attrs(
        attribute('team', result.teamId),
        attribute('team_name', result.teamName),
        attribute('room', result.room),
        attribute('judge', result.judge),
        attribute('position', result.position),
        numericAttribute('rank', result.rank),
        result.win === undefined ? null : attribute('win', String(result.win)),
        ...points.map((point, index) => `speaker_${index + 1}="${xmlEscape(numberCell(point))}"`),
      );
      lines.push(`      <result ${resultAttrs}/>`);
    }
    lines.push('    </round>');
  }
  lines.push('  </rounds>');

  const standings = [...rowsOf(bundle.standings)].sort(
    (left, right) => compareNumbers(left.rank, right.rank) || compareText(left.teamId, right.teamId),
  );
  lines.push('  <standings>');
  for (const standing of standings) {
    lines.push(
      `    <standing ${attrs(
        numericAttribute('rank', standing.rank),
        attribute('team', standing.teamId),
        numericAttribute('wins', standing.wins),
        numericAttribute('points', standing.points),
        numericAttribute('speaker_total', standing.speakerTotal),
        standing.trimmedMean === undefined ? null : numericAttribute('trimmed_mean', standing.trimmedMean),
      )}>${xmlEscape(standing.teamName)}</standing>`,
    );
  }
  lines.push('  </standings>');
  lines.push('</tournament>');
  return `${lines.join('\n')}\n`;
}

// ---- Validation -------------------------------------------------------------

/**
 * Structural checks for a bundle: a non-empty tournament name, unique team ids
 * (case-insensitive, by reference alone), round results that reference a known
 * team, ranks inside 1..4, and finite speaker points. It does not re-run the
 * full Tabbycat schema validation - call validateTabbycatDataset for that.
 */
export function validateBundle(bundle: TabbycatTournamentBundle): BundleValidation {
  const errors: string[] = [];
  if (!textCell(bundle?.tournament).trim()) errors.push('tournament name is required');

  const known = new Map<string, string>();
  for (const team of rowsOf(bundle?.dataset?.teams)) {
    const key = idKey(team.reference);
    if (!key) continue;
    const seen = known.get(key);
    if (seen !== undefined) errors.push(`duplicate team id: ${seen}`);
    else known.set(key, textCell(team.reference).trim());
  }

  rowsOf(bundle?.roundResults).forEach((row, index) => {
    const label = `round_results[${index}]`;
    if (!known.has(idKey(row.teamId))) errors.push(`${label} references unknown team: ${textCell(row.teamId)}`);
    if (!Number.isInteger(row.rank) || row.rank < 1 || row.rank > 4) errors.push(`${label} rank must be 1..4 (got ${String(row.rank)})`);
    rowsOf(row.speakerPoints).forEach((points, speaker) => {
      if (!Number.isFinite(points)) errors.push(`${label} speaker ${speaker + 1} points are not a finite number`);
    });
  });

  return { ok: errors.length === 0, errors };
}
