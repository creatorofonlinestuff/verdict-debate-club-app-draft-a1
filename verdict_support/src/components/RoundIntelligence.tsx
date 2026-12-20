import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Activity, AudioLines, Bell, CircleAlert, Crosshair, Gauge, GitBranch, MessageSquare, Mic, Network, Radar, Scale, Sparkles, Square, Target, Timer, Waves, Wand2 } from 'lucide-react';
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
import { detectFallacies, extractClaimsFromSpeech } from '../lib/flow';
import { CalcPopover } from './CalcPopover';

type FlowTag = 'Claim' | 'Warrant' | 'Impact' | 'Rebuttal' | 'POI' | 'Dropped';
type FlowEntry = { id: string; speech: number; side: 'proposition' | 'opposition'; tag: FlowTag; text: string; parentId: string | null };

const FLOW_TAGS: FlowTag[] = ['Claim', 'Warrant', 'Impact', 'Rebuttal', 'POI'];

const shortId = () => `-${Math.random().toString(36).slice(2, 6)}`;

const stamp = (seconds: number) => {
  const total = Math.max(0, Math.round(seconds));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
};

function Metric({ icon, label, value, hint, formula, title, children }: {
  icon: ReactNode;
  label: string;
  value: ReactNode;
  hint: string;
  formula: string;
  title: string;
  children: ReactNode;
}) {
  return <div className="ri-metric">
    <small>{icon}{label}</small>
    <b>{value}</b>
    <span>{hint}</span>
    <CalcPopover formula={formula} title={title}>{children}</CalcPopover>
  </div>;
}

export function RoundIntelligence({ motion, side, transcript, elapsedSeconds, framework, speechNames, onExtractArguments, poiOpen = false }: {
  motion: string;
  side: 'proposition' | 'opposition';
  transcript: string;
  elapsedSeconds: number;
  framework: ArgumentationFramework;
  speechNames: string[];
  onExtractArguments?: (points: { id: string; side: 'proposition' | 'opposition' | 'neutral'; speech: number }[]) => void;
  poiOpen?: boolean;
}) {
  const [entries, setEntries] = useState<FlowEntry[]>([]);
  const [matrixFilter, setMatrixFilter] = useState<{ tag: FlowTag | ''; speech: number }>({ tag: '', speech: -1 });
  const [tag, setTag] = useState<FlowTag>('Claim');
  const [entryText, setEntryText] = useState('');
  const [speech, setSpeech] = useState(0);
  const [entrySide, setEntrySide] = useState<'proposition' | 'opposition'>(side);
  const [parentId, setParentId] = useState('');
  const [speechDraft, setSpeechDraft] = useState('');
  const [extractNote, setExtractNote] = useState('');
  const [sparringReply, setSparringReply] = useState('');
  const [sparringBusy, setSparringBusy] = useState(false);
  const [acoustic, setAcoustic] = useState<ReturnType<typeof prosodySummary> | null>(null);
  const [capturing, setCapturing] = useState(false);
  const [captureNote, setCaptureNote] = useState('');
  const [liveFlow, setLiveFlow] = useState(false);
  const [liveNote, setLiveNote] = useState('');
  const [fallacyFlags, setFallacyFlags] = useState<{ key: string; label: string; evidence: string; hint: string; at: number }[]>([]);
  const [poiWindows, setPoiWindows] = useState<{ from: number; to: number | null }[]>([]);
  const liveCursor = useRef(0);
  const openPoiWindow = useRef<number | null>(null);
  const elapsedRef = useRef(elapsedSeconds);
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

  useEffect(() => { elapsedRef.current = elapsedSeconds; }, [elapsedSeconds]);

  // Live voice-to-flow: as the Web Speech transcript grows, each complete
  // sentence is extracted into the matrix and screened by the fallacy radar.
  useEffect(() => {
    if (!liveFlow || transcript.length <= liveCursor.current) return;
    const timer = window.setTimeout(() => {
      const chunk = transcript.slice(liveCursor.current);
      const cut = Math.max(chunk.lastIndexOf('.'), chunk.lastIndexOf('!'), chunk.lastIndexOf('?'));
      if (cut < 12) return;
      const text = chunk.slice(0, cut + 1);
      liveCursor.current += cut + 1;
      const at = Math.max(0, Math.round(elapsedRef.current));
      const points = extractClaimsFromSpeech(text, { side: entrySide, maxPoints: 8 });
      if (points.length) {
        setEntries(current => {
          const existingByText = new Map(current.map(entry => [entry.text.toLowerCase(), entry.id]));
          const idByPoint = new Map<string, string>();
          const created: FlowEntry[] = [];
          for (const point of points) {
            const key = point.text.toLowerCase();
            const id = existingByText.get(key) ?? `live${shortId()}`;
            idByPoint.set(point.id, id);
            if (existingByText.has(key)) continue;
            created.push({
              id,
              speech,
              side: point.side === 'opposition' ? 'opposition' : 'proposition',
              tag: point.kind === 'warrant' ? 'Warrant' : 'Claim',
              text: point.text,
              parentId: point.supports ? idByPoint.get(point.supports) ?? null : null,
            });
          }
          return created.length ? [...current, ...created].slice(-160) : current;
        });
      }
      const flags = detectFallacies(text);
      if (flags.length) {
        setFallacyFlags(current => {
          const known = new Set(current.map(flag => `${flag.label}:${flag.evidence}`));
          const fresh = flags
            .filter(flag => !known.has(`${flag.label}:${flag.evidence}`))
            .map(flag => ({ key: `${flag.label}-${at}-${Math.random().toString(36).slice(2, 5)}`, ...flag, at }));
          return fresh.length ? [...fresh, ...current].slice(0, 8) : current;
        });
      }
      setLiveNote(`${points.length} point${points.length === 1 ? '' : 's'} pulled from ${text.trim().split(/\s+/).length} words at ${stamp(at)}.`);
    }, 700);
    return () => window.clearTimeout(timer);
  }, [transcript, liveFlow, entrySide, speech]);

  // Timestamped POI windows: recorded while live flow runs and the floor clock
  // has the POI window open.
  useEffect(() => {
    if (!liveFlow) return;
    if (poiOpen) {
      if (openPoiWindow.current === null) {
        openPoiWindow.current = elapsedSeconds;
        setPoiWindows(current => [...current, { from: elapsedSeconds, to: null }].slice(-8));
      }
      return;
    }
    if (openPoiWindow.current !== null) {
      openPoiWindow.current = null;
      setPoiWindows(current => current.map((windowItem, index) => index === current.length - 1 ? { ...windowItem, to: elapsedSeconds } : windowItem));
    }
  }, [poiOpen, liveFlow, elapsedSeconds]);

  function toggleLiveFlow() {
    setLiveFlow(current => {
      const next = !current;
      if (next) {
        setLiveNote('Listening to the live transcript - new sentences flow into the matrix as you speak.');
      } else {
        openPoiWindow.current = null;
        setLiveNote('Live flow paused. Everything already extracted stays in the matrix.');
      }
      return next;
    });
  }

  function addEntry() {
    const text = entryText.trim().slice(0, 400);
    if (!text) return;
    setEntries(current => [...current, { id: `flow${shortId()}`, speech, side: entrySide, tag, text, parentId: parentId || null }].slice(-120));
    setEntryText('');
    setParentId('');
  }

  function extractSpeech() {
    const source = speechDraft.trim();
    if (!source) { setExtractNote('Paste or dictate a speech first.'); return; }
    const points = extractClaimsFromSpeech(source, { side: entrySide, maxPoints: 12 });
    if (!points.length) { setExtractNote('No claim-like sentences found. Add a stance sentence or a reason.'); return; }
    const idByPoint = new Map<string, string>();
    const created: FlowEntry[] = points.map(point => {
      const id = `auto${shortId()}`;
      idByPoint.set(point.id, id);
      return {
        id,
        speech,
        side: point.side === 'opposition' ? 'opposition' : 'proposition',
        tag: point.kind === 'warrant' ? 'Warrant' : 'Claim',
        text: point.text,
        parentId: point.supports ? idByPoint.get(point.supports) ?? null : null,
      };
    });
    const known = new Set(entries.map(entry => entry.text.toLowerCase()));
    const fresh = created.filter(entry => !known.has(entry.text.toLowerCase()));
    setEntries(current => [...current, ...fresh].slice(-120));
    setExtractNote(`${fresh.length} new points extracted into the matrix and the argument map.`);
    onExtractArguments?.(points.map(point => ({ id: point.id, side: point.side, speech })));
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
        <div className="ri-live">
          <div className="ri-live-head">
            <span className="editorial-kicker"><Radar size={11} /> Live voice-to-flow</span>
            <button type="button" className={`button ${liveFlow ? 'secondary' : 'primary'}`} onClick={toggleLiveFlow} aria-pressed={liveFlow}>
              {liveFlow ? <Square size={12} /> : <Mic size={13} />}{liveFlow ? 'Pause live flow' : 'Start live flow'}
            </button>
          </div>
          <p className="ri-note">{liveNote || 'While you speak, the live transcript is read sentence by sentence: claims and warrants land in the matrix and the fallacy radar flags risky phrasing with timestamps.'}</p>
          {liveFlow && <span className="ri-live-status"><i className="ri-live-dot" aria-hidden="true" /> listening · speech {speech + 1} · {stamp(elapsedSeconds)}</span>}
          {fallacyFlags.length > 0 && <div className="ri-fallacy-radar" role="list" aria-label="Fallacy radar">
            {fallacyFlags.map(flag => <span key={flag.key} className="ri-fallacy" role="listitem" title={flag.hint}>
              <b>{flag.label}</b> · {stamp(flag.at)} <small>{flag.evidence}</small>
            </span>)}
          </div>}
          {poiWindows.length > 0 && <div className="ri-poi-windows" role="list" aria-label="POI windows">
            {poiWindows.map((windowItem, index) => <span key={index} className="ri-poi-window" role="listitem"><Bell size={9} /> POI {stamp(windowItem.from)}–{windowItem.to === null ? 'open' : stamp(windowItem.to)}</span>)}
          </div>}
        </div>
        <div className="ri-speech-editor">
          <div className="ri-speech-editor-head">
            <span className="editorial-kicker">Speech editor</span>
            <button type="button" className="quiet-link" onClick={() => setSpeechDraft(transcript)} disabled={!transcript.trim()}>Load live transcript</button>
          </div>
          <textarea rows={3} value={speechDraft} onChange={event => setSpeechDraft(event.target.value)} maxLength={20000} placeholder="Paste or dictate a speech here - the extractor pulls claims and warrants into the matrix and the argument map." aria-label="Speech editor" />
          <div className="ri-actions">
            <button type="button" className="button primary" onClick={extractSpeech}><Wand2 size={14} />Auto-extract claims &amp; warrants</button>
            <span className="ri-note">{extractNote || 'Extraction links each warrant to the claim it follows.'}</span>
          </div>
        </div>
        <div className="ri-matrix" role="table" aria-label="Clash flow matrix">
          <div className="ri-matrix-row head" role="row">
            <span role="columnheader">Clash</span>
            {speechNames.map((name, index) => <span role="columnheader" key={index} title={name}>{index + 1}</span>)}
            <span role="columnheader">Σ</span>
          </div>
          {FLOW_TAGS.map(matrixTag => {
            const rowTotal = entries.filter(entry => entry.tag === matrixTag).length;
            return <div className="ri-matrix-row" role="row" key={matrixTag}>
              <span role="rowheader" className={`ri-matrix-tag tag-${matrixTag.toLowerCase()}`}>{matrixTag}</span>
              {speechNames.map((_, index) => {
                const count = entries.filter(entry => entry.tag === matrixTag && entry.speech === index).length;
                const active = matrixFilter.tag === matrixTag && matrixFilter.speech === index;
                return <button key={index} type="button" role="cell" className={`ri-matrix-cell ${count ? 'filled' : ''} ${active ? 'active' : ''}`} aria-pressed={active} aria-label={`${matrixTag} in speech ${index + 1}: ${count}`} onClick={() => setMatrixFilter(active ? { tag: '', speech: -1 } : { tag: matrixTag, speech: index })}>{count || '·'}</button>;
              })}
              <span role="cell" className="ri-matrix-total">{rowTotal}</span>
            </div>;
          })}
        </div>
        {matrixFilter.tag && <p className="ri-matrix-note"><b>{matrixFilter.tag}</b> · speech {matrixFilter.speech + 1} · {entries.filter(entry => entry.tag === matrixFilter.tag && entry.speech === matrixFilter.speech).length} entries <button type="button" className="quiet-link" onClick={() => setMatrixFilter({ tag: '', speech: -1 })}>Clear filter</button></p>}
        <div className="ri-flow-grid">
          {speechNames.map((name, index) => {
            const column = entries.filter(entry => entry.speech === index && (!matrixFilter.tag || (entry.tag === matrixFilter.tag && entry.speech === matrixFilter.speech)));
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
        <div className="ri-metrics ri-metrics-single">
          <Metric icon={<CircleAlert size={11} />} label="Dropped" value={dropped.length} hint="opposing claims left unanswered" formula="dropped = opposing Claim without a linked Rebuttal in a later speech" title="How dropped arguments are found">A claim counts as dropped when no rebuttal entry points to it as its parent. Silence on a live claim is treated as a concession, so the round view flags it before the judge does.</Metric>
        </div>
      </section>

      <section className="ri-block">
        <h3>Live speech telemetry</h3>
        <div className="ri-metrics">
          <Metric icon={<Gauge size={11} />} label="Pace" value={rate.wpm} hint={`wpm · ${rate.verdict}`} formula="WPM = words ÷ seconds × 60" title="How pace is measured">Words in the live transcript divided by elapsed floor time. 120-160 wpm is the comfortable adjudication band; above 180 the judge starts losing warrants.</Metric>
          <Metric icon={<MessageSquare size={11} />} label="Fillers" value={fillers.total} hint={`${fillers.perHundredWords}/100 words`} formula="filler rate = filler tokens ÷ words × 100" title="How fillers are counted">Hedges and verbal tics (um, uh, like, you know) are counted in the transcript and normalised per hundred words so a long speech is not punished for its length.</Metric>
          <Metric icon={<Activity size={11} />} label="Cadence" value={cadence.score} hint="/100 clarity" formula="cadence = f(sentence length spread, reading ease, lexical diversity)" title="How cadence is scored">Flesch-Kincaid reading ease is blended with clause depth, sentence-length variation and MTLD lexical diversity. It measures how easily the speech carries, not what it claims.</Metric>
          <Metric icon={<Crosshair size={11} />} label="Clash" value={clash.responsiveness} hint={clash.verdict} formula="clash = 1 − JS(P_opposition ‖ P_rebuttal) weighted by BM25 overlap" title="How clash is measured">The opponent's core terms are retrieved with BM25, then the Jensen-Shannon divergence between the two term distributions is inverted: low divergence means you are answering the actual concepts.</Metric>
          <Metric icon={<Sparkles size={11} />} label="Novelty" value={novelty.novelty} hint={novelty.verdict} formula="novelty = H(S_t | S_1..t−1) ÷ H(S_t)" title="How novelty is measured">Shannon entropy of the current half of the speech against the conditional entropy given earlier material. Genuine extension content has high conditional entropy; a re-hash has low.</Metric>
          <Metric icon={<Scale size={11} />} label="Rubric" value={rubric.total} hint={`· ${rubric.band}`} formula="WSDC total = 40% content + 40% style + 20% strategy" title="How the rubric is scored">Flow survival, clash responsiveness, pace, fillers, pitch variance and cadence map onto Content / Style / Strategy (Matter / Manner / Method in BP) with line-level drills.</Metric>
        </div>
        <div className="ri-metrics ri-acoustic">
          <Metric icon={<Waves size={11} />} label="Mean pitch" value={acoustic?.meanPitch ?? '–'} hint="Hz · voiced frames" formula="f0 = sampleRate ÷ best NSDF lag" title="How pitch is tracked">Each microphone frame is centred and scored with McLeod's normalised square difference function; the shortest near-maximal lag wins to avoid octave-down errors.</Metric>
          <Metric icon={<AudioLines size={11} />} label="Pitch spread" value={acoustic?.pitchStdDev ?? '–'} hint={`Hz · monotone risk ${acoustic?.monotoneRisk ?? '–'}`} formula="σ_f0 = stddev(voiced f0 frames)" title="How pitch spread is read">Standard deviation of voiced f0 frames. Under ~10 Hz reads monotone; 20-40 Hz is expressive. Capture acoustics below to fill this in.</Metric>
          <Metric icon={<Timer size={11} />} label="Voiced" value={acoustic ? `${Math.round(acoustic.voicedRatio * 100)}%` : '–'} hint={`cadence ${acoustic?.cadence ?? '–'}`} formula="voiced ratio = voiced frames ÷ all frames" title="How voicing is measured">A frame counts as voiced when its RMS energy clears the silence floor and NSDF confidence is at least 0.5. Low ratios mean pauses, not necessarily bad delivery.</Metric>
        </div>
        <div className="ri-actions">
          <button className="button secondary" type="button" onClick={() => void captureAcoustics()}>{capturing ? 'Stop and analyse' : 'Capture acoustics'}</button>
          <span className="ri-note">{captureNote || 'Microphone audio stays in this tab; only summary numbers are kept.'}</span>
        </div>
        {acoustic && <ul className="ri-advice">{acoustic.advice.map(item => <li key={item}>{item}</li>)}</ul>}
        <ul className="ri-advice">{rubric.drills.slice(0, 4).map(item => <li key={item}>{item}</li>)}</ul>
      </section>

      <section className="ri-block">
        <h3>Argument semantics</h3>
        <div className="ri-metrics">
          <Metric icon={<Network size={11} />} label="Grounded" value={framework.arguments.length} hint="arguments in the map" formula="grounded = least fixed point of the characteristic function F" title="How the grounded extension is built">Start from unattacked arguments, add everything defended by the set, and repeat until nothing changes. It is unique and always sceptical - the safest reading of the round.</Metric>
          <Metric icon={<GitBranch size={11} />} label="Stable" value={stable.length ? stable.map(extension => extension.length).join(' / ') : 'none'} hint="extension sizes" formula="stable E: E is conflict-free and E ∪ F(E) = args" title="How stable extensions are found">A stable extension attacks everything outside it and contains no internal conflict. Several stable extensions mean the round genuinely has competing coherent readings.</Metric>
          <Metric icon={<Target size={11} />} label="Semi-stable" value={semiStable.length} hint="arguments · maximises range" formula="semi-stable = admissible E maximising |E ∪ F(E)|" title="How the semi-stable extension is chosen">Among admissible sets it picks one with the largest range (accepted plus attacked). It is a tie-breaker between stable readings, never a replacement for the grounded one.</Metric>
          <Metric icon={<Scale size={11} />} label="Audience" value={`${analyseForAudience(vaf, DEFAULT_AUDIENCES[0].id).surviving.length}/${framework.arguments.length}`} hint={`survive · ${DEFAULT_AUDIENCES.length} value lenses`} formula="audience value = Σ w_i · v_i(arg) accumulated along attack chains" title="How audience weighting works">Each judge lens gives weights to equity, security, dignity and liberty. Arguments accumulate value down attack chains, and the highest-valued extension wins for that audience - the table below lists all four.</Metric>
          <Metric icon={<Crosshair size={11} />} label="Bottleneck" value={bottlenecks[0]?.betweenness ?? 0} hint={bottlenecks[0]?.argument ?? 'no bottleneck yet'} formula="score = .55·betweenness + .25·PageRank + .2·grounded loss on removal" title="How bottlenecks are ranked">Betweenness (Brandes) finds arguments on the most shortest attack paths; PageRank finds heavily attacked hubs; the removal term measures how many grounded arguments disappear if this one falls.</Metric>
        </div>
        <div className="ri-audience-table" role="table" aria-label="Audience weighting">
          {DEFAULT_AUDIENCES.map(audience => {
            const analysis = analyseForAudience(vaf, audience.id);
            return <div role="row" key={audience.id}><b>{audience.name}</b><span>{analysis.surviving.length} survive · {analysis.defeated.length} defeated</span><small>{audience.values.join(' › ')}</small></div>;
          })}
        </div>
        <h3>Bottleneck arguments</h3>
        <ul className="ri-bottlenecks">{bottlenecks.map(item => <li key={item.argument}><b>{item.argument}</b><span>betweenness {item.betweenness} · PageRank {item.pagerank} · collapses {item.collapses}</span></li>)}</ul>
      </section>

      <section className="ri-block">
        <h3>AI sparring &amp; POIs</h3>
        <div className="ri-actions">
          <button className="button primary" type="button" onClick={() => void startSparring()} disabled={sparringBusy}>{sparringBusy ? 'Sparring…' : 'Spar with the opponent'}</button>
        </div>
        <div className="ri-metrics ri-metrics-single">
          <Metric icon={<Bell size={11} />} label="POI window" value={poiAdvice.open ? 'OPEN' : 'WAIT'} hint={poiAdvice.advice} formula="open while protectedRemaining = 0 and remaining > 20s" title="How the POI window is decided">Protected time is subtracted from the remaining floor clock; a POI is advised only after protection ends and while more than twenty seconds remain.</Metric>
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
