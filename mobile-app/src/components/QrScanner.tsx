// Camera QR scanner for tournament room cards.
//
// expo-camera exposes the Android camera through CameraView. A scan is
// delivered once (the handler is detached after the first payload), the join
// screen parses it with the pure `parseRoomQr`, and everything the QR carried
// (round id, motion text, aliases, timer anchor) is available offline.

import { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { CameraView, useCameraPermissions } from 'expo-camera';
import { Badge, Button, styles as ui } from './ui';
import { theme } from '../theme';

export function QrScanner({ onScan }: { onScan: (value: string) => void }) {
  const [permission, requestPermission] = useCameraPermissions();
  const [armed, setArmed] = useState(false);
  const [handled, setHandled] = useState<string | null>(null);

  if (!armed) {
    return <Button label="Scan tournament QR with camera" kind="secondary" onPress={() => setArmed(true)} />;
  }
  if (!permission) {
    return <Text style={ui.rowLabel}>Checking camera permission…</Text>;
  }
  if (!permission.granted) {
    return <View style={styles.permission}>
      <Text style={ui.rowLabel}>Camera access is needed to scan the room QR. Nothing is recorded or uploaded.</Text>
      <Button label="Allow camera" onPress={() => { void requestPermission(); }} />
    </View>;
  }
  return <View style={styles.frame}>
    <View style={styles.head}>
      <Text style={ui.rowLabel}>Point the camera at the tournament QR</Text>
      <Badge label="QR" tone="navy" />
    </View>
    <CameraView
      style={styles.camera}
      facing="back"
      barcodeScannerSettings={{ barcodeTypes: ['qr'] }}
      onBarcodeScanned={handled ? undefined : ({ data }) => {
        setHandled(data);
        onScan(data);
      }}
    />
    {handled && <Text style={ui.rowLabel} numberOfLines={2}>Scanned: {handled}</Text>}
    <Button label={handled ? 'Scan another' : 'Hide camera'} kind="quiet" onPress={() => { setHandled(null); if (handled) setArmed(false); }} />
  </View>;
}

const styles = StyleSheet.create({
  frame: { gap: 8 },
  head: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8 },
  camera: { height: 240, borderRadius: theme.radius.md, overflow: 'hidden', backgroundColor: '#000' },
  permission: { gap: 8 },
});
