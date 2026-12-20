import { useMemo, useRef, useState } from 'react';
import { ChevronDown, ChevronUp, Highlighter, Plus, Trash2 } from 'lucide-react';
import { localApi } from '../lib/local-api';
import { ResilientStorage } from '../lib/resilientStorage';
import {
  DOSSIER_PROMPT, briefToTable, buildOfflineBrief, forgeArgument, parseAiBrief, parseYouTubeId, sanitizeClips,
  youTubeEmbedUrl, type DossierBrief, type DossierClip, type ForgedArgument,
} from '../lib/dossier';
import {
  cardUsageWarnings, createEvidenceCard, markCardUsed, sanitizeCards, verifySources,
  type EvidenceCard, type VerifyOutcome,
} from '../lib/source-verify';
import { Badge, Dialog, DialogContent, Tabs, TabsContent, TabsList, TabsTrigger } from './ui';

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
  const [cards, setCards] = useState<EvidenceCard[]>(() => sanitizeCards(clipStorage.read<unknown>('cards', []).data));
  const [cardDraft, setCardDraft] = useState({ tagline: '', citation: '', warrant: '', fullText: '', sourceUrl: '' });
  const [verifyQuery, setVerifyQuery] = useState('');
  const [verifyBusy, setVerifyBusy] = useState(false);
  const [verified, setVerified] = useState<VerifyOutcome | null>(null);
  const [cardDialogOpen, setCardDialogOpen] = useState(false);
  const [highlightedCards, setHighlightedCards] = useState<Record<string, boolean>>({});
  const [expandedCards, setExpandedCards] = useState<Record<string, boolean>>({});
  const excerptRef = useRef<HTMLTextAreaElement>(null);

  const effectiveTopic = topic.trim() || suggestedTopic || '';
  const table = useMemo(() => brief ? briefToTable(brief) : [], [brief]);
  const usageWarnings = cardUsageWarnings(cards);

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

  function addCard() {
    const card = createEvidenceCard(cardDraft);
    if (!card) { setNote('A tagline is required before a card can be saved.'); return; }
    const next = [card, ...cards].slice(0, 60);
    setCards(next);
    clipStorage.write('cards', next);
    setCardDraft({ tagline: '', citation: '', warrant: '', fullText: '', sourceUrl: '' });
    setCardDialogOpen(false);
    setNote('Evidence card saved.');
  }

  function removeCard(id: string) {
    const next = cards.filter(card => card.id !== id);
    setCards(next);
    clipStorage.write('cards', next);
  }

  function logCardUse(id: string) {
    setCards(current => {
      const next = current.map(card => card.id === id ? markCardUsed(card, `Speech ${card.usedIn.length + 1}`) : card);
      clipStorage.write('cards', next);
      return next;
    });
  }

  async function verify() {
    if (verifyBusy) return;
    setVerifyBusy(true);
    setVerified(null);
    const outcome = await verifySources(verifyQuery);
    setVerified(outcome);
    setVerifyBusy(false);
  }

  return <aside className="stimuli-dossier" aria-labelledby="stimuliDossierTitle">
    <header className="stimuli-dossier-head">
      <div><p className="eyebrow">EVIDENCE &amp; STIMULI DOSSIER</p><h2 id="stimuliDossierTitle">Build the case beside the flow.</h2></div>
      <Badge tone={brief ? (brief.generatedBy === 'ai' ? 'brand' : 'muted') : 'outline'}>{brief ? brief.generatedBy === 'ai' ? 'AI brief' : 'Local brief' : 'Ready'}</Badge>
    </header>

    <label className="field stimuli-topic">Motion or topic
      <input value={topic} onChange={event => setTopic(event.target.value)} placeholder={suggestedTopic || 'This House would…'} maxLength={300} />
    </label>
    <div className="stimuli-brief-actions">
      <button type="button" className="button primary" onClick={() => void generateBrief()} disabled={busy}>{busy ? 'Building brief…' : brief ? 'Regenerate brief' : 'Generate balanced brief'}</button>
      <button type="button" className="button secondary" onClick={() => { setBrief(buildOfflineBrief(effectiveTopic || 'This House would change the current policy')); setNote('Offline scaffold loaded instantly.'); }}>Offline scaffold</button>
    </div>
    {note && <p className="stimuli-note" role="status">{note}</p>}

    <Tabs defaultValue="brief">
      <TabsList className="dossier-tabs" aria-label="Dossier sections">
        <TabsTrigger value="brief">Brief</TabsTrigger>
        <TabsTrigger value="clips">Clips <small>{clips.length}</small></TabsTrigger>
        <TabsTrigger value="cards">Cards <small>{cards.length}</small></TabsTrigger>
        <TabsTrigger value="verify">Verify</TabsTrigger>
        <TabsTrigger value="forge">Forge</TabsTrigger>
      </TabsList>

      <TabsContent value="brief">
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
      </TabsContent>

      <TabsContent value="clips">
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
      </TabsContent>

      <TabsContent value="cards">
    <section className="stimuli-cards" aria-labelledby="stimuliCardsTitle">
      <div className="stimuli-section-head">
        <div><h3 id="stimuliCardsTitle">Evidence cards</h3><small>Tagline · citation · warrant · full uncut text</small></div>
        <button type="button" className="button secondary" onClick={() => setCardDialogOpen(true)}><Plus size={14} />New card</button>
      </div>
      <Dialog open={cardDialogOpen} onOpenChange={setCardDialogOpen}>
        <DialogContent title="New evidence card" description="Tagline · citation · warrant · full uncut text">
          <div className="stimuli-card-form">
            <input value={cardDraft.tagline} onChange={event => setCardDraft({ ...cardDraft, tagline: event.target.value })} placeholder="Tagline (the short claim)" aria-label="Card tagline" maxLength={160} />
            <input value={cardDraft.citation} onChange={event => setCardDraft({ ...cardDraft, citation: event.target.value })} placeholder="Citation: Author (Year). Title. Publisher." aria-label="Card citation" maxLength={300} />
            <textarea value={cardDraft.warrant} onChange={event => setCardDraft({ ...cardDraft, warrant: event.target.value })} rows={3} placeholder="Highlighted warrant text…" aria-label="Card warrant" maxLength={800} />
            <textarea value={cardDraft.fullText} onChange={event => setCardDraft({ ...cardDraft, fullText: event.target.value })} rows={3} placeholder="Full uncut text (optional - defaults to the warrant)" aria-label="Card full text" maxLength={4000} />
            <div className="stimuli-card-form-row">
              <input value={cardDraft.sourceUrl} onChange={event => setCardDraft({ ...cardDraft, sourceUrl: event.target.value })} placeholder="Source URL (optional)" aria-label="Card source URL" maxLength={500} />
              <button type="button" className="button secondary" onClick={addCard} disabled={!cardDraft.tagline.trim()}>Save card</button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
      {usageWarnings.length > 0 && <ul className="stimuli-warnings">{usageWarnings.map(warning => <li key={`${warning.cardId}-${warning.warning}`}><b>{warning.tagline}</b> {warning.warning}</li>)}</ul>}
      {cards.length ? <div className="stimuli-card-list">{cards.map(card => {
        const highlighted = Boolean(highlightedCards[card.id]);
        const expanded = Boolean(expandedCards[card.id]);
        return <article key={card.id} className={highlighted ? 'highlighted' : ''}>
          <header>
            <b>{card.tagline}</b>
            <div className="stimuli-card-actions">
              <button type="button" className={`quiet-link ${highlighted ? 'active' : ''}`} aria-pressed={highlighted} onClick={() => setHighlightedCards(current => ({ ...current, [card.id]: !highlighted }))}><Highlighter size={12} />{highlighted ? 'Highlight on' : 'Highlight'}</button>
              <button type="button" className="quiet-link" onClick={() => removeCard(card.id)}><Trash2 size={12} />Remove</button>
            </div>
          </header>
          <p className="stimuli-card-citation">{card.citation || 'No citation yet - add one before using this in a round.'}</p>
          <blockquote className={highlighted ? 'highlighted' : ''}>{card.warrant || 'No warrant highlighted.'}</blockquote>
          <button type="button" className="quiet-link" aria-expanded={expanded} onClick={() => setExpandedCards(current => ({ ...current, [card.id]: !expanded }))}>
            {expanded ? <ChevronUp size={12} /> : <ChevronDown size={12} />}{expanded ? 'Hide' : 'Show'} full uncut text
          </button>
          {expanded && <p className="stimuli-fulltext">{card.fullText}</p>}
          <footer>
            <small>{card.usedIn.length ? `Used in: ${card.usedIn.join(', ')}` : 'Not used yet'}</small>
            <button type="button" className="quiet-link" onClick={() => logCardUse(card.id)}>Log use</button>
            {card.sourceUrl && <a href={card.sourceUrl} target="_blank" rel="noreferrer">Source ↗</a>}
          </footer>
        </article>;
      })}</div> : <p className="stimuli-empty">No cards yet. Save a tagline with its citation and warrant to keep evidence honest.</p>}
    </section>
      </TabsContent>

      <TabsContent value="verify">
    <section className="stimuli-verify" aria-labelledby="stimuliVerifyTitle">
      <div className="stimuli-section-head"><div><h3 id="stimuliVerifyTitle">Verify a source</h3><small>OpenAlex · CrossRef · Wikipedia · World Bank</small></div><Badge tone="muted">Live lookup</Badge></div>
      <div className="stimuli-verify-form">
        <input value={verifyQuery} onChange={event => setVerifyQuery(event.target.value)} onKeyDown={event => { if (event.key === 'Enter') void verify(); }} placeholder="A claim, paper title or country" aria-label="Source to verify" maxLength={200} />
        <button type="button" className="button secondary" onClick={() => void verify()} disabled={verifyBusy || verifyQuery.trim().length < 2}>{verifyBusy ? 'Checking…' : 'Verify'}</button>
      </div>
      {verified && <div className="stimuli-verify-results">
        {verified.errors.length > 0 && <p className="stimuli-note">{verified.offline ? 'No network access - source verification is unavailable right now. Your cards, briefs and clips still work offline.' : `Some providers did not answer: ${verified.errors.join(' · ')}`}</p>}
        {verified.results.map(result => <article key={result.id}>
          <span className={`stimuli-provider ${result.provider.toLowerCase().replace(' ', '-')}`}>{result.provider}</span>
          <b>{result.title}</b>
          <small>{[result.byline, result.year].filter(Boolean).join(' · ')}</small>
          {result.snippet && <p>{result.snippet}</p>}
          {result.url && <a href={result.url} target="_blank" rel="noreferrer">Open source ↗</a>}
        </article>)}
        {!verified.results.length && !verified.errors.length && <p className="stimuli-empty">No results for that query.</p>}
      </div>}
    </section>
      </TabsContent>

      <TabsContent value="forge">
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
      </TabsContent>
    </Tabs>
  </aside>;
}
