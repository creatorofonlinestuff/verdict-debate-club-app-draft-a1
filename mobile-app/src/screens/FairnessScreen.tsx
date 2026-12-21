import { useMemo, useState } from 'react';
import { StyleSheet, Text, TextInput, View } from 'react-native';
import { Badge, Bar, Button, Card, Chip, Row, Screen, styles as ui } from '../components/ui';
import {
  adjudicateAppeal, conservativeTrueSkill2, newTrueSkill2Rating, rateTrueSkill2Match,
  selectAppealPanel, swissPair, type Appeal, type AppealDecision, type AppealVote, type TrueSkill2Rating, type TrueSkill2Result,
} from '../core';
import { DEMO_APPELLANT, DEMO_JUDGES, DEMO_SPEAKERS, DEMO_TEAMS } from '../lib/demo';
import { theme } from '../theme';

const CRITERIA = ['matter', 'manner', 'method'];

export function FairnessScreen() {
  const [ratings, setRatings] = useState<Record<string, TrueSkill2Rating>>(() => Object.fromEntries(DEMO_SPEAKERS.map(speaker => [speaker.id, newTrueSkill2Rating(speaker.id)])));
  const [lastRound, setLastRound] = useState<TrueSkill2Result | null>(null);
  const [criterion, setCriterion] = useState('matter');
  const [comment, setComment] = useState('Impact comparison was credited to the other bench.');
  const [decision, setDecision] = useState<AppealDecision | null>(null);

  const simulate = (): void => {
    const teams = DEMO_TEAMS.map(team => ({
      id: team.id,
      players: DEMO_SPEAKERS.filter(speaker => speaker.teamId === team.id).map(speaker => ({ ...ratings[speaker.id], id: speaker.id })),
    }));
    const result = rateTrueSkill2Match({ teams, ranks: [1, 2] });
    setRatings(current => ({ ...current, ...result.ratings }));
    setLastRound(result);
  };

  const leaderboard = useMemo(() => Object.values(ratings).sort((left, right) => conservativeTrueSkill2(right) - conservativeTrueSkill2(left)), [ratings]);

  const pairing = useMemo(() => swissPair(DEMO_SPEAKERS.map((speaker, index) => ({
    id: speaker.id,
    points: Math.max(0, 3 - index),
    speakerPoints: 75 - index,
    propCount: index % 3,
    oppCount: (index + 1) % 3,
    pastOpponents: index > 1 ? [DEMO_SPEAKERS[index - 1].id] : [],
  }))), []);

  const submitAppeal = (): void => {
    const appeal: Appeal = {
      id: 'MOB-AP-1',
      roundId: 'R3',
      appellantId: DEMO_APPELLANT,
      teamId: DEMO_APPELLANT,
      originalJudge: 'judge-harsh',
      school: 'Cathedral',
      club: 'Cathedral',
      ground: 'scoring',
      citations: [{ criterion, awarded: 18, maxScore: 30, comment, disputed: true }],
    };
    const selection = selectAppealPanel(appeal, DEMO_JUDGES);
    const votes: AppealVote[] = selection.panel.map((judge, index) => ({
      judge: judge.id,
      ranking: index === 2 ? ['uphold', 'recalibrate', 'rejudge'] : ['recalibrate', 'uphold', 'rejudge'],
      proposedScore: [73, 75, 70][index % 3],
      criterionLabels: { [criterion]: index === 2 ? 0 : 1 },
    }));
    setDecision(adjudicateAppeal({ appeal, panel: selection, votes, originalScore: 62 }));
  };

  return <Screen title="Fairness lab" subtitle="Interactive TrueSkill-2, Swiss blossom pairing, Dawid-Skene appeals and Shapley receipts - all from the shared web core.">
    <Card title="TrueSkill-2 leaderboard" badge={<Badge label={`${leaderboard.length} speakers`} tone="brand" />}>
      <Button label="Simulate a round (Cathedral A wins)" onPress={simulate} />
      {lastRound && <Row label="Match quality" value={`${Math.round(lastRound.matchQuality * 100)}% · ${lastRound.iterations} EP sweeps · ${lastRound.converged ? 'converged' : 'cap'}`} />}
      {leaderboard.map(rating => <View key={rating.id} style={{ gap: 4 }}>
        <View style={ui.row}>
          <Text style={ui.rowLabel}>{DEMO_SPEAKERS.find(speaker => speaker.id === rating.id)?.name ?? rating.id}</Text>
          <Text style={ui.rowValue}>μ {rating.mu.toFixed(2)} ± σ {rating.sigma.toFixed(2)}</Text>
        </View>
        <Bar value={Math.max(0, Math.min(100, (conservativeTrueSkill2(rating) + 10) * 2))} max={100} label={`${rating.id} conservative rating`} />
        <Text style={ui.rowLabel}>conservative {conservativeTrueSkill2(rating).toFixed(2)}</Text>
      </View>)}
    </Card>

    <Card title="Swiss pairing" badge={<Badge label={pairing.optimal ? 'EXACT' : pairing.method} tone={pairing.optimal ? 'success' : 'warning'} />}>
      {pairing.pairs.map(pair => <Row key={`${pair.prop}-${pair.opp}`} label={`Prop ${pair.prop}`} value={`vs Opp ${pair.opp} · cost ${pair.cost.toFixed(1)}`} />)}
      {pairing.bye && <Row label="Bye" value={pairing.bye} tone="warning" />}
      <Text style={ui.rowLabel}>Minimum-weight matching over the score group: repeat matchups and side imbalance are priced, not guessed.</Text>
    </Card>

    <Card title="Student appeal" badge={<Badge label="3-judge peer review" tone="navy" />}>
      <View style={styles.chips}>{CRITERIA.map(row => <Chip key={row} label={row} active={criterion === row} onPress={() => setCriterion(row)} />)}</View>
      <TextInput
        value={comment}
        onChangeText={setComment}
        multiline
        accessibilityLabel="Rubric citation"
        style={styles.input}
        placeholder="Cite the rubric line you contest"
        placeholderTextColor={theme.colors.muted}
      />
      <Button label="Submit appeal" onPress={submitAppeal} />
      {decision && <View style={{ gap: 8 }}>
        <Row label="Outcome" value={decision.outcome.toUpperCase()} tone={decision.outcome === 'recalibrate' ? 'warning' : decision.outcome === 'no-panel' ? 'danger' : 'success'} />
        <Row label="Schulze ranking" value={decision.consensusRanking.join(' → ') || 'none'} />
        {decision.smithSet.length > 1 && <Row label="Smith set" value={decision.smithSet.join(', ')} tone="warning" />}
        {decision.calibratedScore !== null && <Row label="Calibrated score" value={`${decision.calibratedScore} (Δ ${decision.discrepancy})`} />}
        {decision.reliability.map(row => <View key={row.judge} style={{ gap: 4 }}>
          <View style={ui.row}>
            <Text style={ui.rowLabel}>{row.judge}</Text>
            <Text style={ui.rowValue}>DS {row.reliability.toFixed(2)} · {row.ballots} ballot{row.ballots === 1 ? '' : 's'}</Text>
          </View>
          <Bar value={row.reliability * 100} max={100} label={`${row.judge} reliability`} />
        </View>)}
        {decision.rationale.map((line, index) => <Text key={index} style={ui.rowLabel}>• {line}</Text>)}
      </View>}
    </Card>
  </Screen>;
}

const styles = StyleSheet.create({
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  input: { borderWidth: 1, borderColor: theme.colors.line, borderRadius: theme.radius.md, padding: 10, minHeight: 64, color: theme.colors.ink, backgroundColor: theme.colors.canvas, textAlignVertical: 'top' },
});
