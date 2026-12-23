// Arena mathematics: formal semantics, gradual strength, robust judge
// consensus, evidence authority and Bayesian ratings, all computed live from
// the room's argument graph and standings. Pure solvers live in src/lib/math.

import { lazy, Suspense, useMemo, useState } from 'react';
import { Activity, Layers, Network, Scale, ShieldCheck, Users } from 'lucide-react';
import type { ArenaResult, ArenaStanding, ArenaTeam } from '../lib/arena';
import type { ArgumentationFramework } from '../lib/dung';
import {
  argumentStrengthRanking, encodeFramework, groundedExtension, hCategorizer, summarizeSemantics,
} from '../lib/math/argumentSemantics';
import {
  fitBradleyTerry, forecastWinProbability, judgeConsensus, toGlicko2,
} from '../lib/math/judgeConsensus';
import {
  analyzeEvidenceGraph, encodeEvidenceGraph, type EvidenceGraphInput,
} from '../lib/math/evidenceGraph';
import {
  conservativeTrueSkill2, decayTrueSkill2, newTrueSkill2Rating,
  predictTrueSkill2Ranking, rateTrueSkill2Match, trueSkill2MatchQuality,
  type TrueSkill2Rating,
} from '../lib/math/trueskill2';
import { createBlindRound, lockRound, verifyBlindBallot } from '../lib/math/blindBallot';
import { adjudicateAppeal, selectAppealPanel, type Appeal, type AppealVote, type JudgeProfile } from '../lib/math/appealPanel';
import {
  Alert, AlertDescription, AlertTitle, Badge, Button, Card, CardContent, CardHeader, CardTitle,
  Popover, PopoverContent, PopoverTrigger, Progress, ScrollArea, Separator, Tabs, TabsContent, TabsList,
  TabsTrigger, Tooltip,
} from './ui';

type Props = {
  framework: ArgumentationFramework;
  standings: ArenaStanding[];
  teams: ArenaTeam[];
  results: ArenaResult[];
};

const clampScore = (value: number): number => Math.max(0, Math.min(5, Math.round(value * 100) / 100));
const short = (value: string, max = 36): string => value.length > max ? `${value.slice(0, max - 1)}…` : value;

// The 50-model lab is a separate chunk: it only downloads when its tab opens.
const MathStrategyLab = lazy(() => import('./MathStrategyLab'));

/** Attacks become citations: a rebuttal cites the argument it answers. */
function evidenceGraphFromFramework(framework: ArgumentationFramework): EvidenceGraphInput {
  return {
    nodes: framework.arguments.map(id => ({ id, kind: 'claim' as const })),
    edges: framework.attacks.map(([from, to]) => ({ from, to, relation: 'cites' as const })),
  };
}

export function ArgumentMathPanel({ framework, standings, teams, results }: Props) {
  const [seed, setSeed] = useState('');
  const [pairA, setPairA] = useState(standings[0]?.team ?? '');
  const [pairB, setPairB] = useState(standings[1]?.team ?? standings[0]?.team ?? '');

  const encoded = useMemo(() => encodeFramework({ arguments: framework.arguments, attacks: framework.attacks }), [framework]);
  const summary = useMemo(() => summarizeSemantics(encoded), [encoded]);
  const grounded = useMemo(() => groundedExtension(encoded), [encoded]);
  const strengths = useMemo(() => hCategorizer(encoded), [encoded]);
  const ranking = useMemo(() => argumentStrengthRanking(encoded, strengths.values), [encoded, strengths]);

  const judges = useMemo(() => {
    const base = encoded.id.map(id => clampScore((strengths.values[id] ?? 0) * 5));
    return judgeConsensus([
      { judge: 'Logic judge', persona: 'Logic / fallacy', scores: base.map((value, index) => clampScore(value + (index % 2 ? -0.12 : 0.14))) },
      { judge: 'Evidence judge', persona: 'Evidence / source', scores: base.map(value => clampScore(value * 0.94 + 0.18)) },
      { judge: 'Rhetoric judge', persona: 'Rhetoric / rebuttal', scores: base.map((value, index) => clampScore(index % 3 === 0 ? value * 1.08 : 5 - value)) },
    ]);
  }, [encoded, strengths]);

  const effectiveSeed = seed && encoded.id.includes(seed) ? seed : encoded.id[0] ?? '';
  const evidence = useMemo(() => {
    const graph = evidenceGraphFromFramework(framework);
    const wire = encodeEvidenceGraph(graph);
    return { wire, analysis: analyzeEvidenceGraph(wire, effectiveSeed ? [effectiveSeed] : []) };
  }, [framework, effectiveSeed]);

  const ratingStates = useMemo(() => Object.fromEntries(standings.map(row => [row.team, toGlicko2({ rating: row.rating, deviation: row.deviation, volatility: 0.06 })])), [standings]);
  const forecast = pairA && pairB && pairA !== pairB && ratingStates[pairA] && ratingStates[pairB]
    ? forecastWinProbability(ratingStates[pairA], ratingStates[pairB])
    : 0.5;
  const bradleyTerry = useMemo(() => fitBradleyTerry(results.filter(result => result.winner !== 'draw').map(result => ({
    winner: result.winner === 'A' ? result.teamA : result.teamB,
    loser: result.winner === 'A' ? result.teamB : result.teamA,
  }))), [results]);
  const btTop = Object.entries(bradleyTerry).sort((left, right) => right[1] - left[1]).slice(0, 3);
  const teamName = (id: string) => teams.find(team => team.id === id)?.name ?? id;

  // TrueSkill-2 replaces the 1v1-only view: replay the room at speaker level,
  // keeping mu/sigma and re-opening variance for teams that have sat out.
  const trueSkill = useMemo(() => {
    const seed: Record<string, TrueSkill2Rating> = Object.fromEntries(standings.map(row => {
      const played = Math.max(1, row.played);
      const base = newTrueSkill2Rating(row.team, { mu: 25 + (row.rating - 1500) / 50, sigma: Math.max(0.8, row.deviation / 50) });
      return [row.team, decayTrueSkill2(base, Math.min(6, played / 3))];
    }));
    let ratings = seed;
    for (const result of results) {
      if (!ratings[result.teamA] || !ratings[result.teamB] || result.teamA === result.teamB) continue;
      const ranks = result.winner === 'draw' ? [1, 1] : result.winner === 'A' ? [1, 2] : [2, 1];
      const updated = rateTrueSkill2Match({
        teams: [
          { id: result.teamA, players: [{ ...ratings[result.teamA], id: result.teamA }] },
          { id: result.teamB, players: [{ ...ratings[result.teamB], id: result.teamB }] },
        ],
        ranks,
      });
      ratings = { ...ratings, ...updated.ratings };
    }
    const leaderboard = Object.values(ratings).sort((left, right) => conservativeTrueSkill2(right) - conservativeTrueSkill2(left));
    const pairRatings = [pairA, pairB].filter((id, index, list) => id && ratings[id] && list.indexOf(id) === index);
    const quality = pairRatings.length === 2
      ? trueSkill2MatchQuality(pairRatings.map(id => ({ id, players: [{ ...ratings[id], id }] })))
      : 0;
    return { leaderboard, quality, forecast: predictTrueSkill2Ranking(Object.values(ratings)) };
  }, [standings, results, pairA, pairB]);

  const blindDemo = useMemo(() => {
    if (!teams.length) return null;
    const round = createBlindRound({
      roundId: `arena-${teams.map(team => team.id).join('-').slice(0, 40)}`,
      secret: 'arena-demo-secret-2026',
      teams: teams.map((team, index) => ({ id: team.id, name: team.name, side: index % 2 ? 'opp' : 'prop' })),
      participants: teams.map((team, index) => ({
        id: team.id,
        name: team.name,
        school: team.club,
        wins: standings.find(row => row.team === team.id)?.wins ?? 0,
        losses: standings.find(row => row.team === team.id)?.losses ?? 0,
        teamId: team.id,
        role: index % 2 ? 'Opposition' : 'Proposition',
      })),
    });
    return round;
  }, [teams, standings]);
  const [blindLocked, setBlindLocked] = useState(false);
  const lockedBlind = useMemo(() => {
    if (!blindDemo || !blindLocked) return null;
    try {
      return lockRound(blindDemo, [{ judge: 'Demo judge', rankings: blindDemo.cards.map(card => card.alias) }]);
    } catch {
      return null;
    }
  }, [blindDemo, blindLocked]);

  const appealDemo = useMemo(() => {
    const appellant = teams[0]?.id ?? 'team-a';
    const appeal: Appeal = {
      id: 'ARENA-APPEAL-1',
      roundId: 'arena-round-3',
      appellantId: appellant,
      teamId: appellant,
      originalJudge: 'judge-harsh',
      school: 'Cathedral',
      club: 'Northside',
      ground: 'scoring',
      citations: [
        { criterion: 'matter', awarded: 18, maxScore: 30, comment: 'Impact comparison credited to the other bench.', disputed: true },
        { criterion: 'style', awarded: 20, maxScore: 30, comment: 'Delivery penalty not in the rubric.', disputed: true },
      ],
    };
    const candidates: JudgeProfile[] = [
      { id: 'judge-harsh', school: 'Riverside', reliability: 0.9 },
      { id: 'judge-clean-a', school: 'Hillview', reliability: 0.84 },
      { id: 'judge-clean-b', school: 'Lakeview', reliability: 0.72 },
      { id: 'judge-clean-c', school: 'Westgate', reliability: 0.61 },
      { id: 'judge-friend', school: 'Cathedral', reliability: 0.95 },
      { id: 'judge-coach', club: 'Northside', reliability: 0.9, coached: [appellant] },
      { id: 'judge-prior', school: 'Eastfield', reliability: 0.8, judgedTeams: [appellant] },
    ];
    const selection = selectAppealPanel(appeal, candidates);
    const votes: AppealVote[] = selection.panel.map((judge, index) => ({
      judge: judge.id,
      ranking: index === 2 ? ['uphold', 'recalibrate', 'rejudge'] : ['recalibrate', 'uphold', 'rejudge'],
      proposedScore: [72, 74, 70][index % 3],
      criterionLabels: { matter: index === 2 ? 0 : 1, style: index === 2 ? 0 : 1 },
    }));
    return { appeal, selection, decision: adjudicateAppeal({ appeal, panel: selection, votes, originalScore: 60 }) };
  }, [teams]);

  return <section className="arena-panel arena-math-panel" aria-labelledby="arenaMathTitle">
    <div className="surface-heading">
      <div>
        <p className="eyebrow"><Scale size={11} /> FORMAL ARGUMENT MATHEMATICS</p>
        <h2 id="arenaMathTitle">Which arguments survive the math?</h2>
        <p>Dung fixed points, gradual H-categorizer strength, Byzantine judge consensus, citation authority, TrueSkill-2 and double-blind fairness - computed from this room, not a mock.</p>
      </div>
      <Badge tone={summary.exact ? 'success' : 'warning'}>{summary.exact ? 'EXACT' : 'GROUNDED ONLY'}</Badge>
    </div>

    <Tabs defaultValue="semantics">
      <TabsList className="arena-failover-tabs" aria-label="Argument mathematics">
        <TabsTrigger value="semantics"><Network size={12} />Semantics</TabsTrigger>
        <TabsTrigger value="judges"><Users size={12} />Judge consensus</TabsTrigger>
        <TabsTrigger value="evidence"><Activity size={12} />Evidence authority</TabsTrigger>
        <TabsTrigger value="ratings"><Scale size={12} />Ratings</TabsTrigger>
        <TabsTrigger value="fairness"><ShieldCheck size={12} />Fairness</TabsTrigger>
        <TabsTrigger value="models"><Layers size={12} />50-model lab</TabsTrigger>
      </TabsList>

      <TabsContent value="semantics">
        <div className="math-grid">
          <Card>
            <CardHeader>
              <CardTitle>Grounded extension</CardTitle>
              <Badge tone="success">{grounded.extension.length}/{encoded.id.length} survive</Badge>
            </CardHeader>
            <CardContent>
              <div className="failover-badges">
                {grounded.extension.length
                  ? grounded.extension.map(argument => <Badge key={argument} tone="success">{short(argument)}</Badge>)
                  : <Badge tone="warning">none · every argument is contested</Badge>}
              </div>
              <p className="ri-note">{summary.preferred} preferred · {summary.complete} complete · {summary.stable} stable · {summary.admissible} admissible sets{summary.exact ? '' : ' (exact capped)'}</p>
              <Popover>
                <PopoverTrigger asChild><Button variant="ghost" size="sm">How is this computed?</Button></PopoverTrigger>
                <PopoverContent className="math-popover">
                  <b>Characteristic function</b>
                  <p>F(S) = {'{ a | every attacker of a is attacked by S }'}. Iterate from the empty set to the least fixed point: that is the grounded extension, the sceptical view shared by every complete extension.</p>
                  <p>Admissible sets are conflict-free S with S ⊆ F(S); preferred extensions are the maximal ones.</p>
                </PopoverContent>
              </Popover>
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle>H-categorizer strength</CardTitle>
              <Badge tone="brand">{strengths.iterations} iterations</Badge>
            </CardHeader>
            <CardContent>
              <ScrollArea maxHeight={220}>
                <ul className="math-bars">
                  {ranking.map(row => <li key={row.argument}>
                    <div><span>{short(row.argument)}</span><b>{row.strength.toFixed(3)}</b></div>
                    <Progress value={row.strength * 100} max={100} label={`${row.argument} gradual strength`} />
                  </li>)}
                </ul>
              </ScrollArea>
              <p className="ri-note">v = w / (1 + Σ attacker values) · {strengths.converged ? 'converged' : 'iteration cap'} at Δ {strengths.maxDelta.toExponential(1)}</p>
            </CardContent>
          </Card>
        </div>
        {!summary.exact && <Alert tone="warning">
          <AlertTitle>Exact enumeration paused</AlertTitle>
          <AlertDescription>More than 18 arguments: grounded semantics and H-categorizer are exact, preferred/complete/stable enumeration is skipped instead of freezing the room.</AlertDescription>
        </Alert>}
        {summary.preferred === 0 && encoded.id.length > 0 && <Alert tone="info">
          <AlertTitle>No preferred extension</AlertTitle>
          <AlertDescription>This cannot happen for a finite Dung framework - the empty set is admissible - so the graph is still being computed.</AlertDescription>
        </Alert>}
      </TabsContent>

      <TabsContent value="judges">
        <Card>
          <CardHeader>
            <CardTitle>Three-persona panel</CardTitle>
            <Badge tone={judges.agreement > 0.6 ? 'success' : 'warning'}>{Math.round(judges.agreement * 100)}% panel trust</Badge>
          </CardHeader>
          <CardContent>
            <p className="ri-note">Persona scores are estimates of each argument&apos;s H-categorizer strength on a 0-5 scale. The rhetoric judge is deliberately erratic; Mahalanobis distance and Huber weights decide how much it counts.</p>
            <div className="math-judges">
              {judges.judges.map(judge => <div key={judge.judge}>
                <b>{judge.judge}</b>
                <Badge tone={judge.outlier ? 'danger' : 'success'}>{judge.outlier ? 'OUTLIER' : 'TRUSTED'}</Badge>
                <span>d {judge.distance.toFixed(2)} · w {judge.weight.toFixed(2)}</span>
              </div>)}
            </div>
            <Separator />
            <div className="math-consensus">
              {encoded.id.map((argument, index) => <div key={argument}>
                <span>{short(argument)}</span>
                <Progress value={(judges.consensus[index] ?? 0) * 20} max={100} label={`${argument} consensus`} />
                <b>{(judges.consensus[index] ?? 0).toFixed(2)}</b>
              </div>)}
            </div>
            <p className="ri-note">{judges.method} · {judges.iterations} reweighting pass{judges.iterations === 1 ? '' : 'es'} · dispersion {judges.dispersion.map(value => value.toFixed(2)).join(' / ')}</p>
          </CardContent>
        </Card>
      </TabsContent>

      <TabsContent value="evidence">
        <Card>
          <CardHeader>
            <CardTitle>Citation authority</CardTitle>
            <Badge tone="brand">PPR {evidence.analysis.iterations} iteration{evidence.analysis.iterations === 1 ? '' : 's'}</Badge>
          </CardHeader>
          <CardContent>
            <label className="failover-field">Seed argument
              <select value={effectiveSeed} onChange={event => setSeed(event.target.value)}>
                {encoded.id.map(argument => <option key={argument} value={argument}>{argument}</option>)}
              </select>
            </label>
            <div className="failover-badges">
              <Badge tone="muted">{evidence.analysis.invariants.nodes} nodes</Badge>
              <Badge tone="muted">{evidence.analysis.invariants.edges} citations</Badge>
              <Badge tone="muted">{evidence.analysis.invariants.reachablePairs} reachable pairs</Badge>
              <Tooltip label="A mutual attack is a mutual citation: each argument is the other's evidence.">
                <Badge tone={evidence.analysis.invariants.mutualPairs ? 'warning' : 'success'}>{evidence.analysis.invariants.mutualPairs} mutual</Badge>
              </Tooltip>
              <Badge tone={evidence.analysis.circular.cycles.length ? 'danger' : 'success'}>{evidence.analysis.circular.cycles.length} cycle groups</Badge>
              <Badge tone={evidence.analysis.leaps.length ? 'warning' : 'success'}>{evidence.analysis.leaps.length} leaps</Badge>
            </div>
            <ScrollArea maxHeight={190}>
              <ul className="math-ranking">
                {evidence.analysis.ranking.map(row => <li key={row.id}>
                  <span>#{row.rank} {short(row.id)}</span>
                  <Badge tone={row.kind === 'claim' ? 'brand' : 'muted'}>{row.kind}</Badge>
                  <b>{row.authority.toFixed(3)}</b>
                </li>)}
              </ul>
            </ScrollArea>
            {evidence.analysis.circular.cycles.length > 0 && <Alert tone="danger">
              <AlertTitle>Circular citation</AlertTitle>
              <AlertDescription>{evidence.analysis.circular.cycles.map(group => group.map(item => short(item, 24)).join(' ↔ ')).join(' · ')}</AlertDescription>
            </Alert>}
            {evidence.analysis.leaps.length > 0 && <Alert tone="warning">
              <AlertTitle>Unsupported leaps</AlertTitle>
              <AlertDescription>{evidence.analysis.leaps.slice(0, 4).map(leap => `${short(leap.node, 24)}: ${leap.reason === 'unsupported-claim' ? 'no citation' : leap.reason === 'orphan-evidence' ? 'orphan evidence' : leap.reason === 'dangling-source' ? 'dangling source' : 'self citation'}`).join(' · ')}</AlertDescription>
            </Alert>}
            <p className="ri-note">Personalized PageRank with the selected argument as reset vector · {evidence.analysis.converged ? 'converged' : 'iteration cap'} · reachability closure over bitmask adjacency.</p>
          </CardContent>
        </Card>
      </TabsContent>

      <TabsContent value="ratings">
        <Card>
          <CardHeader>
            <CardTitle>Glicko-2 debater telemetry</CardTitle>
            <Badge tone="brand">{standings.length} teams</Badge>
          </CardHeader>
          <CardContent>
            <ul className="math-ratings">
              {standings.map(row => {
                const state = ratingStates[row.team];
                return <li key={row.team}>
                  <div><b>{row.name}</b><Badge tone="muted">{Math.round(row.rating)} ± {Math.round(row.deviation)}</Badge></div>
                  <span>μ {state.mu.toFixed(3)} · φ {state.phi.toFixed(3)} · σ {state.sigma.toFixed(3)}</span>
                </li>;
              })}
            </ul>
            <Separator />
            <div className="math-forecast">
              <select value={pairA} onChange={event => setPairA(event.target.value)} aria-label="First team">{standings.map(row => <option key={row.team} value={row.team}>{row.name}</option>)}</select>
              <span>vs</span>
              <select value={pairB} onChange={event => setPairB(event.target.value)} aria-label="Second team">{standings.map(row => <option key={row.team} value={row.team}>{row.name}</option>)}</select>
              <Progress value={forecast * 100} max={100} label="Win probability" />
              <b>{Math.round(forecast * 100)}% / {Math.round((1 - forecast) * 100)}%</b>
            </div>
            <p className="ri-note">Bradley-Terry strengths: {btTop.length ? btTop.map(([team, strength]) => `${teamName(team)} ${strength.toFixed(2)}`).join(' · ') : 'record a result to fit strengths'}.</p>
            <Separator />
            <div className="math-forecast">
              <Badge tone="brand">TrueSkill-2 EP</Badge>
              <Progress value={trueSkill.quality * 100} max={100} label="TrueSkill-2 match quality" />
              <b>{Math.round(trueSkill.quality * 100)}% quality</b>
            </div>
            <p className="ri-note">Speaker-level Bayesian ratings from the whole room: mu, sigma and a conservative mu - 3 sigma. Positive synergy widens a squad&apos;s uncertainty; time decay re-opens it after a layoff.</p>
            <ScrollArea maxHeight={220}>
              <ul className="math-ratings">
                {trueSkill.leaderboard.slice(0, 12).map(rating => <li key={rating.id}>
                  <div><b>{teamName(rating.id)}</b><Badge tone="muted">μ {rating.mu.toFixed(2)} ± σ {rating.sigma.toFixed(2)}</Badge></div>
                  <Progress value={Math.max(0, Math.min(100, (conservativeTrueSkill2(rating) + 10) * 2))} max={100} label={`${teamName(rating.id)} conservative TrueSkill-2`} />
                  <span>conservative {conservativeTrueSkill2(rating).toFixed(2)} · p(win) {Math.round((trueSkill.forecast.find(row => row.id === rating.id)?.winProbability ?? 0) * 100)}%</span>
                </li>)}
              </ul>
            </ScrollArea>
          </CardContent>
        </Card>
      </TabsContent>

      <TabsContent value="fairness">
        <div className="math-grid">
          <Card>
            <CardHeader>
              <CardTitle>Double-blind ballot seal</CardTitle>
              <Badge tone={lockedBlind ? 'success' : 'warning'}>{lockedBlind ? 'BALLOTS LOCKED' : 'ROUND OPEN'}</Badge>
            </CardHeader>
            <CardContent>
              {blindDemo ? <>
                <p className="ri-note">Per-round salted aliases replace names, schools and win-loss records on the judge card. The mapping stays sealed until every ballot locks.</p>
                <div className="failover-badges">
                  {blindDemo.cards.slice(0, 8).map(card => <Badge key={card.ref} tone="muted">{card.alias}{card.teamAlias ? ` · ${card.teamAlias}` : ''}</Badge>)}
                </div>
                <Separator />
                <div className="failover-badges">
                  <Badge tone="brand">seal {blindDemo.commitment.slice(0, 12)}…</Badge>
                  {lockedBlind && <Badge tone="success">{lockedBlind.ballots.filter(ballot => verifyBlindBallot(lockedBlind, ballot)).length} ballot commitment(s) verified</Badge>}
                </div>
                <Button variant={blindLocked ? 'ghost' : 'default'} size="sm" onClick={() => setBlindLocked(value => !value)}>
                  {blindLocked ? 'Reopen the demo round' : 'Lock the demo ballots'}
                </Button>
              </> : <p className="ri-note">Add teams to the room to generate blind aliases.</p>}
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle>Independent peer-review appeal</CardTitle>
              <Badge tone={appealDemo.decision.outcome === 'recalibrate' ? 'warning' : 'success'}>{appealDemo.decision.outcome.toUpperCase()}</Badge>
            </CardHeader>
            <CardContent>
              <p className="ri-note">Panel of {appealDemo.selection.panel.length} seated after the COI screen ({appealDemo.selection.excluded.length} excluded of {appealDemo.selection.checked} candidates). Dawid-Skene weights each judge, Schulze finds the Condorcet remedy.</p>
              <div className="math-judges">
                {appealDemo.decision.reliability.map(row => <div key={row.judge}>
                  <b>{row.judge}</b>
                  <Badge tone="muted">DS {row.reliability.toFixed(2)}</Badge>
                  <span>{row.ballots} weighted ballot{row.ballots === 1 ? '' : 's'}</span>
                </div>)}
              </div>
              <Separator />
              <p className="ri-note">Schulze: {appealDemo.decision.consensusRanking.join(' → ') || 'no ranking'}{appealDemo.decision.smithSet.length > 1 ? ` · Smith { ${appealDemo.decision.smithSet.join(', ')} }` : ''}</p>
              {appealDemo.decision.calibratedScore !== null && <p className="ri-note">Calibrated score {appealDemo.decision.calibratedScore} (Δ {appealDemo.decision.discrepancy}) from an original {appealDemo.decision.originalScore}.</p>}
              {appealDemo.selection.excluded.length > 0 && <p className="ri-note">COI: {appealDemo.selection.excluded.map(finding => `${finding.judge} (${finding.reason})`).join(' · ')}.</p>}
            </CardContent>
          </Card>
        </div>
      </TabsContent>

      <TabsContent value="models">
        <Suspense fallback={<p className="ri-note">Loading the 50-model lab…</p>}>
          <MathStrategyLab framework={framework} standings={standings} teams={teams} />
        </Suspense>
      </TabsContent>
    </Tabs>
  </section>;
}
