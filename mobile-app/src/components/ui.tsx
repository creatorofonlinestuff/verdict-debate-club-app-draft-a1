import type { PropsWithChildren, ReactNode } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { theme } from '../theme';
import { tapFeedback } from '../lib/haptics';

export type Tone = 'brand' | 'muted' | 'success' | 'warning' | 'danger' | 'navy';

const TONES: Record<Tone, { background: string; ink: string }> = {
  brand: { background: theme.colors.brandSoft, ink: theme.colors.brand },
  muted: { background: theme.colors.raised, ink: theme.colors.muted },
  success: { background: theme.colors.successSoft, ink: theme.colors.success },
  warning: { background: theme.colors.warningSoft, ink: theme.colors.warning },
  danger: { background: theme.colors.dangerSoft, ink: theme.colors.danger },
  navy: { background: theme.colors.navySoft, ink: theme.colors.navy },
};

export function Badge({ label, tone = 'muted' }: { label: ReactNode; tone?: Tone }) {
  const colors = TONES[tone];
  return <View style={[styles.badge, { backgroundColor: colors.background }]}><Text style={[styles.badgeText, { color: colors.ink }]}>{label}</Text></View>;
}

export function Card({ title, badge, children, tone }: PropsWithChildren<{ title?: string; badge?: ReactNode; tone?: Tone }>) {
  return <View style={[styles.card, tone ? { borderColor: TONES[tone].ink } : null]}>
    {(title || badge) && <View style={styles.cardHeader}>
      {title ? <Text style={styles.cardTitle}>{title}</Text> : <View />}
      {badge}
    </View>}
    {children}
  </View>;
}

export function Chip({ label, active, onPress }: { label: string; active?: boolean; onPress?: () => void }) {
  return <Pressable
    accessibilityRole="button"
    accessibilityState={{ selected: Boolean(active) }}
    onPress={() => { void tapFeedback(); onPress?.(); }}
    style={[styles.chip, active && styles.chipActive]}
  >
    <Text style={[styles.chipText, active && styles.chipTextActive]}>{label}</Text>
  </Pressable>;
}

export function Bar({ value, max = 100, color = theme.colors.brand, label }: { value: number; max?: number; color?: string; label?: string }) {
  const ratio = max > 0 ? Math.max(0, Math.min(1, value / max)) : 0;
  return <View accessibilityLabel={label} accessibilityRole="progressbar" accessibilityValue={{ min: 0, max, now: value }} style={styles.barTrack}>
    <View style={[styles.barFill, { width: `${ratio * 100}%`, backgroundColor: color }]} />
  </View>;
}

export function Stepper({ value, onChange, min = 0, max = 100, step = 1, label }: { value: number; onChange: (value: number) => void; min?: number; max?: number; step?: number; label: string }) {
  return <View style={styles.stepper}>
    <Pressable accessibilityRole="button" accessibilityLabel={`Decrease ${label}`} onPress={() => { void tapFeedback(); onChange(Math.max(min, value - step)); }} style={styles.stepperButton}>
      <Text style={styles.stepperSymbol}>−</Text>
    </Pressable>
    <Text style={styles.stepperValue}>{value}</Text>
    <Pressable accessibilityRole="button" accessibilityLabel={`Increase ${label}`} onPress={() => { void tapFeedback(); onChange(Math.min(max, value + step)); }} style={styles.stepperButton}>
      <Text style={styles.stepperSymbol}>+</Text>
    </Pressable>
  </View>;
}

export function Button({ label, onPress, kind = 'primary', disabled }: { label: string; onPress: () => void; kind?: 'primary' | 'secondary' | 'quiet' | 'danger'; disabled?: boolean }) {
  return <Pressable
    accessibilityRole="button"
    disabled={disabled}
    onPress={() => { void tapFeedback(); onPress(); }}
    style={({ pressed }) => [
      styles.button,
      kind === 'primary' && { backgroundColor: theme.colors.brand },
      kind === 'secondary' && { backgroundColor: theme.colors.navy },
      kind === 'quiet' && { backgroundColor: 'transparent', borderColor: theme.colors.line, borderWidth: 1 },
      kind === 'danger' && { backgroundColor: theme.colors.danger },
      (pressed || disabled) && { opacity: 0.55 },
    ]}
  >
    <Text style={[styles.buttonText, kind === 'quiet' && { color: theme.colors.ink }]}>{label}</Text>
  </Pressable>;
}

export function Screen({ title, subtitle, children, footer }: PropsWithChildren<{ title: string; subtitle?: string; footer?: ReactNode }>) {
  return <View style={styles.screen}>
    <ScrollView contentContainerStyle={styles.scroll} showsVerticalScrollIndicator={false}>
      <Text style={styles.screenTitle}>{title}</Text>
      {subtitle ? <Text style={styles.screenSubtitle}>{subtitle}</Text> : null}
      {children}
    </ScrollView>
    {footer}
  </View>;
}

export function Row({ label, value, tone }: { label: string; value: ReactNode; tone?: Tone }) {
  return <View style={styles.row}>
    <Text style={styles.rowLabel}>{label}</Text>
    {tone ? <Badge label={value} tone={tone} /> : <Text style={styles.rowValue}>{value}</Text>}
  </View>;
}

export const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: theme.colors.canvas },
  scroll: { padding: 16, paddingBottom: 32, gap: 12 },
  screenTitle: { fontSize: theme.type.display, fontWeight: '700', color: theme.colors.ink, letterSpacing: -0.5 },
  screenSubtitle: { fontSize: theme.type.body, color: theme.colors.muted, lineHeight: 21, marginTop: -6 },
  card: { backgroundColor: theme.colors.surface, borderRadius: theme.radius.lg, borderWidth: 1, borderColor: theme.colors.line, padding: 14, gap: 10 },
  cardHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8 },
  cardTitle: { fontSize: theme.type.title, fontWeight: '700', color: theme.colors.ink, flexShrink: 1 },
  badge: { borderRadius: theme.radius.pill, paddingHorizontal: 9, paddingVertical: 3, alignSelf: 'flex-start' },
  badgeText: { fontSize: 11, fontWeight: '700', letterSpacing: 0.3 },
  chip: { borderRadius: theme.radius.pill, borderWidth: 1, borderColor: theme.colors.line, paddingHorizontal: 12, paddingVertical: 7, backgroundColor: theme.colors.surface },
  chipActive: { backgroundColor: theme.colors.ink, borderColor: theme.colors.ink },
  chipText: { fontSize: theme.type.small, fontWeight: '600', color: theme.colors.ink },
  chipTextActive: { color: theme.colors.onBrand },
  barTrack: { height: 8, borderRadius: theme.radius.pill, backgroundColor: theme.colors.raised, overflow: 'hidden' },
  barFill: { height: 8, borderRadius: theme.radius.pill },
  stepper: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  stepperButton: { width: 30, height: 30, borderRadius: theme.radius.sm, backgroundColor: theme.colors.raised, alignItems: 'center', justifyContent: 'center' },
  stepperSymbol: { fontSize: 17, fontWeight: '700', color: theme.colors.ink },
  stepperValue: { minWidth: 30, textAlign: 'center', fontVariant: ['tabular-nums'], fontWeight: '700', color: theme.colors.ink },
  button: { borderRadius: theme.radius.md, paddingVertical: 11, paddingHorizontal: 16, alignItems: 'center', justifyContent: 'center' },
  buttonText: { color: theme.colors.onBrand, fontWeight: '700', fontSize: theme.type.body },
  row: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 12 },
  rowLabel: { color: theme.colors.muted, fontSize: theme.type.small, flexShrink: 1 },
  rowValue: { color: theme.colors.ink, fontSize: theme.type.small, fontWeight: '600', textAlign: 'right', flexShrink: 1 },
});
