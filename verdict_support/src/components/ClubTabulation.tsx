import { useEffect, useMemo, useState } from 'react';
import {
  buildBreakBracket, computeStandings, createTournament, pairNextRound, recordRoom, validateRound,
  type TabPairing, type TabTournament,
} from '../../shared/tabulation-engine.mjs';
import { ResilientStorage } from '../lib/resilientStorage';
import type { ClubRoundState, ClubSeat } from '../lib/liveClub';
import { Badge } from './ui';

// Swiss tabulation for a club night. The engine is pure and shared with the
// tests; this panel is only the entry surface for pairings and results.

const storage = new ResilientStorage({ namespace: 'verdict-club-tabulation', schemaVersion: 1 });
type SavedTab = { tournament: TabTournament | null; pairing: TabPairing | null };
type Draft = Record<string, Record<string, { rank: number; speaks: string }>>;

const teamsOf = (round: ClubRoundState) => round.participants
  .filter(participant => participant.role === 'prop' || participant.role === 'opp')
  .map((participant, index) => ({ id: participant.id, name: participant.name, institution: '', seed: index, speakers: [] }));

export function ClubTabulation({ round, seat, isChair }: { round: ClubRoundState; seat: ClubSeat; isChair: boolean }) {
  const saved = storage.read<SavedTab>(round.roomCode, { tournament: null, pairing: null }).data;
  const [tournament, setTournament] = useState<TabTournament>(() => saved.tournament?.teams?.length
    ? saved.tournament
    : createTournament({ id: round.roomCode, formatId: round.formatId, teams: teamsOf(round) }));
  const [pairing, setPairing] = useState<TabPairing | null>(saved.pairing ?? null);
  const [draft, setDraft] = useState<Draft>({});
  const [note, setNote] = useState('');

  useEffect(() => {
    // New seats join the tab without discarding played rounds.
    const known = new Set(tournament.teams.map(team => team.id));
    const incoming = teamsOf(round).filter(team => !known.has(team.id));
    if (!incoming.length) return;
    setTournament(current => ({ ...current, formatId: round.formatId, teams: [...current.teams, ...incoming] }));
  }, [round.participants, round.formatId, tournament.teams]);

  useEffect(() => { storage.write(round.roomCode, { tournament, pairing }); }, [round.roomCode, tournament, pairing]);

  const standings = useMemo(() => computeStandings(tournament), [tournament]);
  const bracket = useMemo(() => buildBreakBracket(standings, standings.length >= 8 ? 8 : 4), [standings]);
  const rules = tournament.formatId === 'bp' ? 4 : 2;
  const violations = pairing ? validateRound(tournament, pairing) : [];

  function pair(): void {
    setNote('');
    const next = pairNextRound(tournament);
    if (!next.rooms.length) { setNote(`Need at least ${rules} seated speakers to pair a ${tournament.formatId.toUpperCase()} round.`); return; }
    setPairing(next);
    setDraft(Object.fromEntries(next.rooms.map(room => [room.roomId, Object.fromEntries(room.teams.map(entry => [entry.teamId, { rank: 1, speaks: '75' }]))])));
  }

  function record(): void {
    if (!pairing) return;
    let next = tournament;
    for (const room of pairing.rooms) {
      const result = recordRoom(next, {
        round: pairing.round,
        roomId: room.roomId,
        teams: room.teams.map(entry => ({
          teamId: entry.teamId,
          position: entry.position,
          rank: (draft[room.roomId]?.[entry.teamId]?.rank ?? 1) - 1,
          speakerPoints: [Number(draft[room.roomId]?.[entry.teamId]?.speaks) || 75],
        })),
      });
      if (!result.ok) { setNote(result.reason ?? 'That round could not be recorded.'); return; }
      next = result.tournament;
    }
    setTournament(next);
    setPairing(null);
    setDraft({});
    setNote(`Round ${pairing.round} recorded. Standings update immediately.`);
  }

  const canManage = isChair || round.hostSeatId === seat.id;

  return <section className="club-block club-tabulation" aria-labelledby="clubTabTitle">
    <header><span>SWISS TABULATION · {standings.length} TEAMS</span><Badge tone={tournament.rounds.length ? 'success' : 'warning'}>{tournament.rounds.length} rounds played</Badge></header>
    <div className="club-tab-actions">
      <button type="button" className="button primary" onClick={pair} disabled={!canManage || standings.length < rules}>Pair next round</button>
      {pairing && <button type="button" className="button secondary" onClick={record} disabled={!canManage}>Record round {pairing.round}</button>}
      {note && <p className="club-note" role="status">{note}</p>}
    </div>
    {violations.length > 0 && <p className="live-error">{violations.join(' · ')}</p>}

    {pairing && <div className="club-tab-pairing">
      <p className="eyebrow">ROUND {pairing.round} PAIRING {pairing.byes.length ? `· BYE ${pairing.byes.join(', ')}` : ''}</p>
      {pairing.rooms.map(room => <article key={room.roomId}>
        <b>{room.roomId}</b>
        <table><thead><tr><th>Seat</th><th>Team</th><th>Result rank</th><th>Speaks</th></tr></thead><tbody>
          {room.teams.map(entry => <tr key={entry.teamId}>
            <td>{entry.position}</td>
            <td>{tournament.teams.find(team => team.id === entry.teamId)?.name ?? entry.teamId}</td>
            <td><select aria-label={`Rank for ${entry.teamId}`} value={draft[room.roomId]?.[entry.teamId]?.rank ?? 1} onChange={event => setDraft(current => ({ ...current, [room.roomId]: { ...current[room.roomId], [entry.teamId]: { ...current[room.roomId]?.[entry.teamId], rank: Number(event.target.value) } } }))}>{Array.from({ length: rules }, (_, index) => <option key={index} value={index + 1}>{index + 1}</option>)}</select></td>
            <td><input aria-label={`Speaker points for ${entry.teamId}`} type="number" min={25} max={100} value={draft[room.roomId]?.[entry.teamId]?.speaks ?? '75'} onChange={event => setDraft(current => ({ ...current, [room.roomId]: { ...current[room.roomId], [entry.teamId]: { ...current[room.roomId]?.[entry.teamId], speaks: event.target.value } } }))} /></td>
          </tr>)}
        </tbody></table>
      </article>)}
    </div>}

    <div className="club-tab-standings">
      <p className="eyebrow">STANDINGS · POINTS, ADJUSTED SPEAKS, HEAD-TO-HEAD, SEED</p>
      <table>
        <thead><tr><th>#</th><th>Team</th><th>Pts</th><th>Speaks</th><th>Wins</th></tr></thead>
        <tbody>{standings.map(row => <tr key={row.teamId}><td>{row.rank}</td><td>{row.team}</td><td>{row.teamPoints}</td><td>{row.speakerAdjusted}</td><td>{row.wins}</td></tr>)}</tbody>
      </table>
    </div>

    <div className="club-tab-break">
      <p className="eyebrow">BREAK · TOP {bracket.size} (FOLD SEEDING)</p>
      <div className="club-tab-break-grid">{bracket.rounds[0]?.matches.map(match => <span key={match.id}>{match.teamA.team} <b>vs</b> {match.teamB.team}</span>) ?? <p className="club-note">At least 4 teams are needed for a break bracket.</p>}</div>
    </div>
  </section>;
}
