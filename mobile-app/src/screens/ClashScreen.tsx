import { useMemo, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { Badge, Bar, Card, Chip, Row, Screen, styles as ui } from '../components/ui';
import { droppedArgumentImpact, normalizeBipolarGraph, summarizeClash, type BipolarGraphInput } from '../core';
import { theme } from '../theme';

const CLASH: BipolarGraphInput = {
  arguments: [
    { id: 'Ban plastics', base: 0.8, side: 'prop' },
    { id: 'Ocean harm evidence', base: 0.9, side: 'prop' },
    { id: 'Warrant: 8M tonnes', base: 0.75, side: 'prop' },
    { id: 'Jobs rebuttal', base: 0.85, side: 'opp' },
    { id: 'Recycling counter', base: 0.7, side: 'opp' },
    { id: 'Impact: microplastics', base: 0.8, side: 'prop' },
  ],
  attacks: [
    ['Jobs rebuttal', 'Ban plastics'],
    ['Recycling counter', 'Ocean harm evidence'],
    ['Jobs rebuttal', 'Warrant: 8M tonnes'],
  ],
  supports: [
    ['Ocean harm evidence', 'Ban plastics'],
    ['Warrant: 8M tonnes', 'Ocean harm evidence'],
    ['Impact: microplastics', 'Ban plastics'],
  ],
};

export function ClashScreen() {
  const graph = useMemo(() => normalizeBipolarGraph(CLASH), []);
  const summary = useMemo(() => summarizeClash(graph, { maxIterations: 500 }), [graph]);
  const impacts = useMemo(() => droppedArgumentImpact(graph, { maxIterations: 500 }), [graph]);
  const [selected, setSelected] = useState<string | null>(null);
  const detail = impacts.find(row => row.argument === selected) ?? impacts[0];

  return <Screen title="Dialectical clash map" subtitle="A weighted bipolar argument graph under DF-QuAD semantics: attacks and supports combine to a gradual strength in [0, 1], and dropped-argument deltas show what each card actually did.">
    <Card title="Round graph" badge={<Badge label={`${summary.arguments} args · ${summary.attacks} att · ${summary.supports} sup`} tone="brand" />}>
      <Row label="Fixed point" value={summary.converged ? 'converged' : 'not converged'} tone={summary.converged ? 'success' : 'warning'} />
      {summary.strongest.map(row => <View key={row.argument} style={{ gap: 4 }}>
        <View style={ui.row}>
          <Text style={styles.name}>{row.argument}</Text>
          <Text style={ui.rowValue}>σ {row.strength.toFixed(3)}</Text>
        </View>
        <Bar value={row.strength * 100} max={100} label={`${row.argument} strength`} />
      </View>)}
      <Text style={ui.rowLabel}>Contested arguments carry both an attacker and a supporter: {summary.contested.length ? summary.contested.join(', ') : 'none'}.</Text>
    </Card>

    <Card title="Dropped-argument impact" badge={<Badge label="leave-one-out" tone="navy" />}>
      <View style={styles.chips}>{impacts.map(row => <Chip key={row.argument} label={row.argument} active={detail?.argument === row.argument} onPress={() => setSelected(row.argument)} />)}</View>
      {detail && <View style={{ gap: 6 }}>
        <Row label="Argument" value={detail.argument} />
        <Row label="Total |Δσ|" value={detail.impact.toFixed(3)} tone={detail.impact > 0.2 ? 'warning' : 'success'} />
        <Row label="Most affected" value={detail.maxAffected ?? 'none'} />
        {Object.entries(detail.deltas).map(([argument, delta]) => <View key={argument} style={ui.row}>
          <Text style={ui.rowLabel}>{argument}</Text>
          <Text style={[ui.rowValue, { color: delta > 0 ? theme.colors.success : delta < 0 ? theme.colors.danger : theme.colors.muted }]}>{delta > 0 ? '+' : ''}{delta.toFixed(3)}</Text>
        </View>)}
      </View>}
      <Text style={ui.rowLabel}>A negative delta means the dropped argument was supporting that card; a positive delta means it was suppressing it.</Text>
    </Card>
  </Screen>;
}

const styles = StyleSheet.create({
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  name: { fontWeight: '700', color: theme.colors.ink, flexShrink: 1 },
});
