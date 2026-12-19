// Persistent guest identity on the client: the HttpOnly cookie carries the
// session, and these credentials let a guest resume if cookies are cleared.
// The device fingerprint is a coarse, non-identifying hash: the server hashes
// it again with its own secret salt before storing anything.

const STORAGE_KEY = 'verdict-guest-credentials';

export type GuestCredentials = { id: string; secret: string };

export function readGuestCredentials(): GuestCredentials | null {
  try {
    const parsed = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null') as Partial<GuestCredentials> | null;
    return parsed && typeof parsed.id === 'string' && typeof parsed.secret === 'string' && parsed.id && parsed.secret
      ? { id: parsed.id, secret: parsed.secret }
      : null;
  } catch {
    return null;
  }
}

export function saveGuestCredentials(credentials: GuestCredentials): void {
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(credentials)); } catch { /* storage blocked */ }
}

export function clearGuestCredentials(): void {
  try { localStorage.removeItem(STORAGE_KEY); } catch { /* storage blocked */ }
}

export function deviceFingerprint(): string {
  const nav = typeof navigator === 'undefined' ? undefined : navigator as Navigator & { deviceMemory?: number; platform?: string };
  const parts = [
    nav?.userAgent ?? '',
    nav?.language ?? '',
    nav?.platform ?? '',
    typeof screen === 'undefined' ? '' : `${screen.width}x${screen.height}x${screen.colorDepth}`,
    Intl.DateTimeFormat().resolvedOptions().timeZone ?? '',
    String(nav?.hardwareConcurrency ?? ''),
    String(nav?.deviceMemory ?? ''),
  ];
  const text = parts.join('|');
  let hash = 2166136261;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return `fp-${(hash >>> 0).toString(16)}`;
}
