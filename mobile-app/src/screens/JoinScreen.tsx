import { useState } from 'react';
import { StyleSheet, Text, TextInput, View } from 'react-native';
import { Badge, Button, Card, Chip, Row, Screen, styles as ui } from '../components/ui';
import { QrGrid } from '../components/QrGrid';
import { QrScanner } from '../components/QrScanner';
import { joinPayload, normalizeRoomCode, roleLabel, type JoinRole } from '../lib/room';
import { hydrateRoom, parseRoomQr, type HydratedRoom } from '../lib/qr';
import { theme } from '../theme';

type Props = {
  code: string;
  role: JoinRole;
  onChangeCode: (code: string) => void;
  onChangeRole: (role: JoinRole) => void;
  onJoin: () => void;
};

const ROLES: JoinRole[] = ['debater', 'judge', 'organiser'];

export function JoinScreen({ code, role, onChangeCode, onChangeRole, onJoin }: Props) {
  const [hydrated, setHydrated] = useState<HydratedRoom | null>(null);
  const [scanError, setScanError] = useState<string | null>(null);
  const payload = joinPayload(hydrated?.code || code || 'DEMO-ROOM', role);

  const handleScan = (value: string): void => {
    const parsed = parseRoomQr(value);
    if (!parsed) {
      setScanError('That QR is not a Verdict room card.');
      return;
    }
    setScanError(null);
    setHydrated(hydrateRoom(parsed, role));
    onChangeCode(parsed.code);
    if (parsed.role) onChangeRole(parsed.role);
  };

  return <Screen title="Join the room" subtitle="Offline-first: the room code, timer and ballot drafts stay on this device while the network comes and goes.">
    <Card title="Room code" badge={<Badge label={roleLabel(role)} tone="brand" />}>
      <TextInput
        value={hydrated?.code || code}
        onChangeText={value => { setHydrated(null); onChangeCode(normalizeRoomCode(value)); }}
        placeholder="DEMO-ROOM"
        placeholderTextColor={theme.colors.muted}
        autoCapitalize="characters"
        autoCorrect={false}
        accessibilityLabel="Room code"
        style={styles.input}
      />
      <View style={styles.chips}>{ROLES.map(option => <Chip key={option} label={roleLabel(option)} active={role === option} onPress={() => onChangeRole(option)} />)}</View>
      <Button label={`Enter ${payload.code || 'the room'}`} onPress={onJoin} />
    </Card>

    <Card title="Scan to join" badge={<Badge label="Android camera · QR" tone="navy" />}>
      <QrScanner onScan={handleScan} />
      {scanError && <Text style={styles.error}>{scanError}</Text>}
      {hydrated && <View style={{ gap: 4 }}>
        <Row label="Round" value={hydrated.roundId || 'not in QR'} />
        <Row label="Motion" value={hydrated.motion || 'not in QR'} />
        <Row label="Aliases" value={hydrated.aliases.length ? hydrated.aliases.join(', ') : 'none'} />
        <Row label="Timer" value={hydrated.timer?.formatId ?? 'default'} />
        <Text style={ui.rowLabel}>Hydrated offline from the QR: aliases, motion text and the timer anchor are cached before any network call.</Text>
      </View>}
    </Card>

    <Card title="Share this room" badge={<Badge label="QR" tone="brand" />}>
      <QrGrid text={payload.url} />
      <Text style={styles.url} numberOfLines={1}>{payload.url}</Text>
      <Text style={ui.rowLabel}>Point another phone's camera here, or paste the link into the code field. Deep links use verdict://room/CODE and verdictsupport://arena/CODE.</Text>
    </Card>

    <Card title="What is cached offline">
      <Text style={ui.rowLabel}>• Timer state (monotonic anchor, survives backgrounding and clock jumps)</Text>
      <Text style={ui.rowLabel}>• Sealed ballots plus an idempotent outbox queue (SQLite, AsyncStorage fallback)</Text>
      <Text style={ui.rowLabel}>• Blind-round aliases and sealed mappings</Text>
      <Text style={ui.rowLabel}>• Swiss pairings, MFRM calibrations and clash graphs from the shared web core</Text>
    </Card>
  </Screen>;
}

const styles = StyleSheet.create({
  input: { borderWidth: 1, borderColor: theme.colors.line, borderRadius: theme.radius.md, paddingHorizontal: 12, paddingVertical: 11, fontSize: 20, letterSpacing: 3, fontWeight: '700', color: theme.colors.ink, backgroundColor: theme.colors.canvas },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  url: { fontSize: 11, color: theme.colors.muted, textAlign: 'center' },
  error: { color: theme.colors.danger, fontSize: theme.type.small },
});
