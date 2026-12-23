import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  ballotAuditCsv, buildSpeakerTab, CsvSchemaError, csvDocument, csvField, csvTable, humanCsv,
  neutraliseFormula, roundResultsCsv, speakerTabCsv, standingsCsv, stripControlCharacters,
  TABBYCAT_HEADERS, tabbycatAdjudicatorsCsv, tabbycatCsvFiles, tabbycatJson, tabbycatSpeakersCsv,
  tabbycatTeamsCsv, tabbycatVenuesCsv, validateTabbycatDataset, type TabbycatDataset,
} from '../src/lib/tournamentExport.ts';
import type { TeamStanding } from '../src/lib/tournament.ts';

const dataset: TabbycatDataset = {
  tournament: 'Winter Open',
  teams: [
    { reference: '1', institution: 'North University', use_institution_prefix: true, seed: 1, type: 'N' },
    { reference: 'Équipe Zé, "B"', institution: 'École Normale', seed: 2 },
    { reference: "'Twas Brillig", institution: 'Wonderland' },
    { reference: '=SUM(A1:A2)', institution: 'Formula College' },
    { reference: 'Ctrl\u0000Team', institution: 'Control U' },
  ],
  speakers: [
    { name: 'Ana Ñandú', team_name: '1', institution: 'North University', email: 'ana@example.org', gender: 'F' },
    { name: '日本語スピーカー', team_name: "'Twas Brillig" },
  ],
  adjudicators: [
    { name: 'Judge Dread', institution: 'Neutral', team_conflicts: ['1', 'Équipe Zé, "B"'], institution_conflicts: ['North University'] },
  ],
  venues: [
    { name: 'Room 101' },
    { name: 'Ünïcode Hall', priority: 2, url: 'https://example.org/map' },
  ],
};

// ---- RFC 4180 CSV writer ---------------------------------------------------

test('csvField quotes only what RFC 4180 requires', () => {
  assert.equal(csvField('plain'), 'plain');
  assert.equal(csvField('a,b'), '"a,b"');
  assert.equal(csvField('say "hi"'), '"say ""hi"""');
  assert.equal(csvField('line\nbreak'), '"line\nbreak"');
  assert.equal(csvField('carriage\rreturn'), '"carriage\rreturn"');
  assert.equal(csvField(null), '');
  assert.equal(csvField(undefined), '');
  assert.equal(csvField(7), '7');
  assert.equal(csvField(true), 'true');
  assert.equal(csvField('日本語, 𠀀'), '"日本語, 𠀀"', 'unicode survives quoting');
  assert.equal(csvField('plain', { alwaysQuote: true }), '"plain"');
  assert.equal(csvField('', { alwaysQuote: true }), '""');
});

test('csvDocument writes CRLF records with an optional BOM', () => {
  const document = csvDocument([['a', 'b'], ['c', 'd']]);
  assert.equal(document, 'a,b\r\nc,d\r\n');
  assert.ok(!document.startsWith('\uFEFF'));
  assert.equal(csvDocument([['x']], { bom: true }), '\uFEFFx\r\n');
  assert.equal(csvDocument([], {}), '');
  assert.equal(csvDocument([['a\nb', 'c']]), '"a\nb",c\r\n', 'a newline inside a field never becomes a record break');
  assert.equal(csvDocument([['a', 'b']], { eol: '\n' }), 'a,b\n');
  assert.equal(csvDocument([['a', 'b']], { alwaysQuote: true }), '"a","b"\r\n');
});

test('csvTable rejects duplicate headers and ragged rows', () => {
  assert.throws(() => csvTable(['name', 'name'], []), CsvSchemaError);
  assert.throws(() => csvTable(['a', 'b'], [['only']]), CsvSchemaError);
  assert.throws(() => csvTable(['a'], [['x', 'y']]), /expected 1/);
  assert.equal(csvTable(['a', 'b'], [['1', '2']]), 'a,b\r\n1,2\r\n');
});

test('control characters are stripped, optionally keeping line breaks', () => {
  assert.equal(stripControlCharacters('A\u0000B\u0007C\u001bD\u007fE'), 'ABCDE');
  assert.equal(stripControlCharacters('keep\tline\nbreaks', { keepLineBreaks: true }), 'keep\tline\nbreaks');
  assert.equal(stripControlCharacters('no\tline\nbreaks'), 'nolinebreaks');
  assert.equal(stripControlCharacters(undefined), '');
});

// ---- Tabbycat import path --------------------------------------------------

test('Tabbycat headers are the importer model fields', () => {
  assert.deepEqual(TABBYCAT_HEADERS.teams, ['reference', 'institution', 'use_institution_prefix', 'seed', 'type']);
  assert.deepEqual(TABBYCAT_HEADERS.speakers, ['name', 'team_name', 'institution', 'use_institution_prefix', 'email', 'gender']);
  assert.deepEqual(TABBYCAT_HEADERS.adjudicators, ['name', 'institution', 'email', 'gender', 'base_score', 'team_conflicts', 'institution_conflicts']);
  assert.deepEqual(TABBYCAT_HEADERS.venues, ['name', 'priority', 'url']);
});

test('teams CSV quotes, strips controls and never mutates names for spreadsheets', () => {
  const csv = tabbycatTeamsCsv(dataset);
  assert.equal(csv.split('\r\n')[0], TABBYCAT_HEADERS.teams.join(','));
  assert.ok(csv.includes('"Équipe Zé, ""B"""'), 'comma and quotes are RFC-4180 encoded');
  assert.ok(csv.includes("'Twas Brillig"), 'a leading apostrophe is left exactly as entered');
  assert.ok(csv.includes('=SUM(A1:A2)'), 'machine files are not formula-neutralised');
  assert.ok(!csv.includes("'=SUM"), 'no apostrophe is injected');
  assert.ok(csv.includes('CtrlTeam'), 'control characters are stripped');
  assert.ok(!csv.includes('\u0000'));
  assert.ok(csv.endsWith('\r\n'));
});

test('speakers, adjudicators and venues CSVs keep their cells intact', () => {
  const speakers = tabbycatSpeakersCsv(dataset);
  assert.ok(speakers.includes('Ana Ñandú,1,North University,,ana@example.org,F'));
  assert.ok(speakers.includes('日本語スピーカー,\'Twas Brillig'), 'unicode name and comma-free team reference');

  const adjudicators = tabbycatAdjudicatorsCsv(dataset);
  assert.ok(adjudicators.includes('"1,Équipe Zé, ""B"""'), 'conflict lists are comma-joined inside one quoted cell');
  assert.ok(adjudicators.includes('Judge Dread,Neutral,,,0,'));

  const venues = tabbycatVenuesCsv(dataset);
  assert.equal(venues, 'name,priority,url\r\nRoom 101,0,\r\nÜnïcode Hall,2,https://example.org/map\r\n');
});

test('an empty optional field stays empty', () => {
  assert.equal(tabbycatTeamsCsv({ teams: [{ reference: 'Solo' }] }), 'reference,institution,use_institution_prefix,seed,type\r\nSolo,,,,N\r\n');
});

test('Tabbycat JSON mirrors the tables and validates on the way back in', () => {
  const parsed = JSON.parse(tabbycatJson(dataset)) as { format: string; version: number; teams: unknown[]; venues: unknown[] };
  assert.equal(parsed.format, 'tabbycat-import');
  assert.equal(parsed.version, 1);
  assert.equal(parsed.teams.length, dataset.teams.length);
  assert.equal(parsed.venues.length, dataset.venues?.length);
  const roundTrip = validateTabbycatDataset(parsed);
  assert.equal(roundTrip.ok, true, roundTrip.errors.join('; '));
  assert.equal(roundTrip.data?.teams[0].reference, '1');
});

test('tabbycatCsvFiles returns the four import tables', () => {
  const files = tabbycatCsvFiles(dataset);
  assert.deepEqual(Object.keys(files).sort(), ['adjudicators', 'speakers', 'teams', 'venues']);
  for (const csv of Object.values(files)) assert.ok(csv.endsWith('\r\n'));
});

test('strict validation collects every schema error', () => {
  const result = validateTabbycatDataset({
    teams: [
      { reference: '' },
      { reference: 'Dup', institution: 'X' },
      { reference: 'dup', institution: 'x' },
      { reference: 'Typed', nickname: 'nope', seed: -1, type: 'Z' },
    ],
    speakers: [{ name: 'S', team_name: 'Ghost', email: 'not-an-email', gender: 'Q' }],
    venues: [{ name: 'V' }, { name: 'v' }, { name: 'Bad', priority: 1.5, url: 'ftp://nope' }],
    extra: true,
  });
  assert.equal(result.ok, false);
  const all = result.errors.join('\n');
  for (const fragment of [
    'unknown dataset field "extra"',
    'teams[0].reference is required',
    'duplicate team',
    'teams[3] has unknown field "nickname"',
    'teams[3].seed must be an integer',
    'teams[3].type must be one of',
    'speakers[0].team_name "Ghost" does not match any team',
    'speakers[0].email is not an email address',
    'speakers[0].gender must be M, F or O',
    'duplicate venue: v',
    'venues[2].priority must be an integer',
    'venues[2].url must start with http',
  ]) assert.ok(all.includes(fragment), `missing error: ${fragment}\n${all}`);
});

test('validation rejects non-text names, wrong shapes and oversized values', () => {
  const result = validateTabbycatDataset({
    teams: [{ reference: { nested: true } }, { reference: 'x'.repeat(151) }],
    speakers: 'nope',
    adjudicators: [{ name: 'A'.repeat(71), base_score: 'abc', team_conflicts: 'not-an-array' }],
    venues: [{ name: 'V'.repeat(41) }],
  });
  assert.equal(result.ok, false);
  const all = result.errors.join('\n');
  assert.ok(all.includes('teams[0].reference must be text'));
  assert.ok(all.includes('Tabbycat allows 150'));
  assert.ok(all.includes('speakers must be an array'));
  assert.ok(all.includes('Tabbycat allows 70'));
  assert.ok(all.includes('base_score must be a number'));
  assert.ok(all.includes('team_conflicts must be an array'));
  assert.ok(all.includes('Tabbycat allows 40'));
  assert.equal(validateTabbycatDataset(null).ok, false);
});

test('writers refuse an invalid dataset instead of emitting it', () => {
  assert.throws(() => tabbycatTeamsCsv({ teams: [{ reference: '' }] }), CsvSchemaError);
  assert.throws(() => tabbycatSpeakersCsv({ teams: [{ reference: 'A' }], speakers: [{ name: 'S', team_name: 'Missing' }] }), CsvSchemaError);
  assert.throws(() => tabbycatVenuesCsv({ teams: [], venues: [{ name: 'V' }, { name: 'V' }] }), CsvSchemaError);
});

// ---- Human / spreadsheet path ---------------------------------------------

test('formula-injection neutralisation covers the OWASP prefixes', () => {
  assert.equal(neutraliseFormula('=1+1'), "'=1+1");
  assert.equal(neutraliseFormula('+1'), "'+1");
  assert.equal(neutraliseFormula('-1'), "'-1");
  assert.equal(neutraliseFormula('@cmd'), "'@cmd");
  assert.equal(neutraliseFormula('\tcmd'), "'\tcmd");
  assert.equal(neutraliseFormula('\rcmd'), "'\rcmd");
  assert.equal(neutraliseFormula('plain'), 'plain');
  assert.equal(neutraliseFormula('a=b'), 'a=b', 'only the first character matters');
  assert.equal(neutraliseFormula("'already quoted"), "'already quoted");
  assert.equal(neutraliseFormula(''), '');
  assert.equal(neutraliseFormula(null), '');
});

test('humanCsv neutralises, keeps CRLF and can add an Excel BOM', () => {
  const csv = humanCsv(['name', 'note'], [['=evil()', 'safe'], ['Ünïcode, Inc', 'line1\nline2']], { bom: true });
  assert.ok(csv.startsWith('\uFEFF'));
  assert.ok(csv.includes("'=evil()"));
  assert.ok(csv.endsWith('\r\n'));
  assert.ok(csv.includes('"Ünïcode, Inc"'));
  assert.ok(csv.includes('"line1\nline2"'));
  assert.equal(humanCsv(['value'], [['=1+1']], { neutralise: false }), 'value\r\n=1+1\r\n');
});

test('standings CSV ranks rows and neutralises hostile team names', () => {
  const standings: TeamStanding[] = [
    { team: 'a', name: '=Alpha', wins: 2, points: 150.5, rankSum: 4, ballots: 2, opponents: ['b', 'c'], institution: 'North', dropped: true },
    { team: 'b', name: 'Beta, "B"', wins: 1, points: 140, rankSum: 6, ballots: 2, opponents: [] },
  ];
  const lines = standingsCsv(standings).split('\r\n');
  assert.equal(lines[0], 'rank,team_id,team,institution,wins,speaker_points,rank_sum,ballots,opponents,dropped,late_entry,iron_person,swing');
  assert.equal(lines[1], "1,a,'=Alpha,North,2,150.5,4,2,b; c,yes,,,");
  assert.equal(lines[2], '2,b,"Beta, ""B""",,1,140,6,2,,,,,');
  assert.equal(lines[3], '');
  const compact = standingsCsv(standings, { includeOpponents: false, includeMetadata: false });
  assert.equal(compact.split('\r\n')[0], 'rank,team_id,team,institution,wins,speaker_points,rank_sum,ballots');
});

test('speaker tab aggregates rounds, ignores junk rows and ranks by total', () => {
  const tab = buildSpeakerTab([
    { speaker: 'Ana', team: 'A', points: 75 },
    { speaker: 'Ana', team: 'A', points: 74.5 },
    { speaker: 'Bo', team: 'B', points: 75 },
    { speaker: 'Bo', team: 'B', points: 76 },
    { speaker: '', team: 'B', points: 99 },
    { speaker: 'Cy', team: 'C', points: Number.NaN },
  ]);
  assert.deepEqual(tab.map(entry => entry.speaker), ['Bo', 'Ana']);
  assert.equal(tab[0].points, 151);
  assert.equal(tab[0].average, 75.5);
  assert.equal(tab[0].best, 76);
  assert.equal(tab[0].worst, 75);
  assert.equal(tab[1].rounds, 2);
  const csv = speakerTabCsv(tab);
  assert.ok(csv.startsWith('rank,speaker,team,rounds,speaker_points,average,best,worst\r\n'));
  assert.ok(csv.includes('1,Bo,B,2,151,75.5,76,75\r\n'));
});

test('round results CSV covers byes, empty optionals and embedded separators', () => {
  const csv = roundResultsCsv([
    { round: 1, room: 1, teamId: 'a', team: '=Alpha', position: 'Government', rank: 1, points: 75, judge: 'J1', opponent: 'b', motion: 'This House, would "X"', bye: false },
    { round: 1, room: 2, teamId: 'c', team: 'C', position: 'Opposition', judge: null, bye: true },
  ]);
  assert.ok(csv.startsWith('round,room,team_id,team,position,rank,speaker_points,judge,opponent,motion,bye\r\n'));
  assert.ok(csv.includes("'=Alpha"));
  assert.ok(csv.includes('"This House, would ""X"""'));
  const byeLine = csv.split('\r\n').find(line => line.startsWith('1,2,c,C'));
  assert.equal(byeLine, '1,2,c,C,Opposition,,,,,,yes');
});

test('ballot audit CSV keeps ids, timestamps and multiline RFDs', () => {
  const csv = ballotAuditCsv([
    { round: 2, room: 'Semi 1', judge: 'Jüde', ballotId: 'b-17', submittedAt: '2026-01-02T03:04:05Z', teamId: 'a', team: 'Alpha', rank: 1, speakerPoints: 76, rfd: 'Clear,\nfirst.' },
  ]);
  assert.ok(csv.startsWith('round,room,judge,ballot_id,submitted_at,team_id,team,rank,speaker_points,rfd\r\n'));
  assert.ok(csv.includes('"Clear,\nfirst."'));
  assert.ok(csv.includes('2,Semi 1,Jüde,b-17,2026-01-02T03:04:05Z,a,Alpha,1,76,'));
});
