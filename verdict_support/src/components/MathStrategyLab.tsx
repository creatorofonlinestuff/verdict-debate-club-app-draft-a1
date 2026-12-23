// 50-model Math & Strategy Lab (lazy-loaded).
//
// Deceptive simplicity: the drawer shows a cohesion badge, the load-bearing
// claim, the bottleneck warrant and one plain-English insight per finding. The
// full equations live behind the tooltips and in the model JSDoc; nothing here
// renders a raw matrix.

import { useMemo } from 'react';
import { Activity, Network, Scale, ShieldCheck } from 'lucide-react';
import type { ArenaStanding, ArenaTeam } from '../lib/arena';
import type { ArgumentationFramework } from '../lib/dung';
import { projectMathLab } from '../lib/debateMath/models50/labProjection';
import { Badge, Card, CardContent, CardHeader, CardTitle, Progress, ScrollArea, Separator } from './ui';

type Props = {
  framework: ArgumentationFramework;
  standings: ArenaStanding[];
  teams: ArenaTeam[];
};

const percent = (value: number): string => `${Math.round(Math.max(0, Math.min(1, value)) * 100)}%`;

export function MathStrategyLab({ framework, standings, teams }: Props) {
  const projection = useMemo(() => projectMathLab({
    framework: { arguments: framework.arguments, attacks: framework.attacks },
    standings: standings.map(row => ({ team: row.team, name: row.name, points: row.points, rating: row.rating, deviation: row.deviation })),
  }), [framework, standings]);
  const teamName = (id: string, fallback: string): string => teams.find(team => team.id === id)?.name ?? standings.find(row => row.team === id)?.name ?? fallback;

  return <div className="math-grid">
    <Card>
      <CardHeader>
        <CardTitle><Network size={13} /> Structural health</CardTitle>
        <Badge tone={projection.graph.connected ? 'success' : 'warning'}>
          {projection.graph.connected ? 'CONNECTED' : 'FRAGMENTED'}
        </Badge>
      </CardHeader>
      <CardContent>
        <div className="math-bars">
          <div>
            <span>Cohesion (Fiedler λ₂)</span>
            <Progress value={Math.min(100, projection.graph.cohesion * 25)} max={100} label="Algebraic connectivity" />
            <b>{projection.graph.cohesion.toFixed(2)}</b>
          </div>
          <div>
            <span>Premise → ballot flow</span>
            <Progress value={Math.min(100, projection.maxFlow * 100)} max={100} label="Min-cut max flow" />
            <b>{projection.maxFlow.toFixed(2)}</b>
          </div>
          <div>
            <span>Clash spread</span>
            <Progress value={projection.clash.normalizedEntropy * 100} max={100} label="Normalised clash entropy" />
            <b>{percent(projection.clash.normalizedEntropy)}</b>
          </div>
        </div>
        <p className="ri-note">
          {projection.graph.nodeCount} claims · {projection.graph.edgeCount} clash edges · {projection.circularWarrants} circular warrant chain{projection.circularWarrants === 1 ? '' : 's'} · entropy {projection.clash.entropy.toFixed(2)} nats
        </p>
      </CardContent>
    </Card>

    <Card>
      <CardHeader>
        <CardTitle><ShieldCheck size={13} /> Load-bearing claim</CardTitle>
        <Badge tone={projection.critical.normalizedDrop > 0.3 ? 'warning' : 'muted'}>LEAVE-ONE-OUT</Badge>
      </CardHeader>
      <CardContent>
        <p className="math-callout"><b>{projection.critical.nodeId ?? 'No claims yet'}</b></p>
        <Progress value={projection.critical.normalizedDrop * 100} max={100} label="Counterfactual reachability drop" />
        <p className="ri-note">Removing this claim costs {percent(projection.critical.normalizedDrop)} of the case&apos;s weighted reachability (ΔSᵢ = S(G) − S(G \ {'{i}'})).</p>
        <Separator />
        <p className="ri-note">
          {projection.bottleneck
            ? <>Weakest frontier warrant: <b>{projection.bottleneck.from} → {projection.bottleneck.to}</b> at weight {projection.bottleneck.weight.toFixed(2)}.</>
            : 'No single premise-to-impact spine was detected, so there is no min-cut bottleneck to report.'}
        </p>
      </CardContent>
    </Card>

    <Card>
      <CardHeader>
        <CardTitle><Scale size={13} /> Influence ranking</CardTitle>
        <Badge tone="brand">PAGERANK · HITS</Badge>
      </CardHeader>
      <CardContent>
        <ScrollArea maxHeight={220}>
          <ul className="math-ranking">
            {projection.topClaims.map(claim => <li key={claim.id}>
              <span>{claim.id}</span>
              <div>
                <Progress value={claim.pageRank * 100} max={100} label={`${claim.id} PageRank`} />
                <b>{claim.pageRank.toFixed(3)}</b>
              </div>
              <em>authority {claim.authority.toFixed(2)} · centrality {claim.centrality.toFixed(2)}</em>
            </li>)}
          </ul>
        </ScrollArea>
      </CardContent>
    </Card>

    <Card>
      <CardHeader>
        <CardTitle><Activity size={13} /> Break bubble</CardTitle>
        <Badge tone="muted">2,000 TRIALS</Badge>
      </CardHeader>
      <CardContent>
        {projection.breakBubble.length
          ? <ScrollArea maxHeight={200}>
            <ul className="math-ratings">
              {projection.breakBubble.slice(0, 10).map(entry => <li key={entry.teamId}>
                <div><b>{teamName(entry.teamId, entry.name)}</b><Badge tone="muted">{percent(entry.breakProbability)}</Badge></div>
                <Progress value={entry.breakProbability * 100} max={100} label={`${entry.name} break probability`} />
                <span>{entry.expectedSeed ? `projected seed ${entry.expectedSeed}` : 'outside the bubble'}</span>
              </li>)}
            </ul>
          </ScrollArea>
          : <p className="ri-note">Record a few results and the seeded Monte Carlo forecast will fill the break bubble.</p>}
      </CardContent>
    </Card>

    <Card>
      <CardHeader>
        <CardTitle><ShieldCheck size={13} /> Coaching readout</CardTitle>
        <Badge tone={projection.budget.withinBudget ? 'success' : 'warning'}>
          {projection.budget.iterations} it · {projection.budget.estimatedMs} ms
        </Badge>
      </CardHeader>
      <CardContent>
        {projection.insights.length
          ? <ul className="ri-note">
            {projection.insights.map(insight => <li key={insight}>{insight}</li>)}
          </ul>
          : <p className="ri-note">No structural warnings: the case is connected, load-bearing claims are protected and clash is spread evenly.</p>}
        <p className="ri-note">Adaptive precision keeps the whole sweep under the 40 ms serverless budget ({projection.budget.tier} tier). The full 50-model breakdown is documented in the kernel JSDoc.</p>
      </CardContent>
    </Card>
  </div>;
}

export default MathStrategyLab;
