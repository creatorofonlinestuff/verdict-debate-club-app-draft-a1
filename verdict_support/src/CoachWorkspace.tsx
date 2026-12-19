import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import type { Observation, Skill } from './lib/supabase';
import type { MotionPreferences, MotionWithSkills, MotionRecommendation } from './lib/recommendation';
import { localApi } from './lib/local-api';
import { VoiceTextarea } from './ComfortTools';
import { COACH_PERSONAS, getCoachPersona } from './lib/coach-personas';
import { diagnosePatterns, type DiagnosticPattern, type ReflectionInput, type DebateInput, registerMotionsForDiagnosis } from './lib/adaptive';
import { getFormatConfig } from './lib/timers';

type PracticeMode = 'motion-briefing' | 'case-building' | 'rebuttal' | 'cross-examination' | 'speech-feedback' | 'research-plan' | 'exam-paper' | 'answer-grading';
type CoachTurn = { role: 'learner' | 'coach'; text: string };
type CoachModeInfo = { id: PracticeMode; title: string; icon: string; description: string; starter: (motion: string, side: string, skill: string) => string };

const modes: CoachModeInfo[] = [
  { id: 'motion-briefing', title: 'Understand the motion', icon: '◇', description: 'Definitions, burdens, both benches — the real clash.', starter: motion => `Help me understand “${motion}” properly: what definitions and burdens will decide this debate, what is each side's strongest opening argument, and which groups are affected differently? End with one question for me to think through.` },
  { id: 'case-building', title: 'Build my case', icon: '↗', description: 'Claim → mechanism → impact, then stress-test it.', starter: (_motion, side, skill) => `Help me build one argument for the ${side} side, focused on ${skill || 'clear reasoning'}. Trace the mechanism with me, then show me the strongest reply and a stakeholder who might see it differently. Ask questions so I make the reasoning myself.` },
  { id: 'rebuttal', title: 'Rebuttal practice', icon: '↔', description: 'Steelman it, find the assumption, answer it.', starter: () => 'Give me the strongest opposing argument you can (labelled as a practice example), name what it assumes, then coach me through one targeted rebuttal move.' },
  { id: 'cross-examination', title: 'Questioning drill', icon: '⌕', description: 'Commit, narrow, expose, force a choice.', starter: () => 'Run a short cross-examination drill against me. Start with a commitment question, narrow with definitions, and after each of my answers tell me what I committed to or conceded.' },
  { id: 'speech-feedback', title: 'Speech draft feedback', icon: '✎', description: 'Structure first; spot the missing perspective.', starter: () => 'I will share a speech draft. Review the structure and signposting, keep my voice, and flag the strongest opposing point or affected group I have not addressed.' },
  { id: 'research-plan', title: 'Research plan', icon: '⌂', description: 'Questions to verify — including counter-evidence.', starter: () => 'Help me plan research for this motion: questions to verify, which side or affected group each tests, reliable source types, and one search for the strongest counter-evidence. Do not invent citations.' },
  { id: 'exam-paper', title: 'Build a practice paper', icon: '▣', description: 'Questions with marks, model points and a scheme.', starter: motion => `Turn “${motion}” into a short practice paper: 3 questions with marks, brief model points, and a simple grading scheme. If I mention a video or image, base questions only on what I describe about it.` },
  { id: 'answer-grading', title: 'Grade my answer', icon: '✓', description: 'Practice score against criteria, with evidence.', starter: () => 'Grade the answer I am about to share against clear criteria (30% clarity/structure, 40% evidence/reasoning, 30% weighing). Quote my words as evidence and give one next step per criterion.' },
];

const sideLabels = { proposition: 'Proposition / Government', opposition: 'Opposition' } as const;

const feelingOptions = [
  { id: 'curious', label: 'Curious', emoji: '🤔' },
  { id: 'nervous', label: 'A little nervous', emoji: '🦋' },
  { id: 'confident', label: 'Confident', emoji: '💪' },
  { id: 'uncertain', label: 'Not sure where to start', emoji: '🗺️' },
  { id: 'excited', label: 'Excited to practise', emoji: '✨' },
] as const;

export function CoachWorkspace({
  displayName, motions, skills, goals, debates, reflections, observations, preferences, recommendation, accessToken, coachPersonaId, onPersonaChange, formatPreference, onFormatPreferenceChange,
}: {
  displayName: string;
  motions: MotionWithSkills[];
  skills: Skill[];
  goals: { title: string; skill_id: string | null }[];
  debates: { motion: string; format: string | null }[];
  reflections: ReflectionInput[];
  observations: Observation[];
  preferences: MotionPreferences;
  recommendation: MotionRecommendation;
  accessToken?: string;
  coachPersonaId?: string;
  onPersonaChange?: (id: string) => void;
  formatPreference?: string | null;
  onFormatPreferenceChange?: (format: string | null) => void;
}) {
  registerMotionsForDiagnosis(motions.map(m => ({ wording: m.wording, skill_ids: m.skill_ids })));

  const formatConfig = getFormatConfig(formatPreference);
  const persona = getCoachPersona(coachPersonaId ?? 'supportive');

  const suggestedMotion = recommendation?.motion.wording ?? motions[0]?.wording ?? '';
  const [motion, setMotion] = useState(suggestedMotion);
  const [side, setSide] = useState<'proposition' | 'opposition'>('proposition');
  const [skillId, setSkillId] = useState(preferences.focusSkillIds[0] ?? recommendation?.motion.skill_ids[0] ?? goals.find(goal => goal.skill_id)?.skill_id ?? '');
  const [mode, setMode] = useState<PracticeMode>('case-building');
  const [prepMinutes, setPrepMinutes] = useState<15 | 30 | 60>(preferences.prepMinutes);
  const [message, setMessage] = useState('');
  const [turns, setTurns] = useState<CoachTurn[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [coachReady, setCoachReady] = useState<boolean | null>(null);
  const [coachProviders, setCoachProviders] = useState<string[]>([]);
  const [offlineMode, setOfflineMode] = useState(false);
  const [feeling, setFeeling] = useState<string | null>(null);
  const [diagnosticPatterns, setDiagnosticPatterns] = useState<DiagnosticPattern[]>([]);
  const conversationEnd = useRef<HTMLDivElement>(null);
  const selectedSkill = skills.find(skill => skill.id === skillId);
  const selectedMotion = motions.find(item => item.wording === motion);
  const suggestedPrompt = useMemo(() => modes.find(item => item.id === mode)!.starter(motion, sideLabels[side], selectedSkill?.name ?? ''), [mode, motion, side, selectedSkill?.name]);

  // Compute diagnostic patterns from observations + reflections
  useEffect(() => {
    const patterns = diagnosePatterns(reflections, observations, skills, debates as DebateInput[]);
    setDiagnosticPatterns(patterns);
  }, [reflections, observations, skills, debates]);

  useEffect(() => {
    let alive = true;
    localApi<{ available: boolean; offline: boolean; providers?: string[] }>('/api/coach/status')
      .then(result => { if (alive) { setCoachReady(result.available); setOfflineMode(result.offline); setCoachProviders(result.providers ?? []); } })
      .catch(() => { if (alive) { setCoachReady(false); setOfflineMode(true); } });
    return () => { alive = false; };
  }, []);

  useEffect(() => { conversationEnd.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' }); }, [turns, busy]);

  function beginNewPractice() {
    setTurns([]);
    setMessage('');
    setError('');
    setFeeling(null);
  }

  function setFeelingAndStart(value: string) {
    setFeeling(value);
    const feelingStarters: Record<string, string> = {
      curious: "I'm feeling curious and ready to explore this motion. Can we start with the big picture?",
      nervous: "I'm feeling a little nervous about this debate. Can we take it one small step at a time?",
      confident: "I'm feeling confident about this motion. Let's build a strong case together.",
      uncertain: "I'm not sure where to start with this motion. Can you help me find a first step?",
      excited: "I'm excited to practise this! Where should we begin?",
    };
    setMessage(feelingStarters[value] ?? '');
  }

  async function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const learnerText = message.trim();
    if (learnerText.length < 2 || busy) return;
    if (!motion) { setError('Choose a motion from the library before starting.'); return; }
    setError('');
    setBusy(true);
    setMessage('');
    const nextTurns: CoachTurn[] = [...turns, { role: 'learner', text: learnerText }];
    try {
      const endpoint = offlineMode ? '/api/coach/offline' : '/api/coach';
      const result = await localApi<{ reply: string; offline?: boolean }>(endpoint, {
        method: 'POST',
        headers: !offlineMode && accessToken ? { authorization: `Bearer ${accessToken}` } : undefined,
        body: {
          mode, motion, side, skill: selectedSkill?.name ?? '', prepMinutes,
          message: learnerText,
          history: turns.map(turn => ({ role: turn.role === 'coach' ? 'coach' : 'user', text: turn.text })),
          context: {
            goals: goals.map(goal => goal.title),
            interests: preferences.categories,
            recentPractice: debates.slice(0, 2).map(debate => debate.motion),
            motionContext: selectedMotion
              ? `${selectedMotion.category} motion (${formatConfig.name} · ${selectedMotion.format ?? 'open format'}, ${selectedMotion.research_demand} research demand). Background: ${selectedMotion.background_context} Difficulty factors (1-5): research ${selectedMotion.difficulty_factors?.research ?? '—'}, concepts ${selectedMotion.difficulty_factors?.conceptual ?? '—'}, rebuttal ${selectedMotion.difficulty_factors?.rebuttal ?? '—'}.`
              : motion,
            stakeholders: selectedMotion?.stakeholders ?? [],
            persona: persona.name,
            personaTone: persona.tone,
            reflections: reflections.map(r => [r.went_well, r.difficult, r.learned, r.next_step].filter(Boolean).join(' ')).filter(Boolean),
            diagnosticPatterns: diagnosticPatterns.map(p => ({
              type: p.type,
              skill: p.skill_name,
              evidence: p.evidence,
              suggestedFocus: p.suggestedFocus,
            })),
          },
        },
      });
      setTurns([...nextTurns, { role: 'coach', text: result.reply }]);
      if (result.offline && !offlineMode) setOfflineMode(true);
    } catch (requestError) {
      setTurns(nextTurns);
      if (!offlineMode) {
        setOfflineMode(true);
        try {
          const fallback = await localApi<{ reply: string }>('/api/coach/offline', {
            method: 'POST',
            body: { mode, motion, side, skill: selectedSkill?.name ?? '', message: learnerText, history: turns.map(turn => ({ role: turn.role === 'coach' ? 'coach' : 'user', text: turn.text })) },
          });
          setTurns([...nextTurns, { role: 'coach', text: fallback.reply }]);
        } catch {
          setError(requestError instanceof Error ? requestError.message : 'The coach could not reply right now. You can still write your thoughts below and come back when the coach is available.');
        }
      } else {
        setError(requestError instanceof Error ? requestError.message : 'The coach could not reply. Try again.');
      }
    } finally {
      setBusy(false);
    }
  }

  return <section className="coach-workspace" aria-labelledby="coachHeading">
    <div className="coach-hero">
      <div className={`coach-hero-copy ${offlineMode ? 'offline' : ''}`}>
        {offlineMode && <span className="coach-kicker coach-kicker-offline">OFFLINE PRACTICE MODE</span>}
        {!offlineMode && <span className="coach-kicker">YOUR AI PRACTICE PARTNER</span>}
        <h2 id="coachHeading">Let's work on your next move, {displayName}.</h2>
        <p>{offlineMode ? 'The AI coach is running in offline mode. You’ll still get supportive, structured practice — no API key needed.' : `Your ${persona.name.toLowerCase()} builds from your motion interests, goals, recent practice, and diagnostic memory.`}</p>
      </div>
      <div className="coach-orbit" aria-hidden="true"><span>V</span><i>✳</i><b>+</b></div>
    </div>

    {coachReady === null && <div className="coach-status" role="status">Connecting to your practice coach…</div>}
    {offlineMode && coachReady !== null && <div className="coach-status offline" role="status">Practising in offline mode — your replies are generated locally and stay on this device.</div>}

    {!feeling && <div className="coach-feeling-checkin">
      <p className="eyebrow">HOW ARE YOU FEELING BEFORE WE START?</p>
      <p className="feeling-lede">There’s no right answer. Debate can feel exciting, nerve-wracking, or anywhere in between — all of it is part of learning.</p>
      <div className="feeling-options" role="group" aria-label="How are you feeling?">
        {feelingOptions.map(option => <button key={option.id} type="button" className={`feeling-option ${feeling === option.id ? 'selected' : ''}`} aria-pressed={feeling === option.id} onClick={() => setFeelingAndStart(option.id)}>
          <span className="feeling-emoji">{option.emoji}</span><span className="feeling-label">{option.label}</span>
        </button>)}
      </div>
    </div>}

    {diagnosticPatterns.length > 0 && <div className="coach-diagnostic">
      <p className="eyebrow">YOUR COACH REMEMBERS</p>
      <p className="diagnostic-lede">Your coach has noticed patterns in your practice. These shape today’s feedback.</p>
      <div className="diagnostic-list" role="group" aria-label="Diagnostic patterns">
        {diagnosticPatterns.slice(0, 3).map(pattern => (
          <article key={pattern.skill_id} className={`diagnostic-card ${pattern.type}`}>
            <span className="diagnostic-badge">{pattern.type.replaceAll('_', ' ')}</span>
            <div className="diagnostic-content">
              <b>{pattern.skill_name}</b>
              <p>{pattern.evidence}</p>
              {pattern.suggestedFocus && <p className="diagnostic-focus"><b>Try:</b> {pattern.suggestedFocus}</p>}
            </div>
          </article>
        ))}
      </div>
    </div>}

    <div className="coach-grid">
      <aside className="coach-controls surface">
        <div className="coach-section-heading persona-heading"><span className="coach-step">00</span><div><p className="eyebrow">CHOOSE YOUR COACH</p><h3>Who helps you think best?</h3></div></div>
        <div className="coach-persona-list" role="group" aria-label="Choose your coach persona">
          {COACH_PERSONAS.map(item => (
            <button key={item.id} type="button" className={`coach-persona ${coachPersonaId === item.id ? 'selected' : ''}`} aria-pressed={coachPersonaId === item.id} onClick={() => onPersonaChange?.(item.id)}>
              <span className="coach-persona-icon">{item.icon}</span>
              <div className="coach-persona-info"><b>{item.name}</b><small>{item.tagline}</small></div>
              <span className="coach-persona-check">{coachPersonaId === item.id ? '✓' : '›'}</span>
            </button>
          ))}
        </div>
        <p className="persona-description">{persona.description}</p>

        <div className="coach-section-heading"><span className="coach-step">01</span><div><p className="eyebrow">SET YOUR PRACTICE</p><h3>Make it yours</h3></div></div>
        <label className="field">Debate format <span className="muted-inline">{formatConfig.name}</span>
          <select value={formatPreference ?? ''} onChange={event => onFormatPreferenceChange?.(event.target.value || null)}>
            <option value="">Any format</option>
            <option value="World Schools">World Schools</option>
            <option value="British Parliamentary">British Parliamentary</option>
            <option value="Lincoln-Douglas">Lincoln-Douglas</option>
            <option value="Public Forum">Public Forum</option>
            <option value="World Scholar's Cup">World Scholar's Cup</option>
            <option value="Model United Nations">Model United Nations</option>
            <option value="Indian Parliamentary">Indian Parliamentary</option>
            <option value="Classroom Practice">Classroom practice</option>
          </select>
        </label>
        <label className="field">Debate motion
          <select value={motion} onChange={event => setMotion(event.target.value)}>
            {!motions.length && <option value="">Motion library unavailable</option>}
            {motions.map(item => <option key={item.id} value={item.wording}>{item.wording}</option>)}
          </select>
        </label>
        {selectedMotion && <p className="coach-motion-context">{selectedMotion.category} · {selectedMotion.research_demand} research demand{recommendation?.motion.id === selectedMotion.id ? ' · suggested for you' : ''}</p>}
        <div className="coach-field-row">
          <label className="field">Your side<select value={side} onChange={event => setSide(event.target.value as 'proposition' | 'opposition')}><option value="proposition">Proposition</option><option value="opposition">Opposition</option></select></label>
          <label className="field">Prep time<select value={prepMinutes} onChange={event => setPrepMinutes(Number(event.target.value) as 15 | 30 | 60)}><option value={15}>15 min</option><option value={30}>30 min</option><option value={60}>60 min</option></select></label>
        </div>
        <label className="field">Skill to practise<select value={skillId} onChange={event => setSkillId(event.target.value)}><option value="">Choose a focus</option>{skills.map(skill => <option key={skill.id} value={skill.id}>{skill.name}</option>)}</select></label>

        <div className="coach-section-heading mode-heading"><span className="coach-step">02</span><div><p className="eyebrow">PICK A DRILL</p><h3>What would help today?</h3></div></div>
        <div className="coach-mode-list" role="group" aria-label="Choose a debate practice">
          {modes.map(item => <button key={item.id} type="button" className={`coach-mode ${mode === item.id ? 'selected' : ''}`} aria-pressed={mode === item.id} onClick={() => setMode(item.id)}>
            <span className="coach-mode-icon">{item.icon}</span><span><b>{item.title}</b><small>{item.description}</small></span><span className="coach-mode-check">{mode === item.id ? '✓' : '›'}</span>
          </button>)}
        </div>

        <div className="coach-personal-context">
          <p className="eyebrow">YOUR PRACTICE CONTEXT</p>
          {goals.length > 0 ? <p><b>Current goal</b><span>{goals[0].title}</span></p> : <p><b>Goal</b><span>Set one in Goals to give the coach another personal focus.</span></p>}
          {preferences.categories.length > 0 ? <p><b>Interests</b><span>{preferences.categories.slice(0, 3).join(' · ')}</span></p> : <p><b>Interests</b><span>Choose topics in Motion library to tailor suggestions.</span></p>}
          {debates.length > 0 && <p><b>Recent practice</b><span>{debates[0].motion}</span></p>}
        </div>
      </aside>

      <section className="coach-session surface" aria-label="Coaching conversation">
        <header className="coach-session-header"><div className={`coach-avatar ${offlineMode ? 'offline' : ''}`}>{offlineMode ? '⊕' : '✳'}</div><div><b>Verdict debate coach</b><span>{modes.find(item => item.id === mode)?.title} · {side === 'proposition' ? 'Proposition side' : 'Opposition side'}{offlineMode ? ' · offline' : ''}</span></div><button type="button" className="coach-new-button" onClick={beginNewPractice} disabled={busy}>New practice <span>↺</span></button></header>
        <div className="coach-prompt-line"><span>MOTION</span><p>{motion || 'Choose a motion to begin'}</p></div>

        <div className={`coach-thread ${turns.length ? 'has-turns' : ''}`} aria-live="polite" aria-relevant="additions text">
          {!turns.length ? <div className="coach-welcome">
            <span className="coach-welcome-icon">✦</span><p className="eyebrow">A SMALL, FOCUSED PRACTICE</p><h3>Start with a question.</h3>
            <p>Your coach will use your selected motion, side and practice focus to ask a useful next question. There’s no wrong answer — just share what you’re thinking.</p>
            <button type="button" className="coach-starter" onClick={() => setMessage(suggestedPrompt)}><span>TRY THIS</span><b>{suggestedPrompt}</b><i>↗</i></button>
          </div> : <div className="coach-turns">{turns.map((turn, index) => <article className={`coach-turn ${turn.role}`} key={`${turn.role}-${index}`}><span className="coach-turn-label">{turn.role === 'coach' ? 'VERDICT COACH' : 'YOU'}</span><p>{turn.text}</p></article>)}{busy && <div className="coach-thinking" role="status"><i /><i /><i /><span>Your coach is thinking…</span></div>}<div ref={conversationEnd} /></div>}
        </div>

        {error && <div className="coach-error" role="alert">{error}</div>}
        <form className="coach-composer" onSubmit={send}>
          <VoiceTextarea id="coach-message" label="Your thought, argument or question" value={message} onChange={setMessage} rows={3} maxLength={4000} required minLength={2} placeholder="Tell your coach what you are thinking. You can speak or type…" hint="Optional speech-to-text uses your browser. Only the text you submit goes to the coach." />
          <div className="coach-composer-bottom"><span>{message.length}/4000 · Your draft stays in this page</span><button className="button primary" type="submit" disabled={busy}>{busy ? 'Coaching…' : 'Ask your coach'}<span aria-hidden="true">↗</span></button></div>
        </form>
        <p className="coach-privacy"><span>⌑</span> {offlineMode ? 'Your conversation stays on this device. Nothing is sent to an external AI service.' : `Your conversation is sent to your configured AI service${coachProviders.length ? ` (${coachProviders.join(', ')})` : ''}. ${persona.name} shapes how your coach responds.`} Speech is transcribed by your browser; the coach reviews text, not audio.</p>
      </section>
    </div>
  </section>;
}
