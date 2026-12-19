import { useEffect, useState, type ClipboardEvent } from 'react';
import type { Skill } from './lib/supabase';
import { localApi } from './lib/local-api';
import {
  buildLocalDemoGrading, buildLocalDemoPaper, paperToMarkdown, parsePastedStimulus,
  parseYouTubeReference, validateImageReference,
  type GradingResult, type GradingSchemeType, type Paper, type PaperMedia, type StimulusInput, type StimulusKind,
} from './lib/paper';
import { VoiceTextarea } from './ComfortTools';

const stimulusKinds: { id: StimulusKind; label: string }[] = [
  { id: 'text', label: 'Text passage' },
  { id: 'quote', label: 'Quotation' },
  { id: 'data-table', label: 'Data / table' },
  { id: 'image', label: 'Image' },
  { id: 'youtube', label: 'YouTube video' },
];

const newStimulusId = () => `stimulus-${Math.random().toString(36).slice(2, 9)}`;

export function MediaCard({ media }: { media: PaperMedia }) {
  if (media.kind === 'youtube' && media.videoId) {
    return <figure className="media-stimulus media-youtube">
      <a href={media.url} target="_blank" rel="noreferrer" aria-label={`Watch video reference: ${media.title}`}>
        <img src={media.thumbnailUrl} alt={`Video thumbnail for ${media.title}`} loading="lazy" />
        <span className="media-play" aria-hidden="true">▶ Watch reference</span>
      </a>
      <figcaption><b>{media.title}</b>{media.caption && <span> {media.caption}</span>}{media.sourceName && <small> Source: {media.sourceName}</small>}</figcaption>
      {media.text && <p className="media-transcript"><b>Notes / transcript excerpt:</b> {media.text}</p>}
    </figure>;
  }
  if (media.kind === 'image' && media.url) {
    return <figure className="media-stimulus media-image">
      <img src={media.url} alt={media.altText || media.title} loading="lazy" />
      <figcaption><b>{media.title}</b>{media.caption && <span> {media.caption}</span>}{media.sourceName && <small> Source: {media.sourceName}</small>}</figcaption>
    </figure>;
  }
  return <figure className="media-stimulus media-text">
    <figcaption><b>{media.title}</b>{media.sourceName && <small> Source: {media.sourceName}</small>}</figcaption>
    <blockquote>{media.text}</blockquote>
    {media.caption && <p className="media-caption">{media.caption}</p>}
  </figure>;
}

export function PaperView({ paper, skills }: { paper: Paper; skills: Skill[] }) {
  const skillName = (id?: string | null, fallback?: string | null) =>
    fallback || (id ? skills.find(skill => skill.id === id)?.name : undefined) || null;
  const mediaById = new Map(paper.media.map(item => [item.id, item]));
  return <article className="paper-view surface" aria-label={`Generated paper: ${paper.title}`}>
    <p className="eyebrow purple">YOUR CUSTOM PAPER</p>
    <h2>{paper.title}</h2>
    {paper.overview && <p className="paper-overview">{paper.overview}</p>}
    {paper.media.length > 0 && <section aria-labelledby="paper-media-heading">
      <h3 id="paper-media-heading">Stimuli &amp; media</h3>
      <div className="paper-media-grid">{paper.media.map(item => <MediaCard key={item.id} media={item} />)}</div>
    </section>}
    {paper.sections.map(section => <section key={section.id} className="paper-section">
      <h3>{section.title}</h3>
      {section.instructions && <p className="paper-instructions">{section.instructions}</p>}
      <ol className="paper-questions">
        {section.questions.map((question, index) => {
          const linked = question.stimulusIds.map(id => mediaById.get(id)).filter((item): item is PaperMedia => Boolean(item));
          const name = skillName(question.skillId, question.skillName);
          return <li key={question.id} className="paper-question surface">
            <p className="question-prompt"><b>Q{index + 1}.</b> {question.prompt} <span className="question-marks">[{question.marks} mark{question.marks === 1 ? '' : 's'}]</span></p>
            {name && <p className="question-skill">Skill focus: {name}</p>}
            {linked.length > 0 && <p className="question-stimuli">Uses: {linked.map(item => item.title).join(' · ')}</p>}
            {question.media.length > 0 && linked.length === 0 && <div className="paper-media-grid compact">{question.media.map(item => <MediaCard key={item.id} media={item} />)}</div>}
            {question.modelPoints.length > 0 && <details className="model-points"><summary>Model points</summary><ul>{question.modelPoints.map(point => <li key={point}>{point}</li>)}</ul></details>}
          </li>;
        })}
      </ol>
    </section>)}
    <section className="paper-scheme" aria-labelledby={`scheme-${paper.title}`}>
      <h3>Grading scheme · {paper.gradingScheme.type} · {paper.gradingScheme.totalMarks} marks</h3>
      <ul>{paper.gradingScheme.criteria.map(criterion => <li key={criterion.id}><b>{criterion.title}</b> (max {criterion.maxScore}) — {criterion.description}</li>)}</ul>
    </section>
  </article>;
}

type SavedPaper = { id: string; title: string; created_at: string; paper: Paper };

export function PaperBuilder({ skills, accessToken, preview }: { skills: Skill[]; accessToken?: string; preview: boolean }) {
  const [title, setTitle] = useState('');
  const [topic, setTopic] = useState('');
  const [format, setFormat] = useState('Classroom practice');
  const [difficulty, setDifficulty] = useState<'gentle' | 'balanced' | 'stretch'>('balanced');
  const [questionCount, setQuestionCount] = useState(5);
  const [schemeType, setSchemeType] = useState<GradingSchemeType>('rubric');
  const [customInstructions, setCustomInstructions] = useState('');
  const [boardId, setBoardId] = useState('');
  const [boardOptions, setBoardOptions] = useState<{ id: string; name: string; version: string; isExperimental: boolean }[]>([]);
  const [selectedSkillIds, setSelectedSkillIds] = useState<string[]>([]);
  const [stimuli, setStimuli] = useState<StimulusInput[]>([]);
  const [pasteText, setPasteText] = useState('');
  const [paper, setPaper] = useState<Paper | null>(null);
  const [answer, setAnswer] = useState('');
  const [grading, setGrading] = useState<GradingResult | null>(null);
  const [busy, setBusy] = useState<'generate' | 'grade' | ''>('');
  const [notice, setNotice] = useState<{ type: 'error' | 'success' | 'info'; text: string } | null>(null);
  const [savedPapers, setSavedPapers] = useState<SavedPaper[]>([]);

  const headers = accessToken ? { authorization: `Bearer ${accessToken}` } : undefined;

  useEffect(() => {
    if (preview || accessToken) return; // local-server mode keeps its own saved list
    let alive = true;
    localApi<{ papers: SavedPaper[] }>('/api/paper/list')
      .then(result => { if (alive) setSavedPapers(result.papers ?? []); })
      .catch(() => undefined);
    return () => { alive = false; };
  }, [preview, accessToken]);

  useEffect(() => {
    if (preview) return;
    let alive = true;
    localApi<{ boards: { id: string; name: string; version: string; isExperimental: boolean }[] }>('/api/boards')
      .then(result => { if (alive) setBoardOptions(result.boards ?? []); })
      .catch(() => undefined);
    return () => { alive = false; };
  }, [preview]);

  function updateStimulus(id: string, patch: Partial<StimulusInput>) {
    setStimuli(current => current.map(item => item.id === id ? { ...item, ...patch } : item));
  }

  function addStimulus(input: StimulusInput) {
    if (stimuli.length >= 6) {
      setNotice({ type: 'error', text: 'A paper can carry at most 6 stimuli. Remove one before adding another.' });
      return;
    }
    setStimuli(current => [...current, input]);
    setNotice({ type: 'success', text: `Added “${input.title}” (${input.kind}).` });
  }

  function addFromPaste() {
    const parsed = parsePastedStimulus(pasteText);
    if (!parsed) {
      setNotice({ type: 'error', text: 'Paste a YouTube link, an image link, a quotation, or passage text first.' });
      return;
    }
    addStimulus(parsed);
    setPasteText('');
  }

  function handlePasteZone(event: ClipboardEvent<HTMLDivElement>) {
    const file = Array.from(event.clipboardData.files).find(item => item.type.startsWith('image/'));
    if (!file) return; // plain text paste falls through to the textarea + button
    event.preventDefault();
    if (file.size > 1_800_000) {
      setNotice({ type: 'error', text: 'That pasted image is large. Use an image link instead, or a smaller screenshot.' });
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const url = validateImageReference(typeof reader.result === 'string' ? reader.result : '');
      if (!url) {
        setNotice({ type: 'error', text: 'That pasted image could not be read as a supported image.' });
        return;
      }
      addStimulus({ id: newStimulusId(), kind: 'image', title: 'Pasted image', url, altText: '' });
    };
    reader.readAsDataURL(file);
  }

  async function copyText(text: string, label: string) {
    try {
      await navigator.clipboard.writeText(text);
      setNotice({ type: 'success', text: `${label} copied — paste it into your notes or word processor.` });
    } catch {
      setNotice({ type: 'error', text: 'Copy was blocked by the browser. Select the paper text and copy it manually.' });
    }
  }

  async function generate() {
    setNotice(null);
    setGrading(null);
    if (!title.trim() && !topic.trim()) {
      setNotice({ type: 'error', text: 'Give the paper a title or a topic first.' });
      return;
    }
    const selectedSkills = skills.filter(skill => selectedSkillIds.includes(skill.id));
    if (preview) {
      setPaper(buildLocalDemoPaper({ title, topic, questionCount, skills: selectedSkills, stimuli, gradingSchemeType: schemeType }));
      setNotice({ type: 'info', text: 'Sample preview — connected accounts generate this paper with AI from your stimuli.' });
      return;
    }
    setBusy('generate');
    try {
      const result = await localApi<{ paper: Paper }>('/api/paper/generate', {
        method: 'POST', headers,
        body: {
          title: title.trim() || undefined, topic: topic.trim() || undefined, format, difficulty,
          questionCount, gradingSchemeType: schemeType,
          skills: selectedSkills.map(skill => skill.name),
          customInstructions: customInstructions.trim() || undefined,
          boardId: boardId || undefined,
          stimuli,
        },
      });
      setPaper(result.paper);
      setNotice({ type: 'success', text: 'Your custom paper is ready below. Answer it, then grade your answer with AI.' });
    } catch (error) {
      setNotice({ type: 'error', text: error instanceof Error ? error.message : 'The paper could not be generated. Try again.' });
    } finally {
      setBusy('');
    }
  }

  async function grade() {
    if (!paper) return;
    setNotice(null);
    if (answer.trim().length < 10) {
      setNotice({ type: 'error', text: 'Write at least a short paragraph of answer before grading.' });
      return;
    }
    const questions = paper.sections.flatMap(section => section.questions)
      .map(question => ({ id: question.id, prompt: question.prompt, marks: question.marks }));
    if (preview) {
      setGrading(buildLocalDemoGrading(paper, answer));
      return;
    }
    setBusy('grade');
    try {
      const result = await localApi<{ grading: GradingResult }>('/api/paper/grade', {
        method: 'POST', headers,
        body: { paper: { title: paper.title, questions, gradingScheme: paper.gradingScheme }, answer, boardId: boardId || undefined },
      });
      setGrading(result.grading);
      setNotice({ type: 'success', text: 'Practice grading is ready below — evidence quotes come from your answer.' });
    } catch (error) {
      setNotice({ type: 'error', text: error instanceof Error ? error.message : 'The answer could not be graded. Try again.' });
    } finally {
      setBusy('');
    }
  }

  return <section className="paper-builder" aria-labelledby="paperBuilderHeading">
    <div className="development-intro">
      <span className="date-chip">CUSTOMISE · GENERATE · ANSWER · GRADE</span>
      <h2 id="paperBuilderHeading">Build your own practice paper.</h2>
      <p>Set the format, difficulty, skills and grading scheme — then attach stimuli by pasting text, an image, or a YouTube link. The AI writes questions that actually use your media, and grades answers against the scheme.</p>
    </div>
    {notice && <div className={`notice-message ${notice.type}`} role={notice.type === 'error' ? 'alert' : 'status'}>{notice.text}</div>}
    {preview && <div className="notice-message info" role="status">Sample preview: generation and grading use a built-in demo here. Sign in with a connected (local or cloud) account to generate with AI.</div>}

    <div className="paper-builder-grid">
      <form className="surface paper-form" onSubmit={event => { event.preventDefault(); void generate(); }}>
        <h3>01 · Paper settings</h3>
        <label className="field">Paper title<input value={title} onChange={event => setTitle(event.target.value)} maxLength={200} placeholder="For example: Transport &amp; fairness practice paper" /></label>
        <label className="field">Topic or motion<input value={topic} onChange={event => setTopic(event.target.value)} maxLength={300} placeholder="This House would make public transport free…" /></label>
        <div className="two-fields">
          <label className="field">Format<select value={format} onChange={event => setFormat(event.target.value)}><option>Classroom practice</option><option>World Schools</option><option>British Parliamentary</option><option>Public Forum</option><option>World Scholar's Cup</option><option>Model United Nations</option><option>Indian Parliamentary</option><option>Custom exam</option></select></label>
          <label className="field">Challenge<select value={difficulty} onChange={event => setDifficulty(event.target.value as typeof difficulty)}><option value="gentle">Gentle start</option><option value="balanced">Balanced</option><option value="stretch">Thoughtful stretch</option></select></label>
        </div>
        <div className="two-fields">
          <label className="field">Questions<select value={questionCount} onChange={event => setQuestionCount(Number(event.target.value))}>{[3, 4, 5, 6, 8, 10].map(count => <option key={count} value={count}>{count} questions</option>)}</select></label>
          <label className="field">Grading scheme<select value={schemeType} onChange={event => setSchemeType(event.target.value as GradingSchemeType)}><option value="rubric">Rubric criteria</option><option value="marks">Marks only</option><option value="levels">Levels</option></select></label>
        </div>
        {boardOptions.length > 0 && <label className="field">Curriculum board <span className="muted-inline">optional</span><select value={boardId} onChange={event => setBoardId(event.target.value)}><option value="">No board alignment</option>{boardOptions.map(board => <option key={board.id} value={board.id}>{board.name} v{board.version}{board.isExperimental ? ' · experimental' : ''}</option>)}</select></label>}
        <p className="interest-label">Skills to weave in</p>
        <div className="interest-options" role="group" aria-label="Skills to include in generated questions">
          {skills.map(skill => {
            const selected = selectedSkillIds.includes(skill.id);
            return <button type="button" key={skill.id} className={selected ? 'selected' : ''} aria-pressed={selected} onClick={() => setSelectedSkillIds(current => selected ? current.filter(id => id !== skill.id) : [...current, skill.id])}>{selected ? '✓ ' : '＋ '}{skill.short_name}</button>;
          })}
        </div>
        <label className="field">Custom instructions <span className="muted-inline">optional</span><textarea rows={3} maxLength={1000} value={customInstructions} onChange={event => setCustomInstructions(event.target.value)} placeholder="For example: include one question that must use the video, and one weighing question at the end." /></label>
        <button className="button primary full" type="submit" disabled={busy === 'generate'}>{busy === 'generate' ? 'Writing your paper…' : preview ? 'Preview-generate paper' : 'Generate paper with AI'}<span aria-hidden="true">↗</span></button>
        <p className="coach-privacy"><span>⌑</span> Your settings and stimuli are sent to the configured AI service to write the paper. The AI cannot watch videos or see images — it works from links, captions, alt text and any transcript you paste.</p>
      </form>

      <section className="surface paper-stimuli" aria-labelledby="stimuliHeading">
        <h3 id="stimuliHeading">02 · Stimuli &amp; media</h3>
        <div className="paste-zone" onPaste={handlePasteZone}>
          <label className="field" htmlFor="stimulus-paste">Paste media here</label>
          <textarea id="stimulus-paste" rows={3} value={pasteText} onChange={event => setPasteText(event.target.value)} placeholder="Paste a YouTube link, an image link, a quotation, or a passage — or paste an image itself (screenshot)…" />
          <div className="paste-zone-actions">
            <button type="button" className="button secondary" onClick={addFromPaste}>＋ Add pasted stimulus</button>
            <span className="muted-inline">Tip: copying an image and pasting here attaches it directly.</span>
          </div>
        </div>
        {stimuli.length === 0 && <p className="empty-inline">No stimuli yet — papers work beautifully without them, but a video, chart or passage makes questions sharper.</p>}
        {stimuli.map(stimulus => {
          const youtube = stimulus.kind === 'youtube' ? parseYouTubeReference(stimulus.url) : null;
          return <article key={stimulus.id} className="stimulus-row">
            <div className="stimulus-row-head">
              <label className="field">Type<select aria-label={`Stimulus type for ${stimulus.title}`} value={stimulus.kind} onChange={event => updateStimulus(stimulus.id, { kind: event.target.value as StimulusKind })}>{stimulusKinds.map(kind => <option key={kind.id} value={kind.id}>{kind.label}</option>)}</select></label>
              <label className="field grow">Title<input value={stimulus.title} maxLength={160} onChange={event => updateStimulus(stimulus.id, { title: event.target.value })} /></label>
              <button type="button" className="quiet-link" onClick={() => setStimuli(current => current.filter(item => item.id !== stimulus.id))} aria-label={`Remove ${stimulus.title}`}>Remove</button>
            </div>
            {(stimulus.kind === 'image' || stimulus.kind === 'youtube') && <label className="field">{stimulus.kind === 'youtube' ? 'YouTube link' : 'Image link (https)'}<input value={stimulus.url ?? ''} placeholder={stimulus.kind === 'youtube' ? 'https://www.youtube.com/watch?v=…' : 'https://…/image.png'} onChange={event => updateStimulus(stimulus.id, { url: event.target.value })} />{youtube && <small className="stimulus-detected">Video detected: {youtube.videoId} — thumbnail and watch link will appear on the paper.</small>}{stimulus.kind === 'image' && stimulus.url?.startsWith('data:') && <small className="stimulus-detected">Pasted image attached.</small>}</label>}
            {stimulus.kind === 'image' && <label className="field">Alt text <span className="muted-inline">describe it for your questions &amp; accessibility</span><textarea rows={2} maxLength={500} value={stimulus.altText ?? ''} onChange={event => updateStimulus(stimulus.id, { altText: event.target.value })} placeholder="For example: bar chart showing bus fares rising faster than wages since 2015" /></label>}
            {(stimulus.kind !== 'image') && <label className="field">{stimulus.kind === 'youtube' ? 'Transcript excerpt / notes (optional)' : stimulus.kind === 'data-table' ? 'Table as text' : 'Stimulus text'}<textarea rows={4} maxLength={4000} value={stimulus.text ?? ''} onChange={event => updateStimulus(stimulus.id, { text: event.target.value })} placeholder={stimulus.kind === 'youtube' ? 'Paste the key lines or timestamps you want questions to use…' : 'Paste the passage, quote, or data here…'} /></label>}
            <div className="two-fields">
              <label className="field">Caption <span className="muted-inline">optional</span><input value={stimulus.caption ?? ''} maxLength={400} onChange={event => updateStimulus(stimulus.id, { caption: event.target.value })} /></label>
              <label className="field">Source <span className="muted-inline">optional</span><input value={stimulus.sourceName ?? ''} maxLength={120} onChange={event => updateStimulus(stimulus.id, { sourceName: event.target.value })} placeholder="For example: class handout" /></label>
            </div>
          </article>;
        })}
        {stimuli.length < 6 && <button type="button" className="button secondary" onClick={() => addStimulus({ id: newStimulusId(), kind: 'text', title: 'New stimulus', text: '' })}>＋ Add stimulus manually</button>}
      </section>
    </div>

    {savedPapers.length > 0 && <section className="surface saved-papers" aria-label="Previously generated papers">
      <h3>Your saved papers</h3>
      <ul>{savedPapers.map(saved => <li key={saved.id}><button type="button" className="quiet-link" onClick={() => { setPaper(saved.paper); setGrading(null); }}>{saved.title}</button><span className="muted-inline"> {new Date(saved.created_at).toLocaleDateString()}</span></li>)}</ul>
    </section>}

    {paper && <div className="paper-output">
      <div className="paper-output-actions">
        <button type="button" className="button secondary" onClick={() => void copyText(paperToMarkdown(paper), 'Paper')}>Copy paper</button>
        <button type="button" className="button secondary" onClick={() => void copyText(paper.gradingScheme.criteria.map(criterion => `${criterion.title} (max ${criterion.maxScore}): ${criterion.description}`).join('\n'), 'Grading scheme')}>Copy grading scheme</button>
      </div>
      <PaperView paper={paper} skills={skills} />
      <section className="surface paper-answer" aria-labelledby="answerHeading">
        <h3 id="answerHeading">Answer the paper</h3>
        <VoiceTextarea id="paper-answer" label="Your answer" rows={8} maxLength={12000} value={answer} onChange={setAnswer} placeholder="Answer the questions above. Refer to your stimuli by name where they help your case…" hint="Graded against this paper’s scheme. Speech input uses your browser; only submitted text is graded." />
        <button className="button primary" type="button" disabled={busy === 'grade'} onClick={() => void grade()}>{busy === 'grade' ? 'Grading…' : 'Grade my answer with AI'}<span aria-hidden="true">↗</span></button>
        {grading && <div className="grading-result" aria-live="polite">
          <p className="grading-score">{grading.totalScore} <small>/ {grading.maxScore} practice marks</small></p>
          {grading.overallFeedback && <p>{grading.overallFeedback}</p>}
          {grading.criteria.length > 0 && <><h4>Against the scheme</h4><ul className="grading-criteria">{grading.criteria.map(criterion => <li key={criterion.criterionId}><b>{criterion.title}: {criterion.score}/{criterion.maxScore}</b>{criterion.evidence && <span> Evidence: “{criterion.evidence}”</span>}{criterion.nextStep && <span> Next step: {criterion.nextStep}</span>}</li>)}</ul></>}
          <h4>Question by question</h4>
          <ul className="grading-questions">{grading.perQuestion.map(item => <li key={item.questionId}><b>{item.score}/{item.maxScore}</b> — {item.prompt}{item.feedback && <span> {item.feedback}</span>}</li>)}</ul>
          {grading.nextSteps.length > 0 && <p><b>Next steps:</b> {grading.nextSteps.join(' ')}</p>}
          <p className="muted-inline">Practice feedback against your scheme — not an official grade. Discuss it with your mentor.</p>
        </div>}
      </section>
    </div>}
  </section>;
}
