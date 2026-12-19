import { useState, type FormEvent } from 'react';
import type { Skill } from '../lib/supabase';
import type { MotionPreferences } from '../lib/recommendation';
import { localApi } from '../lib/local-api';
import {
  MOTION_FACTOR_KEYS, MOTION_FACTOR_LABELS, averageChallenge, parseGeneratedMotions, type GeneratedMotion,
} from '../lib/motion-generator';

const seedIdeas = ['school life', 'AI and technology', 'climate action', 'fairness and rights', 'media and trust'];

export function MotionGenerator({ preferences, skills, goals, debates, accessToken, onUseMotion }: {
  preferences: MotionPreferences;
  skills: Skill[];
  goals: { title: string; skill_id: string | null }[];
  debates: { motion: string; format: string | null }[];
  accessToken?: string;
  onUseMotion: (wording: string) => void;
}) {
  const [seed, setSeed] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [offline, setOffline] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [results, setResults] = useState<GeneratedMotion[]>([]);

  async function generate(event?: FormEvent<HTMLFormElement>) {
    event?.preventDefault();
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      const payload = await localApi<{ motions: unknown; offline?: boolean }>('/api/motion/generate', {
        method: 'POST',
        headers: accessToken ? { authorization: `Bearer ${accessToken}` } : undefined,
        body: {
          seed: seed.trim().slice(0, 280),
          variation: attempt + 1,
          preferences: {
            categories: preferences.categories,
            format: preferences.format,
            challenge: preferences.challenge,
            prepMinutes: preferences.prepMinutes,
            skills: preferences.focusSkillIds
              .map(id => skills.find(skill => skill.id === id)?.name)
              .filter((name): name is string => Boolean(name)),
          },
          goals: goals.map(goal => goal.title).filter(Boolean).slice(0, 3),
          recentPractice: debates.slice(0, 3).map(debate => debate.motion),
        },
      });
      const motions = parseGeneratedMotions(payload);
      setResults(motions);
      setOffline(Boolean(payload.offline) || motions.some(motion => motion.generatedBy === 'offline'));
      setAttempt(current => current + 1);
      if (!motions.length) setError('The generator did not return a usable motion. Try a different idea.');
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : 'The motion generator is unavailable right now.');
    } finally {
      setBusy(false);
    }
  }

  function useSeedIdea(idea: string) {
    setSeed(current => current.trim() ? `${current.trim()} · ${idea}` : `A motion about ${idea}`);
  }

  return <section className="motion-generator" aria-labelledby="motionGeneratorTitle">
    <div className="motion-generator-head">
      <div>
        <p className="eyebrow">PERSONALISED PRACTICE</p>
        <h2 id="motionGeneratorTitle">Generate a motion around your interests</h2>
        <p>Describe what you want to debate. The generator draws on your topics, skill focus, goals, recent practice and the profile above.</p>
      </div>
      <span className={`motion-generator-badge ${offline ? 'offline' : ''}`}>
        {busy ? 'WRITING…' : offline ? 'LOCAL MODE' : 'AI-ASSISTED'}
      </span>
    </div>

    <form className="motion-generator-form" onSubmit={generate}>
      <label className="motion-generator-seed">
        <span>Motion idea <small>optional</small></span>
        <input
          value={seed}
          onChange={event => setSeed(event.target.value)}
          maxLength={280}
          placeholder="For example: school start times, AI in classrooms, space exploration…"
        />
      </label>
      <button className="button primary" type="submit" disabled={busy}>
        {busy ? 'Generating…' : results.length ? 'Generate again' : 'Generate a motion'}<span aria-hidden="true">↗</span>
      </button>
    </form>

    <div className="motion-generator-ideas" role="group" aria-label="Seed ideas">
      {seedIdeas.map(idea => <button type="button" key={idea} onClick={() => useSeedIdea(idea)} disabled={busy}>＋ {idea}</button>)}
    </div>

    {error && <div className="motion-generator-error" role="alert">{error}</div>}

    {busy && <div className="motion-generator-loading" role="status"><i /><i /><i /><span>Shaping a motion for you…</span></div>}

    {results.length > 0 && <div className="generated-motion-grid" aria-live="polite">
      {results.map(motion => <article className="generated-motion-card" key={motion.id}>
        <header>
          <span className="generated-motion-category">{motion.category}</span>
          <span className={`demand-pill ${motion.researchDemand}`}>{motion.researchDemand} research</span>
          <span className="generated-motion-challenge">Challenge {averageChallenge(motion.difficultyFactors)}/5</span>
        </header>
        <h3>{motion.wording}</h3>
        {motion.backgroundContext && <p>{motion.backgroundContext}</p>}
        <div className="motion-factor-meters" aria-label="Challenge factors, each out of five">
          {MOTION_FACTOR_KEYS.map(key => <div className="motion-factor-meter" key={key}>
            <span>{MOTION_FACTOR_LABELS[key]}<b>{motion.difficultyFactors[key]}/5</b></span>
            <div aria-hidden="true">{[1, 2, 3, 4, 5].map(step => <i key={step} className={step <= motion.difficultyFactors[key] ? 'filled' : ''} />)}</div>
          </div>)}
        </div>
        {motion.stakeholders.length > 0 && <p className="motion-stakeholders"><b>Perspectives:</b> {motion.stakeholders.join(' · ')}</p>}
        {motion.skillNames.length > 0 && <div className="skill-chips">{motion.skillNames.map(name => <span key={name}>{name}</span>)}</div>}
        <div className="generated-motion-actions">
          <span>{motion.format || 'Adaptable format'}</span>
          <button className="quiet-link" onClick={() => onUseMotion(motion.wording)}>Record a debate with this motion <span>↗</span></button>
        </div>
        {motion.rationale && <p className="generated-motion-rationale">{motion.rationale}</p>}
      </article>)}
    </div>}

    <p className="motion-generator-note">
      <span aria-hidden="true">⌑</span> Generated prompts are practice ideas, not verified facts or real competition motions. Your idea and practice profile are sent to the AI service only when you generate; nothing is saved here.
    </p>
  </section>;
}
