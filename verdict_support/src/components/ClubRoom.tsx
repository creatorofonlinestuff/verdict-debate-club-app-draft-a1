import { useEffect, useMemo, useRef, useState } from 'react';
import { supabase } from '../lib/supabase';
import { buildBallot, type Ballot } from '../lib/adjudicator/ballot';
import type { FlowCard } from '../lib/flow';
import {
  CLUB_ROLES, CLUB_SCHEMA, clubTimerSnapshot, createClubRound, createLocalClubTransport, createRoomCode,
  createSeat, createSupabaseClubTransport, drainClubEvents, loadClubRound, normalizeRoomCode, queueClubEvent,
  reduceClubEvent, saveClubRound,
  type ClubEvent, type ClubFlowNode, type ClubFormatId, type ClubMessage, type ClubRole,
  type ClubRoundState, type ClubSeat, type ClubTransport, type ClubTransportStatus,
} from '../lib/liveClub';
import { RfdDrawer } from './RfdDrawer';
import { Badge } from './ui';

const FORMATS: { id: ClubFormatId; label: string }[] = [
  { id: 'bp', label: 'British Parliamentary' },
  { id: 'wsdc', label: 'World Schools' },
  { id: 'pf', label: 'Public Forum' },
  { id: 'ld', label: 'Lincoln-Douglas' },
];

const SEAT_KEY = 'verdict-club-seat';

// Seat identity is per tab (sessionStorage), so two tabs are two debaters and
// a refresh keeps the same seat. The room itself is shared through localStorage.
function readSeat(): ClubSeat {
  try {
    const saved = JSON.parse(sessionStorage.getItem(SEAT_KEY) ?? 'null') as Partial<ClubSeat> | null;
    if (saved?.id) return createSeat({ id: String(saved.id), name: String(saved.name ?? ''), role: saved.role });
  } catch { /* first visit */ }
  const id = typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : `seat-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  return createSeat({ id, name: '' });
}

function persistSeat(seat: ClubSeat): void {
  try { sessionStorage.setItem(SEAT_KEY, JSON.stringify({ id: seat.id, name: seat.name, role: seat.role })); } catch { /* blocked */ }
}

const codeFromPath = (): string => normalizeRoomCode(window.location.pathname.split('/').filter(Boolean)[1] ?? '');

const clock = (milliseconds: number): string => {
  const total = Math.max(0, Math.ceil(milliseconds / 1000));
  return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
};

const flowCardOf = (node: ClubFlowNode): FlowCard => ({
  id: node.id, segmentIndex: node.segmentIndex, side: node.side, kind: node.kind,
  claim: node.claim, warrant: node.warrant, impact: node.impact, source: '',
  status: node.status, createdAt: new Date(node.createdAtMs || Date.now()).toISOString(),
});

export function ClubRoom() {
  const initialCode = useRef(codeFromPath()).current;
  const [seat, setSeat] = useState<ClubSeat>(readSeat);
  const [nameDraft, setNameDraft] = useState(seat.name);
  const [roleDraft, setRoleDraft] = useState<ClubRole>(seat.role);
  const [formatDraft, setFormatDraft] = useState<ClubFormatId>('bp');
  const [motionDraft, setMotionDraft] = useState('This House would make AI tutoring compulsory in public schools');
  const [codeInput, setCodeInput] = useState(initialCode);
  const [joinError, setJoinError] = useState('');
  const [round, setRound] = useState<ClubRoundState | null>(() => initialCode ? loadClubRound(initialCode) : null);
  const [status, setStatus] = useState<ClubTransportStatus>('offline');
  const [presence, setPresence] = useState(1);
  const [session, setSession] = useState<{ id: string; email: string } | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [copied, setCopied] = useState(false);
  const [composer, setComposer] = useState({ claim: '', warrant: '', impact: '', side: 'proposition' as ClubFlowNode['side'], kind: 'argument' as ClubFlowNode['kind'] });
  const [ballot, setBallot] = useState<Ballot | null>(null);
  const roundRef = useRef(round);
  const transportRef = useRef<ClubTransport | null>(null);

  useEffect(() => { roundRef.current = round; }, [round]);
  useEffect(() => { persistSeat(seat); }, [seat]);

  useEffect(() => {
    if (!supabase) return;
    let active = true;
    void supabase.auth.getSession().then(({ data }) => {
      if (active) setSession(data.session?.user ? { id: data.session.user.id, email: data.session.user.email ?? '' } : null);
    });
    const { data } = supabase.auth.onAuthStateChange((_event, next) => {
      setSession(next?.user ? { id: next.user.id, email: next.user.email ?? '' } : null);
    });
    return () => { active = false; data.subscription.unsubscribe(); };
  }, []);

  useEffect(() => {
    if (!round?.timer.running) return;
    const id = window.setInterval(() => setNow(Date.now()), 500);
    return () => window.clearInterval(id);
  }, [round?.timer.running]);

  // One channel per active round. The cleanup unsubscribes, so navigating away
  // can never leave a socket or a BroadcastChannel listener behind.
  useEffect(() => {
    if (!round) return;
    const roomCode = round.roomCode;
    const handle = (message: ClubMessage) => {
      if (message.senderId === seat.id) return;
      const current = roundRef.current;
      if (!current) return;
      if (message.kind === 'snapshot') {
        if (message.state.revision > current.revision || (message.state.revision === current.revision && message.state.updatedAtMs > current.updatedAtMs)) {
          roundRef.current = message.state;
          setRound(message.state);
          saveClubRound(message.state);
        }
        return;
      }
      const next = reduceClubEvent(current, message.event, message.senderId);
      if (next === current) return;
      roundRef.current = next;
      setRound(next);
      saveClubRound(next);
    };
    const onStatus = (next: ClubTransportStatus, count?: number) => {
      setStatus(next);
      if (count !== undefined) setPresence(Math.max(1, count));
    };
    const transport = supabase && session
      ? createSupabaseClubTransport(supabase as unknown as Parameters<typeof createSupabaseClubTransport>[0], roomCode, handle, onStatus, seat.id)
      : createLocalClubTransport(roomCode, handle);
    transportRef.current = transport;
    setStatus(transport.status());
    const envelope = { schema: CLUB_SCHEMA, roomCode, senderId: seat.id, sentAtMs: Date.now() };
    transport.send({ ...envelope, kind: 'event', event: { type: 'join', seat } });
    transport.send({ ...envelope, kind: 'snapshot', state: round });
    void drainClubEvents(async (event, code) => {
      if (code !== roomCode) return false;
      transport.send({ ...envelope, kind: 'event', event, sentAtMs: Date.now() });
      return true;
    });
    return () => { transport.close(); transportRef.current = null; };
  }, [round?.roomCode, session?.id, seat.id]);

  // Replay events queued while the channel was offline as soon as it returns.
  useEffect(() => {
    const current = roundRef.current;
    const transport = transportRef.current;
    if (status !== 'connected' || !current || !transport) return;
    void drainClubEvents(async (event, code) => {
      if (code !== current.roomCode) return false;
      transport.send({ schema: CLUB_SCHEMA, roomCode: code, kind: 'event', senderId: seat.id, event, sentAtMs: Date.now() });
      return true;
    });
  }, [status, seat.id]);

  const snapshot = useMemo(() => round ? clubTimerSnapshot(round, now) : null, [round, now]);

  function commit(next: ClubRoundState, seatUpdate = seat): void {
    const joined = reduceClubEvent(next, { type: 'join', seat: seatUpdate }, seatUpdate.id);
    roundRef.current = joined;
    setRound(joined);
    saveClubRound(joined);
    setCodeInput(joined.roomCode);
    window.history.replaceState(null, '', `/club/${joined.roomCode}`);
  }

  function dispatch(event: ClubEvent): void {
    const current = roundRef.current;
    if (!current) return;
    const next = reduceClubEvent(current, event, seat.id);
    if (next === current) return;
    roundRef.current = next;
    setRound(next);
    saveClubRound(next);
    const transport = transportRef.current;
    if (transport && transport.status() === 'connected') {
      transport.send({ schema: CLUB_SCHEMA, roomCode: current.roomCode, kind: 'event', senderId: seat.id, event, sentAtMs: Date.now() });
    } else {
      queueClubEvent(current.roomCode, event);
    }
  }

  function updateProfile(nextName: string, nextRole: ClubRole): void {
    const nextSeat = createSeat({ ...seat, name: nextName, role: nextRole, nowMs: Date.now() });
    setSeat(nextSeat);
    setNameDraft(nextSeat.name);
    setRoleDraft(nextSeat.role);
    dispatch({ type: 'join', seat: nextSeat });
  }

  function createRoom(): void {
    const host = createSeat({ ...seat, name: nameDraft, role: roleDraft, nowMs: Date.now() });
    setSeat(host);
    const created = createClubRound({ roomCode: createRoomCode(), motion: motionDraft, formatId: formatDraft, host });
    setRound(created);
    roundRef.current = created;
    saveClubRound(created);
    setCodeInput(created.roomCode);
    window.history.replaceState(null, '', `/club/${created.roomCode}`);
  }

  function joinRoom(): void {
    const code = normalizeRoomCode(codeInput);
    if (!code) { setJoinError('Enter the 6-character room code.'); return; }
    setJoinError('');
    const player = createSeat({ ...seat, name: nameDraft, role: roleDraft, nowMs: Date.now() });
    setSeat(player);
    const existing = loadClubRound(code);
    const next = existing ?? createClubRound({ roomCode: code, motion: motionDraft, formatId: formatDraft, host: player });
    commit(next, player);
  }

  function copyCode(): void {
    if (!round) return;
    void navigator.clipboard?.writeText(round.roomCode).then(() => { setCopied(true); window.setTimeout(() => setCopied(false), 1500); }).catch(() => {});
  }

  function addFlow(): void {
    if (!round) return;
    const segmentIndex = snapshot?.segmentIndex ?? 0;
    dispatch({
      type: 'flow-add',
      node: {
        id: `flow-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        side: composer.side, kind: composer.kind,
        claim: composer.claim, warrant: composer.warrant, impact: composer.impact,
        status: 'open', segmentIndex, authorSeatId: seat.id, createdAtMs: Date.now(),
      },
    });
    setComposer(current => ({ ...current, claim: '', warrant: '', impact: '' }));
  }

  function generateBallot(): void {
    if (!round) return;
    const cards = round.flow.map(flowCardOf);
    if (!cards.length) return;
    const next = buildBallot({ motion: round.motion, formatId: round.formatId, cards });
    setBallot(next);
    dispatch({
      type: 'ballot',
      ballot: {
        id: `ballot-${seat.id}`, judgeSeatId: seat.id, judgeLabel: seat.name,
        winner: next.winner, margin: next.decisionMargin, rfd: next.rfd,
        speakerScores: next.speakerScores.map(score => ({ segmentIndex: score.segmentIndex, speaker: score.speaker, points: score.points, scale: score.scale })),
        updatedAtMs: Date.now(),
      },
    });
  }

  const mySeat = round?.participants.find(entry => entry.id === seat.id) ?? null;
  const canManage = Boolean(round && (round.hostSeatId === seat.id || mySeat?.role === 'chair' || mySeat?.role === 'wing'));
  const canJudge = Boolean(round && (canManage || mySeat?.role === 'chair'));
  const pendingPois = round?.pois.filter(poi => poi.status === 'pending') ?? [];
  const transportLabel = status === 'connected'
    ? supabase && session ? 'Supabase Realtime' : 'Local room · same browser'
    : status === 'connecting' ? 'Connecting…' : 'Offline · queued locally';

  return <div className="club-shell">
    <header className="club-header">
      <a className="club-brand" href="/"><span className="mini-glyph">V</span><span>Verdict <small>CLUB ROOM</small></span></a>
      <div className="club-header-actions">
        {round && <button type="button" className="club-code" onClick={copyCode} aria-label={`Copy room code ${round.roomCode}`}>{round.roomCode}<small>{copied ? 'copied' : 'copy'}</small></button>}
        <Badge tone={status === 'connected' ? 'success' : status === 'connecting' ? 'warning' : 'danger'}>{transportLabel}</Badge>
        <span className="club-presence" title="Participants visible in this room">● {supabase && session ? presence : round?.participants.length ?? 1}</span>
        <a className="button secondary" href="/">Home</a>
      </div>
    </header>

    <main className="club-main">
      {!round && <section className="club-landing">
        <div className="club-landing-copy">
          <p className="eyebrow">LIVE MULTIPLAYER CLUB ROUNDS</p>
          <h1>One code. Every flow, POI and ballot in sync.</h1>
          <p>Run a BP, World Schools, Public Forum or Lincoln-Douglas round. Timers, POIs, flow cards and judge RFDs broadcast to every seat. No account needed for a local room; sign in for Supabase Realtime across devices.</p>
          <div className="club-landing-fields">
            <label className="field">Your name<input value={nameDraft} onChange={event => setNameDraft(event.target.value)} maxLength={40} placeholder="How the room sees you" /></label>
            <label className="field">Your role<select value={roleDraft} onChange={event => setRoleDraft(event.target.value as ClubRole)}>{CLUB_ROLES.map(role => <option key={role.id} value={role.id}>{role.label}</option>)}</select></label>
          </div>
        </div>
        <div className="club-landing-panels">
          <article className="club-block">
            <p className="eyebrow">START A ROUND</p>
            <h2>Host a new room</h2>
            <label className="field">Motion<input value={motionDraft} onChange={event => setMotionDraft(event.target.value)} maxLength={300} /></label>
            <label className="field">Format<select value={formatDraft} onChange={event => setFormatDraft(event.target.value as ClubFormatId)}>{FORMATS.map(format => <option key={format.id} value={format.id}>{format.label}</option>)}</select></label>
            <button type="button" className="button primary full" onClick={createRoom}>Create room &amp; get a code</button>
          </article>
          <article className="club-block">
            <p className="eyebrow">JOIN A ROUND</p>
            <h2>I have a code</h2>
            <label className="field">6-character room code<input value={codeInput} onChange={event => setCodeInput(event.target.value.toUpperCase())} maxLength={8} placeholder="ABC234" autoCapitalize="characters" /></label>
            {joinError && <p className="live-error" role="alert">{joinError}</p>}
            <button type="button" className="button secondary full" onClick={joinRoom}>Join with code</button>
            <p className="club-note">The code is the room: it never contains a name or a personal id.</p>
          </article>
        </div>
      </section>}

      {round && <section className="club-room">
        <div className="club-room-head">
          <div>
            <p className="eyebrow">{FORMATS.find(format => format.id === round.formatId)?.label ?? round.formatId} · {round.phase.toUpperCase()}</p>
            <h1>{round.motion}</h1>
          </div>
          <div className="club-room-seats">
            {round.participants.map(participant => <span key={participant.id} className={`club-seat ${participant.role}`} title={participant.role}>{participant.name}{participant.id === round.hostSeatId ? ' ★' : ''}</span>)}
          </div>
        </div>

        {round.phase === 'lobby' && <div className="club-lobby">
          <article className="club-block">
            <p className="eyebrow">YOUR SEAT</p>
            <div className="club-lobby-fields">
              <label className="field">Name<input value={nameDraft} onChange={event => setNameDraft(event.target.value)} maxLength={40} /></label>
              <label className="field">Role<select value={roleDraft} onChange={event => setRoleDraft(event.target.value as ClubRole)}>{CLUB_ROLES.map(role => <option key={role.id} value={role.id}>{role.label}</option>)}</select></label>
              <button type="button" className="button secondary" onClick={() => updateProfile(nameDraft, roleDraft)}>Update seat</button>
            </div>
          </article>
          <article className="club-block">
            <p className="eyebrow">ROOM CONTROLS {canManage ? '' : '· host or judge only'}</p>
            <label className="field">Motion<input value={round.motion} onChange={event => dispatch({ type: 'motion', motion: event.target.value })} maxLength={300} disabled={!canManage} /></label>
            <label className="field">Format<select value={round.formatId} onChange={event => dispatch({ type: 'format', formatId: event.target.value as ClubFormatId })} disabled={!canManage}>{FORMATS.map(format => <option key={format.id} value={format.id}>{format.label}</option>)}</select></label>
            <button type="button" className="button primary" onClick={() => dispatch({ type: 'phase', phase: 'live' })} disabled={!canManage}>Start live round →</button>
            <p className="club-note">Share the code <b>{round.roomCode}</b>. Everyone who joins sees the same flow, timer and POI queue.</p>
          </article>
        </div>}

        {round.phase !== 'lobby' && snapshot && <>
          <div className="club-console">
            <article className="club-block club-timer">
              <header><span>SPEECH {snapshot.segmentIndex + 1} / {snapshot.segmentCount}</span><b>{snapshot.segment.name}</b></header>
              <div className="club-clock"><b>{clock(snapshot.remainingMs)}</b><span>{clock(snapshot.elapsedMs)} spoken · {snapshot.overtimeMs ? `+${clock(snapshot.overtimeMs)} over` : snapshot.poiWindowOpen ? 'POI window open' : 'POI window closed'}</span></div>
              <div className="live-progress" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={snapshot.progress} aria-label="Speech progress"><i style={{ width: `${snapshot.progress}%` }} /></div>
              <div className="club-actions">
                <button type="button" className="button primary" onClick={() => dispatch({ type: 'timer', action: round.timer.running ? 'pause' : 'start', atMs: Date.now() })} disabled={!canManage}>{round.timer.running ? 'Pause' : 'Start'}</button>
                <button type="button" className="button" onClick={() => dispatch({ type: 'timer', action: 'previous', atMs: Date.now() })} disabled={!canManage || snapshot.segmentIndex === 0}>← Previous</button>
                <button type="button" className="button" onClick={() => dispatch({ type: 'timer', action: 'next', atMs: Date.now() })} disabled={!canManage || snapshot.segmentIndex >= snapshot.segmentCount - 1}>Next →</button>
                <button type="button" className="quiet-link" onClick={() => dispatch({ type: 'timer', action: 'reset', atMs: Date.now() })} disabled={!canManage}>Reset</button>
              </div>
            </article>

            <article className="club-block club-poi">
              <header><span>POI QUEUE</span><b>{pendingPois.length} waiting</b></header>
              <button type="button" className="button primary full" onClick={() => dispatch({ type: 'poi-offer', poi: { id: `poi-${Date.now()}`, fromSeatId: seat.id, fromLabel: seat.name, toSegmentIndex: snapshot.segmentIndex, status: 'pending', offeredAtMs: Date.now(), resolvedAtMs: null } })} disabled={!snapshot.poiWindowOpen || !mySeat}>Offer a point of information</button>
              <p className="club-note">{snapshot.segment.poiAllowed ? snapshot.poiWindowOpen ? 'The floor is open: offer a short question or concession.' : `POIs open after ${snapshot.segment.protectedTimeSeconds}s and close ${snapshot.segment.poiCloseBeforeEndSeconds}s before time.` : 'This speech does not take POIs.'}</p>
              <ul className="club-poi-list">
                {pendingPois.map(poi => <li key={poi.id}>
                  <div><b>{poi.fromLabel}</b><small>speech {poi.toSegmentIndex + 1}</small></div>
                  <div><button type="button" onClick={() => dispatch({ type: 'poi-resolve', id: poi.id, status: 'accepted', atMs: Date.now() })}>Accept</button><button type="button" onClick={() => dispatch({ type: 'poi-resolve', id: poi.id, status: 'declined', atMs: Date.now() })}>Decline</button><button type="button" onClick={() => dispatch({ type: 'poi-resolve', id: poi.id, status: 'withdrawn', atMs: Date.now() })}>Withdraw</button></div>
                </li>)}
                {!pendingPois.length && <li className="empty">No offers waiting. The speaker decides; the clock decides when.</li>}
              </ul>
            </article>
          </div>

          <div className="club-console">
            <article className="club-block club-flow">
              <header><span>LIVE FLOW · {round.flow.length} CARDS</span><b>{round.flow.filter(node => node.status === 'dropped').length} dropped</b></header>
              <div className="club-composer">
                <label className="field">Claim<input value={composer.claim} onChange={event => setComposer(current => ({ ...current, claim: event.target.value }))} maxLength={400} placeholder="One sentence" /></label>
                <label className="field">Warrant<input value={composer.warrant} onChange={event => setComposer(current => ({ ...current, warrant: event.target.value }))} maxLength={600} placeholder="Mechanism" /></label>
                <label className="field">Impact<input value={composer.impact} onChange={event => setComposer(current => ({ ...current, impact: event.target.value }))} maxLength={400} placeholder="So what, who, how much" /></label>
                <div className="club-composer-row">
                  <label className="field">Bench<select value={composer.side} onChange={event => setComposer(current => ({ ...current, side: event.target.value as ClubFlowNode['side'] }))}><option value="proposition">Proposition</option><option value="opposition">Opposition</option><option value="neutral">Neutral</option></select></label>
                  <label className="field">Type<select value={composer.kind} onChange={event => setComposer(current => ({ ...current, kind: event.target.value as ClubFlowNode['kind'] }))}><option value="argument">Argument</option><option value="rebuttal">Rebuttal</option><option value="extension">Extension</option><option value="poi">POI</option><option value="weighing">Weighing</option></select></label>
                  <button type="button" className="button primary" onClick={addFlow} disabled={!mySeat || composer.claim.trim().length < 3}>Add card</button>
                </div>
              </div>
              <div className="club-flow-list">
                {round.flow.map(node => <article key={node.id} className={`club-flow-card ${node.side} ${node.status}`}>
                  <header><span>{node.side} · {node.kind}</span><select value={node.status} onChange={event => dispatch({ type: 'flow-status', id: node.id, status: event.target.value as ClubFlowNode['status'] })} disabled={!mySeat} aria-label={`Status of ${node.claim}`}><option value="open">Open</option><option value="answered">Answered</option><option value="dropped">Dropped</option><option value="extended">Extended</option></select></header>
                  <b>{node.claim}</b>
                  {node.warrant && <p><em>W</em>{node.warrant}</p>}
                  {node.impact && <p><em>I</em>{node.impact}</p>}
                  <footer><small>speech {node.segmentIndex + 1}</small><button type="button" className="quiet-link" onClick={() => dispatch({ type: 'flow-remove', id: node.id })} disabled={!mySeat}>Remove</button></footer>
                </article>)}
                {!round.flow.length && <p className="arena-empty">No cards yet. The first speaker adds the opening argument.</p>}
              </div>
            </article>

            <article className="club-block club-ballot">
              <header><span>JUDGE BALLOT</span><b>{round.ballots.length} submitted</b></header>
              <button type="button" className="button primary full" onClick={generateBallot} disabled={!canJudge || !round.flow.length}>Generate RFD from the flow</button>
              {!canJudge && <p className="club-note">Only the host, chair or wing judges can submit a ballot.</p>}
              {ballot && <div className="club-ballot-preview">
                <b>{ballot.winner === 'tie' ? 'Draw' : ballot.winner === 'proposition' ? 'Proposition wins' : 'Opposition wins'}</b>
                <span>margin {ballot.decisionMargin.toFixed(2)} · {ballot.clash.dropped.length} drops</span>
                <p>{ballot.rfdParagraphs[0]}</p>
                <RfdDrawer ballot={ballot} />
              </div>}
              {round.ballots.length > 0 && <ul className="club-ballot-list">{round.ballots.map(entry => <li key={entry.id}><b>{entry.judgeLabel}</b><span>{entry.winner} · {entry.margin.toFixed(2)}</span><p>{entry.rfd.slice(0, 160)}…</p></li>)}</ul>}
            </article>
          </div>

          <div className="club-room-footer">
            {round.phase === 'live' && <button type="button" className="button secondary" onClick={() => dispatch({ type: 'phase', phase: 'completed' })} disabled={!canManage}>End round</button>}
            {round.phase === 'completed' && <span className="club-note">Round complete. The flow and ballots stay saved in this browser.</span>}
            <button type="button" className="quiet-link" onClick={() => { setRound(null); window.history.replaceState(null, '', '/club'); }}>Leave room</button>
          </div>
        </>}
      </section>}
    </main>
  </div>;
}
