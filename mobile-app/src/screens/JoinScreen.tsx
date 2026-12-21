import { StyleSheet, Text, TextInput, View } from 'react-native';
import { Badge, Button, Card, Chip, Screen, styles as ui } from '../components/ui';
import { QrGrid } from '../components/QrGrid';
import { joinPayload, normalizeRoomCode, roleLabel, type JoinRole } from '../lib/room';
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
  const payload = joinPayload(code || 'DEMO-ROOM', role);
  return <Screen title="Join the room" subtitle="Offline-first: the room code, timer and ballot drafts stay on this device while the network comes and goes.">
    <Card title="Room code" badge={<Badge label={roleLabel(role)} tone="brand" />}>
      <TextInput
        value={code}
        onChangeText={value => onChangeCode(normalizeRoomCode(value))}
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

    <Card title="Scan to join" badge={<Badge label="QR" tone="navy" />}>
      <QrGrid text={payload.url} />
      <Text style={styles.url} numberOfLines={1}>{payload.url}</Text>
      <Text style={ui.rowLabel}>Point another phone's camera here, or paste the link into the code field. Deep links use verdictsupport://arena/CODE.</Text>
    </Card>

    <Card title="What is cached offline">
      <Text style={ui.rowLabel}>• Timer state (wall-clock based, survives backgrounding)</Text>
      <Text style={ui.rowLabel}>• Ballot drafts and a submission outbox</Text>
      <Text style={ui.rowLabel}>• Blind-round aliases and sealed mappings</Text>
      <Text style={ui.rowLabel}>• Fairness receipts computed from the shared web core</Text>
    </Card>
  </Screen>;
}

const styles = StyleSheet.create({
  input: { borderWidth: 1, borderColor: theme.colors.line, borderRadius: theme.radius.md, paddingHorizontal: 12, paddingVertical: 11, fontSize: 20, letterSpacing: 3, fontWeight: '700', color: theme.colors.ink, backgroundColor: theme.colors.canvas },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  url: { fontSize: 11, color: theme.colors.muted, textAlign: 'center' },
});
