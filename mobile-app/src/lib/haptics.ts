// Haptic bell cues with a web fallback.
//
// A debate bell is information, not decoration: protected time ending, the
// one-minute warning, time and grace each get a distinct pattern so a speaker
// can hear/feel the phase without looking at the phone. Devices without a
// haptics engine degrade to silence, never to an exception.

import { Platform } from 'react-native';
import * as Haptics from 'expo-haptics';
import type { BellKind } from './timer';

const PATTERNS: Record<BellKind, number[]> = {
  'protected-end': [40, 60, 40],
  'one-minute': [70],
  time: [120, 80, 120],
  grace: [200],
  'poi-open': [25, 40, 25],
  'poi-closed': [25],
};

type VibratingNavigator = { vibrate?: (pattern: number | number[]) => boolean };

export async function ringBell(kind: BellKind): Promise<void> {
  const pattern = PATTERNS[kind] ?? [40];
  if (Platform.OS === 'web') {
    try {
      (globalThis as unknown as { navigator?: VibratingNavigator }).navigator?.vibrate?.(pattern);
    } catch {
      // no vibration API: stay silent
    }
    return;
  }
  try {
    if (kind === 'time' || kind === 'grace') {
      await Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning);
    } else if (kind === 'protected-end') {
      await Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    } else if (kind === 'one-minute') {
      await Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Heavy);
    } else {
      await Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    }
  } catch {
    // tablets and simulators without a haptics engine
  }
}

export async function tapFeedback(): Promise<void> {
  if (Platform.OS === 'web') return;
  try {
    await Haptics.selectionAsync();
  } catch {
    // ignore
  }
}
