import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { localApi } from '../lib/local-api';
import {
  STAKES_DEFAULTS, summarizeErrorPatterns, type AssessmentTest, type ReviewCard, type StakesKind,
  type TestQuestion, type TestSubmission, type TestVariant,
} from '../lib/assessment';

type TeacherTest = AssessmentTest & { submissionCount?: number; variantCount?: number };
type TestDetail = { test: TeacherTest; variants: TestVariant[]; submissions: TestSubmission[] };
type QuestionDraft = { prompt: string; options: string; correctIndex: number; skill: string; marks: string };

const emptyQuestion = (): QuestionDraft => ({ prompt: '', options: '', correctIndex: 0, skill: '', marks: '2' });

const toDraft = (question: TestQuestion): QuestionDraft => ({
  prompt: question.prompt, options: question.options.join('\n'), correctIndex: question.correctIndex,
  skill: question.skill, marks: String(question.marks),
});

const fromDraft = (draft: QuestionDraft, index: number) => ({
  id: `q-${index + 1}`,
  prompt: draft.prompt.trim(),
  options: draft.options.split('\n').map(option => option.trim()).filter(Boolean),
  correctIndex: draft.correctIndex,
  skill: draft.skill.trim() || 'General',
  marks: Number(draft.marks) || 1,
});

export function TestDesk() {
  const [tests, setTests] = useState<TeacherTest[]>([]);
  const [selectedId, setSelectedId] = useState('');
  const [detail, setDetail] = useState<TestDetail | null>(null);
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [topic, setTopic] = useState('');
  const [stakesKind, setStakesKind] = useState<StakesKind>('diagnostic');
  const [multiplier, setMultiplier] = useState('0.5');
  const [questions, setQuestions] = useState<QuestionDraft[]>([emptyQuestion()]);
  const [dismissedCards, setDismissedCards] = useState<string[]>([]);
  const [annotationQuestion, setAnnotationQuestion] = useState('');
  const [annotationNote, setAnnotationNote] = useState('');
  const [annotationMarks, setAnnotationMarks] = useState('');
  const [returnSummary, setReturnSummary] = useState('');
  const [overrideScore, setOverrideScore] = useState('');
  const [returningId, setReturningId] = useState('');
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  async function loadTests() {
    try {
      const data = await localApi<{ tests: TeacherTest[] }>('/api/tests');
      setTests(data.tests);
      setSelectedId(current => current || data.tests[0]?.id || '');
    } catch (requestError) { setError(requestError instanceof Error ? requestError.message : 'Tests could not be loaded.'); }
  }
  useEffect(() => { void loadTests(); }, []);

  useEffect(() => {
    if (!selectedId) { setDetail(null); return; }
    let alive = true;
    localApi<TestDetail>(`/api/tests/${selectedId}`)
      .then(data => {
        if (!alive) return;
        setDetail(data);
        setAnnotationQuestion(data.test.questions[0]?.id ?? '');
      })
      .catch(requestError => { if (alive) setError(requestError instanceof Error ? requestError.message : 'That test could not be opened.'); });
    return () => { alive = false; };
  }, [selectedId]);

  const summary = useMemo(() => summarizeErrorPatterns(
    (detail?.submissions ?? []).map(submission => ({ submission, variant: detail!.variants.find(variant => variant.id === submission.variantId) }))
      .filter((entry): entry is { submission: TestSubmission; variant: TestVariant } => Boolean(entry.variant)),
  ), [detail]);
  const reviewCards: ReviewCard[] = summary.filter(card => !dismissedCards.includes(card.id));

  function updateQuestion(index: number, patch: Partial<QuestionDraft>) {
    setQuestions(current => current.map((question, position) => position === index ? { ...question, ...patch } : question));
  }

  async function draftWithAi() {
    if (topic.trim().length < 3) { setError('Add a topic first, for example “transport policy and fairness”.'); return; }
    setBusy('draft'); setError(''); setNotice('');
    try {
      const result = await localApi<{ questions: TestQuestion[] }>('/api/tests/draft', { method: 'POST', body: { topic: topic.trim(), count: Math.max(3, questions.length), difficulty: 'balanced' } });
      setQuestions(result.questions.map(toDraft));
      setNotice('AI drafted questions. Review and edit every one before saving - nothing is live until you save and publish.');
    } catch (requestError) { setError(requestError instanceof Error ? requestError.message : 'The drafter is unavailable right now.'); }
    finally { setBusy(''); }
  }

  async function saveTest(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy('save'); setError(''); setNotice('');
    try {
      const payload = {
        title, description,
        stakes: { kind: stakesKind, multiplier: Number(multiplier) },
        questions: questions.map(fromDraft).filter(question => question.prompt.length >= 5 && question.options.length >= 2 && question.correctIndex < question.options.length),
      };
      if (!payload.questions.length) throw new Error('Add at least one complete question: prompt, two options, and the correct answer.');
      const result = await localApi<{ test: TeacherTest }>('/api/tests', { method: 'POST', body: payload });
      setTests(current => [result.test, ...current]);
      setSelectedId(result.test.id);
      setTitle(''); setDescription(''); setTopic(''); setQuestions([emptyQuestion()]);
      setNotice('Test saved as a draft. Publish when you are ready to assign it.');
    } catch (requestError) { setError(requestError instanceof Error ? requestError.message : 'The test could not be saved.'); }
    finally { setBusy(''); }
  }

  async function publishTest() {
    if (!detail) return;
    setBusy('publish'); setError(''); setNotice('');
    try {
      const result = await localApi<{ published: number; students: number }>(`/api/tests/${detail.test.id}/publish`, { method: 'POST', body: {} });
      setNotice(`Published. ${result.published} new variant${result.published === 1 ? '' : 's'} across ${result.students} assigned learner${result.students === 1 ? '' : 's'}.`);
      setDetail(await localApi<TestDetail>(`/api/tests/${detail.test.id}`));
      await loadTests();
    } catch (requestError) { setError(requestError instanceof Error ? requestError.message : 'The test could not be published.'); }
    finally { setBusy(''); }
  }

  async function returnSubmission(submission: TestSubmission) {
    if (!detail) return;
    setBusy(`return-${submission.id}`); setError(''); setNotice('');
    try {
      await localApi(`/api/tests/${detail.test.id}/return`, {
        method: 'POST',
        body: {
          submissionId: submission.id,
          summary: returnSummary,
          overrideScore: overrideScore === '' ? undefined : Number(overrideScore),
          annotations: annotationQuestion && (annotationNote || annotationMarks !== '')
            ? [{ questionId: annotationQuestion, note: annotationNote, ...(annotationMarks === '' ? {} : { marks: Number(annotationMarks) }) }]
            : [],
          revisionStatus: 'open',
        },
      });
      setNotice(`Returned to the student${overrideScore !== '' ? ` with a teacher score of ${overrideScore}` : ''}.`);
      setReturningId(''); setAnnotationNote(''); setAnnotationMarks(''); setReturnSummary(''); setOverrideScore('');
      setDetail(await localApi<TestDetail>(`/api/tests/${detail.test.id}`));
    } catch (requestError) { setError(requestError instanceof Error ? requestError.message : 'The paper could not be returned.'); }
    finally { setBusy(''); }
  }

  return <section className="test-desk" aria-labelledby="testDeskHeading">
    <div className="surface-heading"><div><p className="eyebrow">TEACHER DESK · YOU DECIDE</p><h2 id="testDeskHeading">Tests, variants and returns</h2><p>The AI drafts. You edit, publish, override and return. Students only ever see what you release.</p></div></div>
    {error && <div className="notice-message error" role="alert">{error}</div>}
    {notice && <div className="notice-message success" role="status">{notice}</div>}
    <div className="test-desk-grid">
      <form className="surface test-creator" onSubmit={saveTest}>
        <h3>New test</h3>
        <label className="field">Title<input value={title} onChange={event => setTitle(event.target.value)} maxLength={160} required placeholder="For example: Transport policy check" /></label>
        <label className="field">Description <span className="muted-inline">optional</span><input value={description} onChange={event => setDescription(event.target.value)} maxLength={400} /></label>
        <div className="two-fields">
          <label className="field">Stakes<select value={stakesKind} onChange={event => { const kind = event.target.value as StakesKind; setStakesKind(kind); setMultiplier(String(STAKES_DEFAULTS[kind].multiplier)); }}>{(Object.keys(STAKES_DEFAULTS) as StakesKind[]).map(kind => <option key={kind} value={kind}>{STAKES_DEFAULTS[kind].label}</option>)}</select></label>
          <label className="field">Weight multiplier<input type="number" step="0.1" min="0.1" max="5" value={multiplier} onChange={event => setMultiplier(event.target.value)} /></label>
        </div>
        <div className="ai-draft-row">
          <label className="field">Draft from a topic<input value={topic} onChange={event => setTopic(event.target.value)} maxLength={300} placeholder="Transport policy and fairness" /></label>
          <button type="button" className="button secondary" onClick={() => void draftWithAi()} disabled={busy === 'draft'}>{busy === 'draft' ? 'Drafting…' : '✦ Draft with AI'}</button>
        </div>
        <div className="question-editor">
          {questions.map((question, index) => <fieldset key={index} className="question-draft">
            <legend>Question {index + 1}<button type="button" onClick={() => setQuestions(current => current.filter((_, position) => position !== index))} aria-label={`Remove question ${index + 1}`} disabled={questions.length === 1}>×</button></legend>
            <label className="field">Prompt<textarea rows={2} value={question.prompt} onChange={event => updateQuestion(index, { prompt: event.target.value })} maxLength={800} /></label>
            <label className="field">Options <span className="muted-inline">one per line</span><textarea rows={3} value={question.options} onChange={event => updateQuestion(index, { options: event.target.value })} /></label>
            <div className="two-fields">
              <label className="field">Correct option<select value={question.correctIndex} onChange={event => updateQuestion(index, { correctIndex: Number(event.target.value) })}>{question.options.split('\n').filter(option => option.trim()).map((option, optionIndex) => <option key={optionIndex} value={optionIndex}>{optionIndex + 1}. {option.trim().slice(0, 60)}</option>)}</select></label>
              <label className="field">Skill<input value={question.skill} onChange={event => updateQuestion(index, { skill: event.target.value })} maxLength={60} placeholder="Analysis" /></label>
            </div>
            <label className="field">Marks<input type="number" min="1" max="20" value={question.marks} onChange={event => updateQuestion(index, { marks: event.target.value })} /></label>
          </fieldset>)}
          <button type="button" className="quiet-link" onClick={() => setQuestions(current => [...current, emptyQuestion()])}>＋ Add another question</button>
        </div>
        <button className="button primary full" disabled={busy === 'save'}>{busy === 'save' ? 'Saving…' : 'Save test draft'}</button>
      </form>

      <div className="test-desk-side">
        <section className="surface">
          <div className="surface-heading"><div><p className="eyebrow">YOUR TESTS</p><h2>Drafts and rounds</h2></div></div>
          {tests.length ? <div className="test-list">{tests.map(test => <button type="button" key={test.id} className={`test-list-item ${test.id === selectedId ? 'selected' : ''}`} aria-pressed={test.id === selectedId} onClick={() => setSelectedId(test.id)}>
            <span className={`stakes-chip ${test.stakes.kind}`}>{test.stakes.badge}</span>
            <span className="test-list-copy"><b>{test.title}</b><small>{test.status} · {test.variantCount ?? 0} variants · {test.submissionCount ?? 0} submitted</small></span>
            <span aria-hidden="true">›</span>
          </button>)}</div> : <div className="empty-inline"><span>01</span><p>No tests yet. Create one on the left.</p></div>}
        </section>

        {detail && <section className="surface test-desk-detail">
          <div className="surface-heading"><div><p className="eyebrow">{detail.test.status.toUpperCase()}</p><h2>{detail.test.title}</h2><p>{detail.test.questions.length} questions · {detail.test.stakes.label} ×{detail.test.stakes.multiplier}</p></div>{detail.test.status === 'draft' && <button className="button primary" onClick={() => void publishTest()} disabled={busy === 'publish'}>{busy === 'publish' ? 'Publishing…' : 'Publish to learners'}</button>}</div>

          {reviewCards.length > 0 && <div className="review-cards">
            <p className="eyebrow">TEACHER REVIEW CARDS · NOTHING SENT AUTOMATICALLY</p>
            {reviewCards.map(card => <article key={card.id} className={`review-card ${card.kind}`}>
              <div><b>{card.title}</b><p>{card.reason}</p><small>{card.evidence}</small><p className="review-action">Suggested: {card.suggestedAction}</p></div>
              <div className="review-card-actions"><button type="button" className="button secondary" onClick={() => setDismissedCards(current => [...current, card.id])}>Approve for later</button><button type="button" className="quiet-link" onClick={() => setDismissedCards(current => [...current, card.id])}>Dismiss</button></div>
            </article>)}
          </div>}

          <div className="submission-list">
            <p className="eyebrow">SUBMISSIONS · YOU SET THE FINAL MARK</p>
            {detail.submissions.length ? detail.submissions.map(submission => <article className="submission-item" key={submission.id}>
              <div className="submission-head">
                <b>{submission.studentName ?? 'Assigned learner'}</b>
                <span>{submission.score}/{submission.maxScore} · {submission.status}</span>
                <button type="button" className="quiet-link" onClick={() => { setReturningId(returningId === submission.id ? '' : submission.id); setOverrideScore(String(submission.score)); }}>{submission.returned ? 'Edit return' : 'Review & return'} <span>↗</span></button>
              </div>
              {returningId === submission.id && <div className="return-form">
                <div className="two-fields">
                  <label className="field">Annotate question<select value={annotationQuestion} onChange={event => setAnnotationQuestion(event.target.value)}>{detail.test.questions.map(question => <option key={question.id} value={question.id}>{question.id} · {question.prompt.slice(0, 50)}</option>)}</select></label>
                  <label className="field">Marks <span className="muted-inline">optional</span><input type="number" min="0" max="20" value={annotationMarks} onChange={event => setAnnotationMarks(event.target.value)} /></label>
                </div>
                <label className="field">Note to the student<textarea rows={2} maxLength={600} value={annotationNote} onChange={event => setAnnotationNote(event.target.value)} placeholder="What did they do well, and what is the one next step?" /></label>
                <div className="two-fields">
                  <label className="field">Your final score <span className="muted-inline">overrides the AI/mark total</span><input type="number" min="0" step="0.5" value={overrideScore} onChange={event => setOverrideScore(event.target.value)} /></label>
                  <label className="field">Summary<textarea rows={2} maxLength={1000} value={returnSummary} onChange={event => setReturnSummary(event.target.value)} placeholder="Overall comment on the returned paper." /></label>
                </div>
                <button type="button" className="button primary" onClick={() => void returnSubmission(submission)} disabled={busy === `return-${submission.id}`}>{busy === `return-${submission.id}` ? 'Returning…' : 'Return paper to student'}</button>
              </div>}
            </article>) : <div className="empty-inline"><span>01</span><p>No submissions yet. Publish variants first.</p></div>}
          </div>
        </section>}
      </div>
    </div>
  </section>;
}
