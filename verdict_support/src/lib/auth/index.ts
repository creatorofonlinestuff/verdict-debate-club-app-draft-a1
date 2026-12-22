// Unified cloud auth service: Supabase Auth (canonical) + Firebase social.
//
// Division of labour (see FIREBASE_SUPABASE_AUTH.md):
//   * Supabase Auth owns email/password, confirmation, recovery, magic links,
//     sessions and the `profiles` trigger. Row Level Security therefore
//     keeps working with zero policy changes for data access.
//   * Firebase Auth owns the Google/Microsoft popup experience when it is
//     configured. Its credential is bridged into Supabase with
//     `signInWithIdToken`; if the project audience rejects the token, we fall
//     back to Supabase's own OAuth redirect so the user still signs in.
//   * When neither is configured the app keeps using the local SQLite server
//     (server.mjs) — that path lives in App.tsx/local-api.ts, untouched here.
//
// All functions throw the provider error unchanged; callers map it with
// `friendlyAuthError` (lib/auth-policy.ts) before showing anything.
import type { Session, User } from '@supabase/supabase-js';
import { supabase, type Profile } from '../supabase';
import { firebaseConfigured, signInWithFirebaseSocial as signInWithFirebaseProvider, signOutFirebase, type FirebaseSocialProvider } from '../firebase';
import { authRedirectUrl, normalizeEmail, sanitizeDisplayName } from './policy';
import { googleOAuthOptions, oauthRedirectUrl } from './oauth';
import { MOBILE_CALLBACK_URL, nativePlatformHint } from './mobile';
import { bootstrapProfile, type ProfileBootstrapResult } from './profile';

export { firebaseConfigured };

/**
 * Where email links (confirmation, magic link, recovery) return. The native
 * shell uses its custom scheme so the link reopens the app; the web uses the
 * allow-listed origin root.
 */
function emailRedirectTarget(): string {
  if (nativePlatformHint(globalThis)) return MOBILE_CALLBACK_URL;
  return authRedirectUrl(window.location.origin);
}

function requireSupabase() {
  if (!supabase) {
    throw Object.assign(new Error('Cloud sign-in is not configured for this deployment.'), { code: 'auth/not-configured' });
  }
  return supabase;
}

export type SignUpResult = {
  user: User | null;
  session: Session | null;
  /** True when Supabase requires the confirmation email before a session exists. */
  needsConfirmation: boolean;
};

export async function signUpWithEmail(input: {
  email: string;
  password: string;
  displayName: string;
}): Promise<SignUpResult> {
  const client = requireSupabase();
  const displayName = sanitizeDisplayName(input.displayName);
  const { data, error } = await client.auth.signUp({
    email: normalizeEmail(input.email),
    password: input.password,
    options: {
      data: { display_name: displayName, full_name: displayName },
      // Lands the user back on this origin after confirmation; the URL must
      // be allow-listed in Supabase Auth -> URL Configuration.
      emailRedirectTo: emailRedirectTarget(),
    },
  });
  if (error) throw error;
  // When confirmation is disabled Supabase returns a session immediately and
  // the handle_new_user trigger has already created the profile from
  // user_metadata. Heal the display name in case metadata was stripped.
  if (data.session && data.user && displayName) {
    await client.from('profiles').update({ display_name: displayName }).eq('id', data.user.id)
      .then(() => undefined, () => undefined);
  }
  return { user: data.user, session: data.session, needsConfirmation: !data.session };
}

export async function signInWithEmail(input: { email: string; password: string }): Promise<Session> {
  const client = requireSupabase();
  const { data, error } = await client.auth.signInWithPassword({
    email: normalizeEmail(input.email),
    password: input.password,
  });
  if (error) throw error;
  return data.session;
}

/** Re-sends the sign-up confirmation email (Supabase `signup` type). */
export async function resendConfirmationEmail(email: string): Promise<void> {
  const client = requireSupabase();
  const { error } = await client.auth.resend({
    type: 'signup',
    email: normalizeEmail(email),
    options: { emailRedirectTo: emailRedirectTarget() },
  });
  if (error) throw error;
}

/**
 * Passwordless sign-in link. `shouldCreateUser: false` keeps this a pure
 * sign-in affordance on the login screen; sign-up stays on the register form.
 */
export async function sendSignInLink(email: string): Promise<void> {
  const client = requireSupabase();
  const { error } = await client.auth.signInWithOtp({
    email: normalizeEmail(email),
    options: {
      shouldCreateUser: false,
      emailRedirectTo: emailRedirectTarget(),
    },
  });
  if (error) throw error;
}

export async function requestPasswordReset(email: string): Promise<void> {
  const client = requireSupabase();
  const { error } = await client.auth.resetPasswordForEmail(normalizeEmail(email), {
    redirectTo: emailRedirectTarget(),
  });
  if (error) throw error;
}

export async function updatePassword(newPassword: string): Promise<void> {
  const client = requireSupabase();
  const { error } = await client.auth.updateUser({ password: newPassword });
  if (error) throw error;
}

/** Direct Supabase OAuth redirect (used when Firebase is not configured). */
export async function startOAuth(provider: 'google' | 'azure'): Promise<void> {
  const client = requireSupabase();
  const { error } = await client.auth.signInWithOAuth({
    provider,
    options: provider === 'google'
      ? googleOAuthOptions(window.location.origin)
      : { redirectTo: oauthRedirectUrl(window.location.origin), scopes: 'email' },
  });
  if (error) throw error;
}

export type FirebaseBridgeResult =
  | { bridged: true; session: Session; user: User }
  | { bridged: false; redirected: true };

/**
 * Firebase social sign-in bridged into a Supabase session.
 *
 * Path 1 (preferred): exchange the provider ID token Firebase returned via
 * Supabase `signInWithIdToken`. The handle_new_user trigger creates the
 * student profile on first sign-in, exactly like email sign-up.
 *
 * Path 2 (fallback): if the token's audience is not accepted by this
 * Supabase project (Firebase-issued clients differ from Supabase's own
 * OAuth client), fall back to Supabase's OAuth redirect. The user lands
 * back with a normal Supabase session; only the popup UX differs.
 */
export async function signInWithFirebaseSocial(provider: FirebaseSocialProvider): Promise<FirebaseBridgeResult> {
  const client = requireSupabase();
  const credential = await signInWithFirebaseProvider(provider);
  if (credential.idToken) {
    const { data, error } = await client.auth.signInWithIdToken({
      provider: credential.supabaseProvider,
      token: credential.idToken,
    });
    if (!error && data.session && data.user) {
      await rememberFirebaseUid(data.user.id, credential.firebaseUid);
      return { bridged: true, session: data.session, user: data.user };
    }
  }
  await startOAuth(credential.supabaseProvider);
  return { bridged: false, redirected: true };
}

/**
 * Records the Firebase uid on the profile when the auth-hardening migration
 * has been applied (column exists). Silently no-ops before that migration or
 * if policies reject the write — linkage is bookkeeping, never a gate.
 */
async function rememberFirebaseUid(userId: string, firebaseUid: string): Promise<void> {
  if (!supabase) return;
  await supabase.from('profiles').update({ firebase_uid: firebaseUid } as never).eq('id', userId)
    .then(() => undefined, () => undefined);
}

/**
 * Self-healing profile load: provisions through `ensure_my_profile` (the
 * sanctioned RPC, since clients cannot insert profiles under RLS), reads the
 * row with a hard timeout, and falls back to a provisional session profile.
 * It never leaves a first-time user on an infinite loading screen.
 */
export async function loadProfile(
  userId: string,
  fallback?: { displayName?: string | null; role?: Profile['role']; timeoutMs?: number },
): Promise<ProfileBootstrapResult> {
  const client = requireSupabase();
  return bootstrapProfile({
    userId,
    provision: () => client.rpc('ensure_my_profile'),
    load: async () => {
      const { data, error } = await client.from('profiles')
        .select('id, display_name, role')
        .eq('id', userId)
        .maybeSingle();
      if (error) throw error;
      return data as Profile | null;
    },
    fallback: { displayName: fallback?.displayName, role: fallback?.role },
    timeoutMs: fallback?.timeoutMs,
  });
}

export async function signOutEverywhere(): Promise<void> {
  await signOutFirebase();
  if (supabase) await supabase.auth.signOut();
}
