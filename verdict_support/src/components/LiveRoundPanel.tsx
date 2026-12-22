import { useEffect, useMemo, useRef, useState } from 'react';
import { startDictation } from '../lib/speech';
import {
  applySpeechResult, browserAnnouncer, createLiveSpeech, liveMetrics, liveTranscript,
  pacingAdvice, rollingPace, speakerTimeline, startLiveSpeech, stopLiveSpeech, timekeeperCue,
  type LiveSpeechState,
} from '../lib/speech/live';
import {
  acceptPoi, advancePoiSegment, createPoiQueueState, declinePoi, expirePois, offerPoi,
  offeringSide, pendingPois, poiTelemetry, withdrawPoi,
} from '../lib/debate/poi';
import { applyRoomAction, getFormatConfig, parseRoomTimerState, timerSnapshot, type RoomTimerState } from '../lib/timers';
import { buildBallot, type Ballot } from '../lib/adjudicator/ballot';
import type { FlowColumn } from '../lib/flow';
import type { FlowBoardCard } from '../lib/flowing/flowBoard';
import { ResilientStorage } from '../lib/resilientStorage';
import { Dialog, DialogTrigger, SheetContent } from './ui/dialog';
import { Tabs, TabsContent, TabsList, TabsTrigger } from './ui/tabs';

const clock = (milliseconds: number, round: 'ceil' | 'floor' = 'floor'): string => {
  const total = Math.max(0, round === 'ceil' ? Math.ceil(milliseconds / 1000) : Math.floor(milliseconds / 1000));
  return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
};

const sideOf = (column: FlowColumn | undefined): 'proposition' | 'opposition' =>
  column?.side === 'opposition' ? 'opposition' : 'proposition';

// Local-first round snapshot: timer, POI queue, transcript and ballot survive a
// refresh or a provider outage. Server sync reuses the same payload once a
// round id is attached; nothing is discarded while offline.
const roundStorage = new ResilientStorage({ namespace: 'verdict-live-round', schemaVersion: 1 });
type SavedLiveRound = { timerState?: unknown; poiState?: unknown; live?: unknown; ballot?: unknown; motion?: unknown; savedAt?: string };
const STALE_ROUND_MS = 6 * 60 * 60 * 1000;
const savedRound = (formatId: string): SavedLiveRound => {
  const saved = roundStorage.read<SavedLiveRound>(formatId, {}).data;
  const savedAt = Date.parse(String(saved.savedAt ?? ''));
  return Number.isFinite(savedAt) && Date.now() - savedAt <= STALE_ROUND_MS ? saved : {};
};
const savedTimer = (value: unknown): string | RoomTimerState | null | undefined =>
  typeof value === 'string' ? value : value && typeof value === 'object' ? value as RoomTimerState : undefined;
const isSavedPoi = (value: unknown): value is ReturnType<typeof createPoiQueueState> =>
  Boolean(value) && typeof value === 'object' && Array.isArray((value as { offers?: unknown }).offers);
const isSavedLive = (value: unknown): value is LiveSpeechState =>
  Boolean(value) && typeof value === 'object' && Array.isArray((value as { chunks?: unknown }).chunks);
const isSavedBallot = (value: unknown): value is Ballot =>
  Boolean(value) && typeof value === 'object' && Array.isArray((value as { rfdParagraphs?: unknown }).rfdParagraphs);
const restoredLive = (value: unknown, segmentIndex: number, speaker: string): LiveSpeechState => {
  if (!isSavedLive(value)) return createLiveSpeech(segmentIndex, speaker);
  return { ...value, running: false, interim: '', endedAtMs: value.endedAtMs ?? value.chunks.at(-1)?.atMs ?? value.startedAtMs };
};

export function LiveRoundPanel({ formatId, columns, cards }: { formatId: string; columns: FlowColumn[]; cards: FlowBoardCard[] }) {
  const format = getFormatConfig(formatId);
  const restoredRef = useRef<SavedLiveRound | null>(null);
  if (restoredRef.current === null) restoredRef.current = savedRound(formatId);
  const restored = restoredRef.current;
  const [timerState, setTimerState] = useState(() => parseRoomTimerState(savedTimer(restored.timerState), formatId));
  const [now, setNow] = useState(() => Date.now());
  const [timerError, setTimerError] = useState('');
  const [poiState, setPoiState] = useState(() => isSavedPoi(restored.poiState) ? restored.poiState : createPoiQueueState(sideOf(columns[0]), 0));
  const [poiMessage, setPoiMessage] = useState('');
  const [live, setLive] = useState<LiveSpeechState>(() => restoredLive(restored.live, 0, columns[0]?.name ?? 'Speaker'));
  const [listening, setListening] = useState(false);
  const [speechError, setSpeechError] = useState('');
  const [manualDraft, setManualDraft] = useState('');
  const [motion, setMotion] = useState(() => typeof restored.motion === 'string' ? restored.motion : '');
  const [ballot, setBallot] = useState<Ballot | null>(() => isSavedBallot(restored.ballot) ? restored.ballot : null);
  const dictationRef = useRef<{ stop: () => void } | null>(null);
  const announcedRef = useRef<Set<string>>(new Set());
  const announcer = useMemo(() => browserAnnouncer(), []);

  const snapshot = timerSnapshot(timerState, now);
  const segment = format.segments[snapshot.segmentIndex] ?? format.segments[0];
  const poiStats = poiTelemetry(poiState);
  const metrics = liveMetrics(live, now);
  const rolling = rollingPace(live, now);
  const timeline = speakerTimeline(live);
  const ticking = timerState.timer.phase === 'running' || timerState.prep.phase === 'running' || live.running;

  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 500);
    return () => window.clearInterval(id);
  }, [ticking]);

  const formatRef = useRef(formatId);
  useEffect(() => {
    if (formatRef.current === formatId) return;
    formatRef.current = formatId;
    const saved = savedRound(formatId);
    setTimerState(parseRoomTimerState(savedTimer(saved.timerState), formatId));
    setPoiState(isSavedPoi(saved.poiState) ? saved.poiState : createPoiQueueState(sideOf(columns[0]), 0));
    setLive(restoredLive(saved.live, 0, columns[0]?.name ?? 'Speaker'));
    setBallot(isSavedBallot(saved.ballot) ? saved.ballot : null);
    setMotion(typeof saved.motion === 'string' ? saved.motion : '');
    setPoiMessage('');
    announcedRef.current.clear();
  }, [formatId, columns]);

  useEffect(() => {
    roundStorage.write(formatId, { timerState, poiState, live, ballot, motion, savedAt: new Date().toISOString() });
  }, [formatId, timerState, poiState, live, ballot, motion]);

  useEffect(() => {
    setPoiState(current => expirePois(current, now).state);
  }, [now]);

  useEffect(() => () => { dictationRef.current?.stop(); }, []);

  const announceOnce = (key: string, text: string) => {
    if (announcedRef.current.has(key)) return;
    announcedRef.current.add(key);
    announcer.speak(text);
  };

  useEffect(() => {
    if (snapshot.phase !== 'running') return;
    const key = (name: string) => `${snapshot.segmentIndex}:${name}`;
    if (segment.protectedTimeSeconds > 0 && snapshot.elapsedMs >= segment.protectedTimeSeconds * 1000) {
      announceOnce(key('protected'), timekeeperCue('protected-end'));
    }
    if (snapshot.remainingMs > 0 && snapshot.remainingMs <= 60_000) {
      announceOnce(key('minute'), timekeeperCue('one-minute'));
    }
    if (snapshot.remainingMs === 0 && snapshot.elapsedMs >= snapshot.durationSeconds * 1000) {
      announceOnce(key('time'), timekeeperCue('time'));
    }
    if (snapshot.overtimeMs >= 15_000) {
      announceOnce(key('grace'), timekeeperCue('grace', 0));
    }
  }, [snapshot.phase, snapshot.segmentIndex, snapshot.elapsedMs, snapshot.remainingMs, snapshot.overtimeMs, snapshot.durationSeconds, segment.protectedTimeSeconds, announcer]);

  function timerAction(action: string) {
    setTimerError('');
    try {
      const next = applyRoomAction(timerState, action, Date.now());
      setTimerState(next);
      if (action === 'next' || action === 'previous' || action === 'reset') {
        const index = next.segmentIndex;
        const side = sideOf(columns[index]);
        setPoiState(current => advancePoiSegment(current, index, side, Date.now()));
        setLive(createLiveSpeech(index, columns[index]?.name ?? 'Speaker'));
        dictationRef.current?.stop();
        dictationRef.current = null;
        setListening(false);
      }
    } catch (error) {
      setTimerError(error instanceof Error ? error.message : 'The timer could not run that action.');
    }
  }

  function offer() {
    const fromSide = offeringSide(poiState);
    const result = offerPoi(poiState, {
      fromSide,
      fromLabel: fromSide === 'proposition' ? 'Proposition bench' : 'Opposition bench',
      nowMs: Date.now(),
      windowOpen: snapshot.poiWindowOpen,
      remainingMs: snapshot.remainingMs,
    });
    setPoiState(result.state);
    setPoiMessage(result.ok ? result.message : result.reason);
  }

  function resolvePoi(action: typeof acceptPoi, id: string) {
    const result = action(poiState, id, Date.now());
    setPoiState(result.state);
    setPoiMessage(result.ok ? result.message : result.reason);
  }

  function toggleDictation() {
    if (live.running) {
      dictationRef.current?.stop();
      dictationRef.current = null;
      setLive(current => stopLiveSpeech(current, Date.now()));
      return;
    }
    setSpeechError('');
    setLive(current => startLiveSpeech(current, Date.now()));
    const handle = startDictation(
      (finalText, interimText) => setLive(current => applySpeechResult(current, { finalText, interimText }, Date.now())),
      (isListening, error) => {
        setListening(isListening);
        if (error) setSpeechError(error);
      },
    );
    dictationRef.current = handle;
  }

  function addManualChunk() {
    const text = manualDraft.replace(/\s+/g, ' ').trim();
    if (!text) return;
    setLive(current => applySpeechResult(current.running ? current : startLiveSpeech(current, Date.now()), { finalText: text }, Date.now()));
    setManualDraft('');
  }

  function adjudicate() {
    const transcripts: Record<number, string> = {};
    if (live.chunks.length) transcripts[live.segmentIndex] = liveTranscript(live);
    setBallot(buildBallot({ motion: motion.trim() || 'Practice round on the floor motion', formatId, cards, transcripts }));
  }

  const progress = Math.max(0, Math.min(100, Math.round((snapshot.elapsedMs / Math.max(1, snapshot.durationSeconds * 1000)) * 100)));
  const prepRemaining = snapshot.prep.remainingMs;
  const prepProgress = Math.max(0, Math.min(100, Math.round((snapshot.prep.elapsedMs / Math.max(1, snapshot.prep.durationSeconds * 1000)) * 100)));
  const poiOpenPercent = segment.poiAllowed ? Math.max(0, Math.min(100, (segment.protectedTimeSeconds / Math.max(1, segment.durationSeconds)) * 100)) : 0;
  const poiClosePercent = segment.poiAllowed ? Math.max(poiOpenPercent, Math.min(100, ((segment.durationSeconds - segment.poiCloseBeforeEndSeconds) / Math.max(1, segment.durationSeconds)) * 100)) : 0;
  const bellBadges = [
    segment.protectedTimeSeconds > 0 ? { atSeconds: segment.protectedTimeSeconds, label: 'POIs open', kind: 'protected' } : null,
    segment.poiAllowed && segment.poiCloseBeforeEndSeconds > 0 ? { atSeconds: segment.durationSeconds - segment.poiCloseBeforeEndSeconds, label: 'POIs close', kind: 'poi-close' } : null,
    segment.durationSeconds > 90 ? { atSeconds: segment.durationSeconds - 60, label: '1 min left', kind: 'minute' } : null,
    { atSeconds: segment.durationSeconds, label: 'Time', kind: 'time' },
  ].filter((badge): badge is { atSeconds: number; label: string; kind: string } => Boolean(badge))
    .sort((left, right) => left.atSeconds - right.atSeconds)
    .reduce<{ atSeconds: number; label: string; kind: string }[]>((merged, badge) => {
      const existing = merged.find(entry => entry.atSeconds === badge.atSeconds);
      if (existing) existing.label = `${existing.label} · ${badge.label}`;
      else merged.push({ ...badge });
      return merged;
    }, []);

  return <section className="surface live-round" aria-labelledby="liveRoundHeading">
    <div className="surface-heading">
      <div>
        <p className="eyebrow">LIVE ROUND CONSOLE</p>
        <h2 id="liveRoundHeading">Timer, POIs, speech and the RFD.</h2>
        <p>Everything runs in this browser. The timer follows server-style injected clocks; the transcript never leaves the device unless you submit it.</p>
      </div>
      <div className="live-window-stack">
        <span className="live-autosave">AUTOSAVED LOCALLY</span>
        <span className={`live-window ${snapshot.poiWindowOpen ? 'open' : 'closed'}`}>{snapshot.poiWindowOpen ? 'POI window open' : 'POI window closed'}</span>
      </div>
    </div>

    <div className="live-console-grid">
      <article className="live-block live-timer" aria-label="Speaker timer">
        <header><span>SPEECH {String(snapshot.segmentIndex + 1).padStart(2, '0')} / {String(snapshot.segmentCount).padStart(2, '0')}</span><b>{segment.name}</b></header>
        <div className={`live-clock ${snapshot.overtimeMs > 0 ? 'overtime' : snapshot.remainingMs <= 60_000 ? 'warning' : ''}`} aria-live="off">
          <b>{clock(snapshot.remainingMs, 'ceil')}</b>
          <span>{snapshot.overtimeMs > 0 ? `+${clock(snapshot.overtimeMs)} over` : `${clock(snapshot.elapsedMs)} spoken`}</span>
        </div>
        <div className="live-progress" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={progress} aria-label="Speech progress"><i style={{ width: `${progress}%` }} /></div>
        <div className={`live-floor-map ${segment.poiAllowed ? '' : 'no-poi'}`} aria-hidden="true">
          <i className="protected" style={{ width: `${poiOpenPercent}%` }} />
          <i className="poi-window" style={{ width: `${Math.max(0, poiClosePercent - poiOpenPercent)}%` }} />
          <i className="closed" style={{ width: `${Math.max(0, 100 - poiClosePercent)}%` }} />
          <b className="cursor" style={{ left: `${progress}%` }} />
        </div>
        <div className="live-floor-legend">
          {segment.poiAllowed ? <><span><i className="protected" />Protected</span><span><i className="poi-window" />POI window</span><span><i className="closed" />Final minute</span></> : <span>No POIs in this speech</span>}
        </div>
        <div className="live-bells" aria-label="Bell schedule">
          {bellBadges.map(badge => <span key={`${badge.kind}-${badge.atSeconds}`} className={`${badge.kind} ${snapshot.elapsedMs >= badge.atSeconds * 1000 ? 'passed' : ''}`}>
            <b>{clock(badge.atSeconds * 1000)}</b>{badge.label}
          </span>)}
        </div>
        <div className="live-timer-actions">
          <button type="button" className="button primary" onClick={() => timerAction(timerState.timer.phase === 'running' ? 'pause' : timerState.timer.phase === 'paused' ? 'resume' : 'start')}>{timerState.timer.phase === 'running' ? 'Pause' : timerState.timer.phase === 'paused' ? 'Resume' : 'Start'}</button>
          <button type="button" className="button" onClick={() => timerAction('previous')} disabled={snapshot.segmentIndex === 0}>← Previous</button>
          <button type="button" className="button" onClick={() => timerAction('next')} disabled={snapshot.segmentIndex >= snapshot.segmentCount - 1}>Next →</button>
          <button type="button" className="quiet-link" onClick={() => timerAction('reset')}>Reset round</button>
        </div>
        {timerError && <p className="live-error" role="alert">{timerError}</p>}
        <div className="live-prep">
          <div><span className="eyebrow">PREP BANK</span><b>{clock(prepRemaining, 'ceil')}</b><small>of {clock(snapshot.prep.durationSeconds * 1000)}</small></div>
          <div className="live-progress" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={prepProgress} aria-label="Prep time used"><i style={{ width: `${prepProgress}%` }} /></div>
          <div className="live-prep-actions">
            <button type="button" onClick={() => timerAction(timerState.prep.phase === 'running' ? 'prep-pause' : timerState.prep.phase === 'paused' ? 'prep-resume' : 'prep-start')}>{timerState.prep.phase === 'running' ? 'Pause prep' : timerState.prep.phase === 'paused' ? 'Resume prep' : 'Start prep'}</button>
            <button type="button" onClick={() => timerAction('prep-reset')}>Reset prep</button>
          </div>
        </div>
      </article>

      <article className="live-block live-poi" aria-label="Point of information queue">
        <header><span>POI QUEUE · SEGMENT {snapshot.segmentIndex + 1}</span><b>{pendingPois(poiState).length} waiting</b></header>
        <div className="live-poi-stats">
          <span><b>{poiStats.offered}</b> offered</span>
          <span><b>{poiStats.accepted}</b> accepted</span>
          <span><b>{Math.round(poiStats.acceptanceRate * 100)}%</b> rate</span>
        </div>
        <button type="button" className="button primary full" onClick={offer} disabled={!snapshot.poiWindowOpen || pendingPois(poiState).length >= 2}>Offer POI from {offeringSide(poiState)}</button>
        <p className={`live-note ${snapshot.poiWindowOpen ? '' : 'muted'}`}>{snapshot.poiWindowOpen ? `Open for ${clock(snapshot.remainingMs, 'ceil')} · protected time ${segment.protectedTimeSeconds}s` : segment.poiAllowed ? 'POIs open after protected time and close before the final minute.' : 'This speech does not allow POIs.'}</p>
        {poiMessage && <p className="live-message" role="status">{poiMessage}</p>}
        <ul className="live-poi-list">
          {pendingPois(poiState).map(offer => <li key={offer.id}>
            <div><b>{offer.fromLabel}</b><small>{Math.max(0, Math.round((now - offer.offeredAtMs) / 1000))}s ago</small></div>
            <div className="live-poi-actions">
              <button type="button" onClick={() => resolvePoi(acceptPoi, offer.id)}>Accept</button>
              <button type="button" onClick={() => resolvePoi(declinePoi, offer.id)}>Decline</button>
              <button type="button" onClick={() => resolvePoi(withdrawPoi, offer.id)}>Withdraw</button>
            </div>
          </li>)}
          {!pendingPois(poiState).length && <li className="empty">No offers waiting. The speaker decides; the timer decides when.</li>}
        </ul>
      </article>
    </div>

    <div className="live-lower-grid">
    <article className="live-block live-speech" aria-label="Live speech transcription">
      <header><span>LIVE TRANSCRIPT · {segment.name}</span><b className={listening ? 'listening' : ''}>{listening ? '● listening' : live.running ? 'capturing' : 'idle'}</b></header>
      <div className="live-speech-actions">
        <button type="button" className="button primary" onClick={toggleDictation}>{live.running ? 'Stop speech' : 'Start speech'}</button>
        <span className="live-elapsed">{clock(metrics.elapsedSeconds * 1000)} · {metrics.words} words</span>
      </div>
      {speechError && <p className="live-error" role="alert">{speechError}</p>}
      <div className="live-pacing">
        <div className={`live-pace ${metrics.pace.replaceAll(' ', '-')}`}><b>{rolling.wpm}</b><span>rolling wpm · {rolling.trend}</span></div>
        <div><b>{metrics.wordsPerMinute}</b><span>average wpm</span></div>
        <div><b>{metrics.fillerTotal}</b><span>fillers · {metrics.fillersPerMinute}/min</span></div>
        <div><b>{timeline.length}</b><span>speaker segment{timeline.length === 1 ? '' : 's'}</span></div>
      </div>
      <p className="live-advice">{pacingAdvice(metrics)}</p>
      <div className="live-manual">
        <label className="field">Add transcript text<input value={manualDraft} onChange={event => setManualDraft(event.target.value)} onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); addManualChunk(); } }} maxLength={2000} placeholder="Type a line when the microphone is unavailable…" /></label>
        <button type="button" className="button" onClick={addManualChunk} disabled={!manualDraft.trim()}>Add line</button>
      </div>
      <ol className="live-transcript" aria-live="polite">
        {live.chunks.slice(-10).map(chunk => <li key={chunk.id}><time>{clock(chunk.atMs - (live.startedAtMs ?? chunk.atMs))}</time><span>{chunk.text}</span></li>)}
        {live.interim && <li className="interim"><time>now</time><span>{live.interim}</span></li>}
        {!live.chunks.length && !live.interim && <li className="empty">{live.running ? 'Listening for the first words…' : 'Start the speech, or add a line manually.'}</li>}
      </ol>
      {metrics.fillers.length > 0 && <div className="live-chips">{metrics.fillers.map(filler => <i key={filler.word}>{filler.word} <b>{filler.count}</b></i>)}</div>}
    </article>

    <article className="live-block live-adjudication" aria-label="Reason for decision">
      <header><span>ADJUDICATION</span><b>{ballot ? (ballot.winner === 'tie' ? 'Draw' : ballot.winner === 'proposition' ? 'Proposition' : 'Opposition') : 'not yet decided'}</b></header>
      <div className="live-adjudication-input">
        <label className="field">Motion<input value={motion} onChange={event => setMotion(event.target.value)} maxLength={300} placeholder="This House would…" /></label>
        <button type="button" className="button primary" onClick={adjudicate} disabled={!cards.length}>Generate RFD</button>
      </div>
      {!cards.length && <p className="live-note muted">Add flow cards above and the adjudicator can weigh them.</p>}
      {ballot && <div className="live-ballot">
        <div className="live-ballot-head">
          <b>{ballot.winner === 'tie' ? 'Draw' : ballot.winner === 'proposition' ? 'Proposition wins' : 'Opposition wins'}</b>
          <span>margin {ballot.decisionMargin.toFixed(2)} · {ballot.clash.propositionSurviving}P / {ballot.clash.oppositionSurviving}O surviving · {ballot.clash.dropped.length} dropped</span>
        </div>
        <div className="live-ballot-summary">
          <p>{ballot.rfdParagraphs[0]}</p>
          <Dialog>
            <DialogTrigger asChild>
              <button type="button" className="button primary">Open ballot drawer</button>
            </DialogTrigger>
            <SheetContent
              side="right"
              title="Ballot & reason for decision"
              description={`${ballot.motion} · ${ballot.winner === 'tie' ? 'Draw' : ballot.winner === 'proposition' ? 'Proposition' : 'Opposition'} on a ${ballot.decisionMargin.toFixed(2)} margin`}
            >
              <Tabs defaultValue="decision" className="live-ballot-tabs">
                <TabsList>
                  <TabsTrigger value="decision">Decision</TabsTrigger>
                  <TabsTrigger value="drops">Drops{ballot.clash.dropped.length ? ` (${ballot.clash.dropped.length})` : ''}</TabsTrigger>
                  <TabsTrigger value="rubric">Rubric</TabsTrigger>
                  <TabsTrigger value="drill">Next argument</TabsTrigger>
                </TabsList>
                <TabsContent value="decision">
                  <div className="live-voting-issues">
                    <h3>Voting issues &amp; clash synthesis</h3>
                    {ballot.votingIssues.map((issue, index) => <article key={issue.id}>
                      <span>{String(index + 1).padStart(2, '0')} · {issue.side}</span>
                      <b>{issue.title}</b>
                      <p>{issue.detail}</p>
                      <small>weight {issue.weight.toFixed(2)}</small>
                    </article>)}
                    {!ballot.votingIssues.length && <p className="live-note">No flow cards were submitted.</p>}
                  </div>
                  <div className="live-rfd">{ballot.rfdParagraphs.map((paragraph, index) => <p key={index}>{paragraph}</p>)}</div>
                </TabsContent>
                <TabsContent value="drops">
                  {ballot.clash.dropped.length ? <ul className="live-drop-list">
                    {ballot.clash.dropped.map(entry => <li key={entry.id}><span>{entry.side}</span><b>{entry.claim}</b><small>unanswered on the flow</small></li>)}
                  </ul> : <p className="live-note">No argument was left completely unanswered.</p>}
                  <p className="live-note">A drop is credited to the other bench only when no later speech links an answer. The adjudicator confirms every flag.</p>
                </TabsContent>
                <TabsContent value="rubric">
                  <div className="live-score-grid">{ballot.speakerScores.map(score => <div key={score.segmentIndex}><b>{score.points}</b><span>{score.speaker}</span><small>{score.rubric.band}</small></div>)}</div>
                  <div className="live-rubric-list">
                    {ballot.speakerScores.map(score => <article key={score.segmentIndex}>
                      <header><b>{score.points}</b><span>{score.speaker}</span><small>{score.scale.toUpperCase()} · {score.rubric.band}</small></header>
                      <ul>{score.rubric.criteria.map(criterion => <li key={criterion.id}><span>{criterion.label}</span><b>{criterion.score}</b></li>)}</ul>
                      <p>{score.rubric.drills[0]}</p>
                    </article>)}
                    {!ballot.speakerScores.length && <p className="live-note">No speech text was available to score.</p>}
                  </div>
                </TabsContent>
                <TabsContent value="drill">
                  {ballot.drill ? <div className="live-drill">
                    <span className="eyebrow">BETTER NEXT ARGUMENT · {ballot.drill.side}</span>
                    <h3>Target: {ballot.drill.target}</h3>
                    <blockquote>{ballot.drill.rebuttal}</blockquote>
                    <p><b>Weigh:</b> {ballot.drill.weighing}</p>
                    <p><b>POI to ask:</b> {ballot.drill.poi}</p>
                  </div> : <p className="live-note">Both benches need material before a drill can be generated.</p>}
                </TabsContent>
              </Tabs>
              {ballot.fallacyAlerts.length > 0 && <div className="live-chips warning">{ballot.fallacyAlerts.map(alert => <i key={`${alert.cardId}-${alert.flag.id}`}>{alert.flag.label} <b>{alert.segmentIndex + 1}</b></i>)}</div>}
            </SheetContent>
          </Dialog>
        </div>
      </div>}
    </article>
    </div>
  </section>;
}
