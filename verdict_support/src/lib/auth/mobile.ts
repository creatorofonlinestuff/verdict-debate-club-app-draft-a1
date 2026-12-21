// Mobile (Capacitor) OAuth helpers.
//
// Google refuses embedded WebViews, so the native shell opens the system
// browser (Chrome Custom Tabs / SFSafariViewController) and comes back through
// a custom URL scheme. Everything in this module is pure and injectable; the
// Capacitor imports live in ./native.ts, which App loads lazily only when a
// native shell is detected - the web bundle never pays for the mobile bridge.

import { completeOAuthCallback, oauthRedirectUrl, type AuthPort, type OAuthCallbackOutcome } from './oauth';

export const MOBILE_URL_SCHEME = 'verdictsupport';
/** Must be allow-listed in Supabase Auth -> URL Configuration. */
export const MOBILE_CALLBACK_URL = `${MOBILE_URL_SCHEME}://auth/callback`;

export type NativeHintSource = { Capacitor?: { isNativePlatform?: () => boolean } } | null | undefined;

/** True inside a Capacitor WebView; false in a browser, PWA or tests. */
export function nativePlatformHint(candidate: unknown): boolean {
  if (!candidate || typeof candidate !== 'object') return false;
  const capacitor = (candidate as NativeHintSource)?.Capacitor;
  if (!capacitor || typeof capacitor.isNativePlatform !== 'function') return false;
  try {
    return capacitor.isNativePlatform.call(capacitor) === true;
  } catch {
    return false;
  }
}

/** Redirect target for the OAuth round-trip: custom scheme on native, web otherwise. */
export function oauthRedirectFor(origin: string, native: boolean): string {
  return native ? MOBILE_CALLBACK_URL : oauthRedirectUrl(origin);
}

export function isMobileCallbackUrl(url: unknown): boolean {
  return String(url ?? '').startsWith(`${MOBILE_URL_SCHEME}://auth/callback`);
}

export type MobileLinkOutcome = OAuthCallbackOutcome & { handled: boolean };

/**
 * Exchange the PKCE code delivered by the system browser. Links that do not
 * belong to the app scheme are ignored, so register this handler freely.
 */
export async function completeMobileCallback(port: AuthPort, url: string): Promise<MobileLinkOutcome> {
  if (!isMobileCallbackUrl(url)) {
    return { handled: false, error: null, recovery: false, exchanged: false, session: null };
  }
  return { handled: true, ...await completeOAuthCallback(port, url) };
}
