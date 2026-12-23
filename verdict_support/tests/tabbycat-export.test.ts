import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  calicoXml,
  ROUND_RESULTS_HEADERS,
  STANDINGS_HEADERS,
  standingsTabbycatCsv,
  roundResultsTabbycatCsv,
  tabbycatBundleJson,
  validateBundle,
  xmlEscape,
  type TabbycatTournamentBundle,
} from '../src/lib/tabbycatExport.ts';
import { validateTabbycatDataset, type TabbycatDataset } from '../src/lib/tournamentExport.ts';

const dataset: TabbycatDataset = {
  teams: [
    { reference: '1', institution: 'North University' },
    { reference: '2', institution: 'South College' },
    { reference: '=SUM(A1)', institution: 'Formula College' },
  ],
  speakers: [
    { name: 'Ana & Bo', team_name: '1', institution: 'North University' },
    { name: 'Cy <Dee>', team_name: '2' },
  ],
  adjudicators: [{ name: 'Judge "Dread"', institution: 'Neutral' }],
  venues: [{ name: 'Room 1 & 2' }],
};

const bundle: TabbycatTournamentBundle = {
  tournament: 'Winter & Spring <Open>',
  dataset,
  roundResults: [
    {
      round: 1,
      room: 'Room 1 & 2',
      judge: 'Judge "Dread"',
      teamId: '1',
      teamName: 'North & Co',
      position: 'Government',
      rank: 1,
      speakerPoints: [75, 74.5],
      win: true,
    },
    {
      round: 1,
      room: 'Room 1 & 2',
      judge: 'Judge "Dread"',
      teamId: '2',
      teamName: 'South, "B"',
      position: 'Opposition',
      rank: 2,
      speakerPoints: [74, 73],
      win: false,
    },
    {
      round: 2,
      room: 3,
      judge: 'J2',
      teamId: '=SUM(A1)',
      teamName: '=SUM(A1)',
      position: 'Government',
      rank: 3,
      speakerPoints: [72],
    },
  ],
  standings: [
    { rank: 1, teamId: '1', teamName: 'North & Co', wins: 2, points: 6, speakerTotal: 149.5, trimmedMean: 74.75 },
    { rank: 2, teamId: '2', teamName: 'South, "B"', wins: 1, points: 3, speakerTotal: 147 },
  ],
};

// ---- CSV --------------------------------------------------------------------

test('machine CSV headers are stable and documented', () => {
  assert.deepEqual(ROUND_RESULTS_HEADERS, [
    'round', 'room', 'judge', 'team_id', 'team', 'position', 'rank', 'speaker_points', 'win',
  ]);
  assert.deepEqual(STANDINGS_HEADERS, ['rank', 'team_id', 'team', 'wins', 'points', 'speaker_total', 'trimmed_mean']);
  assert.equal(roundResultsTabbycatCsv([]), `${ROUND_RESULTS_HEADERS.join(',')}\r\n`);
  assert.equal(standingsTabbycatCsv([]), `${STANDINGS_HEADERS.join(',')}\r\n`);
});

test('round results CSV quotes, strips controls and never neutralises formulas', () => {
  const csv = roundResultsTabbycatCsv([
    {
      round: 1,
      room: 'Room, "A"',
      judge: 'Judge\u0000 Dread',
      teamId: 't1',
      teamName: '=SUM(A1) & "Co"',
      position: 'Government',
      rank: 1,
      speakerPoints: [75, 74.5],
      win: true,
    },
    {
      round: 1,
      room: 2,
      judge: 'J2',
      teamId: 't2',
      teamName: "'Twas, Brillig",
      position: 'Opposition',
      rank: 2,
      speakerPoints: [Number.NaN, 73],
    },
  ]);
  const lines = csv.split('\r\n');
  assert.equal(lines[0], ROUND_RESULTS_HEADERS.join(','));
  assert.equal(lines[1], '1,"Room, ""A""",Judge Dread,t1,"=SUM(A1) & ""Co""",Government,1,75;74.5,true');
  assert.equal(lines[2], '1,2,J2,t2,"\'Twas, Brillig",Opposition,2,;73,');
  assert.ok(!csv.includes("'=SUM"), 'no apostrophe is injected into machine files');
  assert.ok(!csv.includes('\u0000'), 'control characters are stripped');
  assert.ok(csv.endsWith('\r\n'));
});

test('standings CSV keeps hostile names intact and leaves trimmed mean empty when absent', () => {
  const csv = standingsTabbycatCsv([
    { rank: 1, teamId: 'a', teamName: '=Alpha, "A"', wins: 2, points: 6, speakerTotal: 150.5, trimmedMean: 75.25 },
    { rank: 2, teamId: 'b', teamName: 'Beta', wins: 1, points: 3, speakerTotal: 140 },
  ]);
  const lines = csv.split('\r\n');
  assert.equal(lines[0], STANDINGS_HEADERS.join(','));
  assert.equal(lines[1], '1,a,"=Alpha, ""A""",2,6,150.5,75.25');
  assert.equal(lines[2], '2,b,Beta,1,3,140,');
  assert.ok(!csv.includes("'=Alpha"), 'the Tabbycat path is never formula-neutralised');
});

// ---- XML --------------------------------------------------------------------

test('xmlEscape escapes the five XML characters and strips controls', () => {
  assert.equal(xmlEscape(`& < > " '`), '&amp; &lt; &gt; &quot; &apos;');
  assert.equal(xmlEscape('A\u0000B\u0007C\u009fD'), 'ABCD');
  assert.equal(xmlEscape('&amp;'), '&amp;amp;', 'already-escaped text is treated as plain text');
  assert.equal(xmlEscape(undefined), '');
  assert.equal(xmlEscape(42), '42');
});

test('calicoXml escapes every attribute and text node from user data', () => {
  const xml = calicoXml(bundle);
  assert.ok(xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>\n<tournament name="'));
  assert.ok(xml.includes('<tournament name="Winter &amp; Spring &lt;Open&gt;">'));
  for (const tag of ['<teams>', '</teams>', '<speakers>', '</speakers>', '<rounds>', '</rounds>', '<standings>', '</standings>']) {
    assert.ok(xml.includes(tag), `missing ${tag}`);
  }
  assert.ok(xml.includes('<team id="1" institution="North University"/>'));
  assert.ok(xml.includes('<speaker name="Ana &amp; Bo" team="1" institution="North University"/>'));
  assert.ok(
    xml.includes(
      '<result team="1" team_name="North &amp; Co" room="Room 1 &amp; 2" judge="Judge &quot;Dread&quot;" position="Government" rank="1" win="true" speaker_1="75" speaker_2="74.5"/>',
    ),
  );
  assert.ok(
    xml.includes('<standing rank="1" team="1" wins="2" points="6" speaker_total="149.5" trimmed_mean="74.75">North &amp; Co</standing>'),
  );
  assert.ok(xml.includes('<standing rank="2" team="2" wins="1" points="3" speaker_total="147">South, &quot;B&quot;</standing>'));
  assert.ok(!xml.includes('<Open>'), 'angle brackets in the tournament name are escaped');
  const withoutEntities = xml.replaceAll(/&(amp|lt|gt|quot|apos);/g, '');
  assert.ok(!withoutEntities.includes('&'), 'no raw ampersand survives outside an entity');
  assert.ok(xml.endsWith('</tournament>\n'));
});

test('calicoXml is deterministic regardless of input order', () => {
  const first = calicoXml(bundle);
  assert.equal(calicoXml(bundle), first, 'same bundle, same bytes');
  const shuffled: TabbycatTournamentBundle = {
    ...bundle,
    dataset: {
      ...bundle.dataset,
      teams: [...bundle.dataset.teams].reverse(),
      speakers: [...(bundle.dataset.speakers ?? [])].reverse(),
    },
    roundResults: [...bundle.roundResults].reverse(),
    standings: [...bundle.standings].reverse(),
  };
  assert.equal(calicoXml(shuffled), first);
});

// ---- Validation -------------------------------------------------------------

test('validateBundle accepts a well-formed bundle', () => {
  assert.deepEqual(validateBundle(bundle), { ok: true, errors: [] });
});

test('validateBundle reports duplicate ids, unknown teams, bad ranks and non-finite points', () => {
  const broken: TabbycatTournamentBundle = {
    tournament: '   ',
    dataset: { teams: [{ reference: '1' }, { reference: '1' }, { reference: 'Dup' }, { reference: 'dup' }] },
    roundResults: [
      { round: 1, room: 1, judge: 'J', teamId: 'ghost', teamName: 'Ghost', position: 'Government', rank: 0, speakerPoints: [Number.NaN] },
      { round: 2, room: 1, judge: 'J', teamId: '1', teamName: 'One', position: 'Opposition', rank: 5, speakerPoints: [70, Number.POSITIVE_INFINITY] },
    ],
    standings: [],
  };
  const { ok, errors } = validateBundle(broken);
  assert.equal(ok, false);
  const all = errors.join('\n');
  for (const fragment of [
    'tournament name is required',
    'duplicate team id: 1',
    'duplicate team id: Dup',
    'round_results[0] references unknown team: ghost',
    'round_results[0] rank must be 1..4',
    'round_results[1] rank must be 1..4',
    'round_results[0] speaker 1 points are not a finite number',
    'round_results[1] speaker 2 points are not a finite number',
  ]) {
    assert.ok(all.includes(fragment), `missing error: ${fragment}\n${all}`);
  }
});

// ---- JSON -------------------------------------------------------------------

test('bundle JSON round-trips the validated tables, results and standings', () => {
  const json = tabbycatBundleJson(bundle);
  assert.equal(tabbycatBundleJson(bundle), json, 'JSON output is deterministic');
  const parsed = JSON.parse(json) as {
    format: string;
    version: number;
    tournament: string;
    teams: unknown;
    speakers: unknown;
    adjudicators: unknown;
    venues: unknown;
    round_results: unknown[];
    standings: unknown[];
  };
  assert.equal(parsed.format, 'tabbycat-bundle');
  assert.equal(parsed.version, 1);
  assert.equal(parsed.tournament, bundle.tournament);

  const tables = validateTabbycatDataset({
    teams: parsed.teams,
    speakers: parsed.speakers,
    adjudicators: parsed.adjudicators,
    venues: parsed.venues,
  });
  assert.equal(tables.ok, true, tables.errors.join('; '));
  assert.equal(tables.data?.teams.length, dataset.teams.length);

  assert.equal(parsed.round_results.length, bundle.roundResults.length);
  assert.deepEqual(parsed.round_results[0], {
    round: 1,
    room: 'Room 1 & 2',
    judge: 'Judge "Dread"',
    teamId: '1',
    teamName: 'North & Co',
    position: 'Government',
    rank: 1,
    speakerPoints: [75, 74.5],
    win: true,
  });
  assert.deepEqual(parsed.standings[1], {
    rank: 2,
    teamId: '2',
    teamName: 'South, "B"',
    wins: 1,
    points: 3,
    speakerTotal: 147,
  });

  assert.throws(
    () => tabbycatBundleJson({ ...bundle, dataset: { teams: [{ reference: '' }] } }),
    /reference is required/,
    'an invalid dataset is refused, not emitted',
  );
});
