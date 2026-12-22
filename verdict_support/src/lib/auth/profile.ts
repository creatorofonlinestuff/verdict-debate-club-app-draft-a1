// First-login profile bootstrap. A brand-new auth user may have no `profiles`
// row yet (the handle_new_user trigger can lag, or the auth-hardening migration
// may not be deployed). The app must never sit on a loading screen forever:
// provision through the sanctioned RPC, read with a hard timeout, and fall back
// to a clearly provisional profile derived from the session.

import type { Profile } from '../supabase';
import { sanitizeDisplayName } from './policy';

export type ProfileFallback = {
  displayName?: string | null;
  role?: Profile['role'];
};

export type ProfileBootstrapDeps = {
  userId: string;
  /** Reads the canonical profile row (maybeSingle: null when it does not exist). */
  load: () => Promise<Profile | null>;
  /** The sanctioned self-provisioning call, normally ensure_my_profile(). */
  provision: () => PromiseLike<unknown>;
  fallback?: ProfileFallback;
  /** Per-step ceiling; clamped to 250ms..30s. */
  timeoutMs?: number;
};

export type ProfileBootstrapResult = {
  profile: Profile;
  /** True when the canonical row could not be read and the session fallback is in use. */
  degraded: boolean;
  reason: string | null;
};

const errorText = (error: unknown): string => error instanceof Error ? error.message : String(error ?? 'unknown error');

/** Reject after `timeoutMs` even if the underlying promise never settles. */
export function withTimeout<T>(work: PromiseLike<T>, timeoutMs: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${label} timed out after ${timeoutMs}ms`)), timeoutMs);
    Promise.resolve(work).then(
      value => { clearTimeout(timer); resolve(value); },
      error => { clearTimeout(timer); reject(error); },
    );
  });
}

const isProfile = (value: unknown): value is Profile => {
  if (!value || typeof value !== 'object') return false;
  const row = value as Record<string, unknown>;
  return typeof row.id === 'string' && row.id.length > 0;
};

/**
 * Provision, read, then fall back. Never throws: a signed-in learner always
 * gets a usable profile object, and `degraded` tells the UI to show a calm
 * "still syncing" note instead of a spinner or a sign-out.
 */
export async function bootstrapProfile(deps: ProfileBootstrapDeps): Promise<ProfileBootstrapResult> {
  const timeoutMs = Math.max(250, Math.min(30_000, Math.round(deps.timeoutMs ?? 5_000)));
  let reason: string | null = null;

  try {
    await withTimeout(deps.provision(), timeoutMs, 'Profile provisioning');
  } catch (error) {
    reason = errorText(error);
  }

  try {
    const loaded = await withTimeout(deps.load(), timeoutMs, 'Profile read');
    if (isProfile(loaded)) return { profile: loaded, degraded: false, reason };
  } catch (error) {
    reason = reason ?? errorText(error);
  }

  const role: Profile['role'] = deps.fallback?.role === 'mentor' || deps.fallback?.role === 'club_admin'
    ? deps.fallback.role
    : 'student';
  const profile: Profile = {
    id: deps.userId,
    display_name: sanitizeDisplayName(deps.fallback?.displayName ?? '') || 'Student',
    role,
    provisional: true,
  };
  return { profile, degraded: true, reason: reason ?? 'The profile row is not available yet.' };
}
