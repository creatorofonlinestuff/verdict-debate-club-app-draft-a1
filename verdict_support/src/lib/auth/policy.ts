// Pure, framework-free auth policy helpers.
//
// Everything in this module is deterministic and side-effect free so it can be
// unit-tested in Node (tests/auth.test.ts) and shared by the browser client,
// the Firebase bridge, and (by mirroring the same rules) the local server.
// Keep MIN_PASSWORD_LENGTH in sync with server.mjs and the Supabase project
// setting (Authentication -> Passwords). Login never checks strength — only
// sign-up and password updates do — so existing accounts keep working.

export const MIN_PASSWORD_LENGTH = 8;
export const MAX_PASSWORD_LENGTH = 200;
export const MIN_DISPLAY_NAME_LENGTH = 2;
export const MAX_DISPLAY_NAME_LENGTH = 80;

// Deliberately small deny-list: catches the passwords users most often pick
// without pretending to be a breach corpus. Supabase/Firebase additionally
// enforce their own (configurable) leaked-password checks server-side.
const COMMON_PASSWORDS = new Set([
  'password', 'password1', 'password123', 'passw0rd', 'letmein', 'qwerty',
  'qwerty123', '12345678', '123456789', '1234567890', '11111111', '00000000',
  'abcdefgh', 'football', 'baseball', 'iloveyou', 'monkey', 'dragon',
  'sunshine', 'princess', 'welcome', 'welcome123', 'admin123', 'changeme',
  'school123', 'debate123', 'verdict123',
]);

// Pragmatic address check (not full RFC 5322): one @, no spaces, a dot in the
// domain, and sane length limits. The real confirmation is the email provider
// delivering a link, and Supabase/Firebase reject undeliverable domains.
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function normalizeEmail(value: unknown): string {
  return typeof value === 'string' ? value.trim().toLowerCase() : '';
}

export function sanitizeDisplayName(value: unknown): string {
  return (typeof value === 'string' ? value : '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_DISPLAY_NAME_LENGTH);
}

/** Returns a user-facing problem, or null when the address looks usable. */
export function validateEmailAddress(value: unknown): string | null {
  const email = normalizeEmail(value);
  if (!email) return 'Enter your email address.';
  if (email.length > 254) return 'That email address is too long.';
  if (!EMAIL_PATTERN.test(email)) return 'Enter a valid email address, like you@example.com.';
  return null;
}

export type PasswordStrength = {
  /** 0 (unusable) .. 4 (strong). Only meaningful together with `ok`. */
  score: 0 | 1 | 2 | 3 | 4;
  label: string;
  ok: boolean;
  checks: {
    longEnough: boolean;
    longer: boolean;
    mixedCase: boolean;
    hasDigit: boolean;
    hasSymbol: boolean;
    notCommon: boolean;
    notRepeated: boolean;
  };
};

export function passwordStrength(password: string): PasswordStrength {
  const value = typeof password === 'string' ? password : '';
  const lower = value.toLowerCase();
  const checks = {
    longEnough: value.length >= MIN_PASSWORD_LENGTH,
    longer: value.length >= 12,
    mixedCase: /[a-z]/.test(value) && /[A-Z]/.test(value),
    hasDigit: /\d/.test(value),
    hasSymbol: /[^A-Za-z0-9]/.test(value),
    notCommon: !COMMON_PASSWORDS.has(lower),
    // "aaaaaaaa" / "11111111" pass length but are trivially guessable.
    notRepeated: value.length > 0 && new Set(value).size > 1,
  };
  let score = 0;
  if (checks.longEnough) score += 1;
  if (checks.longer) score += 1;
  if ([checks.mixedCase, checks.hasDigit, checks.hasSymbol].filter(Boolean).length >= 2) score += 1;
  if (checks.longer && checks.mixedCase && (checks.hasDigit || checks.hasSymbol)) score += 1;
  if (!checks.longEnough || !checks.notRepeated) score = 0;
  else if (!checks.notCommon) score = Math.min(score, 1);
  const labels = ['Too weak', 'Weak', 'Fair', 'Good', 'Strong'] as const;
  return {
    score: score as PasswordStrength['score'],
    label: labels[score],
    ok: checks.longEnough && checks.notCommon && checks.notRepeated && value.length <= MAX_PASSWORD_LENGTH,
    checks,
  };
}

/** Returns a user-facing problem, or null when the password may be saved. */
export function validatePassword(password: unknown): string | null {
  const value = typeof password === 'string' ? password : '';
  if (!value) return 'Choose a password.';
  if (value.length < MIN_PASSWORD_LENGTH) {
    return `Use at least ${MIN_PASSWORD_LENGTH} characters.`;
  }
  if (value.length > MAX_PASSWORD_LENGTH) return 'That password is too long.';
  const strength = passwordStrength(value);
  if (!strength.checks.notRepeated) return 'That password is too repetitive to use.';
  if (!strength.checks.notCommon) {
    return 'That password is too common. Pick something harder to guess, like a short phrase with numbers and symbols.';
  }
  return null;
}

export type CredentialInput = {
  email: string;
  password?: string;
  confirmPassword?: string;
  displayName?: string;
  requireDisplayName?: boolean;
  requirePassword?: boolean;
};

/** Validates a whole form in one pass. Returns the first problem to show. */
export function validateCredentials(input: CredentialInput): string | null {
  if (input.requireDisplayName) {
    const name = sanitizeDisplayName(input.displayName);
    if (name.length < MIN_DISPLAY_NAME_LENGTH) {
      return `Enter your name (at least ${MIN_DISPLAY_NAME_LENGTH} characters) so mentors know what to call you.`;
    }
  }
  const emailProblem = validateEmailAddress(input.email);
  if (emailProblem) return emailProblem;
  // Strength is enforced only when *saving* a password (sign-up / reset).
  // Plain login passes requirePassword=false so older/weaker existing
  // passwords still sign in; the server re-checks on save.
  if (input.requirePassword) {
    const passwordProblem = validatePassword(input.password);
    if (passwordProblem) return passwordProblem;
  }
  if (input.confirmPassword !== undefined && input.confirmPassword !== input.password) {
    return 'Passwords do not match. Type the new password again to confirm it.';
  }
  return null;
}

function errorCodeOf(error: unknown): string {
  if (error && typeof error === 'object') {
    const record = error as { code?: unknown; name?: unknown; status?: unknown };
    if (typeof record.code === 'string' && record.code) return record.code;
  }
  return '';
}

function errorTextOf(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === 'string') return error;
  if (error && typeof error === 'object' && 'message' in error) {
    return String((error as { message?: unknown }).message ?? '');
  }
  return '';
}

/**
 * Maps provider errors (Supabase AuthError, FirebaseError, fetch failures)
 * to calm, actionable copy. Unknown errors collapse to a generic message so
 * raw provider vocabulary ("Invalid API key", status codes, stack-ish text)
 * never reaches learners. Known setup problems point at the docs instead.
 */
export function friendlyAuthError(error: unknown): string {
  const code = errorCodeOf(error).toLowerCase();
  const text = errorTextOf(error).toLowerCase();

  // User cancelled a popup / redirect round-trip.
  if (
    code.includes('auth/popup-closed-by-user') ||
    code.includes('auth/cancelled-popup-request') ||
    code.includes('auth/popup-blocked') ||
    text.includes('popup') && (text.includes('closed') || text.includes('cancel'))
  ) {
    return 'The sign-in window was closed before finishing. Try again when you are ready.';
  }
  if (code.includes('auth/account-exists-with-different-credential') || text.includes('different credential')) {
    return 'An account already exists for this email with a different sign-in method. Sign in with email and password first, then link this provider from your account settings.';
  }
  if (
    code.includes('auth/operation-not-allowed') ||
    code.includes('auth/provider') && text.includes('not enabled') ||
    text.includes('provider is not enabled') ||
    text.includes('unsupported provider') ||
    text.includes('error sending confirmation') && text.includes('provider')
  ) {
    return 'That sign-in method is not enabled for this project yet. An administrator must enable it in Supabase → Authentication → Providers and allow this deployment in Auth → URL Configuration. Use email and password, a magic link, or the offline demo meanwhile (see FIREBASE_SUPABASE_AUTH.md).';
  }
  if (
    code.includes('validation_failed') ||
    text.includes('validation_failed') ||
    text.includes('redirect_uri_mismatch') ||
    text.includes('invalid redirect') ||
    text.includes('oauth callback')
  ) {
    return 'The sign-in provider could not complete that request. Use email and password, a magic link, or the offline demo instead.';
  }
  if (code.includes('auth/invalid-api-key') || text.includes('invalid api key')) {
    return 'Sign-in is not configured correctly for this deployment. Use email and password, or ask an administrator to check the Firebase/Supabase settings.';
  }
  if (
    code.includes('auth/email-already-in-use') ||
    text.includes('already registered') ||
    text.includes('already exists') && text.includes('email') ||
    text.includes('user already') ||
    text.includes('already been registered')
  ) {
    return 'An account with this email already exists. Sign in instead — or use “Forgot password” if you need a fresh link.';
  }
  if (
    code.includes('auth/email-not-confirmed') ||
    code.includes('auth/invalid-email') && text.includes('confirm') ||
    text.includes('email not confirmed') ||
    text.includes('not confirmed')
  ) {
    return 'Confirm your email first. Check your inbox for the confirmation link, or resend it below.';
  }
  if (
    code.includes('auth/invalid-credential') ||
    code.includes('auth/wrong-password') ||
    code.includes('auth/user-not-found') ||
    text.includes('invalid login credentials') ||
    text.includes('invalid email or password')
  ) {
    return 'Email or password did not match. Check both and try again.';
  }
  if (
    code.includes('auth/weak-password') ||
    text.includes('password should be') ||
    text.includes('weak password') ||
    text.includes('password is too weak') ||
    text.includes('at least 6 characters') ||
    text.includes('pwned') ||
    text.includes('compromised')
  ) {
    return `Choose a stronger password: at least ${MIN_PASSWORD_LENGTH} characters, not a common or repeated one. A short phrase with numbers works well.`;
  }
  if (text.includes('new password should be different') || text.includes('same password')) {
    return 'Your new password must be different from your current one.';
  }
  if (
    code.includes('auth/too-many-requests') ||
    text.includes('rate limit') ||
    text.includes('too many requests') ||
    text.includes('too many attempts')
  ) {
    return 'Too many attempts. Wait a few minutes, then try again — or use a sign-in link sent to your email.';
  }
  if (
    code.includes('auth/expired-action-code') ||
    code.includes('auth/invalid-action-code') ||
    text.includes('otp_expired') ||
    text.includes('token has expired') ||
    text.includes('invalid or expired') ||
    text.includes('link has expired')
  ) {
    return 'That link has expired or was already used. Request a fresh one below.';
  }
  if (
    code.includes('auth/network-request-failed') ||
    text.includes('fetch failed') ||
    text.includes('network') ||
    text.includes('failed to fetch')
  ) {
    return 'Could not reach the sign-in service. Check your connection and try again.';
  }
  if (text.includes('invalid email')) {
    return 'Enter a valid email address, like you@example.com.';
  }
  if (text.includes('signups disabled') || text.includes('sign-up disabled') || text.includes('registration disabled')) {
    return 'New sign-ups are paused for this project. Ask your club organiser for an invitation.';
  }
  if (text.includes('session not found') || text.includes('no active session') || text.includes('auth session missing')) {
    return 'Your session has expired. Sign in again to continue.';
  }
  return 'Something went wrong while signing in. Please try again.';
}

/** True when the landing URL carries a Supabase password-recovery signal. */
export function isPasswordRecoveryRedirect(url: string): boolean {
  try {
    const parsed = new URL(url, 'http://localhost');
    if (parsed.searchParams.get('type') === 'recovery') return true;
    const hash = parsed.hash.startsWith('#') ? parsed.hash.slice(1) : parsed.hash;
    return new URLSearchParams(hash).get('type') === 'recovery';
  } catch {
    return false;
  }
}

/**
 * Redirect target for confirmation / recovery / magic-link emails.
 * Must match an allow-listed redirect URL in Supabase Auth settings and an
 * authorized domain in Firebase Auth; see FIREBASE_SUPABASE_AUTH.md.
 */
export function authRedirectUrl(origin?: string): string {
  const base = (origin ?? '').replace(/\/$/, '');
  // Root keeps the single-page app's existing allow-list entry valid
  // (http://localhost:5173, http://localhost:4173, the deployed origin).
  return base ? `${base}/` : '/';
}
