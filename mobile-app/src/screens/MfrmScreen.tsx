import { useMemo } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { Badge, Bar, Card, Row, Screen, styles as ui } from '../components/ui';
import { calibrateMfrm } from '../core';
import { DEMO_RUBRIC_RESPONSES } from '../lib/demo';
import { theme } from '../theme';

const FLAG_TONE = { ok: 'success', harsh: 'warning', lenient: 'warning', erratic: 'danger', noisy: 'danger' } as const;

export function MfrmScreen() {
  const calibration = useMemo(() => calibrateMfrm(DEMO_RUBRIC_RESPONSES, { minScore: 0, maxScore: 10 }), []);
  const { mfrm } = calibration;
  const worstOutfit = Math.max(1, ...calibration.judges.map(row => row.outfit));

  return <Screen title="MFRM judge calibration" subtitle="Speaker ability, judge severity and criterion difficulty estimated together, then checked with infit/outfit residuals. A flagged judge is a conversation, never an automatic deletion.">
    <Card title="Fit" badge={<Badge label={calibration.monotone ? 'MONOTONE' : 'UNSTABLE'} tone={calibration.monotone ? 'success' : 'warning'} />}>
      <Row label="Responses" value={String(mfrm.responses)} />
      <Row label="Scale" value={`${mfrm.scale.min}-${mfrm.scale.max} · ${mfrm.scale.categories} categories`} />
      <Row label="Log-likelihood" value={mfrm.logLikelihood.toFixed(2)} />
      <Row label="Refinement steps" value={String(calibration.iterations.length)} />
      <Text style={ui.rowLabel}>Every Fisher-scoring step is accepted only when the log-likelihood does not decrease: {calibration.logLikelihoodHistory.slice(0, 5).map(value => value.toFixed(1)).join(' → ')}{calibration.logLikelihoodHistory.length > 5 ? ' → …' : ''}</Text>
      <Text style={ui.rowLabel}>Raw sealed ballots are untouched; diagnostics are derived, never written back.</Text>
    </Card>

    <Card title="Judges" badge={<Badge label={`outfit > 1.5 flags erratic`} tone="navy" />}>
      {calibration.judges.map(row => <View key={row.id} style={styles.facet}>
        <View style={ui.row}>
          <Text style={styles.name}>{row.id}</Text>
          <Badge label={row.flag.toUpperCase()} tone={FLAG_TONE[row.flag]} />
        </View>
        <Text style={ui.rowLabel}>severity {row.measure > 0 ? '+' : ''}{row.measure.toFixed(2)} ± {row.se}</Text>
        <Bar value={row.outfit} max={Math.max(2, worstOutfit)} color={row.outfit > 1.5 ? theme.colors.danger : theme.colors.brand} label={`${row.id} outfit`} />
        <Text style={ui.rowLabel}>outfit {row.outfit.toFixed(2)} · infit {row.infit.toFixed(2)} · z {row.zstd.toFixed(1)} · {row.responses} responses</Text>
      </View>)}
    </Card>

    <Card title="Speaker ability" badge={<Badge label={`${calibration.speakers.length} speakers`} tone="brand" />}>
      {calibration.speakers.slice(0, 5).map(row => <View key={row.id} style={styles.facet}>
        <View style={ui.row}>
          <Text style={styles.name}>{row.id}</Text>
          <Text style={ui.rowValue}>θ {row.measure > 0 ? '+' : ''}{row.measure.toFixed(2)}</Text>
        </View>
        <Bar value={Math.max(0, row.measure + 3) * 20} max={120} label={`${row.id} ability`} />
        <Text style={ui.rowLabel}>SE {row.se.toFixed(2)} · 95% [{row.measure - 1.96 * row.se > -99 ? (row.measure - 1.96 * row.se).toFixed(2) : '…'}, {(row.measure + 1.96 * row.se).toFixed(2)}] · outfit {row.outfit.toFixed(2)}</Text>
      </View>)}
    </Card>

    <Card title="Findings" tone={calibration.flags.length ? 'warning' : 'success'}>
      {calibration.flags.length
        ? calibration.flags.map((line, index) => <Text key={index} style={ui.rowLabel}>• {line}</Text>)
        : <Text style={ui.rowLabel}>No judge is outside the fit envelope on this sample.</Text>}
      {mfrm.warnings.map((line, index) => <Text key={`w${index}`} style={ui.rowLabel}>• {line}</Text>)}
    </Card>
  </Screen>;
}

const styles = StyleSheet.create({
  facet: { gap: 4, paddingVertical: 4 },
  name: { fontWeight: '700', color: theme.colors.ink, textTransform: 'capitalize' },
});
