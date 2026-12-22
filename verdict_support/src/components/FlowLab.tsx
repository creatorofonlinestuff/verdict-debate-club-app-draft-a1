import { useEffect, useMemo, useRef, useState, type DragEvent, type KeyboardEvent } from 'react';
import { VoiceTextarea } from '../ComfortTools';
import {
  FLOW_CARD_KINDS, FLOW_STATUSES, createFlowCard, deliveryMetrics, detectFallacies, flowColumns, summarizeFlow,
  type FlowCard, type FlowCardKind, type FlowCardStatus, type FlowSide,
} from '../lib/flow';
import { DEBATE_FORMATS, getFormatConfig } from '../lib/timers';
import {
  addFlowCard, applyFlowDrop, decodeFlowDrag, droppedCardIds, encodeFlowDrag, FLOW_DRAG_MIME, hydrateFlowBoard,
  linkFlowClash, nudgeFlowCard, removeFlowCard, suggestedClashParent, summarizeFlowBoard,
  unlinkFlowClash, updateFlowCard, type FlowBoardCard,
} from '../lib/flowing/flowBoard';
import { LiveRoundPanel } from './LiveRoundPanel';
import { Tabs, TabsContent, TabsList, TabsTrigger } from './ui/tabs';
import { ClashGraph } from './ClashGraph';
import { StimuliDossier } from './StimuliDossier';
import { ResilientStorage } from '../lib/resilientStorage';
import type { ForgedArgument } from '../lib/dossier';

const flowStorage = new ResilientStorage({ namespace: 'verdict-flow', schemaVersion: 1 });
const LEGACY_STORAGE_PREFIX = 'verdict-flow-lab:';
const formatOptions = Object.values(DEBATE_FORMATS);

const paceAdvice: Record<string, string> = {
  'no speech': 'Add a transcript and the time you spoke to see your pace.',
  slow: 'Under 100 wpm: link your points so the argument keeps moving.',
  steady: 'A comfortable pace. Use pauses at each signpost for emphasis.',
  quick: 'Above 140 wpm: slow down on impacts - judges need a beat to weigh them.',
  'very quick': 'Above 180 wpm: breathe and let each impact land before the next.',
};

export function FlowLab({ learnerId, accessToken }: { learnerId: string; accessToken?: string }) {
  const [formatId, setFormatId] = useState('wsdc');
  const [cards, setCards] = useState<FlowBoardCard[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [composer, setComposer] = useState({ segmentIndex: 0, kind: 'argument' as FlowCardKind, claim: '', warrant: '', impact: '', source: '' });
  const [fallacyText, setFallacyText] = useState('');
  const [transcript, setTranscript] = useState('');
  const [duration, setDuration] = useState('120');
  const [drag, setDrag] = useState<{ cardId: string; overColumn: number | null; overCard: string | null } | null>(null);
  const claimRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setLoaded(false);
    // Self-healing storage: corrupted JSON, schema changes or blocked storage
    // fall back safely instead of failing the page.
    let parsed = flowStorage.read<{ formatId?: string; cards?: unknown }>(learnerId, {}).data;
    if (!parsed.formatId && !parsed.cards) {
      try {
        const legacy = localStorage.getItem(`${LEGACY_STORAGE_PREFIX}${learnerId}`);
        if (legacy) {
          parsed = JSON.parse(legacy) as typeof parsed;
          flowStorage.write(learnerId, parsed);
          localStorage.removeItem(`${LEGACY_STORAGE_PREFIX}${learnerId}`);
        }
      } catch { /* keep the empty fallback */ }
    }
    setFormatId(typeof parsed.formatId === 'string' && DEBATE_FORMATS[parsed.formatId] ? parsed.formatId : 'wsdc');
    const storedCards = Array.isArray(parsed.cards)
      ? parsed.cards.filter((entry): entry is FlowCard => Boolean(entry) && typeof entry === 'object'
        && typeof (entry as FlowCard).id === 'string' && typeof (entry as FlowCard).claim === 'string'
        && Number.isFinite((entry as FlowCard).segmentIndex)).slice(0, 200)
      : [];
    setCards(hydrateFlowBoard(storedCards).cards);
    setLoaded(true);
  }, [learnerId]);

  useEffect(() => {
    if (!loaded) return;
    flowStorage.write(learnerId, { formatId, cards });
  }, [learnerId, formatId, cards, loaded]);

  const format = getFormatConfig(formatId);
  const columns = useMemo(() => flowColumns(formatId), [formatId]);
  const summary = useMemo(() => summarizeFlow(cards), [cards]);
  const boardSummary = useMemo(() => summarizeFlowBoard({ cards }), [cards]);
  const droppedIds = useMemo(() => new Set(droppedCardIds({ cards })), [cards]);
  const metrics = useMemo(() => deliveryMetrics(transcript, Number(duration) || 0), [transcript, duration]);
  const flags = useMemo(() => detectFallacies(fallacyText), [fallacyText]);
  const outline = useMemo(() => cards
    .filter(card => card.kind === 'argument' || card.kind === 'extension')
    .sort((a, b) => a.side.localeCompare(b.side) || a.segmentIndex - b.segmentIndex), [cards]);

  function startCard(index: number) {
    setComposer(current => ({ ...current, segmentIndex: index }));
    claimRef.current?.focus();
  }

  function addCard() {
    const column = columns[composer.segmentIndex] ?? columns[0];
    const parsed = createFlowCard({ ...composer, segmentIndex: composer.segmentIndex, side: column?.side ?? 'neutral' });
    if (!parsed) return;
    setCards(current => addFlowCard({ cards: current }, parsed).cards);
    setComposer(current => ({ ...current, claim: '', warrant: '', impact: '', source: '' }));
  }

  function updateStatus(id: string, status: FlowCardStatus) {
    setCards(current => updateFlowCard({ cards: current }, id, { status }).cards);
  }

  function forgeCard(argument: ForgedArgument) {
    const card = createFlowCard({
      segmentIndex: composer.segmentIndex,
      side: argument.side,
      kind: argument.kind === 'rebuttal' ? 'rebuttal' : 'argument',
      claim: argument.claim,
      warrant: argument.warrant,
      impact: argument.impact,
      source: 'Forged from dossier excerpt',
    });
    if (card) setCards(current => addFlowCard({ cards: current }, card).cards);
  }

  function startDrag(event: DragEvent<HTMLElement>, cardId: string) {
    event.dataTransfer.setData(FLOW_DRAG_MIME, encodeFlowDrag(cardId));
    event.dataTransfer.setData('text/plain', cardId);
    event.dataTransfer.effectAllowed = 'move';
    setDrag({ cardId, overColumn: null, overCard: null });
  }

  function dragOver(event: DragEvent<HTMLElement>, columnIndex: number, cardId: string | null) {
    event.preventDefault();
    event.stopPropagation();
    event.dataTransfer.dropEffect = 'move';
    setDrag(current => current ? { ...current, overColumn: columnIndex, overCard: cardId } : current);
  }

  function drop(event: DragEvent<HTMLElement>, columnIndex: number, side: FlowSide, targetCardId: string | null) {
    event.preventDefault();
    event.stopPropagation();
    const raw = event.dataTransfer.getData(FLOW_DRAG_MIME) || event.dataTransfer.getData('text/plain');
    const cardId = decodeFlowDrag(raw) ?? (raw || null);
    if (cardId) setCards(current => applyFlowDrop({ cards: current }, cardId, columnIndex, targetCardId, side).cards);
    setDrag(null);
  }

  function moveCard(card: FlowBoardCard, segmentDelta: number, rowDelta: number) {
    const target = columns[Math.max(0, Math.min(columns.length - 1, card.segmentIndex + segmentDelta))];
    setCards(current => nudgeFlowCard({ cards: current }, card.id, segmentDelta, rowDelta, target?.side).cards);
  }

  function toggleClash(card: FlowBoardCard) {
    if (card.parentId) {
      setCards(current => unlinkFlowClash({ cards: current }, card.id).cards);
      return;
    }
    const suggested = suggestedClashParent({ cards }, card.id);
    if (!suggested) return;
    setCards(current => {
      const result = linkFlowClash({ cards: current }, suggested.id, card.id);
      return result.ok ? result.state.cards : current;
    });
  }

  /** Keyboard flow: arrows move the focused card, Enter opens its composer, L links clash. */
  function cardKeyDown(event: KeyboardEvent<HTMLElement>, card: FlowBoardCard) {
    if ((event.target as Element).closest('input, select, textarea, button, a')) return;
    switch (event.key) {
      case 'ArrowLeft': event.preventDefault(); moveCard(card, -1, 0); break;
      case 'ArrowRight': event.preventDefault(); moveCard(card, 1, 0); break;
      case 'ArrowUp': event.preventDefault(); moveCard(card, 0, -1); break;
      case 'ArrowDown': event.preventDefault(); moveCard(card, 0, 1); break;
      case 'Enter': event.preventDefault(); startCard(card.segmentIndex); break;
      case 'l':
      case 'L': event.preventDefault(); toggleClash(card); break;
      default: break;
    }
  }

  const dossierTopic = outline[outline.length - 1]?.claim ?? cards[cards.length - 1]?.claim ?? '';

  return <section className="flow-lab" aria-labelledby="flowLabHeading">
    <div className="development-intro">
      <span className="date-chip">FLOW · ARGUMENT MAP · DELIVERY</span>
      <h2 id="flowLabHeading">Keep the whole round in view.</h2>
      <p>Track arguments and rebuttals across every speech, map claims to warrants and impacts, then measure your delivery from a transcript. Everything here stays in this browser.</p>
    </div>

    <div className="flow-toolbar">
      <label className="filter-control"><span>Format</span><select value={formatId} onChange={event => setFormatId(event.target.value)}>{formatOptions.map(option => <option key={option.id} value={option.id}>{option.name}</option>)}</select></label>
      <span className="result-count">{columns.length} speech columns · {Math.round(format.prepTimeSeconds / 60)} min prep</span>
      <span className="flow-keyhint">Drag a card, or focus one and use ← → ↑ ↓ · Enter opens its speech · L links clash</span>
      {cards.length > 0 && <button type="button" className="quiet-link" onClick={() => { if (window.confirm('Clear this round’s flow? Cards are kept only in this browser, so this cannot be undone.')) setCards([]); }}>Clear round</button>}
    </div>

    <div className="flow-stats" aria-label="Flow summary">
      <span><b>{summary.total}</b> cards</span>
      <span><b>{summary.droppedPoints.length}</b> dropped</span>
      <span><b>{Math.round(summary.answerRate * 100)}%</b> answered</span>
      <span><b>{boardSummary.linked}</b> linked</span>
      <span><b>{boardSummary.threads}</b> clash threads</span>
      <span className={`flow-balance ${summary.clashBalance.leaning}`}>Clash: {summary.clashBalance.leaning}</span>
    </div>

    <div className="flow-lab-split">
      <div className="flow-lab-main">
    <div className="flow-board" role="region" aria-label="Flow board" tabIndex={0}>
      {columns.map(column => {
        const columnCards = cards.filter(card => card.segmentIndex === column.index);
        const columnActive = drag?.overColumn === column.index && drag.overCard === null;
        return <section
          className={`flow-column ${column.side} ${columnActive ? 'drop-active' : ''}`}
          key={column.index}
          aria-label={column.name}
          onDragOver={event => dragOver(event, column.index, null)}
          onDrop={event => drop(event, column.index, column.side, null)}
        >
          <header><span>{String(column.index + 1).padStart(2, '0')}</span><div><b>{column.short}</b><small>{column.side}</small></div><i>{columnCards.length}</i></header>
          <p className="flow-column-name" title={column.description}>{column.name}</p>
          <div className="flow-column-cards">
            {columnCards.map(card => {
              const suggested = suggestedClashParent({ cards }, card.id);
              const parent = card.parentId ? cards.find(entry => entry.id === card.parentId) : null;
              return <article
                className={`flow-card ${card.kind} status-${card.status} ${drag?.cardId === card.id ? 'dragging' : ''} ${drag?.overCard === card.id ? 'drop-before' : ''}`}
                key={card.id}
                draggable
                onDragStart={event => startDrag(event, card.id)}
                onDragEnd={() => setDrag(null)}
                onDragOver={event => dragOver(event, column.index, card.id)}
                onDrop={event => drop(event, column.index, column.side, card.id)}
                onKeyDown={event => cardKeyDown(event, card)}
                tabIndex={0}
                aria-keyshortcuts="ArrowLeft ArrowRight ArrowUp ArrowDown Enter L"
                title="Drag to another speech or position"
              >
                <div className="flow-card-top"><span>{card.kind}</span><span className="flow-status">{card.status}</span></div>
                <b>{card.claim}</b>
                {card.warrant && <p><em>W</em>{card.warrant}</p>}
                {card.impact && <p><em>I</em>{card.impact}</p>}
                {card.source && <small>{card.source}</small>}
                {parent && <small className="flow-parent-chip">answers · {parent.claim.slice(0, 48)}</small>}
                {card.threadId && <small className="flow-thread-chip">⛓ clash thread</small>}
                {droppedIds.has(card.id) && <small className="flow-drop-chip">⚑ unanswered after the opposing speech</small>}
                <div className="flow-card-actions">
                  <select value={card.status} onChange={event => updateStatus(card.id, event.target.value as FlowCardStatus)} aria-label={`Status for ${card.claim.slice(0, 30)}`}>
                    {FLOW_STATUSES.map(status => <option key={status.id} value={status.id}>{status.label}</option>)}
                  </select>
                  <button type="button" onClick={() => setCards(current => removeFlowCard({ cards: current }, card.id).cards)} aria-label={`Delete card ${card.claim.slice(0, 30)}`}>×</button>
                </div>
                <div className="flow-card-tools">
                  <div className="flow-move" role="group" aria-label={`Move ${card.claim.slice(0, 30)}`}>
                    <button type="button" onClick={() => moveCard(card, -1, 0)} disabled={card.segmentIndex <= 0} aria-label="Move to previous speech">←</button>
                    <button type="button" onClick={() => moveCard(card, 1, 0)} disabled={card.segmentIndex >= columns.length - 1} aria-label="Move to next speech">→</button>
                    <button type="button" onClick={() => moveCard(card, 0, -1)} aria-label="Move up">↑</button>
                    <button type="button" onClick={() => moveCard(card, 0, 1)} aria-label="Move down">↓</button>
                  </div>
                  <button type="button" className="quiet-link" onClick={() => toggleClash(card)} disabled={!card.parentId && !suggested}>{card.parentId ? 'Unlink clash' : 'Link clash'}</button>
                </div>
              </article>;
            })}
            <button type="button" className="flow-add" onClick={() => startCard(column.index)}>＋ Add to this speech</button>
          </div>
        </section>;
      })}
    </div>
      </div>
      <StimuliDossier topic={dossierTopic} accessToken={accessToken} onForge={forgeCard} />
    </div>

    <LiveRoundPanel formatId={formatId} columns={columns} cards={cards} />

    {cards.length > 0 && <section className="surface clash-graph-surface"><ClashGraph cards={cards} /></section>}

    {outline.length > 0 && <details className="surface flow-outline">      <summary>Case outline · {outline.length} mapped point{outline.length === 1 ? '' : 's'} (claim → warrant → impact)</summary>
      <ol>{outline.map((card, index) => <li key={card.id} className={card.side}>
        <span>{card.side === 'proposition' ? 'P' : card.side === 'opposition' ? 'O' : 'N'}{index + 1}</span>
        <div><b>{card.claim}</b>{card.warrant && <p><em>Because</em> {card.warrant}</p>}{card.impact && <p><em>Therefore</em> {card.impact}</p>}</div>
      </li>)}</ol>
    </details>}

    <Tabs defaultValue="map" className="flow-workbench">
      <TabsList>
        <TabsTrigger value="map">Map a point</TabsTrigger>
        <TabsTrigger value="hygiene">Hygiene{flags.length ? ` (${flags.length})` : ''}</TabsTrigger>
        <TabsTrigger value="delivery">Delivery</TabsTrigger>
      </TabsList>
      <TabsContent value="map">
      <form className="surface flow-composer" onSubmit={event => { event.preventDefault(); addCard(); }}>
        <div className="surface-heading"><div><p className="eyebrow">MAP A POINT</p><h2>Add to the flow</h2></div><span className="flow-composer-column">{columns[composer.segmentIndex]?.short}</span></div>
        <div className="two-fields">
          <label className="field">Speech<select value={composer.segmentIndex} onChange={event => setComposer({ ...composer, segmentIndex: Number(event.target.value) })}>{columns.map(column => <option key={column.index} value={column.index}>{column.name}</option>)}</select></label>
          <label className="field">Type<select value={composer.kind} onChange={event => setComposer({ ...composer, kind: event.target.value as FlowCardKind })}>{FLOW_CARD_KINDS.map(kind => <option key={kind.id} value={kind.id}>{kind.label}</option>)}</select></label>
        </div>
        <label className="field">Claim<input ref={claimRef} value={composer.claim} onChange={event => setComposer({ ...composer, claim: event.target.value })} maxLength={400} placeholder="What is the point being made?" /></label>
        <label className="field">Warrant <span className="muted-inline">why is it true?</span><input value={composer.warrant} onChange={event => setComposer({ ...composer, warrant: event.target.value })} maxLength={600} placeholder="The mechanism behind the claim" /></label>
        <label className="field">Impact <span className="muted-inline">why does it matter?</span><input value={composer.impact} onChange={event => setComposer({ ...composer, impact: event.target.value })} maxLength={400} placeholder="Who is affected, and how much?" /></label>
        <label className="field">Source or evidence <span className="muted-inline">optional</span><input value={composer.source} onChange={event => setComposer({ ...composer, source: event.target.value })} maxLength={200} placeholder="A source you can actually verify" /></label>
        <button className="button primary full" disabled={composer.claim.trim().length < 3}>＋ Add to flow</button>
      </form>
      </TabsContent>

      <TabsContent value="hygiene">
      <section className="surface fallacy-review" aria-labelledby="fallacyHeading">
        <div className="surface-heading"><div><p className="eyebrow">ARGUMENT HYGIENE</p><h2 id="fallacyHeading">Possible fallacies</h2><p>Paste an opposing speech or your own case. Flags are prompts to check, never verdicts - you may be quoting the other side.</p></div></div>
        <textarea className="flow-textarea" rows={4} maxLength={6000} value={fallacyText} onChange={event => setFallacyText(event.target.value)} placeholder="Paste a passage to review…" aria-label="Passage to review for fallacies" />
        {flags.length > 0 ? <div className="fallacy-list">{flags.map(flag => <article key={flag.id}><div><b>{flag.label}</b><p>{flag.hint}</p></div><small>{flag.evidence}</small></article>)}</div> : <p className="flow-muted">{fallacyText.trim() ? 'No common fallacy patterns spotted. That is not proof the reasoning is sound.' : 'Nothing to review yet.'}</p>}
      </section>
      </TabsContent>

      <TabsContent value="delivery">
    <section className="surface delivery-lab" aria-labelledby="deliveryHeading">
      <div className="surface-heading"><div><p className="eyebrow">DELIVERY ANALYTICS</p><h2 id="deliveryHeading">Pace, fillers and clarity</h2><p>Measured from your transcript and the time you spoke - never from audio. Speech-to-text only turns your voice into text.</p></div></div>
      <div className="delivery-inputs">
        <label className="field">Speaking time (seconds)<input type="number" min="1" max="3600" value={duration} onChange={event => setDuration(event.target.value)} /></label>
        <div className={`delivery-pace ${metrics.pace.replaceAll(' ', '-')}`} aria-live="polite"><b>{metrics.wordsPerMinute}</b><span>words per minute · {metrics.pace}</span></div>
      </div>
      <VoiceTextarea id="delivery-transcript" label="Transcript" rows={4} value={transcript} onChange={setTranscript} maxLength={8000} placeholder="Paste your speech draft, or use the microphone to dictate it…" hint="Optional speech-to-text uses your browser. Nothing is uploaded." />
      <p className="delivery-advice">{paceAdvice[metrics.pace]}</p>
      <div className="delivery-chips">
        <div><span className="eyebrow">FILLERS · {metrics.fillerTotal}{metrics.durationSeconds > 0 ? ` (${metrics.fillersPerMinute}/min)` : ''}</span>{metrics.fillers.length ? metrics.fillers.map(filler => <i key={filler.word}>{filler.word} <b>{filler.count}</b></i>) : <i className="empty">none spotted</i>}</div>
        <div><span className="eyebrow">HEDGES</span>{metrics.hedges.length ? metrics.hedges.map(hedge => <i key={hedge.word}>{hedge.word} <b>{hedge.count}</b></i>) : <i className="empty">none spotted</i>}</div>
      </div>
      <ul className="delivery-facts">
        <li><b>{metrics.words}</b> words in <b>{metrics.sentences}</b> sentences</li>
        <li><b>{metrics.longestSentenceWords}</b> words in your longest sentence{metrics.longSentences > 0 ? ` · ${metrics.longSentences} over 30 words` : ''}</li>
        {metrics.repeatedWords.length > 0 && <li>Repeated: {metrics.repeatedWords.map(entry => `${entry.word} ×${entry.count}`).join(', ')}</li>}
      </ul>
    </section>
      </TabsContent>
    </Tabs>
  </section>;
}
