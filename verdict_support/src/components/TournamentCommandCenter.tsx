import { useMemo, useState } from 'react';
import { CheckSquare, Gavel, Printer, Scale, ShieldCheck, Square, Trophy } from 'lucide-react';
import { ResilientStorage } from '../lib/resilientStorage';
import { fitBtlSideBias } from '../lib/models/btl';
import { estimateFacets } from '../lib/models/mfrm';
import { optimalPairings, assignSides } from '../lib/models/pairing';
import { swissPair } from '../lib/math/swissPairing';
import { fitMfrm } from '../lib/math/mfrm';
import { schulzeRank } from '../lib/math/socialChoice';
import { buildFairnessReceipt } from '../lib/math/fairnessReceipt';
import { conservativeRating, newSkillRating, updateMultiTeamRatings, type SkillRating } from '../lib/models/ratings';
import { newGlickoRating, glickoUpdate, powerPair, speakerPointDistribution, type GlickoRating, type TeamStanding, type TournamentBallot } from '../lib/tournament';
import { computeBpStandings, computeTwoTeamStandings } from '../lib/tournamentEngine';
import { CalcPopover } from './CalcPopover';
import { CryptoIntegrityPanel } from './CryptoIntegrityPanel';
import {
  Badge, Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList,
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
  Tabs, TabsContent, TabsList, TabsTrigger,
} from './ui';
import {
  ballotsToHtml, ballotsToJson, ballotsToMarkdown, breakPacketToMarkdown, calibrationToMarkdown, copyToClipboard, downloadTextFile,
  feedbackPacketToMarkdown, leaderboardToCsv, leaderboardToMarkdown, type ExportableBallot, type LeaderboardRow,
} from '../lib/exports';
import {
  ballotAuditCsv, buildSpeakerTab, roundResultsCsv, speakerTabCsv, standingsCsv, tabbycatCsvFiles, tabbycatJson,
  type BallotAuditRow, type RoundResultRow, type SpeakerScoreRow, type TabbycatDataset,
} from '../lib/tournamentExport';

type Judge = { id: string; name: string; lockedTeams: string[] };
type CommandState = { checkedIn: string[]; judges: Judge[]; roomJudges: Record<string, string>; speakerScale: 'wsdc' | 'bp' };

const storage = new ResilientStorage({ namespace: 'verdict-tournament', schemaVersion: 1 });

function loadCommand(): CommandState {
  const saved = storage.read<Partial<CommandState>>('command', {}).data;
  return {
    checkedIn: Array.isArray(saved.checkedIn) ? saved.checkedIn.filter((name): name is string => typeof name === 'string') : [],
    judges: Array.isArray(saved.judges) ? saved.judges.filter((judge): judge is Judge => Boolean(judge) && typeof judge.id === 'string' && typeof judge.name === 'string').map(judge => ({ ...judge, lockedTeams: Array.isArray(judge.lockedTeams) ? judge.lockedTeams : [] })).slice(0, 30) : [],
    roomJudges: saved.roomJudges && typeof saved.roomJudges === 'object' ? saved.roomJudges as Record<string, string> : {},
    speakerScale: saved.speakerScale === 'bp' ? 'bp' : 'wsdc',
  };
}

export function TournamentCommandCenter({ teams, standings, ballots }: {
  teams: { id: string; name: string }[];
  standings: TeamStanding[] | null;
  ballots: TournamentBallot[];
}) {
  const [command, setCommand] = useState<CommandState>(loadCommand);
  const [judgeName, setJudgeName] = useState('');
  const [round, setRound] = useState(1);
  const [exportNote, setExportNote] = useState('');

  /** Build and download in one place so a schema error becomes a note, not a crash. */
  function exportText(filename: string, build: () => string, mime = 'text/csv') {
    try {
      const ok = downloadTextFile(filename, build(), mime);
      setExportNote(ok ? `Saved ${filename}` : 'Downloads are unavailable in this browser.');
    } catch (error) {
      setExportNote(error instanceof Error ? error.message : 'The export could not be built.');
    }
  }

  /**
   * The interoperable bundle is lazy-loaded: its XML/CSV writers never enter the
   * room's initial chunk. One click writes the JSON bundle, both machine CSVs
   * and the Calico XML archive.
   */
  async function exportFullBundle(): Promise<void> {
    try {
      const { calicoXml, roundResultsTabbycatCsv, standingsTabbycatCsv, tabbycatBundleJson, validateBundle } = await import('../lib/tabbycatExport');
      const bundleResults = ballots.flatMap((ballot, ballotIndex) =>
        (Array.isArray(ballot.ranks) ? ballot.ranks : []).filter(Boolean).map((team, index) => {
          const score = Number(ballot.speakerPoints?.[team]);
          return {
            round,
            room: ballot.room ?? '',
            judge: ballot.judge ?? `Judge ${ballotIndex + 1}`,
            teamId: team,
            teamName: team,
            position: index === 0 ? 'Government' : 'Opposition',
            rank: index + 1,
            speakerPoints: Number.isFinite(score) ? [score] : [],
            win: index === 0,
          };
        }));
      const bundleStandings = (standings ?? []).map((row, index) => ({
        rank: index + 1, teamId: row.team, teamName: row.name, wins: row.wins, points: row.points, speakerTotal: row.points,
      }));
      const bundle = { tournament: 'Verdict Debate Club', dataset: tabbycatDataset, roundResults: bundleResults, standings: bundleStandings };
      const validation = validateBundle(bundle);
      if (!validation.ok) { setExportNote(validation.errors.slice(0, 3).join(' · ')); return; }
      const files: [string, string, string][] = [
        ['tabbycat-bundle.json', tabbycatBundleJson(bundle), 'application/json'],
        ['round_results.csv', roundResultsTabbycatCsv(bundle.roundResults), 'text/csv'],
        ['standings-tabbycat.csv', standingsTabbycatCsv(bundle.standings), 'text/csv'],
        ['calico-tournament.xml', calicoXml(bundle), 'application/xml'],
      ];
      const saved = files.filter(([name, text, mime]) => downloadTextFile(name, text, mime)).length;
      setExportNote(`Saved ${saved}/${files.length} bundle files`);
    } catch (error) {
      setExportNote(error instanceof Error ? error.message : 'The bundle could not be built.');
    }
  }

  function commit(next: CommandState) {
    setCommand(next);
    storage.write('command', next);
  }

  const checkedIn = new Set(command.checkedIn);
  const pairing = useMemo(() => optimalPairings((standings ?? teams.map(team => ({ team: team.id, name: team.name, wins: 0, points: 0, rankSum: 0, ballots: 0, opponents: [] } as TeamStanding))).map(row => ({
    id: row.name,
    power: row.wins * 100 + row.points,
    propCount: 0,
    oppCount: 0,
    school: '',
  })), { rematches: [] }), [standings, teams]);

  const glicko = useMemo(() => {
    const ratings: Record<string, GlickoRating> = Object.fromEntries(teams.map(team => [team.name, newGlickoRating()]));
    for (const ballot of ballots) {
      const ranks = Array.isArray(ballot?.ranks) ? ballot.ranks.filter(Boolean) : [];
      for (let index = 0; index + 1 < ranks.length; index += 1) {
        const first = ranks[index];
        const second = ranks[index + 1];
        if (!first || !second) continue;
        const a = ratings[first] ?? newGlickoRating();
        const b = ratings[second] ?? newGlickoRating();
        ratings[first] = glickoUpdate(a, [{ opponent: b, score: 1 }]);
        ratings[second] = glickoUpdate(b, [{ opponent: a, score: 0 }]);
      }
    }
    return ratings;
  }, [teams, ballots]);

  const skill = useMemo(() => {
    let ratings: Record<string, SkillRating> = Object.fromEntries(teams.map(team => [team.name, newSkillRating()]));
    for (const ballot of ballots) {
      const ranks = Array.isArray(ballot?.ranks) ? ballot.ranks.filter(Boolean) : [];
      if (ranks.length >= 2) ratings = updateMultiTeamRatings(ratings, ranks);
    }
    return ratings;
  }, [teams, ballots]);

  const btl = useMemo(() => fitBtlSideBias(ballots.flatMap(ballot => {
    const ranks = Array.isArray(ballot?.ranks) ? ballot.ranks.filter(Boolean) : [];
    if (ranks.length < 2) return [];
    return [{ prop: ranks[0], opp: ranks[1], winner: 'prop' as const }];
  })), [ballots]);

  const mfrm = useMemo(() => estimateFacets(ballots.flatMap((ballot, index) => Object.entries(ballot.speakerPoints ?? {}).map(([speaker, score]) => ({ judge: ballot.judge ?? `Judge ${index + 1}`, speaker, score }))), { iterations: 80 }), [ballots]);
  const distribution = useMemo(() => speakerPointDistribution(ballots), [ballots]);
  const nextSwiss = useMemo(() => powerPair(standings ?? [], { round: round + 1 }), [standings, round]);
  const swissEngine = useMemo(() => swissPair((standings ?? teams.map(team => ({ team: team.id, name: team.name, wins: 0, points: 0, rankSum: 0, ballots: 0, opponents: [] } as TeamStanding))).map(row => ({
    id: row.name,
    points: row.wins,
    pastOpponents: row.opponents,
  })), { exactLimit: 20 }), [standings, teams]);

  // BP rooms are rank-ordered ballots; 2-team formats are the same ballot read
  // as prop/opp. Both tables share the deterministic tie-break chain.
  const bpStandings = useMemo(() => computeBpStandings(ballots.map((ballot, index) => ({
    round: Math.max(1, Math.round(Number(ballot.round) || round)),
    room: ballot.room ?? index + 1,
    teams: (Array.isArray(ballot.ranks) ? ballot.ranks : []).filter(Boolean).map((team, rank) => ({
      team,
      rank: rank + 1,
      speakerPoints: Number.isFinite(Number(ballot.speakerPoints?.[team])) ? [Number(ballot.speakerPoints?.[team])] : [],
    })),
  }))), [ballots, round]);
  const twoTeamStandings = useMemo(() => computeTwoTeamStandings(teams.map(team => team.id), ballots.flatMap(ballot => {
    const ranks = (Array.isArray(ballot.ranks) ? ballot.ranks : []).filter(Boolean);
    if (ranks.length < 2) return [];
    const roundNumber = Math.max(1, Math.round(Number(ballot.round) || round));
    const points = (team: string) => {
      const value = Number(ballot.speakerPoints?.[team]);
      return Number.isFinite(value) ? value : 0;
    };
    return [
      { round: roundNumber, team: ranks[0], opponent: ranks[1], side: 'prop' as const, won: true, speakerPoints: points(ranks[0]) },
      { round: roundNumber, team: ranks[1], opponent: ranks[0], side: 'opp' as const, won: false, speakerPoints: points(ranks[1]) },
    ];
  })), [teams, ballots, round]);

  function toggleCheckIn(name: string) {
    commit({ ...command, checkedIn: checkedIn.has(name) ? command.checkedIn.filter(item => item !== name) : [...command.checkedIn, name] });
  }

  function addJudge() {
    const name = judgeName.trim().slice(0, 60);
    if (!name || command.judges.some(judge => judge.name === name)) return;
    commit({ ...command, judges: [...command.judges, { id: `judge-${Date.now()}`, name, lockedTeams: [] }] });
    setJudgeName('');
  }

  function toggleLock(judgeId: string, team: string) {
    commit({ ...command, judges: command.judges.map(judge => judge.id === judgeId ? { ...judge, lockedTeams: judge.lockedTeams.includes(team) ? judge.lockedTeams.filter(item => item !== team) : [...judge.lockedTeams, team] } : judge) });
  }

  function assignJudge(room: string, judgeId: string) {
    commit({ ...command, roomJudges: { ...command.roomJudges, [room]: judgeId } });
  }

  function conflictFor(pairIndex: number, judgeId: string): string | null {
    const judge = command.judges.find(item => item.id === judgeId);
    const pairingTeams = pairing.pairings[pairIndex] ?? [];
    const conflict = pairingTeams.find(team => judge?.lockedTeams.includes(team));
    return conflict ? `Conflict: ${judge?.name} is locked from ${conflict}.` : null;
  }

  const boardTeams = standings?.map(row => row.name) ?? teams.map(team => team.name);

  const fairnessCalibration = useMemo(() => {
    const responses = ballots.flatMap(ballot => {
      const ranks = (ballot.ranks ?? []).filter(Boolean);
      return ranks.flatMap((team, index) => {
        const score = Number(ballot.speakerPoints?.[team]);
        if (!Number.isFinite(score)) return [];
        return [{ speaker: team, judge: ballot.judge ?? 'Panel', criterion: 'speaker', side: index === 0 ? 'prop' as const : 'opp' as const, score }];
      });
    });
    return responses.length >= 3 ? fitMfrm(responses) : null;
  }, [ballots]);

  const election = useMemo(() => schulzeRank(
    ballots.map(ballot => (ballot.ranks ?? []).filter(Boolean)),
    boardTeams,
  ), [ballots, boardTeams]);

  const fairnessReceipt = useMemo(() => {
    const first = election.ranking[0];
    const seat = first ? boardTeams.indexOf(first) : -1;
    const severity = fairnessCalibration?.judges[0]?.measure ?? 0;
    return buildFairnessReceipt({
      criteria: seat >= 0 ? [{ id: first ?? 'speaker', raw: Math.max(0, 100 - seat * 10), weight: 1, maxScore: 100 }] : [],
      judgeSeverity: severity,
      winProbability: first && election.candidates.length > 1 ? 1 - (election.ranking.indexOf(first) / election.candidates.length) : 0.5,
      outcome: first ? 1 : 0,
    });
  }, [election, fairnessCalibration, boardTeams]);

  const leaderboard = boardTeams.map(name => {
    const rating = glicko[name] ?? newGlickoRating();
    const skillRating = skill[name] ?? newSkillRating();
    return { name, glicko: rating, skill: skillRating, conservative: conservativeRating(skillRating) };
  }).sort((left, right) => right.conservative - left.conservative);

  const cryptoRooms = pairing.pairings.map((pair, index) => {
    const sides = assignSides({ id: pair[0], power: 0 }, { id: pair[1], power: 0 });
    const judgeId = command.roomJudges[String(index + 1)] ?? '';
    return { room: index + 1, proposition: sides.proposition, opposition: sides.opposition, judge: command.judges.find(judge => judge.id === judgeId)?.name ?? 'Unassigned' };
  });

  const exportBallots: ExportableBallot[] = pairing.pairings.map((pair, pairIndex) => {
    const sides = assignSides({ id: pair[0], power: 0 }, { id: pair[1], power: 0 });
    const judge = command.judges.find(item => item.id === command.roomJudges[String(pairIndex + 1)]);
    return { room: pairIndex + 1, judge: judge?.name ?? 'Unassigned', round, proposition: sides.proposition, opposition: sides.opposition, scores: [], rfd: '' };
  });
  const leaderboardRows: LeaderboardRow[] = boardTeams.map(name => {
    const rating = glicko[name] ?? newGlickoRating();
    const standing = standings?.find(row => row.name === name);
    return { team: name, rating: rating.rating, deviation: rating.deviation, wins: standing?.wins ?? 0, losses: 0, draws: 0 };
  });

  // ---- Standards exports (RFC-4180 CSV + Tabbycat import tables) ------------
  const speakerScores: SpeakerScoreRow[] = ballots.flatMap(ballot =>
    Object.entries(ballot.speakerPoints ?? {}).map(([speaker, points]) => ({ speaker, team: '', points, round, judge: ballot.judge ?? '' })));
  const speakerTab = buildSpeakerTab(speakerScores);
  const roundResultRows: RoundResultRow[] = pairing.pairings.flatMap((pair, index) => {
    const sides = assignSides({ id: pair[0], power: 0 }, { id: pair[1], power: 0 });
    const judge = command.judges.find(judge => judge.id === command.roomJudges[String(index + 1)])?.name ?? '';
    return [
      { round, room: index + 1, teamId: sides.proposition, team: sides.proposition, position: 'Government', judge, opponent: sides.opposition },
      { round, room: index + 1, teamId: sides.opposition, team: sides.opposition, position: 'Opposition', judge, opponent: sides.proposition },
    ];
  });
  const auditRows: BallotAuditRow[] = ballots.flatMap((ballot, ballotIndex) =>
    (Array.isArray(ballot.ranks) ? ballot.ranks : []).map((team, index) => ({
      round,
      room: '',
      judge: ballot.judge ?? `Judge ${ballotIndex + 1}`,
      ballotId: `ballot-${ballotIndex + 1}`,
      teamId: team,
      team,
      rank: index + 1,
      speakerPoints: ballot.speakerPoints?.[team],
    })));
  const tabbycatDataset: TabbycatDataset = {
    tournament: 'Verdict Debate Club',
    teams: teams.map(team => ({ reference: team.name })),
    adjudicators: command.judges.map(judge => ({ name: judge.name, team_conflicts: judge.lockedTeams })),
    venues: pairing.pairings.map((_, index) => ({ name: `Room ${index + 1}` })),
  };

  return <section className="surface tournament-command" aria-labelledby="tournamentCommandTitle">
    <div className="surface-heading"><div><p className="eyebrow">COMMAND CENTER</p><h2 id="tournamentCommandTitle">Run the tournament, not just the table.</h2><p>Check-ins, judge assignment with conflict locks, calibrated speaker scales, Glicko-2, TrueSkill and side-bias audits, sealed-motion integrity and printable ballots - saved in this browser.</p></div>
      <Badge tone="brand"><ShieldCheck size={11} /> {checkedIn.size}/{boardTeams.length} checked in</Badge>
    </div>

    <Tabs defaultValue="operations">
      <TabsList className="command-tabs" aria-label="Command center sections">
        <TabsTrigger value="operations"><Gavel size={12} /> Operations <small>{checkedIn.size}</small></TabsTrigger>
        <TabsTrigger value="calibration"><Scale size={12} /> Calibration</TabsTrigger>
        <TabsTrigger value="leaderboard"><Trophy size={12} /> Leaderboard</TabsTrigger>
        <TabsTrigger value="integrity"><ShieldCheck size={12} /> Integrity</TabsTrigger>
      </TabsList>

      <TabsContent value="operations">
        <div className="command-grid">
          <section className="command-block">
            <h3>Check-ins</h3>
            <Command className="command-checkin-search">
              <CommandInput placeholder="Find a team to check in…" />
              <CommandList>
                <CommandEmpty>No team matches that name.</CommandEmpty>
                <CommandGroup heading={`${checkedIn.size}/${boardTeams.length} checked in`}>
                  {boardTeams.map(name => <CommandItem key={name} value={name} onSelect={() => toggleCheckIn(name)}>
                    {checkedIn.has(name) ? <CheckSquare size={14} /> : <Square size={14} />}
                    <span>{name}</span>
                    {checkedIn.has(name) && <Badge tone="success">in</Badge>}
                  </CommandItem>)}
                </CommandGroup>
              </CommandList>
            </Command>
          </section>

          <section className="command-block">
            <h3>Judges &amp; conflict locks</h3>
            <form className="command-form" onSubmit={event => { event.preventDefault(); addJudge(); }}>
              <input value={judgeName} onChange={event => setJudgeName(event.target.value)} placeholder="Judge name" maxLength={60} aria-label="Judge name" />
              <button className="button secondary" type="submit" disabled={!judgeName.trim()}>Add judge</button>
            </form>
            <div className="command-judges">{command.judges.length ? command.judges.map(judge => <article key={judge.id}>
              <header><b>{judge.name}</b><button type="button" className="quiet-link" onClick={() => commit({ ...command, judges: command.judges.filter(item => item.id !== judge.id) })}>Remove</button></header>
              <div className="command-locks">{boardTeams.slice(0, 10).map(team => <button type="button" key={team} className={judge.lockedTeams.includes(team) ? 'locked' : ''} aria-pressed={judge.lockedTeams.includes(team)} onClick={() => toggleLock(judge.id, team)}>{team}</button>)}</div>
            </article>) : <p className="command-empty">No judges yet.</p>}</div>
          </section>

          <section className="command-block">
            <h3>Room assignment</h3>
            <label className="field command-round">Round<input type="number" min={1} max={12} value={round} onChange={event => setRound(Math.max(1, Math.min(12, Number(event.target.value) || 1)))} /></label>
            <div className="command-rooms">{pairing.pairings.length ? pairing.pairings.map((pair, pairIndex) => {
              const room = String(pairIndex + 1);
              const judgeId = command.roomJudges[room] ?? '';
              const conflict = judgeId ? conflictFor(pairIndex, judgeId) : null;
              const sides = assignSides({ id: pair[0], power: 0 }, { id: pair[1], power: 0 });
              return <article key={room} className={`command-room ${conflict ? 'conflict' : ''}`}>
                <header><b>Room {room}</b><span>{sides.proposition} <Badge tone="brand">Prop</Badge> vs {sides.opposition} <Badge tone="warning">Opp</Badge></span></header>
                <select value={judgeId} onChange={event => assignJudge(room, event.target.value)} aria-label={`Judge for room ${room}`}>
                  <option value="">Unassigned</option>
                  {command.judges.map(judge => <option key={judge.id} value={judge.id}>{judge.name}</option>)}
                </select>
                {conflict && <small className="command-conflict">{conflict}</small>}
              </article>;
            }) : <p className="command-empty">Tabulate standings to generate rooms.</p>}</div>
            {pairing.bye && <p className="command-empty">Bye: {pairing.bye}</p>}
          </section>
        </div>
      </TabsContent>

      <TabsContent value="calibration">
        <div className="command-grid">
          <section className="command-block">
            <h3>Live tab &amp; calibration</h3>
            <div className="command-scale" role="group" aria-label="Speaker scale">
              <button type="button" className={command.speakerScale === 'wsdc' ? 'selected' : ''} onClick={() => commit({ ...command, speakerScale: 'wsdc' })}>WSDC 60-80</button>
              <button type="button" className={command.speakerScale === 'bp' ? 'selected' : ''} onClick={() => commit({ ...command, speakerScale: 'bp' })}>BP 50-100</button>
            </div>
            <Table aria-label="Live tab">
              <TableHeader><TableRow><TableHead>Team</TableHead><TableHead className="numeric">Glicko-2</TableHead><TableHead className="numeric">RD</TableHead></TableRow></TableHeader>
              <TableBody>{boardTeams.map(name => <TableRow key={name}><TableCell>{name}</TableCell><TableCell className="numeric">{Math.round((glicko[name] ?? newGlickoRating()).rating)}</TableCell><TableCell className="numeric">±{Math.round((glicko[name] ?? newGlickoRating()).deviation)}</TableCell></TableRow>)}</TableBody>
            </Table>
            <p className={`command-verdict ${btl.balanced ? 'balanced' : 'flagged'}`}><Badge tone={btl.balanced ? 'success' : 'danger'}>{btl.balanced ? 'Balanced' : 'Side bias'}</Badge> {btl.verdict} {btl.matches} decisive ballot{btl.matches === 1 ? '' : 's'} · prop win rate {Math.round(btl.propWinRate * 100)}%.</p>
            <Table aria-label="Judge calibration">
              <TableHeader><TableRow><TableHead>Judge</TableHead><TableHead className="numeric">Severity</TableHead><TableHead>Fit</TableHead></TableRow></TableHeader>
              <TableBody>{Object.entries(mfrm.judgeSeverity).slice(0, 8).map(([judge, severity]) => <TableRow key={judge}><TableCell>{judge}</TableCell><TableCell className="numeric">{severity > 0 ? '+' : ''}{severity}</TableCell><TableCell><Badge tone="muted">{mfrm.fit[judge]?.interpretation ?? 'consistent'}</Badge></TableCell></TableRow>)}</TableBody>
            </Table>
            <CalcPopover formula="P(prop wins) = sigmoid(γ + θ_prop − θ_opp) · severity = mean(score − ability)" title="How the tab is calculated">Glicko-2 updates each team after every ranked ballot. The Bradley-Terry-Luce fit estimates a proposition side bias γ; MFRM separates judge severity from speaker ability so awards are not skewed by an easy panel.</CalcPopover>

            <h4>Fairness calibration <Badge tone="muted">MFRM</Badge></h4>
            {fairnessCalibration ? <Table aria-label="Judge severity calibration">
              <TableHeader><TableRow><TableHead>Judge</TableHead><TableHead className="numeric">Severity</TableHead><TableHead>95% CI</TableHead><TableHead className="numeric">n</TableHead></TableRow></TableHeader>
              <TableBody>{fairnessCalibration.judges.map(judge => <TableRow key={judge.id}>
                <TableCell>{judge.id}</TableCell>
                <TableCell className="numeric">{judge.measure > 0 ? '+' : ''}{judge.measure}</TableCell>
                <TableCell>{judge.ci95[0]} … {judge.ci95[1]}</TableCell>
                <TableCell className="numeric">{judge.responses}</TableCell>
              </TableRow>)}</TableBody>
            </Table> : <p className="command-empty">Add speaker points to at least three ranked entries to estimate judge severity.</p>}
            <p className="command-empty">Positive severity = a harsher judge. The calibrated score adds it back, so a harsh panel never lowers a student’s fair score.</p>

            <h4>Schulze beatpath ranking</h4>
            {election.candidates.length ? <Table aria-label="Schulze beatpath ranking">
              <TableHeader><TableRow><TableHead>#</TableHead><TableHead>Candidate</TableHead><TableHead className="numeric">Beatpath wins</TableHead></TableRow></TableHeader>
              <TableBody>{election.ranking.map((name, index) => <TableRow key={name}>
                <TableCell className="numeric">{index + 1}</TableCell>
                <TableCell>{name}{election.condorcetWinner === name && <> <Badge tone="success">Condorcet</Badge></>}</TableCell>
                <TableCell className="numeric">{election.wins[name] ?? 0}</TableCell>
              </TableRow>)}</TableBody>
            </Table> : <p className="command-empty">Paste ranked ballots to compute the beatpath table.</p>}
            {election.tied.length > 0 && <p className="command-empty">True ties: {election.tied.map(([first, second]) => `${first} = ${second}`).join(', ')}</p>}

            <h4>Fairness receipt <Badge tone={fairnessReceipt.coi.clean ? 'success' : 'danger'}>{fairnessReceipt.coi.clean ? 'COI clean' : 'Review'}</Badge></h4>
            {fairnessReceipt.narrative.map(line => <p key={line} className="command-empty">{line}</p>)}
          </section>
        </div>
      </TabsContent>

      <TabsContent value="leaderboard">
        <section className="command-block">
          <h3>Glicko-2 &amp; TrueSkill leaderboard</h3>
          <p className="command-empty">Glicko-2 is the 1v1 engine; the TrueSkill-style column is a Plackett-Luce update that ranks four-team BP rooms properly.</p>
          <Table aria-label="Combined leaderboard">
            <TableHeader><TableRow><TableHead>#</TableHead><TableHead>Team</TableHead><TableHead className="numeric">Glicko-2</TableHead><TableHead className="numeric">RD</TableHead><TableHead className="numeric">μ</TableHead><TableHead className="numeric">σ</TableHead><TableHead className="numeric">Conservative</TableHead></TableRow></TableHeader>
            <TableBody>{leaderboard.map((row, index) => <TableRow key={row.name}>
              <TableCell className="numeric">{index + 1}</TableCell>
              <TableCell>{row.name}</TableCell>
              <TableCell className="numeric">{Math.round(row.glicko.rating)}</TableCell>
              <TableCell className="numeric">±{Math.round(row.glicko.deviation)}</TableCell>
              <TableCell className="numeric">{row.skill.mu}</TableCell>
              <TableCell className="numeric">{row.skill.sigma}</TableCell>
              <TableCell className="numeric">{row.conservative}</TableCell>
            </TableRow>)}</TableBody>
          </Table>
          <CalcPopover formula="display = μ − 3σ · update = gradient of the Plackett-Luce likelihood" title="How TrueSkill-style ratings work">Each room treats the rank order as a Plackett-Luce outcome; the winner's probability mass is subtracted from the field, scaled by each team's uncertainty, and σ shrinks as evidence accumulates. The conservative display rating keeps a lucky round from inflating a rank.</CalcPopover>

          <h4>BP power table <Badge tone="muted">3 · 2 · 1 · 0</Badge></h4>
          {bpStandings.length ? <Table aria-label="British Parliamentary standings">
            <TableHeader><TableRow><TableHead>#</TableHead><TableHead>Team</TableHead><TableHead className="numeric">Points</TableHead><TableHead className="numeric">Trimmed</TableHead><TableHead className="numeric">Speakers</TableHead><TableHead className="numeric">1st</TableHead></TableRow></TableHeader>
            <TableBody>{bpStandings.slice(0, 12).map(row => <TableRow key={row.team}>
              <TableCell className="numeric">{row.rank}</TableCell>
              <TableCell>{row.team}</TableCell>
              <TableCell className="numeric">{row.teamPoints}</TableCell>
              <TableCell className="numeric">{row.trimmedMean.toFixed(1)}</TableCell>
              <TableCell className="numeric">{row.speakerTotal}</TableCell>
              <TableCell className="numeric">{row.firsts}</TableCell>
            </TableRow>)}</TableBody>
          </Table> : <p className="command-empty">Rank four-team rooms to build the BP table.</p>}

          <h4>Two-team Swiss table <Badge tone="muted">Buchholz</Badge></h4>
          {twoTeamStandings.length ? <Table aria-label="Two-team Swiss standings">
            <TableHeader><TableRow><TableHead>#</TableHead><TableHead>Team</TableHead><TableHead className="numeric">Wins</TableHead><TableHead className="numeric">Speakers</TableHead><TableHead className="numeric">Buchholz</TableHead><TableHead>Record</TableHead></TableRow></TableHeader>
            <TableBody>{twoTeamStandings.slice(0, 12).map((row, index) => <TableRow key={row.team}>
              <TableCell className="numeric">{index + 1}</TableCell>
              <TableCell>{row.team}</TableCell>
              <TableCell className="numeric">{row.wins}</TableCell>
              <TableCell className="numeric">{row.speakerTotal}</TableCell>
              <TableCell className="numeric">{row.buchholz}</TableCell>
              <TableCell>{row.sideBalance.prop}P–{row.sideBalance.opp}O</TableCell>
            </TableRow>)}</TableBody>
          </Table> : <p className="command-empty">Enter at least two ranked teams on a ballot to build the Swiss table.</p>}

          <div className="command-analytics">
            <h4>Speaker-point distribution</h4>
            {distribution.length ? <div className="command-histogram" role="img" aria-label="Speaker-point distribution">
              {distribution.map(band => <div key={band.label} className="command-histogram-bar">
                <span className="command-histogram-count">{band.count}</span>
                <i style={{ height: `${Math.max(4, Math.round((band.count / Math.max(1, ...distribution.map(item => item.count))) * 100))}%` }} />
                <small>{band.label}</small>
              </div>)}
            </div> : <p className="command-empty">No speaker points recorded yet - paste ballots with speaker points to see the curve.</p>}
            <CalcPopover formula="band = ⌊points ÷ w⌋ · w · height = count ÷ max(count)" title="How the distribution is drawn">Every speaker point on every ballot is counted into fixed-width bands; the bar height is that band's count relative to the tallest band, so the shape of the curve stays readable at any field size.</CalcPopover>

            <h4>Next Swiss round <Badge tone="muted">round {nextSwiss.round}</Badge></h4>
            {nextSwiss.pairings.length ? <Table aria-label="Next Swiss pairings">
              <TableHeader><TableRow><TableHead>Room</TableHead><TableHead>Government</TableHead><TableHead>Opposition</TableHead></TableRow></TableHeader>
              <TableBody>{nextSwiss.pairings.map(pair => <TableRow key={pair.room}>
                <TableCell className="numeric">{pair.room}</TableCell>
                <TableCell>{pair.government}</TableCell>
                <TableCell>{pair.opposition}</TableCell>
              </TableRow>)}</TableBody>
            </Table> : <p className="command-empty">Tabulate standings to project the next round.</p>}
            {nextSwiss.bye && <p className="command-empty">Bye: {nextSwiss.bye}</p>}

            <h4>Swiss pairing engine <Badge tone={swissEngine.optimal ? 'success' : 'warning'}>{swissEngine.optimal ? 'proven minimum' : 'strong local optimum'}</Badge></h4>
            <p className="command-empty">Minimum-weight matching over bracket points, side history and repeat matchups ({swissEngine.method === 'exact' ? 'exact bitmask search' : 'Edmonds blossom + 2-opt'}).</p>
            {swissEngine.pairs.length ? <Table aria-label="Swiss engine pairings">
              <TableHeader><TableRow><TableHead>Board</TableHead><TableHead>Proposition</TableHead><TableHead>Opposition</TableHead><TableHead className="numeric">Cost</TableHead></TableRow></TableHeader>
              <TableBody>{swissEngine.pairs.map((pair, index) => <TableRow key={`${pair.prop}-${pair.opp}`}>
                <TableCell className="numeric">{index + 1}</TableCell>
                <TableCell>{pair.prop}</TableCell>
                <TableCell>{pair.opp}</TableCell>
                <TableCell className="numeric">{Math.round(pair.cost * 10) / 10}</TableCell>
              </TableRow>)}</TableBody>
            </Table> : <p className="command-empty">Add at least two teams to pair the field.</p>}
            {swissEngine.bye && <p className="command-empty">Bye: {swissEngine.bye}</p>}
            {swissEngine.warnings.map(warning => <p key={warning} className="command-empty">{warning}</p>)}

            <div className="command-print-actions">
              <button type="button" className="button secondary" onClick={() => downloadTextFile('break-packet.md', breakPacketToMarkdown(standings ?? [], { tournament: 'Verdict Debate Club', round, breakSize: 8 }), 'text/markdown')}>Break packet · Markdown</button>
              <button type="button" className="button secondary" onClick={() => downloadTextFile('adjudicator-feedback.md', feedbackPacketToMarkdown(mfrm, { tournament: 'Verdict Debate Club' }), 'text/markdown')}>Feedback packet · Markdown</button>
            </div>
            <CalcPopover formula="break = rank by wins → points → rankSum → name · feedback = MFRM severity + infit/outfit" title="How the packets are built">The break packet ranks every team with the same tie-breaks as the tab and marks the break line and bubble team. The feedback packet reads the MFRM fit: severity shows leniency, infit/outfit above 1.5 flags an inconsistent judge, and each row carries a one-line coaching note.</CalcPopover>
          </div>

          <section className="command-block">
            <h3>Standards exports</h3>
            <p className="command-empty">Spreadsheet CSVs are RFC-4180 with a UTF-8 BOM and OWASP formula-injection neutralisation. Tabbycat tables keep names byte-identical for its importer.</p>
            <div className="command-print-actions">
              <button type="button" className="button secondary" onClick={() => exportText('standings.csv', () => standingsCsv(standings ?? [], { bom: true }))}>Standings · CSV</button>
              <button type="button" className="button secondary" onClick={() => exportText('speaker-tab.csv', () => speakerTabCsv(speakerTab, { bom: true }))}>Speaker tab · CSV</button>
              <button type="button" className="button secondary" onClick={() => exportText(`round-${round}-results.csv`, () => roundResultsCsv(roundResultRows, { bom: true }))}>Round results · CSV</button>
              <button type="button" className="button secondary" onClick={() => exportText(`round-${round}-ballot-audit.csv`, () => ballotAuditCsv(auditRows, { bom: true }))}>Ballot audit · CSV</button>
            </div>
            <div className="command-print-actions">
              <button type="button" className="button secondary" onClick={() => exportText('tabbycat-import.json', () => tabbycatJson(tabbycatDataset), 'application/json')}>Tabbycat · JSON</button>
              <button type="button" className="button secondary" onClick={() => exportText('tabbycat-teams.csv', () => tabbycatCsvFiles(tabbycatDataset).teams)}>Tabbycat · teams</button>
              <button type="button" className="button secondary" onClick={() => exportText('tabbycat-speakers.csv', () => tabbycatCsvFiles(tabbycatDataset).speakers)}>Tabbycat · speakers</button>
              <button type="button" className="button secondary" onClick={() => exportText('tabbycat-adjudicators.csv', () => tabbycatCsvFiles(tabbycatDataset).adjudicators)}>Tabbycat · adjudicators</button>
              <button type="button" className="button secondary" onClick={() => exportText('tabbycat-venues.csv', () => tabbycatCsvFiles(tabbycatDataset).venues)}>Tabbycat · venues</button>
              <button type="button" className="button secondary" onClick={() => void exportFullBundle()}>Tabbycat/Calico · full bundle</button>
            </div>
            {exportNote && <p className="command-empty" role="status">{exportNote}</p>}
          </section>
        </section>
      </TabsContent>

      <TabsContent value="integrity">
        <CryptoIntegrityPanel rooms={cryptoRooms} judges={command.judges.map(judge => judge.name)} round={round} />
      </TabsContent>
    </Tabs>

    <div className="command-print-actions">
      <button type="button" className="button secondary" onClick={() => window.print()}><Printer size={14} />Print ballots (PDF)</button>
      <button type="button" className="button secondary" onClick={() => downloadTextFile(`round-${round}-ballots.md`, ballotsToMarkdown(exportBallots, { tournament: 'Verdict Debate Club', round, speakerScale: command.speakerScale }), 'text/markdown')}>Ballots · Markdown</button>
      <button type="button" className="button secondary" onClick={() => downloadTextFile(`round-${round}-ballots.json`, ballotsToJson(exportBallots, { tournament: 'Verdict Debate Club', round, speakerScale: command.speakerScale }), 'application/json')}>Ballots · JSON</button>
      <button type="button" className="button secondary" onClick={() => downloadTextFile(`round-${round}-ballots.html`, ballotsToHtml(exportBallots, { tournament: 'Verdict Debate Club', round, speakerScale: command.speakerScale }), 'text/html')}>Ballots · HTML</button>
      <button type="button" className="button secondary" onClick={() => void copyToClipboard(ballotsToMarkdown(exportBallots, { tournament: 'Verdict Debate Club', round, speakerScale: command.speakerScale }))}>Copy shareable ballot</button>
      <button type="button" className="button secondary" onClick={() => downloadTextFile('judge-calibration.md', calibrationToMarkdown(mfrm), 'text/markdown')}>Calibration · Markdown</button>
      <button type="button" className="button secondary" onClick={() => downloadTextFile('club-leaderboard.md', leaderboardToMarkdown(leaderboardRows), 'text/markdown')}>Leaderboard · Markdown</button>
      <button type="button" className="button secondary" onClick={() => downloadTextFile('club-leaderboard.csv', leaderboardToCsv(leaderboardRows), 'text/csv')}>Leaderboard · CSV</button>
      <span className="muted-inline">Exports use the {command.speakerScale === 'wsdc' ? '60-80' : '50-100'} speaker scale and this round&apos;s rooms.</span>
    </div>

    <section className="command-ballots printable" aria-label="Printable ballots">
      <h3>Round {round} · Adjudicator ballots</h3>
      {pairing.pairings.map((pair, pairIndex) => {
        const room = String(pairIndex + 1);
        const judge = command.judges.find(item => item.id === command.roomJudges[room]);
        const sides = assignSides({ id: pair[0], power: 0 }, { id: pair[1], power: 0 });
        return <article className="command-ballot" key={room}>
          <header><b>Room {room}</b><span>Judge: {judge?.name ?? '____________'}</span><span>Round {round}</span></header>
          <p className="command-ballot-motion">Motion: ________________________________________________</p>
          <div className="command-ballot-teams"><div><b>{sides.proposition}</b><span>Proposition</span></div><div><b>{sides.opposition}</b><span>Opposition</span></div></div>
          <div className="command-ballot-table-wrap">
            <table className="command-ballot-table">
              <thead><tr><th>Speaker</th><th>Content / Matter</th><th>Style / Manner</th><th>Strategy / Method</th><th>Total {command.speakerScale === 'wsdc' ? '(60-80)' : '(50-100)'}</th></tr></thead>
              <tbody>{[1, 2, 3].map(speaker => <tr key={speaker}><td>{speaker}. ________________</td><td /><td /><td /><td /></tr>)}</tbody>
            </table>
          </div>
          <p className="command-ballot-comments">Reason for decision (RFD):</p>
          <div className="command-ballot-lines"><span /><span /><span /></div>
          <p className="command-ballot-comments">Best speaker: ____________ · Team points: Prop ____ · Opp ____ · Signature: ____________</p>
        </article>;
      })}
    </section>
  </section>;
}
