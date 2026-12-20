import { useMemo, useState } from 'react';
import { ResilientStorage } from '../lib/resilientStorage';
import { fitBtlSideBias } from '../lib/models/btl';
import { estimateFacets } from '../lib/models/mfrm';
import { optimalPairings, assignSides } from '../lib/models/pairing';
import { newGlickoRating, glickoUpdate, type GlickoRating, type TeamStanding, type TournamentBallot } from '../lib/tournament';
import { CalcPopover } from './CalcPopover';
import {
  ballotsToHtml, ballotsToJson, ballotsToMarkdown, calibrationToMarkdown, copyToClipboard, downloadTextFile,
  leaderboardToCsv, leaderboardToMarkdown, type ExportableBallot, type LeaderboardRow,
} from '../lib/exports';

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

  const btl = useMemo(() => fitBtlSideBias(ballots.flatMap(ballot => {
    const ranks = Array.isArray(ballot?.ranks) ? ballot.ranks.filter(Boolean) : [];
    if (ranks.length < 2) return [];
    return [{ prop: ranks[0], opp: ranks[1], winner: 'prop' as const }];
  })), [ballots]);

  const mfrm = useMemo(() => estimateFacets(ballots.flatMap((ballot, index) => Object.entries(ballot.speakerPoints ?? {}).map(([speaker, score]) => ({ judge: ballot.judge ?? `Judge ${index + 1}`, speaker, score }))), { iterations: 80 }), [ballots]);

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

  const exportBallots: ExportableBallot[] = pairing.pairings.map((teams_, pairIndex) => {
    const sides = assignSides({ id: teams_[0], power: 0 }, { id: teams_[1], power: 0 });
    const judge = command.judges.find(item => item.id === command.roomJudges[String(pairIndex + 1)]);
    return { room: pairIndex + 1, judge: judge?.name ?? 'Unassigned', round, proposition: sides.proposition, opposition: sides.opposition, scores: [], rfd: '' };
  });
  const leaderboardRows: LeaderboardRow[] = boardTeams.map(name => {
    const rating = glicko[name] ?? newGlickoRating();
    const standing = standings?.find(row => row.name === name);
    return { team: name, rating: rating.rating, deviation: rating.deviation, wins: standing?.wins ?? 0, losses: 0, draws: 0 };
  });

  return <section className="surface tournament-command" aria-labelledby="tournamentCommandTitle">
    <div className="surface-heading"><div><p className="eyebrow">COMMAND CENTER</p><h2 id="tournamentCommandTitle">Run the tournament, not just the table.</h2><p>Check-ins, judge assignment with conflict locks, calibrated speaker scales, Glicko-2 and side-bias audits, and printable ballots - saved in this browser.</p></div>
      <span className="arena-badge">{checkedIn.size}/{boardTeams.length} checked in</span>
    </div>

    <div className="command-grid">
      <section className="command-block">
        <h3>Check-ins</h3>
        <div className="command-checkins">{boardTeams.map(name => <label key={name} className={`command-checkin ${checkedIn.has(name) ? 'checked' : ''}`}>
          <input type="checkbox" checked={checkedIn.has(name)} onChange={() => toggleCheckIn(name)} />{name}
        </label>)}</div>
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
        <div className="command-rooms">{pairing.pairings.length ? pairing.pairings.map((teams_, pairIndex) => {
          const room = String(pairIndex + 1);
          const judgeId = command.roomJudges[room] ?? '';
          const conflict = judgeId ? conflictFor(pairIndex, judgeId) : null;
          const sides = assignSides(
            { id: teams_[0], power: 0 }, { id: teams_[1], power: 0 },
          );
          return <article key={room} className={`command-room ${conflict ? 'conflict' : ''}`}>
            <header><b>Room {room}</b><span>{sides.proposition} (Prop) vs {sides.opposition} (Opp)</span></header>
            <select value={judgeId} onChange={event => assignJudge(room, event.target.value)} aria-label={`Judge for room ${room}`}>
              <option value="">Unassigned</option>
              {command.judges.map(judge => <option key={judge.id} value={judge.id}>{judge.name}</option>)}
            </select>
            {conflict && <small className="command-conflict">{conflict}</small>}
          </article>;
        }) : <p className="command-empty">Tabulate standings to generate rooms.</p>}</div>
        {pairing.bye && <p className="command-empty">Bye: {pairing.bye}</p>}
      </section>

      <section className="command-block">
        <h3>Live tab &amp; calibration</h3>
        <div className="command-scale" role="group" aria-label="Speaker scale">
          <button type="button" className={command.speakerScale === 'wsdc' ? 'selected' : ''} onClick={() => commit({ ...command, speakerScale: 'wsdc' })}>WSDC 60-80</button>
          <button type="button" className={command.speakerScale === 'bp' ? 'selected' : ''} onClick={() => commit({ ...command, speakerScale: 'bp' })}>BP 50-100</button>
        </div>
        <div className="command-table" role="table" aria-label="Live tab">
          <div role="row" className="head"><span>Team</span><span>Glicko-2</span><span>RD</span></div>
          {boardTeams.map(name => <div role="row" key={name}><span>{name}</span><span>{Math.round((glicko[name] ?? newGlickoRating()).rating)}</span><span>Â±{Math.round((glicko[name] ?? newGlickoRating()).deviation)}</span></div>)}
        </div>
        <p className={`command-verdict ${btl.balanced ? 'balanced' : 'flagged'}`}>{btl.verdict} {btl.matches} decisive ballot{btl.matches === 1 ? '' : 's'} Â· prop win rate {Math.round(btl.propWinRate * 100)}%.</p>
        <div className="command-table" role="table" aria-label="Judge calibration">
          <div role="row" className="head"><span>Judge</span><span>Severity</span><span>Fit</span></div>
          {Object.entries(mfrm.judgeSeverity).slice(0, 8).map(([judge, severity]) => <div role="row" key={judge}><span>{judge}</span><span>{severity > 0 ? '+' : ''}{severity}</span><span>{mfrm.fit[judge]?.interpretation ?? 'consistent'}</span></div>)}
        </div>
        <CalcPopover formula="P(prop wins) = sigmoid(Î³ + Î¸_prop âˆ’ Î¸_opp) Â· severity = mean(score âˆ’ ability)" title="How the tab is calculated">Glicko-2 updates each team after every ranked ballot. The Bradley-Terry-Luce fit estimates a proposition side bias Î³; MFRM separates judge severity from speaker ability so awards are not skewed by an easy panel.</CalcPopover>
      </section>
    </div>

    <div className="command-print-actions">
      <button type="button" className="button secondary" onClick={() => window.print()}>Print ballots (PDF)</button>
      <button type="button" className="button secondary" onClick={() => downloadTextFile(`round-${round}-ballots.md`, ballotsToMarkdown(exportBallots, { tournament: 'Verdict Debate Club', round, speakerScale: command.speakerScale }), 'text/markdown')}>Ballots Â· Markdown</button>
      <button type="button" className="button secondary" onClick={() => downloadTextFile(`round-${round}-ballots.json`, ballotsToJson(exportBallots, { tournament: 'Verdict Debate Club', round, speakerScale: command.speakerScale }), 'application/json')}>Ballots Â· JSON</button>
      <button type="button" className="button secondary" onClick={() => downloadTextFile(`round-${round}-ballots.html`, ballotsToHtml(exportBallots, { tournament: 'Verdict Debate Club', round, speakerScale: command.speakerScale }), 'text/html')}>Ballots Â· HTML</button>
      <button type="button" className="button secondary" onClick={() => void copyToClipboard(ballotsToMarkdown(exportBallots, { tournament: 'Verdict Debate Club', round, speakerScale: command.speakerScale }))}>Copy shareable ballot</button>
      <button type="button" className="button secondary" onClick={() => downloadTextFile('judge-calibration.md', calibrationToMarkdown(mfrm), 'text/markdown')}>Calibration Â· Markdown</button>
      <button type="button" className="button secondary" onClick={() => downloadTextFile('club-leaderboard.md', leaderboardToMarkdown(leaderboardRows), 'text/markdown')}>Leaderboard Â· Markdown</button>
      <button type="button" className="button secondary" onClick={() => downloadTextFile('club-leaderboard.csv', leaderboardToCsv(leaderboardRows), 'text/csv')}>Leaderboard Â· CSV</button>
      <span className="muted-inline">Exports use the {command.speakerScale === 'wsdc' ? '60-80' : '50-100'} speaker scale and this round&apos;s rooms.</span>
    </div>

    <section className="command-ballots printable" aria-label="Printable ballots">
      <h3>Round {round} Â· Adjudicator ballots</h3>
      {pairing.pairings.map((teams_, pairIndex) => {
        const room = String(pairIndex + 1);
        const judge = command.judges.find(item => item.id === command.roomJudges[room]);
        const sides = assignSides({ id: teams_[0], power: 0 }, { id: teams_[1], power: 0 });
        return <article className="command-ballot" key={room}>
          <header><b>Room {room}</b><span>Judge: {judge?.name ?? '____________'}</span><span>Round {round}</span></header>
          <p className="command-ballot-motion">Motion: ________________________________________________</p>
          <div className="command-ballot-teams"><div><b>{sides.proposition}</b><span>Proposition</span></div><div><b>{sides.opposition}</b><span>Opposition</span></div></div>
          <table className="command-ballot-table">
            <thead><tr><th>Speaker</th><th>Content / Matter</th><th>Style / Manner</th><th>Strategy / Method</th><th>Total {command.speakerScale === 'wsdc' ? '(60-80)' : '(50-100)'}</th></tr></thead>
            <tbody>{[1, 2, 3].map(speaker => <tr key={speaker}><td>{speaker}. ________________</td><td /><td /><td /><td /></tr>)}</tbody>
          </table>
          <p className="command-ballot-comments">Reason for decision (RFD):</p>
          <div className="command-ballot-lines"><span /><span /><span /></div>
          <p className="command-ballot-comments">Best speaker: ____________ Â· Team points: Prop ____ Â· Opp ____ Â· Signature: ____________</p>
        </article>;
      })}
    </section>
  </section>;
}
