import { useMemo, useRef, useState } from 'react';
import { localApi } from '../lib/local-api';
import { ResilientStorage } from '../lib/resilientStorage';
import {
  DOSSIER_PROMPT, briefToTable, buildOfflineBrief, forgeArgument, parseAiBrief, parseYouTubeId, sanitizeClips,
  youTubeEmbedUrl, type DossierBrief, type DossierClip, type ForgedArgument,
} from '../lib/dossier';

const clipStorage = new ResilientStorage({ namespace: 'verdict-dossier', schemaVersion: 1 });

export function StimuliDossier({ topic: suggestedTopic, accessToken, onForge }: {
  topic?: string;
  accessToken?: string;
  onForge: (argument: ForgedArgument) => void;
}) {
  const [topic, setTopic] = useState(suggestedTopic ?? '');
  const [brief, setBrief] = useState<DossierBrief | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');
  const [excerpt, setExcerpt] = useState('');
  const [side, setSide] = useState<ForgedArgument['side']>('proposition');
  const [forged, setForged] = useState<ForgedArgument | null>(null);
  const [clipUrl, setClipUrl] = useState('');
  const [clipTitle, setClipTitle] = useState('');
  const [clips, setClips] = useState<DossierClip[]>(() => sanitizeClips(clipStorage.read<unknown>('clips', []).data));
  const excerptRef = useRef<HTMLTextAreaElement>(null);

  const effectiveTopic = topic.trim() || suggestedTopic || '';
  const table = useMemo(() => brief ? briefToTable(brief) : [], [brief]);

  async function generateBrief() {
    if (busy) return;
    const motion = effectiveTopic.trim();
    if (motion.length < 5) { setNote('Write a motion of at least five characters first.'); return; }
    setBusy(true);
    setNote('');
    try {
      const payload = await localApi<{ reply?: string; offline?: boolean }>('/api/coach', {
        method: 'POST',
        headers: accessToken ? { authorization: `Bearer ${accessToken}` } : undefined,
        body: {
          mode: 'case-building',
          motion,
          side,
          message: DOSSIER_PROMPT(motion),
          history: [],
          context: { goals: [], interests: [] },
        },
      });
      const parsed = payload.reply ? parseAiBrief(motion, payload.reply) : null;
      if (parsed) {
        setBrief(parsed);
        setNote(payload.offline ? 'Generated in local mode.' : 'Balanced brief generated.');
      } else {
        setBrief(buildOfflineBrief(motion));
        setNote(payload.reply ? 'The AI reply was not in a usable brief shape, so the offline scaffold is shown. Its notes remain in the coach tab.' : 'No AI reply, so the offline scaffold is shown.');
      }
    } catch (error) {
      setBrief(buildOfflineBrief(motion));
      setNote(error instanceof Error ? `AI unavailable (${error.message}). Offline scaffold shown.` : 'AI unavailable. Offline scaffold shown.');
    } finally {
      setBusy(false);
    }
  }

  function forge(kind: ForgedArgument['kind']) {
    const textarea = excerptRef.current;
    const selected = textarea && textarea.selectionStart !== textarea.selectionEnd
      ? excerpt.slice(textarea.selectionStart, textarea.selectionEnd)
      : excerpt;
    const argument = forgeArgument(selected, { side, kind, topic: effectiveTopic });
    if (!argument) { setNote('Paste or highlight an excerpt first.'); return; }
    setForged(argument);
    setNote('');
  }

  function addClip() {
    const videoId = parseYouTubeId(clipUrl);
    if (!videoId) { setNote('That is not a YouTube link or video id.'); return; }
    const clip: DossierClip = { id: `clip-${videoId}-${Date.now()}`, title: clipTitle.trim().slice(0, 120) || 'Debate clip', videoId, note: '' };
    const next = sanitizeClips([clip, ...clips]);
    setClips(next);
    clipStorage.write('clips', next);
    setClipUrl('');
    setClipTitle('');
    setNote('Clip embedded.');
  }

  function removeClip(id: string) {
    const next = clips.filter(item => item.id !== id);
    setClips(next);
    clipStorage.write('clips', next);
  }

  return <aside className="stimuli-dossier" aria-labelledby="stimuliDossierTitle">
    <header className="stimuli-dossier-head">
      <div><p className="eyebrow">EVIDENCE &amp; STIMULI DOSSIER</p><h2 id="stimuliDossierTitle">Build the case beside the flow.</h2></div>
      <span className="stimuli-dossier-badge">{brief ? brief.generatedBy === 'ai' ? 'AI BRIEF' : 'LOCAL BRIEF' : 'READY'}</span>
    </header>

    <label className="field stimuli-topic">Motion or topic
      <input value={topic} onChange={event => setTopic(event.target.value)} placeholder={suggestedTopic || 'This House would…'} maxLength={300} />
    </label>
    <div className="stimuli-brief-actions">
      <button type="button" className="button primary" onClick={() => void generateBrief()} disabled={busy}>{busy ? 'Building brief…' : brief ? 'Regenerate brief' : 'Generate balanced brief'}</button>
      <button type="button" className="button secondary" onClick={() => { setBrief(buildOfflineBrief(effectiveTopic || 'This House would change the current policy')); setNote('Offline scaffold loaded instantly.'); }}>Offline scaffold</button>
    </div>
    {note && <p className="stimuli-note" role="status">{note}</p>}

    {brief && <section className="stimuli-brief" aria-label="Balanced policy brief">
      <div className="stimuli-brief-columns">
        <article className="stimuli-brief-side proposition"><h3>Proposition</h3><ul>{brief.proposition.map((point, index) => <li key={index}>{point}</li>)}</ul></article>
        <article className="stimuli-brief-side opposition"><h3>Opposition</h3><ul>{brief.opposition.map((point, index) => <li key={index}>{point}</li>)}</ul></article>
      </div>
      <p className="stimuli-weighing"><b>Weigh this round:</b> {brief.weighing}</p>
      <div className="stimuli-table-wrap">
        <table className="stimuli-table">
          <caption>Comparative evidence table</caption>
          <thead><tr><th scope="col">Criterion</th><th scope="col">Proposition</th><th scope="col">Opposition</th></tr></thead>
          <tbody>{table.map(row => <tr key={row.criterion}><th scope="row">{row.criterion}</th><td>{row.proposition}</td><td>{row.opposition}</td></tr>)}</tbody>
        </table>
      </div>
    </section>}

    <section className="stimuli-clips" aria-labelledby="stimuliClipsTitle">
      <div className="stimuli-section-head"><h3 id="stimuliClipsTitle">Debate clips</h3><small>Embedded from YouTube · saved in this browser</small></div>
      <div className="stimuli-clip-form">
        <input value={clipUrl} onChange={event => setClipUrl(event.target.value)} placeholder="Paste a YouTube link" aria-label="YouTube link" />
        <input value={clipTitle} onChange={event => setClipTitle(event.target.value)} placeholder="Title (optional)" aria-label="Clip title" maxLength={120} />
        <button type="button" className="button secondary" onClick={addClip} disabled={!clipUrl.trim()}>Embed clip</button>
      </div>
      {clips.length ? <div className="stimuli-clip-grid">{clips.map(clip => <article className="stimuli-clip" key={clip.id}>
        <div className="stimuli-clip-frame"><iframe src={youTubeEmbedUrl(clip.videoId)} title={clip.title} loading="lazy" allow="accelerometer; clipboard-write; encrypted-media; gyroscope; picture-in-picture" allowFullScreen /></div>
        <header><b>{clip.title}</b><button type="button" className="quiet-link" onClick={() => removeClip(clip.id)}>Remove</button></header>
      </article>)}</div> : <p className="stimuli-empty">No clips yet. Add a YouTube link to a debate round, speech or analysis.</p>}
    </section>

    <section className="stimuli-forge" aria-labelledby="stimuliForgeTitle">
      <div className="stimuli-section-head"><h3 id="stimuliForgeTitle">Forge a card from an excerpt</h3><small>Highlight text, then forge a Claim → Warrant → Impact card.</small></div>
      <textarea ref={excerptRef} value={excerpt} onChange={event => setExcerpt(event.target.value)} rows={5} maxLength={4000} placeholder="Paste an article excerpt, a judge comment or a speech transcript…" aria-label="Excerpt to forge from" />
      <div className="stimuli-forge-controls">
        <select value={side} onChange={event => setSide(event.target.value as ForgedArgument['side'])} aria-label="Forged card side"><option value="proposition">Proposition</option><option value="opposition">Opposition</option></select>
        <button type="button" className="button secondary" onClick={() => forge('constructive')}>Forge constructive</button>
        <button type="button" className="button secondary" onClick={() => forge('rebuttal')}>Forge rebuttal</button>
      </div>
      {forged && <article className={`forged-card ${forged.kind}`}>
        <header><span>{forged.kind}</span><span>{forged.side}</span></header>
        <p><b>C</b>{forged.claim}</p>
        <p><b>W</b>{forged.warrant}</p>
        <p><b>I</b>{forged.impact}</p>
        <div className="forged-card-actions">
          <button type="button" className="button primary" onClick={() => { onForge(forged); setNote('Card added to the flow.'); }}>Add to flow</button>
          <button type="button" className="quiet-link" onClick={() => setForged(null)}>Discard</button>
        </div>
      </article>}
    </section>
  </aside>;
}
