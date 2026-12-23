// Tournament data exports.
//
// Two deliberately separate paths:
//
// 1. TABBYCAT IMPORT FILES (machine path): teams.csv, speakers.csv,
//    adjudicators.csv and venues.csv use the exact header names Tabbycat's CSV
//    importer reads (tabbycat/importer/importers/anorak.py -> Django model
//    fields), plus a validated JSON mirror of the same tables. This path is
//    strict: the schema is validated before anything is written, control
//    characters are stripped from text fields, and NOTHING is mutated for
//    spreadsheet safety - a team called "=SUM(A1)" or "'Twas" is exported
//    exactly as entered, because these files are consumed by a machine
//    importer, not by Excel.
//
// 2. HUMAN / SPREADSHEET CSVs (standings, speaker tab, round results, ballot
//    audit): OWASP formula-injection neutralisation prefixes cells that begin
//    with =, +, -, @, TAB or CR with an apostrophe, and an optional UTF-8 BOM
//    makes Excel read the file as UTF-8. That mutation is acceptable for a
//    human-facing sheet and is NEVER applied to the Tabbycat path.
//
// All CSV is RFC 4180: CRLF record separators, fields quoted when they contain
// a comma, quote, CR or LF, and embedded quotes doubled.

import type { TeamStanding } from './tournament';

// ---- RFC 4180 CSV writer ----------------------------------------------------

export type CsvOptions = {
  /** Quote every field, not only those that need it. */
  alwaysQuote?: boolean;
  /** Prefix the document with a UTF-8 BOM (spreadsheet compatibility). */
  bom?: boolean;
  /** Record separator. RFC 4180 uses CRLF; LF is offered for diff-friendly output. */
  eol?: '\r\n' | '\n';
};

/** Thrown when a table is structurally invalid (duplicate headers, ragged rows). */
export class CsvSchemaError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CsvSchemaError';
  }
}

/** One RFC-4180 field: empty for null/undefined, quoted only when required (or always). */
export function csvField(value: unknown, options: { alwaysQuote?: boolean } = {}): string {
  const text = value === null || value === undefined ? '' : String(value);
  const needsQuotes = options.alwaysQuote === true || /[",\r\n]/.test(text);
  return needsQuotes ? `"${text.replaceAll('"', '""')}"` : text;
}

/** One comma-joined record (no line ending). */
export function csvRecord(values: readonly unknown[], options: CsvOptions = {}): string {
  return values.map(value => csvField(value, options)).join(',');
}

/**
 * A whole CSV document. Records end with the configured separator (CRLF by
 * default), including the last one. A BOM is only added when asked for.
 */
export function csvDocument(rows: readonly (readonly unknown[])[], options: CsvOptions = {}): string {
  const eol = options.eol ?? '\r\n';
  const body = rows.map(row => csvRecord(row, options)).join(eol);
  return (options.bom ? '\uFEFF' : '') + (rows.length ? body + eol : '');
}

/**
 * Validate a table's shape, then write it: headers must be unique and every
 * row must have exactly one cell per header.
 */
export function csvTable(headers: readonly string[], rows: readonly (readonly unknown[])[], options: CsvOptions = {}): string {
  const seen = new Set<string>();
  for (const header of headers) {
    if (seen.has(header)) throw new CsvSchemaError(`Duplicate header: ${header}`);
    seen.add(header);
  }
  rows.forEach((row, index) => {
    if (row.length !== headers.length) throw new CsvSchemaError(`Row ${index + 1} has ${row.length} cells, expected ${headers.length}`);
  });
  return csvDocument([headers, ...rows], options);
}

// ---- Text hygiene -----------------------------------------------------------

/**
 * Remove C0/C1 control characters (and DEL). By default line breaks are
 * removed too, which is what identity fields (names, institutions) want;
 * `keepLineBreaks` keeps TAB/LF/CR for free text.
 */
export function stripControlCharacters(value: unknown, options: { keepLineBreaks?: boolean } = {}): string {
  const text = String(value ?? '');
  const pattern = options.keepLineBreaks
    ? /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/g
    : /[\u0000-\u001F\u007F-\u009F]/g;
  return text.replace(pattern, '');
}

/** Tabbycat-safe text: controls removed and ends trimmed, nothing else changed. */
export const normaliseTabbycatText = (value: unknown): string => stripControlCharacters(value).trim();

// ---- Tabbycat import schemas ------------------------------------------------
// Header names are the Django model fields the Anorak importer expects. Do not
// rename them: an unknown header aborts a Tabbycat import.
//
// Note: institutions are not one of these four tables. Tabbycat resolves an
// institution by name while importing teams, speakers and adjudicators, so it
// must already exist there (or be imported from its own institutions table
// first); otherwise the import stops with "does not exist".

export type TabbycatTeam = {
  reference: string;
  institution?: string;
  use_institution_prefix?: boolean;
  seed?: number;
  /** Tabbycat's Team.type codes: N normal, S swing, C composite, B bye. */
  type?: 'N' | 'S' | 'C' | 'B';
};

export type TabbycatSpeaker = {
  name: string;
  team_name: string;
  institution?: string;
  use_institution_prefix?: boolean;
  email?: string;
  gender?: 'M' | 'F' | 'O';
};

export type TabbycatAdjudicator = {
  name: string;
  institution?: string;
  email?: string;
  gender?: 'M' | 'F' | 'O';
  base_score?: number;
  team_conflicts?: string[];
  institution_conflicts?: string[];
};

export type TabbycatVenue = { name: string; priority?: number; url?: string };

export type TabbycatDataset = {
  tournament?: string;
  teams: TabbycatTeam[];
  speakers?: TabbycatSpeaker[];
  adjudicators?: TabbycatAdjudicator[];
  venues?: TabbycatVenue[];
};

/** The JSON form of the same import tables (written by tabbycatJson). */
export type TabbycatImportJson = {
  format: 'tabbycat-import';
  version: 1;
  tournament?: string;
  teams: TabbycatTeam[];
  speakers: TabbycatSpeaker[];
  adjudicators: TabbycatAdjudicator[];
  venues: TabbycatVenue[];
};

export const TABBYCAT_HEADERS = {
  teams: ['reference', 'institution', 'use_institution_prefix', 'seed', 'type'],
  speakers: ['name', 'team_name', 'institution', 'use_institution_prefix', 'email', 'gender'],
  adjudicators: ['name', 'institution', 'email', 'gender', 'base_score', 'team_conflicts', 'institution_conflicts'],
  venues: ['name', 'priority', 'url'],
} as const;

export type TabbycatValidation = { ok: boolean; errors: string[]; data?: TabbycatDataset };

const TEAM_FIELDS = ['reference', 'institution', 'use_institution_prefix', 'seed', 'type'] as const;
const SPEAKER_FIELDS = ['name', 'team_name', 'institution', 'use_institution_prefix', 'email', 'gender'] as const;
const ADJUDICATOR_FIELDS = ['name', 'institution', 'email', 'gender', 'base_score', 'team_conflicts', 'institution_conflicts'] as const;
const VENUE_FIELDS = ['name', 'priority', 'url'] as const;
const DATASET_FIELDS = ['format', 'version', 'tournament', 'teams', 'speakers', 'adjudicators', 'venues'] as const;

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * Validate and normalise a Tabbycat dataset. Errors are collected, not thrown:
 * unknown fields, wrong types, missing/oversized values (against Tabbycat's
 * model limits), duplicate teams, speakers pointing at unknown teams,
 * duplicate venues and malformed emails. Text is control-stripped and trimmed
 * first, and is never otherwise rewritten.
 */
export function validateTabbycatDataset(input: unknown): TabbycatValidation {
  const errors: string[] = [];
  if (!input || typeof input !== 'object' || Array.isArray(input)) return { ok: false, errors: ['dataset must be an object'] };
  const source = input as Record<string, unknown>;
  for (const key of Object.keys(source)) {
    if (!(DATASET_FIELDS as readonly string[]).includes(key)) errors.push(`unknown dataset field "${key}"`);
  }
  if (source.format !== undefined && source.format !== 'tabbycat-import') errors.push('format must be "tabbycat-import"');
  if (source.version !== undefined && source.version !== 1) errors.push('version must be 1');

  const object = (value: unknown, label: string, allowed: readonly string[]): Record<string, unknown> | null => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      errors.push(`${label} must be an object`);
      return null;
    }
    for (const key of Object.keys(value)) if (!allowed.includes(key)) errors.push(`${label} has unknown field "${key}"`);
    return value as Record<string, unknown>;
  };
  const list = (value: unknown, label: string, required: boolean): unknown[] => {
    if (value === undefined) {
      if (required) errors.push(`${label} is required`);
      return [];
    }
    if (!Array.isArray(value)) {
      errors.push(`${label} must be an array`);
      return [];
    }
    return value;
  };
  const text = (value: unknown, label: string, max: number, required: boolean): string => {
    if (value !== undefined && value !== null && typeof value !== 'string' && typeof value !== 'number') {
      errors.push(`${label} must be text`);
      return '';
    }
    const cleaned = normaliseTabbycatText(value);
    if (!cleaned) {
      if (required) errors.push(`${label} is required`);
      return '';
    }
    if (cleaned.length > max) errors.push(`${label} is ${cleaned.length} characters; Tabbycat allows ${max}`);
    return cleaned;
  };
  const email = (value: unknown, label: string): string => {
    const cleaned = normaliseTabbycatText(value);
    if (cleaned && !EMAIL_PATTERN.test(cleaned)) errors.push(`${label} is not an email address`);
    return cleaned;
  };
  const gender = (value: unknown, label: string): 'M' | 'F' | 'O' | undefined => {
    if (value === undefined || value === null || value === '') return undefined;
    const cleaned = normaliseTabbycatText(value).toUpperCase();
    if (cleaned === 'M' || cleaned === 'F' || cleaned === 'O') return cleaned;
    errors.push(`${label} must be M, F or O`);
    return undefined;
  };
  const integer = (value: unknown, label: string, minimum: number): number | undefined => {
    if (value === undefined || value === null || value === '') return undefined;
    const numeric = Number(value);
    if (!Number.isInteger(numeric) || numeric < minimum) {
      errors.push(`${label} must be an integer >= ${minimum}`);
      return undefined;
    }
    return numeric;
  };
  const boolean = (value: unknown, label: string): boolean | undefined => {
    if (value === undefined || value === null || value === '') return undefined;
    if (typeof value === 'boolean') return value;
    errors.push(`${label} must be a boolean`);
    return undefined;
  };

  const teams: TabbycatTeam[] = [];
  const teamKeys = new Set<string>();
  for (const [index, raw] of list(source.teams, 'teams', true).entries()) {
    const item = object(raw, `teams[${index}]`, TEAM_FIELDS);
    if (!item) continue;
    const reference = text(item.reference, `teams[${index}].reference`, 150, true);
    const institution = text(item.institution, `teams[${index}].institution`, 100, false);
    const useInstitutionPrefix = boolean(item.use_institution_prefix, `teams[${index}].use_institution_prefix`);
    const seed = integer(item.seed, `teams[${index}].seed`, 0);
    let type: TabbycatTeam['type'];
    if (item.type !== undefined && item.type !== '') {
      const cleaned = normaliseTabbycatText(item.type).toUpperCase();
      if (cleaned === 'N' || cleaned === 'S' || cleaned === 'C' || cleaned === 'B') type = cleaned;
      else errors.push(`teams[${index}].type must be one of N, S, C, B`);
    }
    if (!reference) continue;
    const key = `${institution.toLowerCase()}\u0000${reference.toLowerCase()}`;
    if (teamKeys.has(key)) errors.push(`duplicate team: ${institution ? `${institution} ` : ''}${reference}`);
    teamKeys.add(key);
    const team: TabbycatTeam = { reference };
    if (institution) team.institution = institution;
    if (useInstitutionPrefix !== undefined) team.use_institution_prefix = useInstitutionPrefix;
    if (seed !== undefined) team.seed = seed;
    if (type) team.type = type;
    teams.push(team);
  }
  const teamByName = new Map<string, TabbycatTeam[]>();
  for (const team of teams) {
    const key = team.reference.toLowerCase();
    teamByName.set(key, [...(teamByName.get(key) ?? []), team]);
  }

  const speakers: TabbycatSpeaker[] = [];
  for (const [index, raw] of list(source.speakers, 'speakers', false).entries()) {
    const item = object(raw, `speakers[${index}]`, SPEAKER_FIELDS);
    if (!item) continue;
    const name = text(item.name, `speakers[${index}].name`, 70, true);
    const teamName = text(item.team_name, `speakers[${index}].team_name`, 150, true);
    const institution = text(item.institution, `speakers[${index}].institution`, 100, false);
    const useInstitutionPrefix = boolean(item.use_institution_prefix, `speakers[${index}].use_institution_prefix`);
    const mail = email(item.email, `speakers[${index}].email`);
    const sex = gender(item.gender, `speakers[${index}].gender`);
    if (teamName) {
      const matches = teamByName.get(teamName.toLowerCase()) ?? [];
      const matching = institution ? matches.filter(team => (team.institution ?? '').toLowerCase() === institution.toLowerCase()) : matches;
      if (!matching.length) errors.push(`speakers[${index}].team_name "${teamName}"${institution ? ` (${institution})` : ''} does not match any team`);
    }
    if (!name) continue;
    const speaker: TabbycatSpeaker = { name, team_name: teamName };
    if (institution) speaker.institution = institution;
    if (useInstitutionPrefix !== undefined) speaker.use_institution_prefix = useInstitutionPrefix;
    if (mail) speaker.email = mail;
    if (sex) speaker.gender = sex;
    speakers.push(speaker);
  }

  const adjudicators: TabbycatAdjudicator[] = [];
  for (const [index, raw] of list(source.adjudicators, 'adjudicators', false).entries()) {
    const item = object(raw, `adjudicators[${index}]`, ADJUDICATOR_FIELDS);
    if (!item) continue;
    const name = text(item.name, `adjudicators[${index}].name`, 70, true);
    const institution = text(item.institution, `adjudicators[${index}].institution`, 100, false);
    const mail = email(item.email, `adjudicators[${index}].email`);
    const sex = gender(item.gender, `adjudicators[${index}].gender`);
    let baseScore: number | undefined;
    if (item.base_score !== undefined && item.base_score !== '') {
      const numeric = Number(item.base_score);
      if (!Number.isFinite(numeric)) errors.push(`adjudicators[${index}].base_score must be a number`);
      else baseScore = numeric;
    }
    const names = (value: unknown, label: string): string[] => {
      if (value === undefined) return [];
      if (!Array.isArray(value)) {
        errors.push(`${label} must be an array of names`);
        return [];
      }
      return value.map(entry => normaliseTabbycatText(entry)).filter(Boolean);
    };
    const teamConflicts = names(item.team_conflicts, `adjudicators[${index}].team_conflicts`);
    const institutionConflicts = names(item.institution_conflicts, `adjudicators[${index}].institution_conflicts`);
    if (!name) continue;
    const adjudicator: TabbycatAdjudicator = { name };
    if (institution) adjudicator.institution = institution;
    if (mail) adjudicator.email = mail;
    if (sex) adjudicator.gender = sex;
    if (baseScore !== undefined) adjudicator.base_score = baseScore;
    if (teamConflicts.length) adjudicator.team_conflicts = teamConflicts;
    if (institutionConflicts.length) adjudicator.institution_conflicts = institutionConflicts;
    adjudicators.push(adjudicator);
  }

  const venues: TabbycatVenue[] = [];
  const venueNames = new Set<string>();
  for (const [index, raw] of list(source.venues, 'venues', false).entries()) {
    const item = object(raw, `venues[${index}]`, VENUE_FIELDS);
    if (!item) continue;
    const name = text(item.name, `venues[${index}].name`, 40, true);
    const priority = integer(item.priority, `venues[${index}].priority`, 0);
    const url = normaliseTabbycatText(item.url);
    if (url && !/^https?:\/\/\S+$/i.test(url)) errors.push(`venues[${index}].url must start with http:// or https://`);
    if (!name) continue;
    if (venueNames.has(name.toLowerCase())) errors.push(`duplicate venue: ${name}`);
    venueNames.add(name.toLowerCase());
    const venue: TabbycatVenue = { name };
    if (priority !== undefined) venue.priority = priority;
    if (url) venue.url = url;
    venues.push(venue);
  }

  const data: TabbycatDataset = { teams, speakers, adjudicators, venues };
  const tournament = text(source.tournament, 'tournament', 200, false);
  if (tournament) data.tournament = tournament;
  return { ok: errors.length === 0, errors, data };
}

function validatedTabbycat(dataset: TabbycatDataset): TabbycatDataset {
  const result = validateTabbycatDataset(dataset);
  if (!result.ok || !result.data) throw new CsvSchemaError(result.errors.join('; ') || 'invalid Tabbycat dataset');
  return result.data;
}

const flag = (value: boolean | undefined): string => (value === undefined ? '' : value ? 'true' : 'false');

/** teams.csv - Tabbycat Team fields (reference/institution/prefix/seed/type). */
export function tabbycatTeamsCsv(dataset: TabbycatDataset): string {
  const data = validatedTabbycat(dataset);
  const rows = data.teams.map(team => [team.reference, team.institution ?? '', flag(team.use_institution_prefix), team.seed ?? '', team.type ?? 'N']);
  return csvTable(TABBYCAT_HEADERS.teams, rows);
}

/** speakers.csv - Tabbycat Speaker/Person fields; team_name refers to teams.csv. */
export function tabbycatSpeakersCsv(dataset: TabbycatDataset): string {
  const data = validatedTabbycat(dataset);
  const rows = (data.speakers ?? []).map(speaker => [speaker.name, speaker.team_name, speaker.institution ?? '', flag(speaker.use_institution_prefix), speaker.email ?? '', speaker.gender ?? '']);
  return csvTable(TABBYCAT_HEADERS.speakers, rows);
}

/** adjudicators.csv - Tabbycat Adjudicator fields, conflicts comma-joined inside the cell. */
export function tabbycatAdjudicatorsCsv(dataset: TabbycatDataset): string {
  const data = validatedTabbycat(dataset);
  const rows = (data.adjudicators ?? []).map(adjudicator => [
    adjudicator.name,
    adjudicator.institution ?? '',
    adjudicator.email ?? '',
    adjudicator.gender ?? '',
    adjudicator.base_score ?? 0,
    (adjudicator.team_conflicts ?? []).join(','),
    (adjudicator.institution_conflicts ?? []).join(','),
  ]);
  return csvTable(TABBYCAT_HEADERS.adjudicators, rows);
}

/** venues.csv - Tabbycat Venue fields (name/priority/url). */
export function tabbycatVenuesCsv(dataset: TabbycatDataset): string {
  const data = validatedTabbycat(dataset);
  const rows = (data.venues ?? []).map(venue => [venue.name, venue.priority ?? 0, venue.url ?? '']);
  return csvTable(TABBYCAT_HEADERS.venues, rows);
}

/** Every Tabbycat import CSV, keyed by file name, from one validated dataset. */
export function tabbycatCsvFiles(dataset: TabbycatDataset): { teams: string; speakers: string; adjudicators: string; venues: string } {
  const data = validatedTabbycat(dataset);
  return {
    teams: tabbycatTeamsCsv(data),
    speakers: tabbycatSpeakersCsv(data),
    adjudicators: tabbycatAdjudicatorsCsv(data),
    venues: tabbycatVenuesCsv(data),
  };
}

/** Tabbycat-ready JSON: the same validated tables in one document. */
export function tabbycatJson(dataset: TabbycatDataset): string {
  const data = validatedTabbycat(dataset);
  const document: TabbycatImportJson = {
    format: 'tabbycat-import',
    version: 1,
    ...(data.tournament ? { tournament: data.tournament } : {}),
    teams: data.teams,
    speakers: data.speakers ?? [],
    adjudicators: data.adjudicators ?? [],
    venues: data.venues ?? [],
  };
  return JSON.stringify(document, null, 2);
}

// ---- Human / spreadsheet CSVs ----------------------------------------------
// These files are opened by people in Excel/Sheets, so they get OWASP
// formula-injection neutralisation and an optional BOM. The mutation never
// leaks into the Tabbycat path above.

export type HumanCsvOptions = CsvOptions & {
  /** Neutralise formula-leading cells (default true). */
  neutralise?: boolean;
};

/**
 * OWASP CSV-injection defence: a cell whose first character is =, +, -, @, TAB
 * or CR is prefixed with an apostrophe so a spreadsheet shows it as text.
 */
export function neutraliseFormula(value: unknown): string {
  const text = value === null || value === undefined ? '' : String(value);
  return /^[=+\-@\t\r]/.test(text) ? `'${text}` : text;
}

/** The human path: neutralise every cell, then write RFC-4180 CSV. */
export function humanCsv(headers: readonly string[], rows: readonly (readonly unknown[])[], options: HumanCsvOptions = {}): string {
  const neutralise = options.neutralise !== false;
  return csvTable(headers, rows.map(row => row.map(cell => (neutralise ? neutraliseFormula(cell) : cell))), options);
}

export type StandingsCsvOptions = HumanCsvOptions & { includeOpponents?: boolean; includeMetadata?: boolean };

/** Team standings for a human sheet: rank, identity, record and optional metadata. */
export function standingsCsv(standings: TeamStanding[], options: StandingsCsvOptions = {}): string {
  const includeOpponents = options.includeOpponents !== false;
  const includeMetadata = options.includeMetadata !== false;
  const headers = ['rank', 'team_id', 'team', 'institution', 'wins', 'speaker_points', 'rank_sum', 'ballots'];
  if (includeOpponents) headers.push('opponents');
  if (includeMetadata) headers.push('dropped', 'late_entry', 'iron_person', 'swing');
  const rows = (Array.isArray(standings) ? standings : []).map((row, index) => {
    const cells: unknown[] = [index + 1, row.team, row.name, row.institution ?? row.club ?? '', row.wins, row.points, row.rankSum, row.ballots];
    if (includeOpponents) cells.push((row.opponents ?? []).join('; '));
    if (includeMetadata) cells.push(row.dropped ? 'yes' : '', row.lateEntry ? 'yes' : '', row.ironPerson ? 'yes' : '', row.swing ? 'yes' : '');
    return cells;
  });
  return humanCsv(headers, rows, options);
}

export type SpeakerScoreRow = { speaker: string; team: string; points: number; round?: number; judge?: string };
export type SpeakerTabEntry = { speaker: string; team: string; rounds: number; points: number; average: number; best: number; worst: number };

const round2 = (value: number): number => Math.round(value * 100) / 100;

/** Aggregate per-speech scores into a ranked speaker tab (total, then average, then best). */
export function buildSpeakerTab(rows: SpeakerScoreRow[]): SpeakerTabEntry[] {
  const bySpeaker = new Map<string, { speaker: string; team: string; scores: number[] }>();
  for (const row of Array.isArray(rows) ? rows : []) {
    const speaker = String(row?.speaker ?? '').trim();
    const points = Number(row?.points);
    if (!speaker || !Number.isFinite(points)) continue;
    const team = String(row?.team ?? '').trim();
    const key = `${speaker}\u0000${team}`;
    const entry = bySpeaker.get(key) ?? { speaker, team, scores: [] };
    entry.scores.push(points);
    bySpeaker.set(key, entry);
  }
  return [...bySpeaker.values()]
    .map(entry => {
      const total = entry.scores.reduce((sum, value) => sum + value, 0);
      return {
        speaker: entry.speaker,
        team: entry.team,
        rounds: entry.scores.length,
        points: round2(total),
        average: round2(total / entry.scores.length),
        best: Math.max(...entry.scores),
        worst: Math.min(...entry.scores),
      };
    })
    .sort((left, right) => right.points - left.points || right.average - left.average || right.best - left.best || left.speaker.localeCompare(right.speaker));
}

/** Speaker tab as a human CSV with a rank column. */
export function speakerTabCsv(entries: SpeakerTabEntry[], options: HumanCsvOptions = {}): string {
  const headers = ['rank', 'speaker', 'team', 'rounds', 'speaker_points', 'average', 'best', 'worst'];
  return humanCsv(headers, entries.map((entry, index) => [index + 1, entry.speaker, entry.team, entry.rounds, entry.points, entry.average, entry.best, entry.worst]), options);
}

export type RoundResultRow = {
  round: number;
  room: number | string;
  teamId: string;
  team: string;
  position: string;
  rank?: number;
  points?: number;
  judge?: string | null;
  opponent?: string;
  motion?: string;
  bye?: boolean;
};

/** Round-by-round team results, one row per team per round. */
export function roundResultsCsv(rows: RoundResultRow[], options: HumanCsvOptions = {}): string {
  const headers = ['round', 'room', 'team_id', 'team', 'position', 'rank', 'speaker_points', 'judge', 'opponent', 'motion', 'bye'];
  const records = (Array.isArray(rows) ? rows : []).map(row => [
    row.round, row.room, row.teamId, row.team, row.position, row.rank ?? '', row.points ?? '',
    row.judge ?? '', row.opponent ?? '', row.motion ?? '', row.bye ? 'yes' : '',
  ]);
  return humanCsv(headers, records, options);
}

export type BallotAuditRow = {
  round: number;
  room: number | string;
  judge: string;
  ballotId?: string;
  submittedAt?: string;
  teamId: string;
  team: string;
  rank: number;
  speakerPoints?: number;
  rfd?: string;
};

/** Ballot audit trail: one row per team per ballot, with ids and timestamps. */
export function ballotAuditCsv(rows: BallotAuditRow[], options: HumanCsvOptions = {}): string {
  const headers = ['round', 'room', 'judge', 'ballot_id', 'submitted_at', 'team_id', 'team', 'rank', 'speaker_points', 'rfd'];
  const records = (Array.isArray(rows) ? rows : []).map(row => [
    row.round, row.room, row.judge, row.ballotId ?? '', row.submittedAt ?? '', row.teamId, row.team, row.rank,
    row.speakerPoints ?? '', row.rfd ?? '',
  ]);
  return humanCsv(headers, records, options);
}
