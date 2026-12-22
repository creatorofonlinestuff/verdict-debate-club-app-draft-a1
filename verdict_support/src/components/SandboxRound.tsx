import { useEffect, useMemo, useRef, useState } from 'react';
import {
  FLOW_CARD_KINDS, FLOW_STATUSES, createFlowCard, sideOfSegment,
  type FlowCardKind, type FlowCardStatus, type FlowSide,
} from '../lib/flow';
import { addFlowCard, removeFlowCard, updateFlowCard } from '../lib/flowing/flowBoard';
import { getFormatConfig } from '../lib/timers';
import { buildBallot, type Ballot } from '../lib/adjudicator/ballot';
import {
  acceptPoi, createPoiQueueState, declinePoi, expirePois, offerPoi, offeringSide, pendingPois, poiTelemetry, withdrawPoi,
} from '../lib/debate/poi';
import { coachNodesFromCards, requestDebateCoach, type CoachReply, type RebuttalReply, type SparringReply } from '../lib/debate-coach';
import { createSandboxState, loadSandbox, resetSandbox, saveSandbox, SANDBOX_FORMATS } from '../lib/sandbox';
import { Badge } from './ui';
import { RfdDrawer } from './RfdDrawer';

const clock = (seconds: number): string => `${String(Math.floor(Math.max(0, seconds) / 60)).padStart(2, '0')}:${String(Math.max(0, seconds) % 60).padStart(2, '0')}`;

function bell(): void {
  try {
    const Context = window.AudioContext;
    if (!Context) return;
    const context = new Context();
    const oscillator = context.createOscillator();
    const gain = context.createGain();
    oscillator.frequency.value = 620;
    gain.gain.setValueAtTime(0.0001, context.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.16, context.currentTime + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, context.currentTime + 0.35);
    oscillator.connect(gain);
    gain.connect(context.destination);
    oscillator.start();
    oscillator.stop(context.currentTime + 0.4);
  } catch { /* audio is optional */ }
}

const sideLabel = (side: FlowSide): string => side === 'proposition' ? 'Proposition' : side === 'opposition' ? 'Opposition' : 'Neutral';

/** P1/O1/N1 labels in speech order, matching the coach's server-side labels. */
function cardLabels(cards: { id: string; side: FlowSide; createdAt: string }[]): Map<string, string> {
  const counts = { proposition: 0, opposition: 0, neutral: 0 };
  const prefix = { proposition: 'P', opposition: 'O', neutral: 'N' } as const;
  const labels = new Map<string, string>();
  for (const card of [...cards].sort((left, right) => left.createdAt.localeCompare(right.createdAt))) {
    const side = card.side in counts ? card.side : 'neutral';
    counts[side] += 1;
    labels.set(card.id, `${prefix[side]}${counts[side]}`);
  }
  return labels;
}

const readTheme = (): string => {
  try { return localStorage.getItem('verdict-color-theme') || document.documentElement.dataset.theme || 'parchment'; } catch { return 'parchment'; }
};

export function SandboxRound() {
  const restored = useRef(loadSandbox()).current;
  const [formatId, setFormatId] = useState(restored.formatId);
  const [motion, setMotion] = useState(restored.motion);
  const [cards, setCards] = useState(restored.cards);
  const [elapsed, setElapsed] = useState(restored.elapsedSeconds);
  const [running, setRunning] = useState(false);
  const [segmentIndex, setSegmentIndex] = useState(0);
  const [poiState, setPoiState] = useState(() => createPoiQueueState(sideOfSegment(getFormatConfig(restored.formatId).segments[0].name) === 'opposition' ? 'opposition' : 'proposition', 0));
  const [poiNote, setPoiNote] = useState('');
  const [composer, setComposer] = useState({ claim: '', warrant: '', impact: '', side: 'proposition' as FlowSide, kind: 'argument' as FlowCardKind, segmentIndex: 0 });
  const [rebuttal, setRebuttal] = useState<(RebuttalReply & CoachReply) | null>(null);
  const [sparring, setSparring] = useState<(SparringReply & CoachReply) | null>(null);
  const [coachBusy, setCoachBusy] = useState(false);
  const [coachError, setCoachError] = useState('');
  const [ballot, setBallot] = useState<Ballot | null>(null);
  const [theme, setTheme] = useState(readTheme);

  const format = getFormatConfig(formatId);
  const segment = format.segments[Math.min(segmentIndex, format.segments.length - 1)];
  const duration = segment.durationSeconds;
  const remaining = Math.max(0, duration - elapsed);
  const progress = Math.min(100, Math.round((elapsed / Math.max(1, duration)) * 100));
  const labels = useMemo(() => cardLabels(cards), [cards]);
  const poiStats = poiTelemetry(poiState);
  const speakerSide = sideOfSegment(segment.name) === 'opposition' ? 'opposition' : 'proposition';
  const poiWindowOpen = running && segment.poiAllowed && elapsed >= segment.protectedTimeSeconds && remaining > segment.poiCloseBeforeEndSeconds;

  useEffect(() => {
    if (!running) return;
    const id = window.setInterval(() => setElapsed(value => {
      if (value + 1 === duration) bell();
      return value + 1;
    }), 1000);
    return () => window.clearInterval(id);
  }, [running, duration]);

  useEffect(() => {
    if (!running) return;
    const id = window.setInterval(() => setPoiState(current => expirePois(current, Date.now()).state), 5000);
    return () => window.clearInterval(id);
  }, [running]);

  // Persist on every meaningful edit, and every ten seconds while the clock runs.
  useEffect(() => {
    saveSandbox({ motion, formatId, cards, elapsedSeconds: elapsed, savedAt: new Date().toISOString() });
  }, [motion, formatId, cards, Math.floor(elapsed / 10)]);
  useEffect(() => {
    if (!running) saveSandbox({ motion, formatId, cards, elapsedSeconds: elapsed, savedAt: new Date().toISOString() });
  }, [running, motion, formatId, cards, elapsed]);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    try { localStorage.setItem('verdict-color-theme', theme); } catch { /* blocked */ }
  }, [theme]);

  function nextSpeaker(): void {
    setSegmentIndex(index => Math.min(format.segments.length - 1, index + 1));
    setElapsed(0);
    setRunning(false);
    setPoiState(createPoiQueueState(sideOfSegment(format.segments[Math.min(segmentIndex + 1, format.segments.length - 1)].name) === 'opposition' ? 'opposition' : 'proposition', segmentIndex + 1));
  }

  function addArgument(): void {
    const card = createFlowCard({
      ...composer,
      segmentIndex: composer.segmentIndex,
      side: composer.side,
      claim: composer.claim,
      warrant: composer.warrant,
      impact: composer.impact,
    });
    if (!card) return;
    setCards(current => addFlowCard({ cards: current }, card).cards);
    setComposer(current => ({ ...current, claim: '', warrant: '', impact: '' }));
  }

  function setStatus(id: string, status: FlowCardStatus): void {
    setCards(current => updateFlowCard({ cards: current }, id, { status }).cards);
  }

  async function askRebuttal(id: string): Promise<void> {
    if (coachBusy) return;
    setCoachBusy(true);
    setCoachError('');
    try {
      const reply = await requestDebateCoach({
        mode: 'rebuttal', motion, side: 'proposition', formatId,
        focusNodeId: id, nodes: coachNodesFromCards(cards),
      });
      if (reply.mode === 'rebuttal') setRebuttal(reply);
    } catch (error) {
      setCoachError(error instanceof Error ? error.message : 'The coach could not answer right now.');
    } finally { setCoachBusy(false); }
  }

  async function askSparring(): Promise<void> {
    if (coachBusy || !cards.length) return;
    setCoachBusy(true);
    setCoachError('');
    try {
      const reply = await requestDebateCoach({ mode: 'sparring', motion, side: 'proposition', formatId, nodes: coachNodesFromCards(cards) });
      if (reply.mode === 'sparring') setSparring(reply);
    } catch (error) {
      setCoachError(error instanceof Error ? error.message : 'The sparring partner could not answer right now.');
    } finally { setCoachBusy(false); }
  }

  function offerPointOfInformation(): void {
    const fromSide = offeringSide(poiState);
    const result = offerPoi(poiState, {
      fromSide, fromLabel: fromSide === 'proposition' ? 'Proposition bench' : 'Opposition bench',
      nowMs: Date.now(), windowOpen: poiWindowOpen, remainingMs: remaining * 1000,
    });
    setPoiState(result.state);
    setPoiNote(result.ok ? result.message : result.reason);
  }

  function resolvePoi(action: typeof acceptPoi, id: string): void {
    const result = action(poiState, id, Date.now());
    setPoiState(result.state);
    setPoiNote(result.ok ? result.message : result.reason);
  }

  function generateBallot(): void {
    setBallot(buildBallot({ motion, formatId, cards }));
  }

  function startFresh(): void {
    const fresh = resetSandbox(formatId);
    setMotion(fresh.motion);
    setCards(fresh.cards);
    setElapsed(0);
    setRunning(false);
    setBallot(null);
    setRebuttal(null);
    setSparring(null);
  }

  return <div className="sandbox-shell">
    <header className="sandbox-header">
      <a className="sandbox-brand" href="/"><span className="mini-glyph">V</span><span>Verdict <small>DEBATE CLUB · SANDBOX</small></span></a>
      <div className="sandbox-header-actions">
        <Badge tone="success">Guest round</Badge>
        <label className="sandbox-select"><span>Format</span>
          <select value={formatId} onChange={event => { setFormatId(event.target.value); setSegmentIndex(0); setElapsed(0); setRunning(false); }} aria-label="Debate format">
            {SANDBOX_FORMATS.map(entry => <option key={entry.id} value={entry.id}>{entry.label}</option>)}
          </select>
        </label>
        <button type="button" className="button secondary" onClick={() => setTheme(current => current === 'parchment' ? 'espresso' : 'parchment')}>{theme === 'parchment' ? 'Obsidian' : 'Parchment'} theme</button>
        <a className="button primary" href="/">Sign in</a>
      </div>
    </header>

    <main className="sandbox-main">
      <section className="sandbox-hero">
        <p className="eyebrow">ONE-CLICK GUEST ROUND</p>
        <h1>Your first clash in five seconds.</h1>
        <p>A pre-flown {format.name} round with real drops, a live timer, POIs and a four-tab RFD. Edit anything - it stays in this browser and never needs an email.</p>
        <div className="sandbox-chips">
          <span><b>{cards.length}</b> flow points</span>
          <span><b>{format.segments.length}</b> speeches</span>
          <span><b>{cards.filter(card => card.status === 'dropped').length}</b> dropped</span>
          <span>Auto-saved locally</span>
        </div>
      </section>

      <section className="sandbox-console">
        <article className="sandbox-block sandbox-timer" aria-label="Speaker timer">
          <header><span>SPEECH {segmentIndex + 1} / {format.segments.length}</span><b>{segment.name}</b></header>
          <div className={`sandbox-clock ${remaining === 0 ? 'overtime' : remaining <= 30 ? 'warning' : ''}`} aria-live="off">
            <b>{clock(remaining)}</b><span>{clock(elapsed)} spoken · {speakerSide === 'proposition' ? 'Proposition' : 'Opposition'} bench</span>
          </div>
          <div className="live-progress" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={progress} aria-label="Speech progress"><i style={{ width: `${progress}%` }} /></div>
          <div className="sandbox-timer-actions">
            <button type="button" className="button primary" onClick={() => setRunning(value => !value)}>{running ? 'Pause' : elapsed ? 'Resume' : 'Start speech'}</button>
            <button type="button" className="button" onClick={nextSpeaker} disabled={segmentIndex >= format.segments.length - 1}>Next speaker →</button>
            <button type="button" className="quiet-link" onClick={() => { setRunning(false); setElapsed(0); }}>Reset clock</button>
          </div>
          <p className="sandbox-note">{segment.description}</p>
        </article>

        <article className="sandbox-block sandbox-poi" aria-label="Point of information queue">
          <header><span>POI QUEUE</span><b>{pendingPois(poiState).length} waiting</b></header>
          <div className="sandbox-poi-stats"><span><b>{poiStats.offered}</b> offered</span><span><b>{poiStats.accepted}</b> accepted</span><span><b>{Math.round(poiStats.acceptanceRate * 100)}%</b> rate</span></div>
          <button type="button" className="button primary full" onClick={offerPointOfInformation} disabled={!poiWindowOpen || pendingPois(poiState).length >= 2}>Offer POI from {offeringSide(poiState)}</button>
          <p className="sandbox-note">{segment.poiAllowed ? poiWindowOpen ? `POI window open · ${clock(remaining)} left in this speech` : `POIs open after ${segment.protectedTimeSeconds}s and close ${segment.poiCloseBeforeEndSeconds}s before the end.` : 'This format has no POIs in this speech.'}</p>
          {poiNote && <p className="sandbox-note" role="status">{poiNote}</p>}
          <ul className="sandbox-poi-list">
            {pendingPois(poiState).map(offer => <li key={offer.id}>
              <div><b>{offer.fromLabel}</b><small>{Math.max(0, Math.round((Date.now() - offer.offeredAtMs) / 1000))}s ago</small></div>
              <div><button type="button" onClick={() => resolvePoi(acceptPoi, offer.id)}>Accept</button><button type="button" onClick={() => resolvePoi(declinePoi, offer.id)}>Decline</button><button type="button" onClick={() => resolvePoi(withdrawPoi, offer.id)}>Withdraw</button></div>
            </li>)}
            {!pendingPois(poiState).length && <li className="empty">No offers waiting. Start the clock and offer one.</li>}
          </ul>
        </article>
      </section>

      <section className="sandbox-block sandbox-flow" aria-labelledby="sandboxFlowTitle">
        <div className="surface-heading">
          <div><p className="eyebrow">FLOW SHEET</p><h2 id="sandboxFlowTitle">Map a point, then make the coach answer it.</h2><p>Every coach reply is grounded in these cards only - it may cite a card but never invent one.</p></div>
          <button type="button" className="button primary" onClick={() => void askSparring()} disabled={coachBusy || !cards.length}>{coachBusy ? 'Thinking…' : 'Start AI sparring'}</button>
        </div>
        {coachError && <p className="live-error" role="alert">{coachError}</p>}
        {sparring && <div className="sandbox-coach">
          <header><span>SPARRING PARTNER</span><Badge tone={sparring.offline ? 'warning' : 'success'}>{sparring.offline ? 'deterministic engine' : sparring.provider ?? 'AI'}</Badge></header>
          {sparring.clashes.map((clash, index) => <article key={`${clash.nodeId}-${index}`}>
            <span className="eyebrow">CLASH {index + 1} · ON [{labels.get(clash.nodeId) ?? 'FLOW'}]</span>
            <b>{clash.counterClaim}</b>
            <p>{clash.warrant}</p>
            <p><em>Impact:</em> {clash.impact}</p>
            <blockquote>POI: {clash.poi}</blockquote>
          </article>)}
          {sparring.droppedExploits.length > 0 && <div className="sandbox-drops"><b>Pressed drops</b>{sparring.droppedExploits.map(entry => <p key={entry.nodeId}>[{labels.get(entry.nodeId) ?? 'FLOW'}] {entry.why}</p>)}</div>}
          <p className="sandbox-note">{sparring.nextMove}</p>
        </div>}

        <div className="sandbox-composer">
          <label className="field">Claim<input value={composer.claim} onChange={event => setComposer(current => ({ ...current, claim: event.target.value }))} maxLength={400} placeholder="The argument in one sentence" /></label>
          <label className="field">Warrant<input value={composer.warrant} onChange={event => setComposer(current => ({ ...current, warrant: event.target.value }))} maxLength={600} placeholder="Why is it true? The mechanism" /></label>
          <label className="field">Impact<input value={composer.impact} onChange={event => setComposer(current => ({ ...current, impact: event.target.value }))} maxLength={400} placeholder="So what? Who is affected and how much" /></label>
          <div className="sandbox-composer-row">
            <label className="field">Bench<select value={composer.side} onChange={event => setComposer(current => ({ ...current, side: event.target.value as FlowSide }))}>{(['proposition', 'opposition', 'neutral'] as FlowSide[]).map(side => <option key={side} value={side}>{sideLabel(side)}</option>)}</select></label>
            <label className="field">Type<select value={composer.kind} onChange={event => setComposer(current => ({ ...current, kind: event.target.value as FlowCardKind }))}>{FLOW_CARD_KINDS.map(kind => <option key={kind.id} value={kind.id}>{kind.label}</option>)}</select></label>
            <label className="field">Speech<select value={composer.segmentIndex} onChange={event => setComposer(current => ({ ...current, segmentIndex: Number(event.target.value) }))}>{format.segments.map((entry, index) => <option key={entry.name} value={index}>{index + 1}. {entry.name}</option>)}</select></label>
            <button type="button" className="button primary" onClick={addArgument} disabled={composer.claim.trim().length < 3}>Add to flow</button>
          </div>
        </div>

        <div className="sandbox-cards">
          {cards.map(card => <article key={card.id} className={`sandbox-card ${card.side} ${card.status}`}>
            <header>
              <span className="sandbox-card-label">{labels.get(card.id) ?? 'FLOW'}</span>
              <span>{sideLabel(card.side)} · {card.kind}</span>
              <select value={card.status} onChange={event => setStatus(card.id, event.target.value as FlowCardStatus)} aria-label={`Status of ${card.claim}`}>{FLOW_STATUSES.map(status => <option key={status.id} value={status.id}>{status.label}</option>)}</select>
            </header>
            <b>{card.claim}</b>
            {card.warrant && <p><em>W</em>{card.warrant}</p>}
            {card.impact && <p><em>I</em>{card.impact}</p>}
            <footer>
              <button type="button" className="button secondary" onClick={() => void askRebuttal(card.id)} disabled={coachBusy}>{coachBusy ? 'Thinking…' : 'Counter-rebuttal'}</button>
              <button type="button" className="quiet-link" onClick={() => setCards(current => removeFlowCard({ cards: current }, card.id).cards)}>Remove</button>
            </footer>
          </article>)}
          {!cards.length && <p className="arena-empty">The flow is empty. Add a claim above or reset the sample round.</p>}
        </div>

        {rebuttal && <div className="sandbox-rebuttal" aria-live="polite">
          <header><span>SURGICAL REBUTTAL · [{labels.get(rebuttal.nodeId) ?? 'FLOW'}]</span><Badge tone={rebuttal.offline ? 'warning' : 'success'}>{rebuttal.offline ? 'deterministic engine' : rebuttal.provider ?? 'AI'}</Badge><button type="button" className="quiet-link" onClick={() => setRebuttal(null)}>Dismiss</button></header>
          <ol>
            <li><b>Signpost</b><p>{rebuttal.signpost}</p></li>
            <li><b>Counter-warrant</b><p>{rebuttal.counterWarrant}</p>{rebuttal.empiricalExample && <p className="sandbox-example">{rebuttal.empiricalExample}</p>}</li>
            <li><b>Comparative weighing</b><ul><li>{rebuttal.weighing.magnitude}</li><li>{rebuttal.weighing.probability}</li><li>{rebuttal.weighing.timeframe}</li></ul></li>
          </ol>
          {rebuttal.poi && <blockquote>POI to ask: {rebuttal.poi}</blockquote>}
          <p className="sandbox-note">{rebuttal.nextAction}</p>
        </div>}
      </section>

      <section className="sandbox-block sandbox-ballot" aria-labelledby="sandboxBallotTitle">
        <div className="surface-heading">
          <div><p className="eyebrow">ADJUDICATION</p><h2 id="sandboxBallotTitle">Four-tab RFD, bounded scores.</h2><p>The deterministic ballot owns the decision, the drops and every speaker score. AI prose can sharpen the clash but cannot move the number.</p></div>
          <button type="button" className="button primary" onClick={generateBallot} disabled={!cards.length}>Generate RFD</button>
        </div>
        <label className="field sandbox-motion">Motion<input value={motion} onChange={event => setMotion(event.target.value)} maxLength={300} /></label>
        {ballot && <div className="sandbox-ballot-summary">
          <div><b>{ballot.winner === 'tie' ? 'Draw' : ballot.winner === 'proposition' ? 'Proposition wins' : 'Opposition wins'}</b><span>margin {ballot.decisionMargin.toFixed(2)} · {ballot.clash.dropped.length} dropped · {ballot.speakerScores.length} scored speeches</span></div>
          <RfdDrawer ballot={ballot} />
        </div>}
      </section>
    </main>

    <footer className="sandbox-footer">
      <span>Sandbox round · nothing leaves this browser unless you sign in</span>
      <div><button type="button" className="quiet-link" onClick={startFresh}>Reset to the sample round</button><a href="/">Create an account</a></div>
    </footer>
  </div>;
}

// Keep the sample factory reachable from the empty state without another file.
export const freshSandboxState = createSandboxState;
