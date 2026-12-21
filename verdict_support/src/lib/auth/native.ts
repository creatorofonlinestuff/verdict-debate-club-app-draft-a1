// Capacitor bridge for the mobile OAuth return trip.
//
// This module is imported dynamically by App only when `nativePlatformHint`
// sees a Capacitor WebView, so @capacitor/* never enters the web entry chunk.

import { App } from '@capacitor/app';
import { Browser } from '@capacitor/browser';
import { Capacitor } from '@capacitor/core';

export function isNativeShell(): boolean {
  return Capacitor.isNativePlatform();
}

/** Google blocks embedded WebViews: open the authorize URL in the system browser. */
export async function openAuthBrowser(url: string): Promise<void> {
  await Browser.open({ url });
}

export async function closeAuthBrowser(): Promise<void> {
  try {
    await Browser.close();
  } catch {
    // Already closed by the user; nothing to do.
  }
}

export type AppUrlSubscription = { remove: () => Promise<void> };

/** Listen for `verdictsupport://auth/callback?code=...` returning to the app. */
export async function onAppUrlOpen(handler: (url: string) => void): Promise<AppUrlSubscription> {
  return App.addListener('appUrlOpen', event => handler(event.url));
}
