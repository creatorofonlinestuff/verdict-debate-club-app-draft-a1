import { useMemo, useState } from 'react';
import { computeStandings, parseBallotLines, powerPair, seedBracket, type PairingResult, type TeamStanding } from '../lib/tournament';
import { TournamentCommandCenter } from './TournamentCommandCenter';

// Tournament tabulation room. The Go ballot engine is called when deployed;
// the TypeScript mirror computes the same standings locally otherwise.
export function TournamentRoom() {
  const [teamText, setTeamText] = useState('Alpha\nBeta\nGamma\nDelta');
  const [ballotText, setBallotText] = useState('Alpha:76, Gamma:73\nBeta:75, Delta:71\nGamma:74, Beta:72');
  const [standings, setStandings] = useState<TeamStanding[] | null>(null);
  const [engine, setEngine] = useState<'' | 'go' | 'ts'>('');
  const [pairings, setPairings] = useState<PairingResult | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const teams = useMemo(() => teamText.split('\n').map(line => line.trim()).filter(Boolean).slice(0, 32).map(name => ({ id: name, name })), [teamText]);
  const bracket = useMemo(() => seedBracket(teams.map(team => team.name)), [teams]);

  async function tabulate() {
    setBusy(true); setError(''); setPairings(null);
    const ballots = parseBallotLines(ballotText);
    if (!ballots.length) { setError('Add at least one ballot line: teams in rank order, separated by commas.'); setBusy(false); return; }
    const local = computeStandings(teams, ballots);
    // The Go engine is a Vercel function; the local dev server has no such
    // route, and a 404 would only add console noise before the TS fallback.
    if (!import.meta.env.PROD) { setStandings(local); setEngine('ts'); setBusy(false); return; }
    try {
      const response = await fetch('/api/go/ballot-engine', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ballots }), signal: AbortSignal.timeout(2500),
      });
      if (response.ok) {
        const result = await response.json() as { standings?: { team: string; wins: number; points: number; rankSum: number }[] };
        if (Array.isArray(result.standings)) {
          // Keep the TS rows (names, opponents) but use the Go engine's numbers.
          setStandings(local.map(row => {
            const remote = result.standings!.find(entry => entry.team === row.team);
            return remote ? { ...row, wins: remote.wins, points: remote.points, rankSum: remote.rankSum } : row;
          }));
          setEngine('go');
          setBusy(false);
          return;
        }
      }
    } catch { /* Go engine unreachable: fall back to the TypeScript mirror */ }
    setStandings(local);
    setEngine('ts');
    setBusy(false);
  }

  return <section className="tournament-room" aria-labelledby="tournamentHeading">
    <div className="development-intro">
      <span className="date-chip">TABULATION · POWER PAIRING · BRACKET</span>
      <h2 id="tournamentHeading">Run the room like a tournament director.</h2>
      <p>Paste teams and ballots once. Standings use wins, then speaker points, then rank sum - computed by the Go engine in production and by its TypeScript mirror locally.</p>
    </div>
    {error && <div className="notice-message error" role="alert">{error}</div>}
    <div className="tournament-grid">
      <section className="surface">
        <div className="surface-heading"><div><p className="eyebrow">INPUT</p><h2>Teams and ballots</h2></div></div>
        <label className="field">Teams <span className="muted-inline">one per line</span>
          <textarea rows={5} value={teamText} onChange={event => { setTeamText(event.target.value); setStandings(null); }} maxLength={2000} />
        </label>
        <label className="field">Ballots <span className="muted-inline">one line per judge, teams in rank order · optional :points</span>
          <textarea rows={5} value={ballotText} onChange={event => { setBallotText(event.target.value); setStandings(null); }} maxLength={6000} placeholder="Alpha:76, Gamma:73&#10;Beta:75, Delta:71" />
        </label>
        <button type="button" className="button primary full" onClick={() => void tabulate()} disabled={busy}>{busy ? 'Tabulating…' : 'Tabulate standings'}<span aria-hidden="true">↗</span></button>
      </section>

      <section className="surface">
        <div className="surface-heading"><div><p className="eyebrow">TABULATION ROOM</p><h2>Standings</h2></div>{engine && <span className={`engine-badge ${engine === 'go' ? 'ready' : 'fallback'}`}><i aria-hidden="true" />{engine === 'go' ? 'Go engine' : 'TS fallback'}</span>}</div>
        {standings ? <>
          <table className="standings-table">
            <thead><tr><th>#</th><th>Team</th><th>Wins</th><th>Points</th><th>Rank sum</th></tr></thead>
            <tbody>{standings.map((row, index) => <tr key={row.team}><td>{index + 1}</td><td>{row.name}</td><td>{row.wins}</td><td>{Math.round(row.points * 10) / 10}</td><td>{row.rankSum}</td></tr>)}</tbody>
          </table>
          <div className="tournament-actions">
            <button type="button" className="button secondary" onClick={() => setPairings(powerPair(standings, { round: 1 }))}>Power-pair next round</button>
          </div>
          {pairings && <div className="pairing-list">
            <p className="eyebrow">ROUND {pairings.round} PAIRINGS</p>
            {pairings.pairings.map(pairing => <div key={pairing.room}><span>Room {pairing.room}</span><b>{pairing.government}</b><em>vs</em><b>{pairing.opposition}</b></div>)}
            {pairings.bye && <div><span>Bye</span><b>{pairings.bye}</b></div>}
          </div>}
        </> : <div className="empty-inline"><span>01</span><p>Tabulate a round to see standings and pairings.</p></div>}
      </section>

      <section className="surface tournament-bracket">
        <div className="surface-heading"><div><p className="eyebrow">ELIMINATION</p><h2>Bracket</h2><p>Seeded from the team order above (1 vs n).</p></div></div>
        {bracket.length ? <div className="bracket-columns">{bracket.map(round => <div className="bracket-round" key={round.round}>
          <span>{round.label}</span>
          {round.matches.map((match, index) => <div className="bracket-match" key={index}>
            <b>{match.a}</b>
            <b>{match.b}</b>
          </div>)}
        </div>)}</div> : <p className="flow-muted">Add at least two teams to seed a bracket.</p>}
      </section>
    </div>
    <TournamentCommandCenter teams={teams} standings={standings} ballots={parseBallotLines(ballotText)} />
  </section>;
}
