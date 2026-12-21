import { useEffect, useRef, useState } from 'react';
import { StyleSheet, Switch, Text, View } from 'react-native';
import { useKeepAwake } from 'expo-keep-awake';
import { Badge, Bar, Button, Card, Chip, Screen, styles as ui } from '../components/ui';
import {
  BELL_LABELS, addTime, createTimer, currentSegment, formatClock, nextSegment,
  pauseTimer, previousSegment, resetTimer, snapshot, startTimer, tick, type TimerState,
} from '../lib/timer';
import { DEFAULT_FORMAT, TIMER_FORMATS } from '../lib/formats';
import { ringBell } from '../lib/haptics';
import { playBell } from '../lib/chime';
import { anchorClock, correctedNow, driftMs, monoNow, type ClockAnchor } from '../lib/monotonic';
import { loadJson, saveJson } from '../lib/storage';
import { theme } from '../theme';

const STORAGE_KEY = 'verdict.timer.v2';

const PHASE_LABEL: Record<string, string> = {
  protected: 'PROTECTED TIME',
  open: 'OPEN TIME',
  closing: 'CLOSING',
  overrun: 'OVERRUN',
  done: 'SPEECH CLOSED',
};

export function TimerScreen() {
  // The screen stays awake for the whole speech; Android gets this through the
  // FLAG_KEEP_SCREEN_ON of expo-keep-awake under the WAKE_LOCK permission.
  useKeepAwake();
  const [formatId, setFormatId] = useState(DEFAULT_FORMAT.id);
  const format = TIMER_FORMATS.find(row => row.id === formatId) ?? DEFAULT_FORMAT;
  const [timer, setTimer] = useState<TimerState>(() => createTimer(DEFAULT_FORMAT.segments));
  const [haptics, setHaptics] = useState(true);
  const timerRef = useRef(timer);
  timerRef.current = timer;
  // Monotonic anchor: wall-clock jumps are reported as drift, never applied.
  const anchorRef = useRef<ClockAnchor | null>(null);

  useEffect(() => {
    void loadJson<TimerState | null>(STORAGE_KEY, null).then(saved => {
      if (saved && Array.isArray(saved.segments) && saved.segments.length) {
        timerRef.current = saved;
        setTimer(saved);
        const match = TIMER_FORMATS.find(row => row.segments.length === saved.segments.length && row.segments[0].name === saved.segments[0].name);
        if (match) setFormatId(match.id);
      }
    });
  }, []);

  useEffect(() => {
    const id = setInterval(() => {
      const nowMs = anchorRef.current ? correctedNow(anchorRef.current) : Date.now();
      const { state, bells } = tick(timerRef.current, nowMs);
      if (state !== timerRef.current) {
        timerRef.current = state;
        setTimer(state);
      }
      if (bells.length) {
        for (const bell of bells) {
          if (haptics) void ringBell(bell);
          void playBell(bell);
        }
      }
    }, 250);
    return () => clearInterval(id);
  }, [haptics]);

  const commit = (next: TimerState): void => {
    if (next.running && !timerRef.current.running) {
      anchorRef.current = anchorClock(next.endsAt ?? Date.now(), Date.now(), monoNow());
    } else if (!next.running) {
      anchorRef.current = null;
    }
    timerRef.current = next;
    setTimer(next);
    void saveJson(STORAGE_KEY, next);
  };

  const now = anchorRef.current ? correctedNow(anchorRef.current) : Date.now();
  const drift = anchorRef.current ? driftMs(anchorRef.current) : 0;
  const view = snapshot(timer, now);
  const segment = currentSegment(timer);
  const clock = formatClock(view.remainingSeconds, view.overrunSeconds);

  const chooseFormat = (id: string): void => {
    setFormatId(id);
    const chosen = TIMER_FORMATS.find(row => row.id === id) ?? DEFAULT_FORMAT;
    commit(createTimer(chosen.segments));
  };

  return <Screen title="Speaker timer" subtitle="Wall-clock timing with protected time, POI windows and haptic bell cues - it keeps running through a background or an offline spell.">
    <View style={styles.chipRow}>{TIMER_FORMATS.map(row => <Chip key={row.id} label={row.name} active={row.id === formatId} onPress={() => chooseFormat(row.id)} />)}</View>
    <Text style={ui.rowLabel}>{format.note}</Text>

    <Card>
      <View style={styles.segmentHead}>
        <View style={{ flexShrink: 1 }}>
          <Text style={styles.segmentName}>{segment.name}</Text>
          <Text style={ui.rowLabel}>Speech {timer.segmentIndex + 1} of {timer.segments.length}</Text>
        </View>
        <Badge key={view.phase} label={PHASE_LABEL[view.phase]} tone={view.phase === 'overrun' || view.phase === 'done' ? 'danger' : view.phase === 'protected' ? 'warning' : 'success'} />
      </View>

      <Text accessibilityLabel={`Time remaining ${clock}`} style={[styles.clock, view.overrunSeconds > 0 && { color: theme.colors.danger }]}>{clock}</Text>
      <Bar value={view.progress * 100} max={100} color={view.overrunSeconds > 0 ? theme.colors.danger : view.phase === 'protected' ? theme.colors.gold : theme.colors.brand} label="Speech progress" />

      <View style={styles.metaRow}>
        <Badge label={view.poiWindow === 'open' ? 'POIs open' : view.poiWindow === 'none' ? 'No POIs' : 'POIs closed'} tone={view.poiWindow === 'open' ? 'success' : 'muted'} />
        <Badge label={timer.running ? 'running' : 'paused'} tone={timer.running ? 'navy' : 'muted'} />
        {segment.protectedTimeSeconds > 0 && <Badge label={`${segment.protectedTimeSeconds}s protected`} tone="warning" />}
        {Math.abs(drift) > 1000 && <Badge label={`wall-clock drift ${Math.round(drift / 1000)}s ignored`} tone="warning" />}
      </View>

      <View style={styles.controls}>
        <Button label={timer.running ? 'Pause' : view.overrunSeconds > 0 ? 'Stop' : 'Start'} onPress={() => commit(timer.running ? pauseTimer(timer) : startTimer(timer))} />
        <Button label="Reset" kind="quiet" onPress={() => commit(resetTimer(timer))} />
      </View>
      <View style={styles.controls}>
        <Button label="‹ Prev" kind="quiet" onPress={() => commit(previousSegment(timer))} />
        <Button label="+15s" kind="secondary" onPress={() => commit(addTime(timer, 15))} />
        <Button label="Next ›" kind="quiet" onPress={() => commit(nextSegment(timer))} />
      </View>
    </Card>

    <Card title="Bell cues" badge={<Badge label={haptics ? 'haptics on' : 'silent'} tone={haptics ? 'success' : 'muted'} />}>
      <View style={ui.row}>
        <Text style={ui.rowLabel}>Haptic bell patterns</Text>
        <Switch value={haptics} onValueChange={setHaptics} accessibilityLabel="Haptic bell cues" trackColor={{ true: theme.colors.brand, false: theme.colors.line }} />
      </View>
      <Text style={ui.rowLabel}>1:00 POIs open · 6:00 POIs close · 7:00 time · 7:15 grace. Each threshold has a distinct Android vibration pattern and an audio chime; the screen is kept awake while the timer is open.</Text>
      <View style={styles.bellLog}>
        {timer.bells.length === 0
          ? <Text style={ui.rowLabel}>No bells yet this round.</Text>
          : [...timer.bells].slice(-6).reverse().map((bell, index) => <View key={`${bell.at}-${index}`} style={styles.bellRow}>
            <Badge label={BELL_LABELS[bell.kind] ?? bell.kind} tone={bell.kind === 'time' || bell.kind === 'grace' ? 'danger' : bell.kind === 'protected-end' ? 'warning' : 'success'} />
            <Text style={ui.rowLabel}>{new Date(bell.at).toLocaleTimeString()}</Text>
          </View>)}
      </View>
    </Card>

    <Card title="Segments">
      {timer.segments.map((row, index) => <View key={`${row.name}-${index}`} style={ui.row}>
        <Text style={[ui.rowLabel, index === timer.segmentIndex && { color: theme.colors.ink, fontWeight: '700' }]}>{index + 1}. {row.name}</Text>
        <Text style={ui.rowValue}>{Math.round(row.durationSeconds / 60)} min</Text>
      </View>)}
    </Card>
  </Screen>;
}

const styles = StyleSheet.create({
  chipRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  segmentHead: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', gap: 8 },
  segmentName: { fontSize: theme.type.title, fontWeight: '700', color: theme.colors.ink },
  clock: { fontSize: 64, fontWeight: '800', textAlign: 'center', color: theme.colors.ink, fontVariant: ['tabular-nums'], letterSpacing: -2, paddingVertical: 4 },
  metaRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  controls: { flexDirection: 'row', gap: 8, flexWrap: 'wrap' },
  bellLog: { gap: 6 },
  bellRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
});
