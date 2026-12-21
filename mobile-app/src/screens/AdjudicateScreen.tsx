import { useMemo, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { Badge, Bar, Card, Chip, Screen, Stepper, styles as ui } from '../components/ui';
import { buildFairnessReceipt, createBlindRound, fitMfrm, judgeConsensus } from '../core';
import { BLIND_SECRET, DEMO_RUBRIC_RESPONSES, DEMO_SPEAKERS, DEMO_TEAMS } from '../lib/demo';
import { theme } from '../theme';

type Scores = Record<string, { matter: number; manner: number; method: number }>;

export function AdjudicateScreen({ roomCode }: { roomCode: string }) {
  const round = useMemo(() => createBlindRound({
    roundId: `${roomCode || 'DEMO'}-R1`,
    secret: BLIND_SECRET,
    teams: DEMO_TEAMS,
    participants: DEMO_SPEAKERS,
  }), [roomCode]);
  const [selected, setSelected] = useState(round.cards[0]?.alias ?? '');
  const [scores, setScores] = useState<Scores>(() => Object.fromEntries(round.cards.map(card => [card.alias, { matter: 6, manner: 6, method: 6 }])));

  const mfrm = useMemo(() => fitMfrm(DEMO_RUBRIC_RESPONSES, { minScore: 0, maxScore: 10 }), []);
  const severity = mfrm.judges.reduce((total, judge) => total + judge.measure, 0) / Math.max(1, mfrm.judges.length);
  const judgeVectors = useMemo(() => ['Logic', 'Evidence', 'Rhetoric'].map((persona, personaIndex) => ({
    judge: `${persona} judge`,
    persona,
    scores: round.cards.flatMap(card => {
      const row = scores[card.alias] ?? { matter: 6, manner: 6, method: 6 };
      return [row.matter, row.manner, row.method].map(value => Math.max(0, Math.min(10, value + (personaIndex === 2 ? (value > 6 ? -1 : 1) : (personaIndex - 1) * 0.4))));
    }),
  })), [round.cards, scores]);
  const consensus = useMemo(() => judgeConsensus(judgeVectors), [judgeVectors]);
  const active = scores[selected] ?? { matter: 6, manner: 6, method: 6 };
  const receipt = useMemo(() => buildFairnessReceipt({
    criteria: [
      { id: 'matter', raw: active.matter, weight: 1, maxScore: 10 },
      { id: 'manner', raw: active.manner, weight: 1, maxScore: 10 },
      { id: 'method', raw: active.method, weight: 1, maxScore: 10 },
    ],
    judgeSeverity: severity,
    winProbability: 0.58,
    outcome: 1,
    conflicts: [{ judge: 'judge-harsh', participants: ['team-cathedral'], violated: false }],
  }), [active, severity]);

  const setScore = (alias: string, criterion: keyof Scores[string], value: number): void => {
    setScores(current => ({ ...current, [alias]: { ...(current[alias] ?? { matter: 6, manner: 6, method: 6 }), [criterion]: value } }));
  };

  return <Screen title="Adjudicate blind" subtitle="Score the alias, not the student. Calibration and the fairness receipt come from the same MFRM and Shapley engines as the web app.">
    <Card title="Blind-code cards" badge={<Badge label={`${round.cards.length} speakers`} tone="brand" />}>
      <View style={styles.chips}>{round.cards.map(card => <Chip key={card.ref} label={card.alias} active={selected === card.alias} onPress={() => setSelected(card.alias)} />)}</View>
      <Text style={ui.rowLabel}>{round.cards.find(card => card.alias === selected)?.teamAlias ?? 'Independent'} · no names, schools or records on this card.</Text>
      {(['matter', 'manner', 'method'] as const).map(criterion => <View key={criterion} style={ui.row}>
        <Text style={styles.criterion}>{criterion}</Text>
        <Stepper label={`${selected} ${criterion}`} value={active[criterion]} min={0} max={10} onChange={value => setScore(selected, criterion, value)} />
      </View>)}
    </Card>

    <Card title="Judge consensus" badge={<Badge label={`${Math.round(consensus.agreement * 100)}% trust`} tone={consensus.agreement > 0.6 ? 'success' : 'warning'} />}>
      {consensus.judges.map(judge => <View key={judge.judge} style={ui.row}>
        <Text style={ui.rowLabel}>{judge.judge}</Text>
        <Badge label={judge.outlier ? 'OUTLIER' : 'TRUSTED'} tone={judge.outlier ? 'danger' : 'success'} />
        <Text style={ui.rowValue}>d {judge.distance.toFixed(2)} · w {judge.weight.toFixed(2)}</Text>
      </View>)}
      <Text style={ui.rowLabel}>{consensus.method} · {consensus.iterations} reweighting pass{consensus.iterations === 1 ? '' : 'es'} · dispersion {consensus.dispersion.map(value => value.toFixed(2)).join(' / ')}</Text>
    </Card>

    <Card title="MFRM judge calibration" badge={<Badge label="severity in logits" tone="navy" />}>
      {mfrm.judges.map(judge => <View key={judge.id} style={{ gap: 4 }}>
        <View style={ui.row}>
          <Text style={ui.rowLabel}>{judge.id}</Text>
          <Text style={ui.rowValue}>{judge.measure > 0 ? '+' : ''}{judge.measure.toFixed(2)} [{judge.ci95[0].toFixed(2)}, {judge.ci95[1].toFixed(2)}]</Text>
        </View>
        <Bar value={Math.abs(judge.measure)} max={3} color={judge.measure >= 0 ? theme.colors.danger : theme.colors.success} label={`${judge.id} severity`} />
      </View>)}
      <Text style={ui.rowLabel}>Positive = harsher than the field average. The 95% interval comes from the observed information; overlapping intervals mean the panel cannot yet separate those judges.</Text>
    </Card>

    <Card title="Fairness receipt" badge={<Badge label={receipt.coi.clean ? 'COI clean' : 'COI flag'} tone={receipt.coi.clean ? 'success' : 'danger'} />}>
      <View style={styles.receiptGrid}>
        <View style={styles.metric}><Text style={styles.metricValue}>{Math.round(receipt.rawShare * 100)}%</Text><Text style={ui.rowLabel}>raw share</Text></View>
        <View style={styles.metric}><Text style={styles.metricValue}>{Math.round(receipt.calibratedShare * 100)}%</Text><Text style={ui.rowLabel}>calibrated</Text></View>
        <View style={styles.metric}><Text style={styles.metricValue}>{receipt.flipRisk.toFixed(2)}</Text><Text style={ui.rowLabel}>flip risk</Text></View>
        <View style={styles.metric}><Text style={[styles.metricValue, { color: receipt.swing >= 0 ? theme.colors.success : theme.colors.danger }]}>{receipt.swing >= 0 ? '+' : ''}{receipt.swing.toFixed(2)}</Text><Text style={ui.rowLabel}>swing</Text></View>
      </View>
      {receipt.criteria.map(criterion => <View key={criterion.id} style={{ gap: 4 }}>
        <View style={ui.row}>
          <Text style={ui.rowLabel}>{criterion.id}</Text>
          <Text style={ui.rowValue}>Shapley {criterion.shapley.toFixed(3)} · share {Math.round(criterion.share * 100)}%</Text>
        </View>
        <Bar value={criterion.share * 100} max={100} label={`${criterion.id} Shapley share`} />
      </View>)}
      {receipt.narrative.map((line, index) => <Text key={index} style={ui.rowLabel}>• {line}</Text>)}
    </Card>
  </Screen>;
}

const styles = StyleSheet.create({
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  criterion: { textTransform: 'capitalize', fontWeight: '700', color: theme.colors.ink },
  receiptGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  metric: { flexGrow: 1, minWidth: '45%', backgroundColor: theme.colors.canvas, borderRadius: theme.radius.md, padding: 10, gap: 2 },
  metricValue: { fontSize: 22, fontWeight: '800', color: theme.colors.ink, fontVariant: ['tabular-nums'] },
});
