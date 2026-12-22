import type { Ballot } from '../lib/adjudicator/ballot';
import { Dialog, DialogTrigger, SheetContent, Tabs, TabsContent, TabsList, TabsTrigger } from './ui';

/**
 * The four-tab reason-for-decision drawer shared by the sandbox, the live round
 * console and club rooms. The ballot is always the deterministic adjudicator's;
 * tabs are decision, drops, rubric and the next argument.
 */
export function RfdDrawer({ ballot, triggerLabel = 'Open ballot drawer' }: { ballot: Ballot; triggerLabel?: string }) {
  return <Dialog>
    <DialogTrigger asChild><button type="button" className="button secondary">{triggerLabel}</button></DialogTrigger>
    <SheetContent
      side="right"
      title="Ballot & reason for decision"
      description={`${ballot.motion} · ${ballot.winner === 'tie' ? 'Draw' : ballot.winner === 'proposition' ? 'Proposition' : 'Opposition'} on a ${ballot.decisionMargin.toFixed(2)} margin`}
    >
      <Tabs defaultValue="decision" className="live-ballot-tabs">
        <TabsList>
          <TabsTrigger value="decision">Decision</TabsTrigger>
          <TabsTrigger value="drops">Drops{ballot.clash.dropped.length ? ` (${ballot.clash.dropped.length})` : ''}</TabsTrigger>
          <TabsTrigger value="rubric">Rubric</TabsTrigger>
          <TabsTrigger value="drill">Next argument</TabsTrigger>
        </TabsList>
        <TabsContent value="decision">
          <div className="live-voting-issues">
            <h3>Voting issues &amp; clash synthesis</h3>
            {ballot.votingIssues.map((issue, index) => <article key={issue.id}>
              <span>{String(index + 1).padStart(2, '0')} · {issue.side}</span>
              <b>{issue.title}</b>
              <p>{issue.detail}</p>
              <small>weight {issue.weight.toFixed(2)}</small>
            </article>)}
            {!ballot.votingIssues.length && <p className="live-note">No flow cards were submitted.</p>}
          </div>
          <div className="live-rfd">{ballot.rfdParagraphs.map((paragraph, index) => <p key={index}>{paragraph}</p>)}</div>
        </TabsContent>
        <TabsContent value="drops">
          {ballot.clash.dropped.length ? <ul className="live-drop-list">
            {ballot.clash.dropped.map(entry => <li key={entry.id}><span>{entry.side}</span><b>{entry.claim}</b><small>unanswered on the flow</small></li>)}
          </ul> : <p className="live-note">No argument was left completely unanswered.</p>}
          <p className="live-note">A drop is credited to the other bench only when no later speech links an answer. The adjudicator confirms every flag.</p>
        </TabsContent>
        <TabsContent value="rubric">
          <div className="live-score-grid">{ballot.speakerScores.map(score => <div key={score.segmentIndex}><b>{score.points}</b><span>{score.speaker}</span><small>{score.rubric.band}</small></div>)}</div>
          <div className="live-rubric-list">{ballot.speakerScores.map(score => <article key={score.segmentIndex}>
            <header><b>{score.points}</b><span>{score.speaker}</span><small>{score.scale.toUpperCase()} · {score.rubric.band}</small></header>
            <ul>{score.rubric.criteria.map(criterion => <li key={criterion.id}><span>{criterion.label}</span><b>{criterion.score}</b></li>)}</ul>
            <p>{score.rubric.drills[0]}</p>
          </article>)}{!ballot.speakerScores.length && <p className="live-note">No speech text was available to score.</p>}</div>
        </TabsContent>
        <TabsContent value="drill">
          {ballot.drill ? <div className="live-drill">
            <span className="eyebrow">BETTER NEXT ARGUMENT · {ballot.drill.side}</span>
            <h3>Target: {ballot.drill.target}</h3>
            <blockquote>{ballot.drill.rebuttal}</blockquote>
            <p><b>Weigh:</b> {ballot.drill.weighing}</p>
            <p><b>POI to ask:</b> {ballot.drill.poi}</p>
          </div> : <p className="live-note">Both benches need material before a drill can be generated.</p>}
        </TabsContent>
      </Tabs>
      {ballot.fallacyAlerts.length > 0 && <div className="live-chips warning">{ballot.fallacyAlerts.map(alert => <i key={`${alert.cardId}-${alert.flag.id}`}>{alert.flag.label} <b>{alert.segmentIndex + 1}</b></i>)}</div>}
    </SheetContent>
  </Dialog>;
}
