import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  completeMobileCallback, isMobileCallbackUrl, MOBILE_CALLBACK_URL,
  nativePlatformHint, oauthRedirectFor,
} from '../src/lib/auth/mobile.ts';
import { startOAuthFlow, type AuthPort } from '../src/lib/auth/oauth.ts';

const authPort = (overrides: Record<string, unknown> = {}): AuthPort => ({
  signInWithOAuth: async () => ({ data: { provider: 'google', url: 'https://demo.supabase.co/auth/v1/authorize?provider=google' }, error: null }),
  exchangeCodeForSession: async () => ({ data: { session: { access_token: 'mobile-session' } }, error: null }),
  getSession: async () => ({ data: { session: null } }),
  ...overrides,
}) as unknown as AuthPort;

test('the mobile redirect uses the app scheme and is allow-list shaped', () => {
  assert.equal(MOBILE_CALLBACK_URL, 'verdictsupport://auth/callback');
  assert.equal(oauthRedirectFor('http://localhost:5173', true), MOBILE_CALLBACK_URL);
  assert.equal(oauthRedirectFor('http://localhost:5173', false), 'http://localhost:5173/auth/callback');
});

test('native detection reads the injected Capacitor global defensively', () => {
  assert.equal(nativePlatformHint({ Capacitor: { isNativePlatform: () => true } }), true);
  assert.equal(nativePlatformHint({ Capacitor: { isNativePlatform: () => false } }), false);
  assert.equal(nativePlatformHint({ Capacitor: { isNativePlatform: () => { throw new Error('bridge gone'); } } }), false);
  assert.equal(nativePlatformHint({}), false);
  assert.equal(nativePlatformHint(null), false);
  assert.equal(nativePlatformHint('window'), false);
});

test('only app-scheme links are treated as auth returns', () => {
  assert.equal(isMobileCallbackUrl('verdictsupport://auth/callback?code=abc'), true);
  assert.equal(isMobileCallbackUrl('https://example.com/auth/callback?code=abc'), false);
  assert.equal(isMobileCallbackUrl('http://localhost:5173/auth/callback'), false);
  assert.equal(isMobileCallbackUrl(undefined), false);
});

test('a mobile deep link exchanges its PKCE code', async () => {
  const codes: string[] = [];
  const port = authPort({
    exchangeCodeForSession: async (code: string) => {
      codes.push(code);
      return { data: { session: { access_token: 'deep-link-session' } }, error: null };
    },
  });
  const outcome = await completeMobileCallback(port, 'verdictsupport://auth/callback?code=mobile-code');
  assert.equal(outcome.handled, true);
  assert.equal(outcome.error, null);
  assert.deepEqual(outcome.session, { access_token: 'deep-link-session' });
  assert.deepEqual(codes, ['mobile-code']);
});

test('a non-app link is ignored without touching the auth client', async () => {
  let called = false;
  const port = authPort({ exchangeCodeForSession: async () => { called = true; return { data: { session: null }, error: null }; } });
  const outcome = await completeMobileCallback(port, 'https://example.com/other');
  assert.equal(outcome.handled, false);
  assert.equal(called, false);
});

test('a mobile provider error is sanitised', async () => {
  const outcome = await completeMobileCallback(authPort(), 'verdictsupport://auth/callback?error=validation_failed&error_description=%7B%22code%22%3A400%7D');
  assert.equal(outcome.handled, true);
  assert.ok(outcome.error);
  assert.doesNotMatch(outcome.error ?? '', /\{"code"|validation_failed/i);
});

test('the native redirect override reaches signInWithOAuth', async () => {
  const requested: unknown[] = [];
  const port = authPort({
    signInWithOAuth: async (input: unknown) => {
      requested.push(input);
      return { data: { provider: 'google', url: 'https://demo.supabase.co/auth/v1/authorize?provider=google' }, error: null };
    },
  });
  const navigated: string[] = [];
  const result = await startOAuthFlow(port, 'google', 'https://localhost', {
    redirectTo: MOBILE_CALLBACK_URL,
    navigate: url => navigated.push(url),
    fetcher: (async () => ({ status: 302, type: 'opaqueredirect', text: async () => '' })) as unknown as typeof fetch,
  });
  assert.deepEqual(result, { redirected: true });
  assert.equal(navigated.length, 1);
  const input = requested[0] as { options: { redirectTo?: string; queryParams?: Record<string, string> } };
  assert.equal(input.options.redirectTo, MOBILE_CALLBACK_URL);
  assert.deepEqual(input.options.queryParams, { access_type: 'offline', prompt: 'consent' });
});
