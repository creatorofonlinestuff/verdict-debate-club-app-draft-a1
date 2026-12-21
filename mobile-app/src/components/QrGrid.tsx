// QR modules rendered natively: one square per module, no SVG/camera dependency.

import { View } from 'react-native';
import { qrMatrix } from '../lib/room';
import { theme } from '../theme';

export function QrGrid({ text, size = 168 }: { text: string; size?: number }) {
  const matrix = qrMatrix(text);
  if (!matrix) return null;
  const cell = size / matrix.size;
  return <View
    accessibilityLabel={`QR code for ${text}`}
    style={{ width: size, height: size, backgroundColor: '#fff', padding: 0, alignSelf: 'center' }}
  >
    {Array.from({ length: matrix.size }, (_, row) => (
      <View key={row} style={{ flexDirection: 'row', height: cell }}>
        {Array.from({ length: matrix.size }, (_, column) => (
          <View key={column} style={{ width: cell, height: cell, backgroundColor: matrix.cells[row * matrix.size + column] ? theme.colors.ink : '#fff' }} />
        ))}
      </View>
    ))}
  </View>;
}
