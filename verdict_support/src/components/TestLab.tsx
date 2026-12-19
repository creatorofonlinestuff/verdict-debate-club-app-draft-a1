import { useEffect, useRef, useState } from 'react';
import { localApi } from '../lib/local-api';
import { applyStakes, type ReturnedPaper, type StakesConfig, type TestSubmission } from '../lib/assessment';
import { clearExamDraft, loadExamDraft, saveExamDraft } from '../lib/exam-drafts';

type StudentQuestion = { id: string; prompt: string; options: string[]; skill: string; marks: number; correctIndex?: number; explanation?: string };
type TestSummary = {
  id: string; title: string; description: string; stakes: StakesConfig; status: string;
  publishedAt: string | null; questionCount: number; mySubmission: TestSubmission | null;
};
type TestDetail = {
  test: { id: string; title: string; description: string; stakes: StakesConfig; status: string; publishedAt: string | null };
  variant: { id: string; variantIndex: number; questions: StudentQuestion[] };
  submission: TestSubmission | null;
  answerKey?: { questionId: string; correctIndex: number; explanation: string }[];
  revisions?: { id: string; rebuttal: string; createdAt: string }[];
};

export function TestLab({ preview }: { preview: boolean }) {
  const [tests, setTests] = useState<TestSummary[]>([]);
  const [selectedId, setSelectedId] = useState('');
  const [detail, setDetail] = useState<TestDetail | null>(null);
  const [answers, setAnswers] = useState<Record<string, number>>({});
  const [revisionText, setRevisionText] = useState('');
  const [draftSavedAt, setDraftSavedAt] = useState('');
  const [loading, setLoading] = useState(!preview);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const draftTimer = useRef<number | null>(null);

  useEffect(() => {
    if (preview) return;
    let alive = true;
    localApi<{ tests: TestSummary[] }>('/api/tests')
      .then(data => { if (alive) { setTests(data.tests); setSelectedId(current => current || data.tests[0]?.id || ''); } })
      .catch(requestError => { if (alive) setError(requestError instanceof Error ? requestError.message : 'Tests could not be loaded.'); })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [preview]);

  useEffect(() => {
    if (!selectedId) { setDetail(null); return; }
    let alive = true;
    setDetail(null); setError(''); setNotice('');
    localApi<TestDetail>(`/api/tests/${selectedId}`)
      .then(async data => {
        if (!alive) return;
        setDetail(data);
        if (data.submission) {
          setAnswers(data.submission.answers);
        } else {
          const draft = await loadExamDraft(selectedId);
          if (alive && draft) { setAnswers(draft.answers); setDraftSavedAt(draft.savedAt); }
          else if (alive) setAnswers({});
        }
      })
      .catch(requestError => { if (alive) setError(requestError instanceof Error ? requestError.message : 'That test could not be opened.'); });
    return () => { alive = false; };
  }, [selectedId]);

  const editable = Boolean(detail && !detail.submission);
  useEffect(() => {
    if (!editable || !detail) return;
    if (draftTimer.current) window.clearTimeout(draftTimer.current);
    draftTimer.current = window.setTimeout(() => {
      const savedAt = new Date().toISOString();
      void saveExamDraft({ testId: detail.test.id, variantId: detail.variant.id, answers, savedAt }).then(saved => {
        if (saved) setDraftSavedAt(savedAt);
      });
    }, 500);
    return () => { if (draftTimer.current) window.clearTimeout(draftTimer.current); };
  }, [answers, editable, detail]);

  function patchSubmission(submission: TestSubmission) {
    setDetail(current => current ? { ...current, submission } : current);
    setTests(current => current.map(test => test.id === submission.testId ? { ...test, mySubmission: submission } : test));
  }

  async function submit() {
    if (!detail) return;
    const unanswered = detail.variant.questions.filter(question => answers[question.id] === undefined);
    if (unanswered.length) { setError(`Answer every question first (${unanswered.length} left).`); return; }
    setBusy('submit'); setError('');
    try {
      const result = await localApi<{ submission: TestSubmission }>(`/api/tests/${detail.test.id}/submit`, { method: 'POST', body: { answers } });
      patchSubmission(result.submission);
      await clearExamDraft(detail.test.id);
      setNotice('Submitted. Your teacher will review and return it with feedback.');
    } catch (requestError) {
      setError(`${requestError instanceof Error ? requestError.message : 'The submission failed.'} Your answers are still saved as an encrypted draft on this device.`);
    } finally { setBusy(''); }
  }

  async function sendRevision() {
    if (!detail?.submission?.returned) return;
    setBusy('revision'); setError('');
    try {
      await localApi(`/api/tests/${detail.test.id}/revision`, { method: 'POST', body: { returnId: detail.submission.returned.id, rebuttal: revisionText.trim() } });
      setRevisionText('');
      const refreshed = await localApi<TestDetail>(`/api/tests/${detail.test.id}`);
      setDetail(refreshed);
      setNotice('Revision note sent to your teacher.');
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : 'The revision note could not be sent.');
    } finally { setBusy(''); }
  }

  const returned: ReturnedPaper | null = detail?.submission?.returned ?? null;
  const answerKey = new Map((detail?.answerKey ?? []).map(entry => [entry.questionId, entry]));
  const annotationFor = (questionId: string) => returned?.annotations.find(entry => entry.questionId === questionId);
  const stakes = detail ? applyStakes(detail.test.stakes, detail.submission?.score ?? 0, detail.submission?.maxScore ?? 1) : null;

  return <section className="test-lab" aria-labelledby="testLabHeading">
    <div className="development-intro">
      <span className="date-chip">ASSIGNED · UNIQUE VARIANTS · RETURNED PAPERS</span>
      <h2 id="testLabHeading">Practice under your teacher’s rules.</h2>
      <p>Every student gets a different variant of the same test, so comparing answers is useless. Your teacher sets the stakes, returns the paper and decides what counts.</p>
    </div>
    {preview && <div className="notice-message info" role="status">Sample workspace: assigned tests and returned papers appear here once you sign in to an account connected to a teacher.</div>}
    {error && <div className="notice-message error" role="alert">{error}</div>}
    {notice && <div className="notice-message success" role="status">{notice}</div>}

    {!preview && <div className="test-lab-grid">
      <aside className="surface test-list-surface">
        <div className="surface-heading"><div><p className="eyebrow">FROM YOUR TEACHER</p><h2>Assigned tests</h2></div></div>
        {loading ? <div className="skeleton-list"><i /><i /><i /></div> : tests.length ? <div className="test-list">
          {tests.map(test => <button type="button" key={test.id} className={`test-list-item ${test.id === selectedId ? 'selected' : ''}`} aria-pressed={test.id === selectedId} onClick={() => setSelectedId(test.id)}>
            <span className={`stakes-chip ${test.stakes.kind}`}>{test.stakes.badge}</span>
            <span className="test-list-copy"><b>{test.title}</b><small>{test.questionCount} questions · {test.stakes.label}{test.mySubmission ? ` · ${test.mySubmission.returned ? 'returned' : 'submitted'}` : ' · not started'}</small></span>
            <span aria-hidden="true">›</span>
          </button>)}
        </div> : <div className="empty-inline"><span>01</span><p>No tests yet. When a teacher publishes one for you, it appears here.</p></div>}
      </aside>

      <div className="test-detail">
        {!detail ? <section className="surface test-empty"><b>Choose a test to begin.</b><p>Your variant is yours alone - the questions and answer order differ from your classmates’.</p></section> : <>
          <section className="surface test-detail-head">
            <div className="surface-heading">
              <div>
                <p className="eyebrow">{detail.submission ? (returned ? 'RETURNED PAPER' : 'SUBMITTED') : `VARIANT ${detail.variant.variantIndex}`}</p>
                <h2>{detail.test.title}</h2>
                {detail.test.description && <p>{detail.test.description}</p>}
              </div>
              <span className={`stakes-chip ${detail.test.stakes.kind}`}>{detail.test.stakes.label}</span>
            </div>
            {detail.submission && stakes && <div className="test-score-line">
              <span><b>{returned?.overrideScore ?? detail.submission.score}</b> / {detail.submission.maxScore} marks{returned?.overrideScore != null ? ' (teacher)' : ''}</span>
              <span>{stakes.percentage}% · weighted {stakes.weighted}</span>
              <span className={stakes.gatePassed ? 'gate-passed' : 'gate-blocked'}>{detail.test.stakes.gate !== undefined ? (stakes.gatePassed ? 'Gate passed' : 'Below the mastery gate') : 'Practice stakes'}</span>
            </div>}
          </section>

          <section className="surface test-questions">
            {detail.variant.questions.map((question, index) => {
              const annotation = annotationFor(question.id);
              const key = answerKey.get(question.id);
              const chosen = detail.submission ? detail.submission.answers[question.id] : answers[question.id];
              return <article className={`test-question ${returned ? (chosen === key?.correctIndex ? 'correct' : 'incorrect') : ''}`} key={question.id}>
                <div className="test-question-head"><span>Q{index + 1}</span><b>{question.prompt}</b><small>{question.marks} mark{question.marks === 1 ? '' : 's'} · {question.skill}</small></div>
                <div className="test-options" role="radiogroup" aria-label={question.prompt}>
                  {question.options.map((option, optionIndex) => <label key={optionIndex} className={`${chosen === optionIndex ? 'selected' : ''} ${returned && key && optionIndex === key.correctIndex ? 'answer-key' : ''}`}>
                    <input type="radio" name={`q-${question.id}`} disabled={!editable} checked={chosen === optionIndex} onChange={() => setAnswers(current => ({ ...current, [question.id]: optionIndex }))} />
                    <span>{option}</span>
                  </label>)}
                </div>
                {returned && key?.explanation && <p className="test-explanation"><b>Why:</b> {key.explanation}</p>}
                {annotation && <p className="test-annotation"><b>Teacher note{annotation.marks !== undefined ? ` · ${annotation.marks} marks` : ''}:</b> {annotation.note}</p>}
              </article>;
            })}
            {editable && <div className="test-submit-row">
              <span className="test-draft-note">{draftSavedAt ? `Encrypted draft saved on this device at ${new Date(draftSavedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}.` : 'Answers save automatically as an encrypted draft on this device.'}</span>
              <button className="button primary" disabled={busy === 'submit'} onClick={() => void submit()}>{busy === 'submit' ? 'Submitting…' : 'Submit my answers'}<span aria-hidden="true">↗</span></button>
            </div>}
          </section>

          {returned && <section className="surface test-return">
            <div className="surface-heading"><div><p className="eyebrow">YOUR TEACHER’S REVIEW</p><h2>Returned paper</h2></div><span className={`revision-status ${returned.revisionStatus}`}>{returned.revisionStatus.replaceAll('_', ' ')}</span></div>
            {returned.summary && <p className="test-return-summary">{returned.summary}</p>}
            <div className="test-annotations">
              {returned.annotations.length ? returned.annotations.map(annotation => <p key={annotation.questionId}><b>{annotation.questionId}</b> {annotation.note}{annotation.marks !== undefined ? ` · ${annotation.marks} marks` : ''}</p>) : <p className="flow-muted">No inline notes - read the summary and your marked answers.</p>}
            </div>
            {detail.revisions && detail.revisions.length > 0 && <div className="test-revision-history"><p className="eyebrow">YOUR REVISION NOTES</p>{detail.revisions.map(revision => <p key={revision.id}>{revision.rebuttal}</p>)}</div>}
            {(returned.revisionStatus === 'open' || returned.revisionStatus === 'revision_requested') && <div className="test-revision-form">
              <label className="field">Want to revise or ask about a mark? <span className="muted-inline">shared with {detail.test.stakes.label.toLowerCase()} review</span>
                <textarea rows={3} maxLength={3000} value={revisionText} onChange={event => setRevisionText(event.target.value)} placeholder="For example: on Q2 I argued X because Y - could the mark reflect that?" />
              </label>
              <button className="button secondary" disabled={busy === 'revision' || revisionText.trim().length < 5} onClick={() => void sendRevision()}>Send revision note</button>
            </div>}
          </section>}
        </>}
      </div>
    </div>}
  </section>;
}
