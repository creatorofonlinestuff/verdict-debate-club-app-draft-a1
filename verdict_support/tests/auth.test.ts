import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  authRedirectUrl,
  friendlyAuthError,
  isPasswordRecoveryRedirect,
  normalizeEmail,
  passwordStrength,
  sanitizeDisplayName,
  validateCredentials,
  validateEmailAddress,
  validatePassword,
} from '../src/lib/auth-policy.ts';
import { parseFirebaseConfig } from '../src/lib/firebase.ts';

test('email normalisation and validation', () => {
  assert.equal(normalizeEmail('  Riley@Example.COM '), 'riley@example.com');
  assert.equal(normalizeEmail(undefined), '');
  assert.equal(validateEmailAddress('riley@example.com'), null);
  assert.match(validateEmailAddress('') ?? '', /Enter your email/);
  assert.match(validateEmailAddress('not-an-email') ?? '', /valid email/);
  assert.match(validateEmailAddress('riley@localhost') ?? '', /valid email/);
  assert.match(validateEmailAddress(`${'a'.repeat(250)}@example.com`) ?? '', /too long/);
});

test('password strength gates sign-up but scores sensibly', () => {
  assert.equal(passwordStrength('short').ok, false);
  assert.equal(passwordStrength('aaaaaaaa').ok, false);
  assert.equal(passwordStrength('password123').ok, false);
  assert.equal(passwordStrength('Correct-Horse-Battery-9').ok, true);
  assert.equal(passwordStrength('Correct-Horse-Battery-9').score, 4);
  assert.equal(passwordStrength('river debate stone').score >= 2, true);
  assert.match(validatePassword('password') ?? '', /too common/);
  assert.match(validatePassword('abc') ?? '', /at least 8/);
  assert.equal(validatePassword('A-longer-phrase-42'), null);
});

test('credential validation covers name, email, password and confirmation', () => {
  assert.match(
    validateCredentials({ email: 'a@b.co', password: 'Long-phrase-42', confirmPassword: 'Long-phrase-43' }) ?? '',
    /do not match/,
  );
  assert.match(
    validateCredentials({ email: 'a@b.co', password: 'Long-phrase-42', requireDisplayName: true, displayName: 'X' }) ?? '',
    /Enter your name/,
  );
  assert.equal(
    validateCredentials({
      email: 'a@b.co', password: 'Long-phrase-42', confirmPassword: 'Long-phrase-42',
      requireDisplayName: true, displayName: 'Riley Morgan',
    }),
    null,
  );
  // Login mode: no strength or confirmation requirements.
  assert.equal(validateCredentials({ email: 'a@b.co', password: 'x' }), null);
});

test('display names are whitespace-normalised and bounded', () => {
  assert.equal(sanitizeDisplayName('  Riley   Morgan  '), 'Riley Morgan');
  assert.equal(sanitizeDisplayName('x'.repeat(120)).length, 80);
});

test('provider errors map to learner-facing copy without leaking internals', () => {
  const cases: [unknown, RegExp][] = [
    [{ message: 'Invalid login credentials' }, /did not match/],
    [{ message: 'User already registered' }, /already exists/],
    [{ message: 'Email not confirmed' }, /Confirm your email/],
    [{ message: 'Password should be at least 6 characters.' }, /stronger password/],
    [{ message: 'Rate limit exceeded' }, /Too many attempts/],
    [{ code: 'auth/popup-closed-by-user', message: 'popup closed' }, /window was closed/],
    [{ code: 'auth/operation-not-allowed', message: 'operation not allowed' }, /not enabled/],
    [{ message: 'Token has expired or is invalid' }, /expired/],
    [new Error('fetch failed'), /reach the sign-in service/],
    [new Error('some internal stack-looking failure at supabase.co/auth/v1/signup?apikey=secret'), /Something went wrong/],
    [undefined, /Something went wrong/],
  ];
  for (const [error, pattern] of cases) {
    const message = friendlyAuthError(error);
    assert.match(message, pattern);
    assert.doesNotMatch(message, /apikey|stack|supabase\.co/);
  }
});

test('recovery redirects are detected in query and hash', () => {
  assert.equal(isPasswordRecoveryRedirect('http://localhost:5173/?type=recovery'), true);
  assert.equal(isPasswordRecoveryRedirect('http://localhost:5173/#access_token=x&type=recovery'), true);
  assert.equal(isPasswordRecoveryRedirect('http://localhost:5173/'), false);
  assert.equal(isPasswordRecoveryRedirect('not a url'), false);
});

test('auth redirect keeps the allow-listed origin root', () => {
  assert.equal(authRedirectUrl('http://localhost:5173/'), 'http://localhost:5173/');
  assert.equal(authRedirectUrl('https://app.example.test'), 'https://app.example.test/');
  assert.equal(authRedirectUrl(), '/');
});

test('firebase config parsing requires the full web config', () => {
  assert.equal(parseFirebaseConfig({}), null);
  assert.equal(parseFirebaseConfig({ VITE_FIREBASE_API_KEY: 'key' }), null);
  const config = parseFirebaseConfig({
    VITE_FIREBASE_API_KEY: 'key',
    VITE_FIREBASE_AUTH_DOMAIN: 'demo.firebaseapp.com',
    VITE_FIREBASE_PROJECT_ID: 'demo',
    VITE_FIREBASE_APP_ID: '1:2:web:3',
  });
  assert.deepEqual(config, {
    apiKey: 'key',
    authDomain: 'demo.firebaseapp.com',
    projectId: 'demo',
    appId: '1:2:web:3',
  });
  assert.equal(parseFirebaseConfig({ VITE_FIREBASE_API_KEY: ' ', VITE_FIREBASE_AUTH_DOMAIN: 'x', VITE_FIREBASE_PROJECT_ID: 'y', VITE_FIREBASE_APP_ID: 'z' }), null);
});
