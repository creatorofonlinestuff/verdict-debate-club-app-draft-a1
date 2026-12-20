import { useEffect, useMemo, useRef, useState } from 'react';
import { localApi } from '../lib/local-api';
import { startDictation } from '../lib/speech';
import { fillerDensity, speakingRate } from '../lib/models/prosody';
import { buildSparringPrompt, buildWhipDrill, generateLivePois, parseSparringReply, weakestLink, type LivePoi, type WhipDrill } from '../lib/models/sparring';
import { clashAnalysis } from '../lib/models/clash';
import { CalcPopover } from './CalcPopover';
import { Badge, Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from './ui';

const SPEECH_LENGTHS = [120, 180, 240, 300, 420];

function bell(): void {
  try {
    const Constructor = window.AudioContext;
    if (!Constructor) return;
    const context = new Constructor();
    const oscillator = context.createOscillator();
    const gain = context.createGain();
    oscillator.frequency.value = 660;
    gain.gain.setValueAtTime(0.0001, context.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.2, context.currentTime + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, context.currentTime + 0.4);
    oscillator.connect(gain);
    gain.connect(context.destination);
    oscillator.start();
    oscillator.stop(context.currentTime + 0.42);
  } catch { /* audio is optional */ }
}

export function SparringRoom({ motion, side, accessToken }: { motion: string; side: 'proposition' | 'opposition'; accessToken?: string }) {
  const [speechSeconds, setSpeechSeconds] = useState(240);
  const [remaining, setRemaining] = useState(240);
  const [running, setRunning] = useState(false);
  const [transcript, setTranscript] = useState('');
  const [interim, setInterim] = useState('');
  const [listening, setListening] = useState(false);
  const [speechNote, setSpeechNote] = useState('');
  const [pois, setPois] = useState<LivePoi[]>([]);
  const [aiPois, setAiPois] = useState<string[]>([]);
  const [aiNote, setAiNote] = useState('');
  const [aiBusy, setAiBusy] = useState(false);
  const [drills, setDrills] = useState<WhipDrill[]>([]);
  const [mode, setMode] = useState<'speech' | 'drill'>('speech');
  const [drillRunning, setDrillRunning] = useState(false);
  const [drillElapsed, setDrillElapsed] = useState(0);
  const [drillPoi, setDrillPoi] = useState<LivePoi | null>(null);
  const [drillAnswer, setDrillAnswer] = useState('');
  const [drillLog, setDrillLog] = useState<{ id: number; question: string; answer: string; responsiveness: number; verdict: string }[]>([]);
  const dictation = useRef<{ stop: () => void } | null>(null);

  const elapsed = Math.max(0, speechSeconds - remaining);
  const rate = speakingRate(transcript, elapsed);
  const fillers = fillerDensity(transcript);
  const weak = useMemo(() => weakestLink(transcript), [transcript]);

  useEffect(() => {
    if (!running) return;
    const id = window.setInterval(() => {
      setRemaining(current => {
        const next = current - 1;
        if (next === 0) bell();
        if (next <= 0) {
          setRunning(false);
          setDrills(buildWhipDrill(transcript, side));
        }
        return next;
      });
    }, 1000);
    return () => window.clearInterval(id);
  }, [running, transcript, side]);

  // A fresh POI every 30 seconds of speech, targeting the weakest links.
  useEffect(() => {
    if (!running || elapsed === 0 || elapsed % 30 !== 0 || transcript.trim().length < 60) return;
    const generated = generateLivePois(transcript, 3);
    setPois(current => {
      const merged = [...current];
      for (const item of generated) if (!merged.some(existing => existing.question === item.question)) merged.push({ ...item, at: elapsed });
      return merged.slice(-6);
    });
  }, [elapsed, running, transcript]);

  useEffect(() => () => dictation.current?.stop(), []);

  // Live drill clock and a fresh POI every twelve seconds.
  useEffect(() => {
    if (!drillRunning) return;
    const id = window.setInterval(() => setDrillElapsed(value => value + 1), 1000);
    return () => window.clearInterval(id);
  }, [drillRunning]);

  useEffect(() => {
    if (!drillRunning || drillElapsed === 0 || drillElapsed % 12 !== 0) return;
    const source = transcript.trim() || motion || 'A practice motion on public transport funding';
    const generated = generateLivePois(source, 4);
    setDrillPoi(generated[drillLog.length % Math.max(1, generated.length)] ?? null);
    bell();
  }, [drillElapsed, drillRunning, transcript, motion, drillLog.length]);

  function toggleListening() {
    if (listening) { dictation.current?.stop(); dictation.current = null; setListening(false); return; }
    setSpeechNote('');
    dictation.current = startDictation((finalText, interimText) => {
      if (finalText) setTranscript(current => `${current}${current ? ' ' : ''}${finalText.trim()}`.slice(0, 60_000));
      setInterim(interimText);
    }, (active, error) => {
      setListening(active);
      if (error) setSpeechNote(error);
    });
  }

  function reset() {
    setRunning(false);
    setRemaining(speechSeconds);
    setTranscript('');
    setInterim('');
    setPois([]);
    setAiPois([]);
    setDrills([]);
    setAiNote('');
  }

  async function requestAiPoi() {
    if (aiBusy || transcript.trim().length < 20) return;
    setAiBusy(true);
    setAiNote('');
    try {
      const context = buildSparringPrompt({
        motion: motion || 'A practice motion',
        side,
        flowClaims: transcript.split(/(?<=[.!?])\s+/).slice(-4),
        history: [],
        message: 'Give me one sharp point of information on my weakest logical link. One question, no preamble.',
      });
      const result = await localApi<{ reply?: string; offline?: boolean }>('/api/coach', {
        method: 'POST',
        headers: accessToken ? { authorization: `Bearer ${accessToken}` } : undefined,
        body: { mode: 'case-building', motion: motion || 'A practice motion', side, message: context.conversation, history: [], context: {} },
      });
      const parsed = result.reply ? parseSparringReply(result.reply) : { points: [], pois: [] };
      const question = parsed.pois[0] ?? parsed.points[0];
      if (question) setAiPois(current => [question.slice(0, 260), ...current].slice(0, 4));
      else setAiNote('The AI reply had no usable question - use the live POIs below.');
    } catch {
      setAiNote('AI sparring is unavailable right now - use the live POIs below.');
    } finally {
      setAiBusy(false);
    }
  }

  function answerDrill() {
    if (!drillPoi || !drillAnswer.trim()) return;
    const analysis = clashAnalysis(drillPoi.question, drillAnswer);
    setDrillLog(current => [{ id: Date.now(), question: drillPoi.question, answer: drillAnswer.trim(), responsiveness: analysis.responsiveness, verdict: analysis.verdict }, ...current].slice(0, 12));
    setDrillAnswer('');
    setDrillPoi(null);
  }

  return <section className="arena-panel sparring-room" aria-labelledby="sparringRoomTitle">
    <div className="surface-heading">
      <div><p className="eyebrow">PRACTICE SPARRING ROOM</p><h2 id="sparringRoomTitle">Deliver a speech, take live POIs, then drill.</h2><p>Speak or type. POIs target your weakest link every 30 seconds; the whip drill turns unanswered claims into rebuttal cards.</p></div>
      <span className={`arena-phase ${running ? 'live' : 'paused'}`}>{running ? `${Math.floor(elapsed / 60)}:${String(elapsed % 60).padStart(2, '0')} spoken` : 'READY'}</span>
    </div>

    <div className="sparring-mode" role="tablist" aria-label="Sparring mode">
      <button type="button" role="tab" aria-selected={mode === 'speech'} className={mode === 'speech' ? 'selected' : ''} onClick={() => setMode('speech')}>Speech practice</button>
      <button type="button" role="tab" aria-selected={mode === 'drill'} className={mode === 'drill' ? 'selected' : ''} onClick={() => setMode('drill')}>Live AI Sparring &amp; POI drill</button>
    </div>

    <div className="sparring-grid">
      <div className="sparring-speech">
        <div className={`sparring-clock ${remaining <= 0 ? 'overtime' : ''}`}>
          <b>{Math.floor(Math.max(0, remaining) / 60)}:{String(Math.max(0, remaining) % 60).padStart(2, '0')}</b>
          <div className="arena-clock-bar" aria-hidden="true"><i style={{ width: `${Math.min(100, Math.max(0, (elapsed / Math.max(1, speechSeconds)) * 100))}%` }} /></div>
          <div className="sparring-clock-meta">
            <span>{rate.words} words · {rate.wpm} wpm · {fillers.total} fillers</span>
            <span>{weak ? `Weak link: ${weak.reason}` : 'Start speaking to find your weak link.'}</span>
          </div>
        </div>
        <div className="sparring-controls">
          <select value={speechSeconds} onChange={event => { const value = Number(event.target.value); setSpeechSeconds(value); setRemaining(value); setRunning(false); }} aria-label="Speech length">{SPEECH_LENGTHS.map(value => <option key={value} value={value}>{value / 60} minutes</option>)}</select>
          <button type="button" className="button primary" onClick={() => setRunning(value => !value)}>{running ? 'Pause' : remaining === speechSeconds ? 'Start speech' : 'Resume'}</button>
          <button type="button" className="button secondary" onClick={() => { setRunning(false); setDrills(buildWhipDrill(transcript, side)); }} disabled={transcript.trim().length < 20}>End &amp; drill</button>
          <button type="button" className="quiet-link" onClick={reset}>Reset</button>
        </div>
        <div className="sparring-input">
          <button type="button" className={`voice-button ${listening ? 'listening' : ''}`} aria-pressed={listening} onClick={toggleListening}>{listening ? '■ Stop listening' : '◖ Speak'}</button>
          <textarea value={transcript} onChange={event => setTranscript(event.target.value)} rows={6} maxLength={60000} placeholder="Your speech appears here as you speak - or type the outline you would deliver." aria-label="Speech transcript or outline" />
          {interim && <p className="arena-interim"><i>{interim}</i></p>}
          {speechNote && <p className="ri-note">{speechNote}</p>}
        </div>
      </div>

      <aside className="sparring-pois" aria-labelledby="sparringPoisTitle">
        <div className="sparring-pois-head"><h3 id="sparringPoisTitle">Live POIs</h3><button type="button" className="button secondary" onClick={() => void requestAiPoi()} disabled={aiBusy || transcript.trim().length < 20}>{aiBusy ? 'Thinking…' : 'AI POI'}</button></div>
        {aiNote && <p className="ri-note">{aiNote}</p>}
        {aiPois.map((question, index) => <article key={`ai-${index}`} className="sparring-poi ai"><span className="sparring-poi-time">AI</span><p>{question}</p></article>)}
        {pois.length ? [...pois].reverse().map((poi, index) => <article key={`${poi.question}-${index}`} className="sparring-poi">
          <span className="sparring-poi-time">{Math.floor(poi.at / 60)}:{String(poi.at % 60).padStart(2, '0')}</span>
          <p>{poi.question}</p>
          <small>On: {poi.target}</small>
        </article>) : <p className="arena-empty">POIs appear here as you speak. Each one targets the sentence with the least mechanism, evidence or stakeholder support.</p>}
        <CalcPopover formula="weakest = argmin(mechanism + evidence + stakeholder + weighing signals)" title="How live POIs are chosen">Every sentence is scored for causal connectives, evidence words, named stakeholders and weighing language. The lowest-scoring sentence gets a targeted question, so you practise answering the point you would actually struggle with.</CalcPopover>
      </aside>
    </div>

    {mode === 'drill' && <section className="sparring-live-drill" aria-labelledby="sparringLiveDrillTitle">
      <div className="surface-heading"><div><p className="eyebrow">LIVE AI SPARRING &amp; POI DRILL</p><h3 id="sparringLiveDrillTitle">Take a POI every twelve seconds.</h3><p>Answer the question, paste your answer, and the clash model scores how directly you engaged the premise.</p></div>
        <button type="button" className="button primary" onClick={() => { setDrillRunning(value => !value); if (!drillRunning) { setDrillElapsed(0); setDrillPoi(null); } }}>{drillRunning ? 'End drill' : 'Start drill'}</button>
      </div>
      <div className="sparring-live-grid">
        <div className="sparring-clock">
          <b>{Math.floor(drillElapsed / 60)}:{String(drillElapsed % 60).padStart(2, '0')}</b>
          <div className="arena-clock-bar" aria-hidden="true"><i style={{ width: `${((drillElapsed % 12) / 12) * 100}%` }} /></div>
          <div className="sparring-clock-meta"><span>{drillLog.length} answered · {drillRunning ? 'drill live' : 'paused'}</span><span>POI every 12s</span></div>
        </div>
        <div className="sparring-poi ai">
          <span className="sparring-poi-time">POI</span>
          <p>{drillPoi?.question ?? (drillRunning ? 'Watching your last answer for the weakest link…' : 'Start the drill to receive a targeted POI.')}</p>
          {drillPoi && <small>On: {drillPoi.target}</small>}
          <textarea rows={3} value={drillAnswer} onChange={event => setDrillAnswer(event.target.value)} maxLength={1200} placeholder="Your answer: concede the premise, then respond to it…" aria-label="Answer to the POI" />
          <button type="button" className="button secondary" onClick={answerDrill} disabled={!drillPoi || !drillAnswer.trim()}>Answer &amp; score</button>
        </div>
      </div>
      {drillLog.length > 0 && <Table aria-label="POI drill log">
        <TableHeader><TableRow><TableHead>POI</TableHead><TableHead>Your answer</TableHead><TableHead className="numeric">Clash</TableHead><TableHead>Verdict</TableHead></TableRow></TableHeader>
        <TableBody>{drillLog.map(item => <TableRow key={item.id}>
          <TableCell>{item.question}</TableCell>
          <TableCell>{item.answer}</TableCell>
          <TableCell className="numeric">{item.responsiveness}</TableCell>
          <TableCell><Badge tone={item.responsiveness >= 0.6 ? 'success' : item.responsiveness >= 0.35 ? 'warning' : 'danger'}>{item.verdict}</Badge></TableCell>
        </TableRow>)}</TableBody>
      </Table>}
      <CalcPopover formula="clash = 1 − JS(P_poi ‖ P_answer), weighted by BM25 term overlap" title="How the drill scores answers">Your answer is tokenised against the POI: shared core terms raise the score and drifting to unrelated vocabulary lowers it. The verdict bands the responsiveness so you can see whether you met the premise or talked past it.</CalcPopover>
    </section>}

    {drills.length > 0 && <section className="sparring-drill" aria-labelledby="sparringDrillTitle">
      <div className="surface-heading"><div><p className="eyebrow">POST-SPEECH DRILL</p><h3 id="sparringDrillTitle">Whip &amp; rebuttal drill</h3><p>Dropped claims become rebuttal cards with a ready whip line.</p></div></div>
      <div className="sparring-drill-grid">{drills.map(card => <article key={card.id} className="sparring-drill-card">
        <header><span>{card.title}</span></header>
        <p className="sparring-dropped"><b>Dropped:</b> {card.dropped}</p>
        <p><em>C</em>{card.claim}</p>
        <p><em>W</em>{card.warrant}</p>
        <p><em>I</em>{card.impact}</p>
        <blockquote>{card.whipLine}</blockquote>
      </article>)}</div>
      <CalcPopover formula="dropped = early claim with no later sentence sharing ≥ 2 content terms" title="How dropped points are found">The speech is split at 60%: claims come from the first part, responses from the rest. A claim with no later response that shares two content terms counts as unanswered and becomes a drill card.</CalcPopover>
    </section>}
  </section>;
}
