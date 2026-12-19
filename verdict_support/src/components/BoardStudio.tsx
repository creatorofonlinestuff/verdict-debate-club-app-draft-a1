import { useEffect, useState, type FormEvent } from 'react';
import { localApi } from '../lib/local-api';
import { aggregateFramework, type AggregationRule, type TelemetryPoint } from '../lib/aggregation';
import { parseGradeBandText, resolveGradeBoundary } from '../lib/board-framework';
import { EngineStatus } from './EngineStatus';

export type BoardDto = {
  id: string;
  name: string;
  version: string;
  isExperimental: boolean;
  createdBy: string | null;
  terminology: { assessment: string; criterion: string; term: string; grade: string };
  scale: { type: string; min?: number; max?: number; labels?: string[]; finalGradeBoundaries: { grade: string; minSum: number; maxSum: number }[] };
  aggregation: AggregationRule;
  aiDirective: string;
  createdAt: string;
  nodeCount?: number;
};

type NodeDto = {
  id: string;
  boardId: string;
  parentId: string | null;
  code: string;
  title: string;
  depthLevel: number;
  rubricDescriptors: Record<string, string>;
  weightMultiplier: number;
};

type TelemetryDto = {
  id: string;
  nodeId: string | null;
  rawScore: number;
  maxPossibleScore: number;
  recordedAt: string;
  assessmentId: string;
  questionId: string;
};

const methodLabel = (method: string) => method.replaceAll('_', ' ');

const emptyDraft = {
  name: '', version: '1.0', isExperimental: false,
  terminology: { assessment: '', criterion: '', term: '', grade: '' },
  scaleType: 'numeric', scaleMin: '0', scaleMax: '100', bands: '',
  method: 'weighted_mean', threshold: '0.75', recency: '0.65',
  directive: '',
};

export function BoardStudio({ preview }: { preview: boolean }) {
  const [boards, setBoards] = useState<BoardDto[]>([]);
  const [selectedId, setSelectedId] = useState('');
  const [nodes, setNodes] = useState<NodeDto[]>([]);
  const [telemetry, setTelemetry] = useState<TelemetryDto[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [creating, setCreating] = useState(false);
  const [draft, setDraft] = useState(emptyDraft);
  const [nodeDraft, setNodeDraft] = useState({ code: '', title: '', band: '1-2', descriptor: '', weight: '1' });
  const [evidenceDraft, setEvidenceDraft] = useState({ nodeId: '', rawScore: '3', maxScore: '5' });

  const selected = boards.find(board => board.id === selectedId) ?? null;
  const canEdit = !preview && Boolean(selected?.createdBy);

  useEffect(() => {
    let alive = true;
    localApi<{ boards: BoardDto[] }>('/api/boards')
      .then(data => {
        if (!alive) return;
        setBoards(data.boards);
        setSelectedId(current => current || data.boards[0]?.id || '');
      })
      .catch(requestError => { if (alive) setError(requestError instanceof Error ? requestError.message : 'Boards could not be loaded.'); })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, []);

  useEffect(() => {
    if (!selectedId) { setNodes([]); setTelemetry([]); return; }
    let alive = true;
    const detail = localApi<{ board: BoardDto; nodes: NodeDto[] }>(`/api/boards/${selectedId}`);
    const evidence = preview ? Promise.resolve({ telemetry: [] as TelemetryDto[] }) : localApi<{ telemetry: TelemetryDto[] }>('/api/telemetry');
    Promise.all([detail, evidence])
      .then(([boardDetail, evidenceList]) => {
        if (!alive) return;
        setNodes(boardDetail.nodes);
        setTelemetry(evidenceList.telemetry);
        setEvidenceDraft(current => ({ ...current, nodeId: boardDetail.nodes.find(node => node.id === current.nodeId) ? current.nodeId : boardDetail.nodes[0]?.id ?? '' }));
      })
      .catch(requestError => { if (alive) setError(requestError instanceof Error ? requestError.message : 'The board could not be opened.'); });
    return () => { alive = false; };
  }, [selectedId, preview]);

  const nodeIds = new Set(nodes.map(node => node.id));
  const boardEvidence = telemetry.filter(item => item.nodeId && nodeIds.has(item.nodeId));
  const points: TelemetryPoint[] = boardEvidence.map(item => ({
    nodeId: item.nodeId as string,
    normalizedScore: item.maxPossibleScore > 0 ? item.rawScore / item.maxPossibleScore : 0,
    timestamp: Date.parse(item.recordedAt) || 0,
    weight: 1,
  }));
  const rule: AggregationRule = selected?.aggregation ?? { method: 'weighted_mean' };
  const aggregation = aggregateFramework(points, rule, Object.fromEntries(nodes.map(node => [node.id, node.weightMultiplier])));
  const bandCeiling = Math.max(1, ...(selected?.scale.finalGradeBoundaries.map(band => band.maxSum) ?? []));
  const indicativeGrade = selected?.scale.finalGradeBoundaries.length
    ? resolveGradeBoundary(aggregation.overallProficiency * bandCeiling, selected.scale.finalGradeBoundaries)
    : null;

  async function createBoard(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (preview) { setError('Sign in to create and save your own boards.'); return; }
    setBusy(true); setError(''); setNotice('');
    try {
      const result = await localApi<{ board: BoardDto }>('/api/boards', {
        method: 'POST',
        body: {
          name: draft.name,
          version: draft.version,
          isExperimental: draft.isExperimental,
          terminology: draft.terminology,
          scale: {
            type: draft.scaleType,
            min: draft.scaleMin === '' ? undefined : Number(draft.scaleMin),
            max: draft.scaleMax === '' ? undefined : Number(draft.scaleMax),
            finalGradeBoundaries: parseGradeBandText(draft.bands),
          },
          aggregation: {
            method: draft.method,
            minimumThresholdPerNode: ['conjunctive_hurdle'].includes(draft.method) ? Number(draft.threshold) : undefined,
            recencyBias: ['decaying_avg', 'best_fit_mode'].includes(draft.method) ? Number(draft.recency) : undefined,
          },
          aiDirective: draft.directive,
        },
      });
      setBoards(current => [result.board, ...current]);
      setSelectedId(result.board.id);
      setDraft(emptyDraft);
      setCreating(false);
      setNotice(`Board “${result.board.name}” created.`);
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : 'The board could not be created.');
    } finally { setBusy(false); }
  }

  async function addNode(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selected || !canEdit) { setError('Sign in as the board’s creator to add competencies.'); return; }
    setBusy(true); setError(''); setNotice('');
    try {
      const result = await localApi<{ node: NodeDto }>(`/api/boards/${selected.id}/nodes`, {
        method: 'POST',
        body: {
          code: nodeDraft.code, title: nodeDraft.title,
          rubricDescriptors: nodeDraft.band.trim() && nodeDraft.descriptor.trim() ? { [nodeDraft.band.trim()]: nodeDraft.descriptor.trim() } : {},
          weightMultiplier: Number(nodeDraft.weight) || 1,
        },
      });
      setNodes(current => [...current, result.node].sort((a, b) => a.code.localeCompare(b.code)));
      setNodeDraft({ code: '', title: '', band: '1-2', descriptor: '', weight: '1' });
      setNotice(`Competency ${result.node.code} added.`);
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : 'The competency could not be added.');
    } finally { setBusy(false); }
  }

  async function removeNode(nodeId: string) {
    if (!selected || !canEdit) return;
    setError('');
    try {
      await localApi(`/api/boards/${selected.id}/nodes/${nodeId}`, { method: 'DELETE' });
      setNodes(current => current.filter(node => node.id !== nodeId));
      setTelemetry(current => current.filter(item => item.nodeId !== nodeId));
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : 'The competency could not be removed.');
    }
  }

  async function addEvidence(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const raw = Number(evidenceDraft.rawScore);
    const max = Number(evidenceDraft.maxScore);
    if (!evidenceDraft.nodeId || !Number.isFinite(raw) || !Number.isFinite(max) || max <= 0) { setError('Choose a competency and enter valid marks.'); return; }
    if (raw > max) { setError('Marks awarded cannot exceed the maximum.'); return; }
    setError('');
    if (preview) {
      setTelemetry(current => [{ id: `sample-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`, nodeId: evidenceDraft.nodeId, rawScore: raw, maxPossibleScore: max, recordedAt: new Date().toISOString(), assessmentId: 'sample', questionId: 'sample' }, ...current]);
      setNotice('Sample evidence added to the simulator (not saved).');
      return;
    }
    setBusy(true);
    try {
      const result = await localApi<{ telemetry: TelemetryDto }>('/api/telemetry', {
        method: 'POST',
        body: { nodeId: evidenceDraft.nodeId, rawScore: raw, maxPossibleScore: max, assessmentId: 'studio', questionId: 'studio' },
      });
      setTelemetry(current => [result.telemetry, ...current]);
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : 'The evidence could not be saved.');
    } finally { setBusy(false); }
  }

  async function removeEvidence(id: string) {
    if (preview) { setTelemetry(current => current.filter(item => item.id !== id)); return; }
    try {
      await localApi(`/api/telemetry/${id}`, { method: 'DELETE' });
      setTelemetry(current => current.filter(item => item.id !== id));
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : 'The evidence could not be removed.');
    }
  }

  async function deleteBoard() {
    if (!selected || !canEdit) return;
    if (!window.confirm(`Delete “${selected.name}” and its competencies? Raw evidence for its nodes stays with the student records it is attached to.`)) return;
    try {
      await localApi(`/api/boards/${selected.id}`, { method: 'DELETE' });
      setBoards(current => current.filter(board => board.id !== selected.id));
      setSelectedId('');
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : 'The board could not be deleted.');
    }
  }

  return <section className="board-studio" aria-labelledby="boardStudioHeading">
    <div className="development-intro">
      <span className="date-chip">STANDARD &amp; EXPERIMENTAL FRAMEWORKS</span>
      <h2 id="boardStudioHeading">Shape how your work is understood.</h2>
      <p>Boards hold the rules: terminology, rubric bands, grade boundaries and how evidence rolls up. Raw evidence is never overwritten, so changing a rule recalculates the picture instead of rewriting history.</p>
    </div>
    {error && <div className="notice-message error" role="alert">{error}</div>}
    {notice && <div className="notice-message success" role="status">{notice}</div>}
    <EngineStatus />
    {preview && <div className="notice-message info" role="status">Sample workspace: you can explore boards and try the simulator, but creating boards or saving evidence needs a signed-in account.</div>}

    <div className="board-studio-grid">
      <aside className="surface board-list-surface">
        <div className="surface-heading">
          <div><p className="eyebrow">YOUR BOARDS</p><h2>Frameworks</h2></div>
          <button className="button secondary" type="button" onClick={() => setCreating(current => !current)}>{creating ? 'Close' : '＋ New board'}</button>
        </div>
        {loading ? <div className="skeleton-list"><i /><i /><i /></div> : <div className="board-list" role="list">
          {boards.map(board => <button type="button" role="listitem" key={board.id} className={`board-list-item ${board.id === selectedId ? 'selected' : ''}`} aria-pressed={board.id === selectedId} onClick={() => setSelectedId(board.id)}>
            <span className={`board-chip ${board.isExperimental ? 'experimental' : ''}`}>{board.isExperimental ? 'EXP' : 'STD'}</span>
            <span className="board-list-copy"><b>{board.name}</b><small>v{board.version} · {board.nodeCount ?? 0} competencies · {methodLabel(board.aggregation.method)}</small></span>
            <span aria-hidden="true">›</span>
          </button>)}
        </div>}

        {creating && <form className="board-form" onSubmit={createBoard}>
          <p className="interest-label">New board</p>
          <label className="field">Board name<input value={draft.name} onChange={event => setDraft({ ...draft, name: event.target.value })} minLength={2} maxLength={120} required placeholder="For example: Experimental Mastery v2" /></label>
          <div className="two-fields">
            <label className="field">Version<input value={draft.version} onChange={event => setDraft({ ...draft, version: event.target.value })} maxLength={20} /></label>
            <label className="field">Scale type<select value={draft.scaleType} onChange={event => setDraft({ ...draft, scaleType: event.target.value })}><option value="numeric">Numeric</option><option value="ordinal_band">Ordinal band</option><option value="boolean_mastery">Mastery labels</option></select></label>
          </div>
          <label className="field checkbox-field"><input type="checkbox" checked={draft.isExperimental} onChange={event => setDraft({ ...draft, isExperimental: event.target.checked })} /> Mark as an experimental board</label>
          <div className="two-fields">
            <label className="field">Scale minimum<input type="number" value={draft.scaleMin} onChange={event => setDraft({ ...draft, scaleMin: event.target.value })} /></label>
            <label className="field">Scale maximum<input type="number" value={draft.scaleMax} onChange={event => setDraft({ ...draft, scaleMax: event.target.value })} /></label>
          </div>
          <label className="field">Final grade bands <span className="muted-inline">grade: min-max, comma separated</span><input value={draft.bands} onChange={event => setDraft({ ...draft, bands: event.target.value })} placeholder="7: 28-32, 4: 15-18, 1: 1-5" /></label>
          <p className="interest-label">Terminology</p>
          <div className="board-terminology">
            {(['assessment', 'criterion', 'term', 'grade'] as const).map(key => <label className="field" key={key}>{key}<input value={draft.terminology[key]} onChange={event => setDraft({ ...draft, terminology: { ...draft.terminology, [key]: event.target.value } })} maxLength={40} placeholder={key === 'assessment' ? 'Assessment' : key === 'criterion' ? 'Criterion' : key === 'term' ? 'Term' : 'Level'} /></label>)}
          </div>
          <label className="field">Aggregation method<select value={draft.method} onChange={event => setDraft({ ...draft, method: event.target.value })}><option value="weighted_mean">Weighted mean</option><option value="best_fit_mode">Best fit (IB-style)</option><option value="conjunctive_hurdle">Conjunctive hurdle</option><option value="decaying_avg">Decaying average</option><option value="narrative_only">Narrative only</option></select></label>
          {draft.method === 'conjunctive_hurdle' && <label className="field">Minimum threshold per competency <span className="muted-inline">0-1</span><input type="number" step="0.05" min="0" max="1" value={draft.threshold} onChange={event => setDraft({ ...draft, threshold: event.target.value })} /></label>}
          {(draft.method === 'decaying_avg' || draft.method === 'best_fit_mode') && <label className="field">Recency bias <span className="muted-inline">0-1</span><input type="number" step="0.05" min="0" max="1" value={draft.recency} onChange={event => setDraft({ ...draft, recency: event.target.value })} /></label>}
          <label className="field">AI grading directive<textarea rows={3} maxLength={2000} value={draft.directive} onChange={event => setDraft({ ...draft, directive: event.target.value })} placeholder="How should the AI read work under this board? For example: reward justified judgement over recall." /></label>
          <button className="button primary full" disabled={busy}>{busy ? 'Saving…' : 'Create board'}</button>
        </form>}
      </aside>

      <div className="board-detail">
        {!selected ? <section className="surface board-empty"><b>Choose a board to explore.</b><p>Standard boards (IB, Cambridge, CBSE) and experimental boards share the same rules engine.</p></section> : <>
          <section className="surface board-detail-head">
            <div className="surface-heading">
              <div>
                <p className="eyebrow">{selected.isExperimental ? 'EXPERIMENTAL BOARD' : selected.createdBy ? 'YOUR BOARD' : 'STANDARD BOARD'}</p>
                <h2>{selected.name} <small>v{selected.version}</small></h2>
                <p>{selected.terminology.assessment} · {selected.terminology.criterion} · {selected.terminology.term} · {selected.terminology.grade}</p>
              </div>
              {canEdit && <button className="quiet-link" type="button" onClick={deleteBoard}>Delete board</button>}
            </div>
            <div className="board-meta">
              <span className="board-meta-chip">Scale: {selected.scale.type}{selected.scale.min !== undefined || selected.scale.max !== undefined ? ` ${selected.scale.min ?? '?'}-${selected.scale.max ?? '?'}` : ''}</span>
              <span className="board-meta-chip">Roll-up: {methodLabel(selected.aggregation.method)}{selected.aggregation.minimumThresholdPerNode !== undefined ? ` · hurdle ${selected.aggregation.minimumThresholdPerNode}` : ''}{selected.aggregation.recencyBias !== undefined ? ` · recency ${selected.aggregation.recencyBias}` : ''}</span>
              {selected.scale.finalGradeBoundaries.length > 0 && <span className="board-meta-chip">Bands: {selected.scale.finalGradeBoundaries.map(band => `${band.grade} ${band.minSum}-${band.maxSum}`).join(' · ')}</span>}
            </div>
            {selected.aiDirective && <blockquote className="board-directive">{selected.aiDirective}</blockquote>}
          </section>

          <section className="surface board-nodes">
            <div className="surface-heading"><div><p className="eyebrow">COMPETENCY GRAPH</p><h2>{nodes.length} {selected.terminology.criterion.toLowerCase()}{nodes.length === 1 ? '' : 's'}</h2></div></div>
            {nodes.length ? <div className="board-node-list">{nodes.map(node => <article key={node.id} className="board-node">
              <div><span className="board-node-code">{node.code}</span><b>{node.title}</b><small>{Object.entries(node.rubricDescriptors).map(([band, descriptor]) => `${band}: ${descriptor}`).join(' · ') || 'No rubric descriptors yet.'}</small></div>
              {canEdit && <button className="quiet-link" type="button" onClick={() => removeNode(node.id)} aria-label={`Remove ${node.code}`}>Remove</button>}
            </article>)}</div> : <div className="empty-inline"><span>01</span><p>No competencies yet. Add a rubric strand below.</p></div>}
            <form className="board-form board-node-form" onSubmit={addNode}>
              <div className="two-fields">
                <label className="field">Code<input value={nodeDraft.code} onChange={event => setNodeDraft({ ...nodeDraft, code: event.target.value })} maxLength={40} required placeholder="CRIT-A" /></label>
                <label className="field">Weight<input type="number" step="0.1" min="0.1" value={nodeDraft.weight} onChange={event => setNodeDraft({ ...nodeDraft, weight: event.target.value })} /></label>
              </div>
              <label className="field">Title<input value={nodeDraft.title} onChange={event => setNodeDraft({ ...nodeDraft, title: event.target.value })} maxLength={255} required placeholder="For example: Evaluating sources" /></label>
              <div className="two-fields">
                <label className="field">Band<input value={nodeDraft.band} onChange={event => setNodeDraft({ ...nodeDraft, band: event.target.value })} maxLength={16} placeholder="7-8" /></label>
                <label className="field">Descriptor<input value={nodeDraft.descriptor} onChange={event => setNodeDraft({ ...nodeDraft, descriptor: event.target.value })} maxLength={300} placeholder="What does this band look like?" /></label>
              </div>
              <button className="button secondary" disabled={busy || !canEdit}>{canEdit ? '＋ Add competency' : 'Sign in as creator to add'}</button>
            </form>
          </section>

          <section className="surface board-simulator" aria-labelledby="boardSimulatorHeading">
            <div className="surface-heading"><div><p className="eyebrow">WHAT-IF SIMULATOR</p><h2 id="boardSimulatorHeading">See how evidence rolls up</h2><p>Raw scores only. Toggle boards above and watch the same evidence re-aggregate under different rules.</p></div></div>
            <div className="board-simulator-score">
              <div className="board-score-dial" style={{ background: `conic-gradient(var(--brand) ${Math.round(aggregation.overallProficiency * 100)}%, color-mix(in srgb, var(--line) 60%, transparent) 0)` }}>
                <b>{Math.round(aggregation.overallProficiency * 100)}<small>%</small></b>
                <span>{indicativeGrade ? `Indicative ${selected.terminology.grade}: ${indicativeGrade}` : `Aggregate ${selected.terminology.grade.toLowerCase()}`}</span>
              </div>
              <div className="board-score-copy">
                <p>{aggregation.diagnostic}</p>
                <small>{boardEvidence.length} evidence point{boardEvidence.length === 1 ? '' : 's'} · {methodLabel(rule.method)}</small>
                <ul className="board-node-results">{aggregation.nodes.map(nodeResult => <li key={nodeResult.nodeId} className={nodeResult.result.passedHurdle ? '' : 'blocked'}>
                  <span>{nodes.find(node => node.id === nodeResult.nodeId)?.code ?? 'NODE'}</span>
                  <div className="board-node-bar" aria-hidden="true"><i style={{ width: `${Math.round(nodeResult.result.proficiency * 100)}%` }} /></div>
                  <b>{Math.round(nodeResult.result.proficiency * 100)}%</b>
                </li>)}</ul>
              </div>
            </div>
            <form className="board-form board-evidence-form" onSubmit={addEvidence}>
              <div className="two-fields">
                <label className="field">Competency<select value={evidenceDraft.nodeId} onChange={event => setEvidenceDraft({ ...evidenceDraft, nodeId: event.target.value })}>{nodes.map(node => <option key={node.id} value={node.id}>{node.code} · {node.title}</option>)}</select></label>
                <label className="field">Marks<input type="number" step="0.5" min="0" value={evidenceDraft.rawScore} onChange={event => setEvidenceDraft({ ...evidenceDraft, rawScore: event.target.value })} aria-label="Marks awarded" /></label>
              </div>
              <div className="two-fields">
                <label className="field">Out of<input type="number" step="0.5" min="0.5" value={evidenceDraft.maxScore} onChange={event => setEvidenceDraft({ ...evidenceDraft, maxScore: event.target.value })} /></label>
                <button className="button secondary" disabled={busy || !nodes.length}>＋ Add evidence</button>
              </div>
            </form>
            {boardEvidence.length > 0 && <div className="board-evidence-list">{boardEvidence.slice(0, 8).map(item => <div key={item.id}>
              <span className="board-node-code">{nodes.find(node => node.id === item.nodeId)?.code ?? 'NODE'}</span>
              <b>{item.rawScore}/{item.maxPossibleScore}</b>
              <small>{new Date(item.recordedAt).toLocaleDateString()}</small>
              <button type="button" className="quiet-link" onClick={() => removeEvidence(item.id)}>Remove</button>
            </div>)}</div>}
            <p className="coach-privacy"><span>⌑</span> Grades are calculated from your rules on the spot and never stored - only raw evidence is kept, so a rule change recalculates rather than rewrites your record.</p>
          </section>
        </>}
      </div>
    </div>
  </section>;
}
