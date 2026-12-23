// Prep room studio: case tree, A2 blocks, the red-team review and the
// interactive Barnes-Hut mind map.

import { lazy, Suspense, useMemo, useState } from 'react';
import { GitBranch, Network, ShieldAlert, Sparkles, Swords, Target } from 'lucide-react';
import { buildCaseTree, redTeamCase, type PrepFormat, type PrepSide } from '../lib/casePrep';
import { Badge, Tabs, TabsContent, TabsList, TabsTrigger } from './ui';
import { CalcPopover } from './CalcPopover';

const PrepStudioCanvas = lazy(() => import('./prep/PrepStudioCanvas'));

const SAMPLE_MOTION = 'This House would make AI tutoring mandatory in public schools';

export function PrepRoomStudio() {
  const [motion, setMotion] = useState(SAMPLE_MOTION);
  const [side, setSide] = useState<PrepSide>('proposition');
  const [format, setFormat] = useState<PrepFormat>('wsdc');
  const tree = useMemo(() => buildCaseTree(motion, { side, format }), [motion, side, format]);
  const attacks = useMemo(() => redTeamCase(tree), [tree]);

  return <section className="prep-room" aria-labelledby="prepRoomTitle">
    <div className="surface prep-setup">
      <div className="surface-heading">
        <div>
          <p className="eyebrow"><Swords size={11} /> PREP ROOM STUDIO</p>
          <h2 id="prepRoomTitle">Steelman the case, then red-team it.</h2>
          <p>Enter any motion and get a structured case tree, pre-emptive A2 blocks and a brutal judge review of the weakest link - generated locally from the motion text.</p>
        </div>
      </div>
      <label className="field">Motion<input value={motion} onChange={event => setMotion(event.target.value)} maxLength={300} placeholder="This House would..." /></label>
      <div className="prep-controls">
        <div className="prep-switch" role="group" aria-label="Side">
          <button type="button" className={side === 'proposition' ? 'selected' : ''} aria-pressed={side === 'proposition'} onClick={() => setSide('proposition')}>Proposition</button>
          <button type="button" className={side === 'opposition' ? 'selected' : ''} aria-pressed={side === 'opposition'} onClick={() => setSide('opposition')}>Opposition</button>
        </div>
        <div className="prep-switch" role="group" aria-label="Format">
          {(['wsdc', 'bp', 'ap'] as PrepFormat[]).map(item => <button key={item} type="button" className={format === item ? 'selected' : ''} aria-pressed={format === item} onClick={() => setFormat(item)}>{item.toUpperCase()}</button>)}
        </div>
      </div>
    </div>

    <div className="surface prep-board">
      <Tabs defaultValue="tree">
        <TabsList className="prep-tabs" aria-label="Prep room sections">
          <TabsTrigger value="tree"><GitBranch size={12} />Case tree</TabsTrigger>
          <TabsTrigger value="a2"><ShieldAlert size={12} />A2 blocks</TabsTrigger>
          <TabsTrigger value="red"><Swords size={12} />Red team</TabsTrigger>
          <TabsTrigger value="map"><Network size={12} />Mind map</TabsTrigger>
        </TabsList>

        <TabsContent value="tree">
          <div className="prep-summary">
            <article><span>Definition</span><p>{tree.definition}</p></article>
            <article><span>Burden</span><p>{tree.burden}</p></article>
            <article><span>Stance</span><p>{tree.stance}</p></article>
          </div>
          <div className="prep-blocks">
            {tree.contentions.map(block => <article key={block.id} className="prep-block">
              <header><Badge tone="brand">{block.id}</Badge><b>{block.title}</b></header>
              <dl>
                <div><dt>Claim</dt><dd>{block.claim}</dd></div>
                <div><dt>Warrant</dt><dd>{block.warrant}</dd></div>
                <div><dt>Impact</dt><dd>{block.impact}</dd></div>
                <div><dt>Evidence</dt><dd>{block.evidence}</dd></div>
              </dl>
            </article>)}
          </div>
          <div className="prep-weighing">
            <h3><Target size={12} /> Weighing</h3>
            <ul>{tree.weighing.map(item => <li key={item}>{item}</li>)}</ul>
          </div>
          <div className="prep-weakest">
            <header><Sparkles size={12} /><b>Weakest link · {tree.weakestLink.target}</b></header>
            <p>{tree.weakestLink.why}</p>
            <p><b>Repair:</b> {tree.weakestLink.repair}</p>
            <CalcPopover formula="weakest = argmin(mechanism links + evidence markers)" title="How the weakest link is chosen">Every contention is scored on how many causal links connect its claim to its impact and how many evidence markers its warrant carries. The lowest-scoring branch is the one a hostile judge will open with, so it is surfaced first.</CalcPopover>
          </div>
        </TabsContent>

        <TabsContent value="a2">
          <p className="prep-lede">Pre-emptive blocks for the answers this case will meet. Read each one aloud once, then trim it to two sentences.</p>
          {tree.contentions.map(block => <article className="prep-a2" key={block.id}>
            <header><Badge tone="warning">{block.id}</Badge><b>{block.title}</b></header>
            <ul>{block.a2.map((item, index) => <li key={index}>{item}</li>)}</ul>
          </article>)}
        </TabsContent>

        <TabsContent value="red">
          <p className="prep-lede">The brutal judge reads your case in the order it collapses, not the order you wrote it.</p>
          <div className="prep-attacks">
            {attacks.map(attack => <article key={attack.target} className={`prep-attack severity-${attack.severity}`}>
              <header>
                <Badge tone={attack.severity === 'high' ? 'danger' : attack.severity === 'medium' ? 'warning' : 'muted'}>{attack.severity} risk</Badge>
                <b>On {attack.target}</b>
              </header>
              <p>{attack.attack}</p>
              <p className="prep-judge"><b>Judge asks:</b> {attack.judgeQuestion}</p>
              <p className="prep-response"><b>Respond:</b> {attack.response}</p>
            </article>)}
          </div>
        </TabsContent>

        <TabsContent value="map">
          <Suspense fallback={<p className="prep-lede" role="status">Loading the mind map…</p>}>
            <PrepStudioCanvas key={`${motion}:${side}`} motion={motion} side={side} />
          </Suspense>
        </TabsContent>
      </Tabs>
    </div>
  </section>;
}
