// Google OAuth (PKCE) start, interception and callback completion.
//
// Supabase's /authorize endpoint answers with a raw JSON error page when a
// provider is disabled or the redirect URL is not allow-listed. The browser
// renders that page before any app code can run, so the failure is intercepted
// *before* navigation: `signInWithOAuth` is asked for its URL
// (`skipBrowserRedirect`) and that URL is probed with a manual redirect. Only a
// redirect/OK response is allowed to leave the app; anything else becomes a
// calm message for the shadcn Alert with its email / magic-link / offline
// fallbacks.
//
// The callback is a dedicated route (/auth/callback): supabase-js is told not
// to auto-detect the session there (see lib/supabase.ts) and
// `completeOAuthCallback` exchanges the PKCE code exactly once.
import type { SupabaseClient } from '@supabase/supabase-js';
import { friendlyAuthError } from './policy';
import { readOAuthCallback } from './callback';
import { probeOAuthProvider } from './oauth-health';

export const OAUTH_CALLBACK_PATH = '/auth/callback';

/** The subset of Supabase auth used here; tests inject a fake. */
export type AuthPort = Pick<SupabaseClient['auth'], 'signInWithOAuth' | 'exchangeCodeForSession' | 'getSession'>;

export type OAuthProviderName = 'google' | 'azure';

/** Absolute callback URL registered in Supabase Auth -> URL Configuration. */
export function oauthRedirectUrl(origin: string): string {
  const base = String(origin ?? '').replace(/\/+$/, '');
  return `${base}${OAUTH_CALLBACK_PATH}`;
}

/**
 * Google-specific authorization parameters: `offline` asks for a refresh
 * token, `consent` makes Google return it on repeat sign-ins too.
 */
export function googleOAuthOptions(origin: string): {
  redirectTo: string;
  queryParams: Record<string, string>;
} {
  return {
    redirectTo: oauthRedirectUrl(origin),
    queryParams: { access_type: 'offline', prompt: 'consent' },
  };
}

export function isOAuthCallbackPath(pathname: unknown): boolean {
  const path = String(pathname ?? '').replace(/\/+$/, '') || '/';
  return path === OAUTH_CALLBACK_PATH;
}

/**
 * supabase-js normally consumes the URL fragment/query itself. On the
 * dedicated callback route our handler owns the PKCE exchange, so automatic
 * detection is disabled there to avoid a double exchange of the same code.
 */
export function shouldAutoDetectSession(pathname: unknown): boolean {
  return !isOAuthCallbackPath(pathname);
}

export type AuthorizeProbe =
  | { ok: true }
  | { ok: false; code: string; message: string };

/** Pull a provider error code/message out of a JSON or plain-text error page. */
export function providerErrorFromBody(body: string, status = 0): { code: string; message: string } {
  const text = String(body ?? '').trim();
  let code = status ? `http_${status}` : 'oauth/unreadable';
  let message = text;
  try {
    const parsed: unknown = JSON.parse(text);
    if (parsed && typeof parsed === 'object') {
      const record = parsed as Record<string, unknown>;
      code = String(record.error_code ?? record.code ?? code);
      message = String(record.msg ?? record.message ?? record.error_description ?? '');
    }
  } catch {
    // Not JSON: keep the plain-text page as the message.
  }
  return { code, message };
}

/**
 * Decide whether an authorize response may be navigated to. A redirect is the
 * healthy answer (manual cross-origin redirects surface as an opaque type with
 * status 0). A 4xx body is mapped through `friendlyAuthError`, so raw JSON
 * never reaches a learner.
 */
export function classifyAuthorizeResponse(status: number, body: string, type?: string): AuthorizeProbe {
  if (type === 'opaqueredirect' || status === 0) return { ok: true };
  if (status >= 200 && status < 400) return { ok: true };
  const { code, message } = providerErrorFromBody(body, status);
  return { ok: false, code, message: friendlyAuthError({ code, message }) };
}

/** Probe the authorize URL without following it. */
export async function inspectAuthorizeUrl(url: string, fetcher: typeof fetch = fetch): Promise<AuthorizeProbe> {
  if (!url) {
    return { ok: false, code: 'oauth/empty-url', message: friendlyAuthError({ code: 'oauth/empty-url', message: 'authorize url missing' }) };
  }
  try {
    const response = await fetcher(url, { method: 'GET', redirect: 'manual', credentials: 'omit' });
    const body = response.status >= 400 ? await response.text().catch(() => '') : '';
    return classifyAuthorizeResponse(response.status, body, response.type);
  } catch {
    // The probe was unreadable (CORS or offline). Stay on the calm fallback
    // rather than risk landing on a provider error page.
    return { ok: false, code: 'oauth/unreadable', message: friendlyAuthError({ code: 'oauth/unreadable', message: 'fetch failed' }) };
  }
}

export type StartOAuthResult = { redirected: true } | { redirected: false; error: string };

/**
 * Starts a provider redirect only after the provider is known to be enabled
 * and its authorize URL answers with a redirect. `navigate`, `fetcher`, the
 * public `settings` coordinates and the final `redirectTo` are injectable for
 * tests; the mobile shell overrides `redirectTo` with its custom URL scheme.
 */
export async function startOAuthFlow(
  port: AuthPort,
  provider: OAuthProviderName,
  origin: string,
  options: { navigate?: (url: string) => void; fetcher?: typeof fetch; settings?: { url: string; anonKey: string }; redirectTo?: string } = {},
): Promise<StartOAuthResult> {
  const navigate = options.navigate ?? ((url: string) => window.location.assign(url));
  const fetcher = options.fetcher ?? fetch;
  if (options.settings) {
    // Public Auth settings first: a disabled provider is answered with a
    // clean 200, so the common case never triggers a 400 in the console.
    const available = await probeOAuthProvider(provider, options.settings, fetcher);
    if (available === false) {
      return { redirected: false, error: friendlyAuthError({ code: `${provider}_provider_disabled`, message: 'provider is not enabled' }) };
    }
  }
  const oauthOptions = provider === 'google'
    ? { ...googleOAuthOptions(origin), ...(options.redirectTo ? { redirectTo: options.redirectTo } : {}) }
    : { redirectTo: options.redirectTo ?? oauthRedirectUrl(origin) };
  let result: Awaited<ReturnType<AuthPort['signInWithOAuth']>>;
  try {
    result = await port.signInWithOAuth({
      provider,
      options: { ...oauthOptions, skipBrowserRedirect: true },
    });
  } catch (error) {
    return { redirected: false, error: friendlyAuthError(error) };
  }
  if (result.error) return { redirected: false, error: friendlyAuthError(result.error) };
  const url = result.data?.url;
  if (!url) {
    return { redirected: false, error: friendlyAuthError({ code: 'oauth/empty-url', message: 'authorize url missing' }) };
  }
  const probe = await inspectAuthorizeUrl(url, fetcher);
  if (!probe.ok) return { redirected: false, error: probe.message };
  navigate(url);
  return { redirected: true };
}

export type OAuthCallbackOutcome = {
  error: string | null;
  recovery: boolean;
  /** True when this handler exchanged the PKCE code itself. */
  exchanged: boolean;
  session: unknown | null;
};

/**
 * Completes /auth/callback: sanitises provider errors, exchanges the PKCE code
 * once and hands the session back to App, which then reconciles the pending
 * role (lib/auth/callback.ts `resolveOAuthRole`).
 */
export async function completeOAuthCallback(port: AuthPort, href: string): Promise<OAuthCallbackOutcome> {
  const state = readOAuthCallback(href);
  if (state.error) return { error: state.error, recovery: state.recovery, exchanged: false, session: null };
  if (state.recovery) return { error: null, recovery: true, exchanged: false, session: null };
  if (!state.code) {
    // Implicit flow (hash tokens) is consumed by supabase-js itself.
    const { data } = await port.getSession();
    return { error: null, recovery: false, exchanged: false, session: data?.session ?? null };
  }
  const { data, error } = await port.exchangeCodeForSession(state.code);
  if (error) {
    // The code may already have been consumed (another tab, or auto-detection
    // before this handler existed); a live session means sign-in succeeded.
    const { data: current } = await port.getSession();
    if (current?.session) return { error: null, recovery: false, exchanged: false, session: current.session };
    return { error: friendlyAuthError(error), recovery: false, exchanged: false, session: null };
  }
  return { error: null, recovery: false, exchanged: true, session: data?.session ?? null };
}
