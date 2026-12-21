import { useEffect, useState } from 'react';
import { Platform, Pressable, SafeAreaView, ScrollView, StyleSheet, Text, View } from 'react-native';
import { StatusBar } from 'expo-status-bar';
import { JoinScreen } from './src/screens/JoinScreen';
import { TimerScreen } from './src/screens/TimerScreen';
import { BallotScreen } from './src/screens/BallotScreen';
import { AdjudicateScreen } from './src/screens/AdjudicateScreen';
import { SwissScreen } from './src/screens/SwissScreen';
import { MfrmScreen } from './src/screens/MfrmScreen';
import { ClashScreen } from './src/screens/ClashScreen';
import { FairnessScreen } from './src/screens/FairnessScreen';
import { loadJson, saveJson } from './src/lib/storage';
import type { JoinRole } from './src/lib/room';
import { theme } from './src/theme';

type Tab = 'join' | 'timer' | 'ballot' | 'judge' | 'swiss' | 'mfrm' | 'clash' | 'fairness';

const TABS: { id: Tab; label: string; glyph: string }[] = [
  { id: 'join', label: 'Join', glyph: '⌂' },
  { id: 'timer', label: 'Timer', glyph: '◷' },
  { id: 'ballot', label: 'Ballot', glyph: '✎' },
  { id: 'judge', label: 'Adjudicate', glyph: '⚖' },
  { id: 'swiss', label: 'Swiss', glyph: '⇄' },
  { id: 'mfrm', label: 'MFRM', glyph: 'μ' },
  { id: 'clash', label: 'Clash', glyph: '⤳' },
  { id: 'fairness', label: 'Fairness', glyph: '✓' },
];

type RoomState = { code: string; role: JoinRole };

export default function App() {
  const [tab, setTab] = useState<Tab>('join');
  const [code, setCode] = useState('DEMO-ROOM');
  const [role, setRole] = useState<JoinRole>('judge');
  const [hydrated, setHydrated] = useState(false);

  useEffect(() => {
    void loadJson<RoomState>('verdict.room.v1', { code: 'DEMO-ROOM', role: 'judge' }).then(saved => {
      setCode(saved.code);
      setRole(saved.role);
      setHydrated(true);
    });
  }, []);

  useEffect(() => {
    if (hydrated) void saveJson('verdict.room.v1', { code, role });
  }, [hydrated, code, role]);

  return <SafeAreaView style={styles.safe}>
    <StatusBar style="dark" />
    <View style={styles.body}>
      {tab === 'join' && <JoinScreen code={code} role={role} onChangeCode={setCode} onChangeRole={setRole} onJoin={() => setTab('timer')} />}
      {tab === 'timer' && <TimerScreen />}
      {tab === 'ballot' && <BallotScreen roomCode={code} />}
      {tab === 'judge' && <AdjudicateScreen roomCode={code} />}
      {tab === 'swiss' && <SwissScreen />}
      {tab === 'mfrm' && <MfrmScreen />}
      {tab === 'clash' && <ClashScreen />}
      {tab === 'fairness' && <FairnessScreen />}
    </View>
    <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.tabBarScroll} contentContainerStyle={styles.tabBar} accessibilityRole="tablist">
      {TABS.map(item => <Pressable
        key={item.id}
        accessibilityRole="tab"
        accessibilityState={{ selected: tab === item.id }}
        onPress={() => setTab(item.id)}
        style={({ pressed }) => [styles.tab, pressed && { opacity: 0.6 }]}
      >
        <Text style={[styles.tabGlyph, tab === item.id && styles.tabActive]}>{item.glyph}</Text>
        <Text style={[styles.tabLabel, tab === item.id && styles.tabActive]}>{item.label}</Text>
      </Pressable>)}
    </ScrollView>
  </SafeAreaView>;
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: theme.colors.canvas, paddingTop: Platform.OS === 'android' ? 24 : 0 },
  body: { flex: 1 },
  tabBarScroll: { flexGrow: 0, borderTopWidth: 1, borderTopColor: theme.colors.line, backgroundColor: theme.colors.surface, paddingBottom: Platform.OS === 'ios' ? 18 : 8, paddingTop: 6 },
  tabBar: { paddingHorizontal: 8, gap: 6 },
  tab: { minWidth: 58, alignItems: 'center', gap: 2, paddingHorizontal: 4 },
  tabGlyph: { fontSize: 17, color: theme.colors.muted },
  tabLabel: { fontSize: 10, fontWeight: '700', color: theme.colors.muted },
  tabActive: { color: theme.colors.brand },
});
