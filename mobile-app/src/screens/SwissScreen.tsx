import { useMemo, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { Badge, Button, Card, Row, Screen, styles as ui } from '../components/ui';
import { powerPair, verifySideBalance, type PowerEntrant } from '../core';
import { theme } from '../theme';

const INITIAL_FIELD: PowerEntrant[] = [
  { id: 'Cathedral A', points: 0, mu: 29, club: 'Cathedral' },
  { id: 'Cathedral B', points: 0, mu: 27.5, club: 'Cathedral' },
  { id: 'Hillview A', points: 0, mu: 26, club: 'Hillview' },
  { id: 'Hillview B', points: 0, mu: 25.5, club: 'Hillview' },
  { id: 'Lakeview A', points: 0, mu: 24.5, club: 'Lakeview' },
  { id: 'Lakeview B', points: 0, mu: 24, club: 'Lakeview' },
  { id: 'Westgate A', points: 0, mu: 23, club: 'Westgate' },
  { id: 'Westgate B', points: 0, mu: 22, club: 'Westgate' },
];

export function SwissScreen() {
  const [field, setField] = useState<PowerEntrant[]>(INITIAL_FIELD);
  const [rounds, setRounds] = useState(0);
  const result = useMemo(() => powerPair(field), [field]);
  const verified = useMemo(() => verifySideBalance(field, result.pairs), [field, result.pairs]);

  const runRound = (): void => {
    const next = field.map(entrant => ({ ...entrant, pastOpponents: [...(entrant.pastOpponents ?? [])] }));
    const byId = new Map(next.map(entrant => [entrant.id, entrant]));
    for (const pair of result.pairs) {
      const prop = byId.get(pair.prop);
      const opp = byId.get(pair.opp);
      if (!prop || !opp) continue;
      prop.propCount = (prop.propCount ?? 0) + 1;
      opp.oppCount = (opp.oppCount ?? 0) + 1;
      prop.pastOpponents?.push(opp.id);
      opp.pastOpponents?.push(prop.id);
      const winner = (prop.mu ?? 25) >= (opp.mu ?? 25) ? prop : opp;
      winner.points = (winner.points ?? 0) + 1;
      winner.mu = (winner.mu ?? 25) + 0.4;
    }
    if (result.bye) {
      const entrant = byId.get(result.bye);
      if (entrant) {
        entrant.points = (entrant.points ?? 0) + 1;
        entrant.hadBye = true;
      }
    }
    setField(next);
    setRounds(value => value + 1);
  };

  const standings = [...field].sort((left, right) =>
    (right.points ?? 0) - (left.points ?? 0)
    || (right.mu ?? 0) - (left.mu ?? 0)
    || left.id.localeCompare(right.id));

  return <Screen title="Swiss live pairings" subtitle="Minimum-weight maximum-cardinality power pairing over the shared web core: skill gap, rematches, side balance and club clashes are priced together.">
    <Card title={`Round ${rounds + 1}`} badge={<Badge label={result.optimal ? 'EXACT' : result.method.toUpperCase()} tone={result.optimal ? 'success' : 'warning'} />}>
      <View style={styles.buttonRow}>
        <Button label={rounds === 0 ? 'Run first pairing' : 'Pair & play round'} onPress={runRound} />
        <Button label="Reset" kind="quiet" onPress={() => { setField(INITIAL_FIELD); setRounds(0); }} />
      </View>
      {result.pairs.map(pair => <View key={`${pair.prop}-${pair.opp}`} style={styles.pairRow}>
        <Badge label="PROP" tone="navy" />
        <Text style={styles.pairName}>{pair.prop}</Text>
        <Text style={ui.rowLabel}>vs</Text>
        <Badge label="OPP" tone="brand" />
        <Text style={styles.pairName}>{pair.opp}</Text>
        <Text style={ui.rowValue}>{pair.cost.toFixed(1)}</Text>
      </View>)}
      {result.bye && <Row label="Bye" value={result.bye} tone="warning" />}
      <Text style={ui.rowLabel}>Total pairing cost {result.totalCost.toFixed(1)} · brackets {result.brackets.length} · floats {result.floats.length}</Text>
    </Card>

    <Card title="Invariants" badge={<Badge label={result.sideBalanced && result.bracketMonotone ? 'HELD' : 'CHECK'} tone={result.sideBalanced && result.bracketMonotone ? 'success' : 'danger'} />}>
      <Row label="Side invariant |Prop − Opp| ≤ 1" value={result.sideBalanced ? `held (worst ${verified.worst})` : `broken (worst ${verified.worst})`} tone={result.sideBalanced ? 'success' : 'danger'} />
      <Row label="Bracket monotone" value={result.bracketMonotone ? 'yes' : 'floated across brackets'} tone={result.bracketMonotone ? 'success' : 'warning'} />
      <Row label="Repeat matchups" value={String(result.rematches)} tone={result.rematches ? 'warning' : 'success'} />
      <Row label="Club clashes" value={String(result.clubClashes)} tone={result.clubClashes ? 'warning' : 'success'} />
      {result.warnings.map((warning, index) => <Text key={index} style={ui.rowLabel}>• {warning}</Text>)}
    </Card>

    <Card title="Standings" badge={<Badge label={`${field.length} teams`} tone="navy" />}>
      {standings.map((entrant, index) => <View key={entrant.id} style={styles.standingRow}>
        <Text style={styles.rank}>{index + 1}</Text>
        <View style={{ flex: 1 }}>
          <Text style={styles.pairName}>{entrant.id}</Text>
          <Text style={ui.rowLabel}>{entrant.club ?? 'independent'} · μ {entrant.mu?.toFixed(1)} · P/O {entrant.propCount ?? 0}/{entrant.oppCount ?? 0}</Text>
        </View>
        <Badge label={`${entrant.points ?? 0} pts`} tone={(entrant.points ?? 0) > 0 ? 'success' : 'muted'} />
      </View>)}
    </Card>
  </Screen>;
}

const styles = StyleSheet.create({
  buttonRow: { flexDirection: 'row', gap: 8, flexWrap: 'wrap' },
  pairRow: { flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap' },
  pairName: { fontWeight: '700', color: theme.colors.ink, flexShrink: 1 },
  standingRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  rank: { width: 20, textAlign: 'center', fontWeight: '800', color: theme.colors.muted },
});
