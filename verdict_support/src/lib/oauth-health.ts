// Provider preflight for social sign-in.
//
// Supabase's authorize endpoint returns a raw 400 page when a provider is not
// enabled, before the app can handle a callback. Reading the public Auth
// settings first lets the login screen keep the person on a calm fallback
// instead. A failed probe returns null and never blocks sign-in.

export type OAuthProbeConfig = { url: string; anonKey: string };

function providerFlag(value: unknown): boolean | null {
  if (typeof value === 'boolean') return value;
  if (value && typeof value === 'object' && typeof (value as { enabled?: unknown }).enabled === 'boolean') {
    return (value as { enabled: boolean }).enabled;
  }
  return null;
}

export function providerEnabledFromSettings(settings: unknown, provider: string): boolean | null {
  if (!settings || typeof settings !== 'object') return null;
  const external = (settings as { external?: unknown }).external;
  if (!external || typeof external !== 'object') return null;
  return providerFlag((external as Record<string, unknown>)[provider]);
}

export async function probeOAuthProvider(
  provider: string,
  config: OAuthProbeConfig,
  fetcher: typeof fetch = fetch,
): Promise<boolean | null> {
  const base = String(config.url ?? '').replace(/\/+$/, '');
  if (!base || !config.anonKey) return null;
  try {
    const response = await fetcher(`${base}/auth/v1/settings`, {
      headers: { apikey: config.anonKey },
    });
    if (!response.ok) return null;
    return providerEnabledFromSettings(await response.json(), provider);
  } catch {
    return null;
  }
}
