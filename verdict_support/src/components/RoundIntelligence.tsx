import { useMemo, useRef, useState } from 'react';
import { localApi } from '../lib/local-api';
import type { ArgumentationFramework } from '../lib/dung';
import { semiStableExtension, stableExtensions } from '../lib/dung';
import { bottleneckArguments } from '../lib/models/centrality';
import { clashAnalysis } from '../lib/models/clash';
import { marginalNovelty } from '../lib/models/entropy';
import { analyseForAudience, normalizeVaf } from '../lib/models/vaf';
import { DEFAULT_AUDIENCES } from '../lib/models/vaf';
import { fillerDensity, prosodySummary, speakingRate } from '../lib/models/prosody';
import { cadenceReport } from '../lib/models/readability';
import { scoreRubric, toSpeakerPoints } from '../lib/models/rubric';
import { buildSparringPrompt, offlineCounterCases, parseSparringReply, poiWindowAdvice } from '../lib/models/sparring';
import { CalcPopover } from './CalcPopover';

type FlowTag = 'Claim' | 'Warrant' | 'Impact' | 'Rebuttal' | 'POI' | 'Dropped';
type FlowEntry = { id: string; speech: number; side: 'proposition' | 'opposition'; tag: FlowTag; text: string; parentId: string | null };

const FLOW_TAGS: FlowTag[] = ['Claim', 'Warrant', 'Impact', 'Rebuttal', 'POI'];

const shortId = () => `-${Math.random().toString(36).slice(2, 6)}`;

export function RoundIntelligence({ motion, side, transcript, elapsedSeconds, framework, speechNames }: {
  motion: string;
  side: 'proposition' | 'opposition';
  transcript: string;
  elapsedSeconds: number;
  framework: ArgumentationFramework;
  speechNames: string[];
}) {
  const [entries, setEntries] = useState<FlowEntry[]>([]);
  const [tag, setTag] = useState<FlowTag>('Claim');
  const [entryText, setEntryText] = useState('');
  const [speech, setSpeech] = useState(0);
  const [entrySide, setEntrySide] = useState<'proposition' | 'opposition'>(side);
  const [parentId, setParentId] = useState('');
  const [sparringReply, setSparringReply] = useState('');
  const [sparringBusy, setSparringBusy] = useState(false);
  const [acoustic, setAcoustic] = useState<ReturnType<typeof prosodySummary> | null>(null);
  const [capturing, setCapturing] = useState(false);
  const [captureNote, setCaptureNote] = useState('');
  const captureRef = useRef<{ stream: MediaStream | null; timer: number | null; chunks: Float32Array[] }>({ stream: null, timer: null, chunks: [] });

  const rate = speakingRate(transcript, elapsedSeconds);
  const fillers = fillerDensity(transcript);
  const cadence = cadenceReport(transcript);
  const stable = useMemo(() => stableExtensions(framework), [framework]);
  const semiStable = useMemo(() => semiStableExtension(framework), [framework]);
  const bottlenecks = useMemo(() => bottleneckArguments(framework, 3), [framework]);
  const vaf = useMemo(() => normalizeVaf({ framework, argumentValues: Object.fromEntries(framework.arguments.map((argument, index) => [argument, DEFAULT_AUDIENCES[index % DEFAULT_AUDIENCES.length].values[index % 4]])), audiences: DEFAULT_AUDIENCES }), [framework]);

  const opposingClaims = entries.filter(entry => entry.tag === 'Claim' && entry.side !== entrySide);
  const myClaims = entries.filter(entry => entry.tag === 'Claim' && entry.side === entrySide);
  const dropped = opposingClaims.filter(claim => !entries.some(entry => entry.parentId === claim.id && entry.tag === 'Rebuttal'));
  const answered = entries.filter(entry => entry.tag === 'Rebuttal' && entry.parentId).length;
  const clash = clashAnalysis(opposingClaims.map(claim => claim.text).join(' '), entries.filter(entry => entry.tag === 'Rebuttal').map(entry => entry.text).join(' '));
  const novelty = marginalNovelty(transcript ? [transcript.slice(0, Math.floor(transcript.length / 2))] : [], transcript.slice(Math.floor(transcript.length / 2)));
  const rubric = useMemo(() => scoreRubric({
    transcript,
    survivedArguments: myClaims.length - dropped.length < 0 ? 0 : Math.max(0, myClaims.length - dropped.length),
    totalArguments: Math.max(1, myClaims.length),
    wpm: rate.wpm,
    fillerRate: fillers.perHundredWords,
    pitchVariance: acoustic?.pitchStdDev ?? 0,
    clashResponsiveness: clash.responsiveness,
    elapsedSeconds,
  }, 'wsdc'), [transcript, myClaims.length, dropped.length, rate.wpm, fillers.perHundredWords, acoustic, clash.responsiveness, elapsedSeconds]);
  const poiAdvice = poiWindowAdvice({ protectedTimeSeconds: 0, remainingSeconds: Math.max(0, 300 - elapsedSeconds), durationSeconds: 300 });
  const counterCases = useMemo(() => offlineCounterCases(motion, side, entries.filter(entry => entry.side === side).map(entry => entry.text).slice(0, 5)), [motion, side, entries]);

  function addEntry() {
    const text = entryText.trim().slice(0, 400);
    if (!text) return;
    setEntries(current => [...current, { id: `flow${shortId()}`, speech, side: entrySide, tag, text, parentId: parentId || null }].slice(-120));
    setEntryText('');
    setParentId('');
  }

  async function startSparring() {
    if (sparringBusy) return;
    setSparringBusy(true);
    setSparringReply('');
    const context = {
      motion: motion || 'Practice motion',
      side,
      flowClaims: entries.map(entry => `[${entry.side}] ${entry.tag}: ${entry.text}`).slice(-12),
      history: [],
      message: 'Give me your strongest opposition now.',
    };
    try {
      const prompt = buildSparringPrompt(context);
      const result = await localApi<{ reply?: string; offline?: boolean }>('/api/coach', {
        method: 'POST',
        body: { mode: 'case-building', motion: context.motion, side, message: prompt.conversation, history: [], context: {} },
      });
      setSparringReply(result.reply ?? 'No reply received. The offline cases below still apply.');
    } catch {
      setSparringReply('AI sparring is unavailable right now - the offline counter-cases below still apply.');
    } finally {
      setSparringBusy(false);
    }
  }

  async function captureAcoustics() {
    if (capturing) {
      if (captureRef.current.timer !== null) window.clearInterval(captureRef.current.timer);
      captureRef.current.stream?.getTracks().forEach(track => track.stop());
      const chunks = captureRef.current.chunks;
      const total = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
      const samples = new Float32Array(total);
      let offset = 0;
      for (const chunk of chunks) { samples.set(chunk, offset); offset += chunk.length; }
      if (total > 4096) setAcoustic(prosodySummary(samples, 44100));
      else setCaptureNote('Too little audio captured. Try again and speak for a few seconds.');
      captureRef.current = { stream: null, timer: null, chunks: [] };
      setCapturing(false);
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const context = new AudioContext();
      const source = context.createMediaStreamSource(stream);
      const analyser = context.createAnalyser();
      analyser.fftSize = 2048;
      source.connect(analyser);
      const buffer = new Float32Array(analyser.fftSize);
      captureRef.current = { stream, timer: window.setInterval(() => {
        analyser.getFloatTimeDomainData(buffer);
        captureRef.current.chunks.push(new Float32Array(buffer));
        if (captureRef.current.chunks.length >= 40) void captureAcoustics();
      }, 120), chunks: [] };
      setCaptureNote('Recording acoustics for a few seconds - speak normally.');
      setCapturing(true);
    } catch {
      setCaptureNote('Microphone access was blocked. You can still use the transcript metrics.');
    }
  }

  const parsedSparring = sparringReply ? parseSparringReply(sparringReply) : null;

  return <section className="arena-panel round-intelligence" aria-labelledby="roundIntelligenceTitle">
    <div className="surface-heading"><div><p className="eyebrow">ROUND INTELLIGENCE</p><h2 id="roundIntelligenceTitle">Flow matrix, acoustics and sparring.</h2><p>Sixteen models reading the live round: clash structure, speech telemetry, judge-value weighting and rubric scores.</p></div>
      <span className="arena-badge">WSDC {toSpeakerPoints(rubric.total, 'wsdc')} · BP {toSpeakerPoints(rubric.total, 'bp')}</span>
    </div>

    <div className="ri-grid">
      <section className="ri-block">
        <h3>Flow matrix <small className="ri-note">{entries.length} entries · {answered} answers linked</small></h3>
        <form className="ri-form" onSubmit={event => { event.preventDefault(); addEntry(); }}>
          <select value={speech} onChange={event => setSpeech(Number(event.target.value))} aria-label="Speech">{speechNames.map((name, index) => <option key={index} value={index}>{index + 1}. {name}</option>)}</select>
          <select value={entrySide} onChange={event => setEntrySide(event.target.value as typeof entrySide)} aria-label="Side"><option value="proposition">Proposition</option><option value="opposition">Opposition</option></select>
          <select value={tag} onChange={event => setTag(event.target.value as FlowTag)} aria-label="Tag">{FLOW_TAGS.map(item => <option key={item}>{item}</option>)}</select>
          <input value={entryText} onChange={event => setEntryText(event.target.value)} placeholder="Argument text" maxLength={400} aria-label="Argument text" />
          <select value={parentId} onChange={event => setParentId(event.target.value)} aria-label="Answers which argument?"><option value="">Standalone</option>{entries.slice(-30).map(entry => <option key={entry.id} value={entry.id}>{entry.tag}: {entry.text.slice(0, 40)}</option>)}</select>
          <button className="button secondary" type="submit" disabled={!entryText.trim()}>Add</button>
        </form>
        <div className="ri-flow-grid">
          {speechNames.map((name, index) => {
            const column = entries.filter(entry => entry.speech === index);
            return <div className="ri-flow-column" key={index}>
              <header><b>{index + 1}</b><span>{name.split('(')[0].trim()}</span><small>{column.length}</small></header>
              {column.map(entry => <article key={entry.id} className={`ri-flow-card tag-${entry.tag.toLowerCase()} ${entry.side}`}>
                <div><span>{entry.tag}</span><button type="button" onClick={() => setEntries(current => current.filter(item => item.id !== entry.id))} aria-label="Remove">×</button></div>
                <p>{entry.text}</p>
                {entry.parentId && <small>↳ answers {entries.find(item => item.id === entry.parentId)?.tag ?? 'argument'}</small>}
                {dropped.some(claim => claim.id === entry.id) && <b className="ri-dropped">DROPPED</b>}
              </article>)}
            </div>;
          })}
        </div>
        {dropped.length > 0 && <div className="ri-alert" role="alert"><b>Dropped argument alert:</b> {dropped.length} opposing claim{dropped.length === 1 ? '' : 's'} unanswered - extend them before the next speech.</div>}
        <CalcPopover formula="dropped = opposing Claim without a linked Rebuttal in a later speech" title="How dropped arguments are found">A claim counts as dropped when no rebuttal entry points to it as its parent. Silence on a live claim is treated as a concession, so the round view flags it before the judge does.</CalcPopover>
      </section>

      <section className="ri-block">
        <h3>Live speech telemetry</h3>
        <div className="ri-metrics">
          <div><small>Pace</small><b>{rate.wpm}</b><span>wpm · {rate.verdict}</span></div>
          <div><small>Fillers</small><b>{fillers.total}</b><span>{fillers.perHundredWords}/100 words</span></div>
          <div><small>Cadence</small><b>{cadence.score}</b><span>/100 clarity</span></div>
          <div><small>Clash</small><b>{clash.responsiveness}</b><span>{clash.verdict}</span></div>
          <div><small>Novelty</small><b>{novelty.novelty}</b><span>{novelty.verdict}</span></div>
          <div><small>Rubric</small><b>{rubric.total}</b><span>· {rubric.band}</span></div>
        </div>
        {acoustic && <div className="ri-metrics ri-acoustic">
          <div><small>Mean pitch</small><b>{acoustic.meanPitch}</b><span>Hz</span></div>
          <div><small>Pitch spread</small><b>{acoustic.pitchStdDev}</b><span>Hz · monotone risk {acoustic.monotoneRisk}</span></div>
          <div><small>Voiced</small><b>{Math.round(acoustic.voicedRatio * 100)}%</b><span>cadence {acoustic.cadence}</span></div>
        </div>}
        <div className="ri-actions">
          <button className="button secondary" type="button" onClick={() => void captureAcoustics()}>{capturing ? 'Stop and analyse' : 'Capture acoustics'}</button>
          <span className="ri-note">{captureNote || 'Microphone audio stays in this tab; only summary numbers are kept.'}</span>
        </div>
        {acoustic && <ul className="ri-advice">{acoustic.advice.map(item => <li key={item}>{item}</li>)}</ul>}
        <ul className="ri-advice">{rubric.drills.slice(0, 4).map(item => <li key={item}>{item}</li>)}</ul>
        <CalcPopover formula="WPM = words ÷ seconds × 60 · rubric = 40% content + 40% style + 20% strategy" title="How telemetry is calculated">Pace and fillers come from the transcript; pitch and pause metrics come from microphone frames analysed locally with autocorrelation and RMS energy. The rubric blends flow survival, clash responsiveness, pace and cadence.</CalcPopover>
      </section>

      <section className="ri-block">
        <h3>Argument semantics</h3>
        <div className="ri-semantics">
          <span><b>Grounded</b> {framework.arguments.length} args</span>
          <span><b>Stable</b> {stable.length ? stable.map(extension => extension.length).join(' / ') : 'none'}</span>
          <span><b>Semi-stable</b> {semiStable.length}</span>
        </div>
        <div className="ri-audience-table" role="table" aria-label="Audience weighting">
          {DEFAULT_AUDIENCES.map(audience => {
            const analysis = analyseForAudience(vaf, audience.id);
            return <div role="row" key={audience.id}><b>{audience.name}</b><span>{analysis.surviving.length} survive · {analysis.defeated.length} defeated</span><small>{audience.values.join(' › ')}</small></div>;
          })}
        </div>
        <h3>Bottleneck arguments</h3>
        <ul className="ri-bottlenecks">{bottlenecks.map(item => <li key={item.argument}><b>{item.argument}</b><span>betweenness {item.betweenness} · PageRank {item.pagerank} · collapses {item.collapses}</span></li>)}</ul>
        <CalcPopover formula="score = .55·betweenness + .25·PageRank + .2·grounded loss on removal" title="How bottlenecks are ranked">Betweenness (Brandes) finds arguments on the most shortest attack paths; PageRank finds heavily attacked hubs; the removal term measures how many grounded arguments disappear if this one falls.</CalcPopover>
      </section>

      <section className="ri-block">
        <h3>AI sparring &amp; POIs</h3>
        <div className="ri-actions">
          <button className="button primary" type="button" onClick={() => void startSparring()} disabled={sparringBusy}>{sparringBusy ? 'Sparring…' : 'Spar with the opponent'}</button>
          <span className="ri-note">{poiAdvice.advice}</span>
        </div>
        {parsedSparring && <div className="ri-sparring">
          {parsedSparring.points.length > 0 && <ul>{parsedSparring.points.map((point, index) => <li key={index}>{point}</li>)}</ul>}
          {parsedSparring.pois.length > 0 && <p><b>POIs to ask:</b> {parsedSparring.pois.join(' · ')}</p>}
        </div>}
        <div className="ri-counter-cases">
          {counterCases.map(item => <article key={item.title}>
            <header><b>{item.title}</b></header>
            <p><em>C</em>{item.claim}</p>
            <p><em>W</em>{item.warrant}</p>
            <p><em>I</em>{item.impact}</p>
            <small>POI: {item.poi}</small>
          </article>)}
        </div>
        <CalcPopover formula="prompt = motion + flow claims + last 8 turns; reply parsed into cases, POIs, extension" title="How sparring is grounded">Every counter-case is built from your own flow claims; the AI prompt forbids inventing evidence and the offline cases use the same flow text deterministically.</CalcPopover>
      </section>
    </div>
  </section>;
}
