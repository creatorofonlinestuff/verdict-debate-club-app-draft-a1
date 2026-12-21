// OAuth callback and role-hydration helpers.
//
// Provider errors arrive in both the query string (PKCE) and the hash
// (implicit). They are normalised through `friendlyAuthError` before any copy
// reaches the login screen, and the raw provider parameters are stripped from
// the address bar so a refresh cannot replay the failure.

import { friendlyAuthError } from './auth-policy';
import { isChamberRole, type ChamberRole } from './chamber-theme';

export type OAuthCallbackState = {
  error: string | null;
  errorCode: string | null;
  code: string | null;
  recovery: boolean;
};

function callbackParams(url: string): { query: URLSearchParams; hash: URLSearchParams } {
  try {
    const parsed = new URL(url, 'http://localhost');
    return {
      query: parsed.searchParams,
      hash: new URLSearchParams(parsed.hash.replace(/^#/, '')),
    };
  } catch {
    return { query: new URLSearchParams(), hash: new URLSearchParams() };
  }
}

export function readOAuthCallback(url: string): OAuthCallbackState {
  const { query, hash } = callbackParams(url);
  const errorCode = query.get('error') ?? hash.get('error');
  const errorDescription = query.get('error_description') ?? hash.get('error_description') ?? '';
  const recovery = query.get('type') === 'recovery' || hash.get('type') === 'recovery';
  return {
    error: errorCode ? friendlyAuthError({ code: errorCode, message: errorDescription || errorCode }) : null,
    errorCode,
    code: query.get('code') ?? hash.get('code'),
    recovery,
  };
}

/** Remove provider error fields from both URL parts while preserving a PKCE code. */
export function stripOAuthErrorParams(href: string): string {
  try {
    const parsed = new URL(href, 'http://localhost');
    for (const key of ['error', 'error_description', 'error_code', 'error_uri']) {
      parsed.searchParams.delete(key);
    }
    if (parsed.hash) {
      const hash = new URLSearchParams(parsed.hash.replace(/^#/, ''));
      for (const key of ['error', 'error_description', 'error_code', 'error_uri']) hash.delete(key);
      parsed.hash = hash.toString() ? `#${hash.toString()}` : '';
    }
    return parsed.toString();
  } catch {
    return href;
  }
}

export type RoleHydration = {
  role: ChamberRole;
  mismatch: boolean;
  source: 'pending' | 'profile';
};

/**
 * Reconcile the role chosen before an OAuth redirect with the role stored on
 * the returning profile. With no pending choice, the profile wins - a restored
 * mentor session should never be silently signed out as a student.
 */
export function resolveOAuthRole(pending: unknown, profileRole: unknown): RoleHydration {
  const profile = isChamberRole(profileRole) ? profileRole : 'student';
  if (!isChamberRole(pending)) return { role: profile, mismatch: false, source: 'profile' };
  return { role: pending, mismatch: pending !== profile, source: 'pending' };
}
