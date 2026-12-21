// Supabase Management API sync for the Google OAuth provider.
//
// `supabase/config.toml` declares the provider with `env(...)` references, but
// the hosted project only learns about it after a push. When a shell has
// SUPABASE_ACCESS_TOKEN + GOOGLE_CLIENT_ID + GOOGLE_CLIENT_SECRET, the
// Management API can be patched directly. Otherwise we print a copy-paste
// command that references the variables - never their values - so no secret
// ever lands in a tracked file, a log or this repository.

export type GoogleOAuthEnv = {
  accessToken?: string | null;
  clientId?: string | null;
  clientSecret?: string | null;
  projectRef?: string | null;
};

/** Extract the project ref from a Supabase URL (public, not a secret). */
export function projectRefFromUrl(url: unknown): string | null {
  const match = String(url ?? '').match(/https?:\/\/([a-z0-9-]+)\.supabase\.co/i);
  return match?.[1] ?? null;
}

/** Names (never values) of the shell variables still missing for a push. */
export function missingGoogleOAuthEnv(env: GoogleOAuthEnv): string[] {
  const missing: string[] = [];
  if (!env.accessToken) missing.push('SUPABASE_ACCESS_TOKEN');
  if (!env.clientId) missing.push('GOOGLE_CLIENT_ID');
  if (!env.clientSecret) missing.push('GOOGLE_CLIENT_SECRET');
  if (!env.projectRef) missing.push('SUPABASE_PROJECT_REF (or VITE_SUPABASE_URL)');
  return missing;
}

export function managementAuthConfigUrl(projectRef: string): string {
  return `https://api.supabase.com/v1/projects/${encodeURIComponent(projectRef)}/config/auth`;
}

/** Management API auth payload; null when the provider credentials are absent. */
export function googleAuthConfigPayload(env: Pick<GoogleOAuthEnv, 'clientId' | 'clientSecret'>): Record<string, unknown> | null {
  if (!env.clientId || !env.clientSecret) return null;
  return {
    external_google_enabled: true,
    external_google_client_id: env.clientId,
    external_google_secret: env.clientSecret,
  };
}

/**
 * One-line curl fallback. Every credential stays a shell reference, so the
 * command is safe to print and paste into a terminal that already has them.
 */
export function googleOAuthActivationCommand(projectRef = '$SUPABASE_PROJECT_REF'): string {
  return `curl -sS -X PATCH "https://api.supabase.com/v1/projects/${projectRef}/config/auth" -H "Authorization: Bearer $SUPABASE_ACCESS_TOKEN" -H "Content-Type: application/json" -d "{\\"external_google_enabled\\":true,\\"external_google_client_id\\":\\"$GOOGLE_CLIENT_ID\\",\\"external_google_secret\\":\\"$GOOGLE_CLIENT_SECRET\\"}"`;
}
