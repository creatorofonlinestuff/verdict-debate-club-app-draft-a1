import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  classifyAuthorizeResponse, completeOAuthCallback, googleOAuthOptions, inspectAuthorizeUrl,
  isOAuthCallbackPath, oauthRedirectUrl, providerErrorFromBody, shouldAutoDetectSession, startOAuthFlow,
  type AuthPort,
} from '../src/lib/auth/oauth.ts';
import {
  googleAuthConfigPayload, googleOAuthActivationCommand, managementAuthConfigUrl,
  missingGoogleOAuthEnv, projectRefFromUrl,
} from '../src/lib/auth/management.ts';

type FakeResponse = { status: number; type?: string; text?: () => Promise<string> };
const fakeFetch = (response: FakeResponse | (() => Promise<never>)): typeof fetch => (async () => {
  if (typeof response === 'function') return response();
  return {
    status: response.status,
    type: response.type ?? 'basic',
    text: response.text ?? (async () => ''),
  };
}) as unknown as typeof fetch;

const authPort = (overrides: Record<string, unknown> = {}): AuthPort => ({
  signInWithOAuth: async () => ({ data: { provider: 'google', url: 'https://demo.supabase.co/auth/v1/authorize?provider=google' }, error: null }),
  exchangeCodeForSession: async () => ({ data: { session: { access_token: 'session-token' } }, error: null }),
  getSession: async () => ({ data: { session: null } }),
  ...overrides,
}) as unknown as AuthPort;

test('Google OAuth targets the dedicated PKCE callback with offline consent', () => {
  assert.equal(oauthRedirectUrl('http://localhost:5173/'), 'http://localhost:5173/auth/callback');
  assert.equal(oauthRedirectUrl('https://verdict.example'), 'https://verdict.example/auth/callback');
  assert.equal(oauthRedirectUrl('https://verdict-debate-lab.vercel.app'), 'https://verdict-debate-lab.vercel.app/auth/callback');
  assert.deepEqual(googleOAuthOptions('https://verdict.example/'), {
    redirectTo: 'https://verdict.example/auth/callback',
    queryParams: { access_type: 'offline', prompt: 'consent' },
  });
});

test('only the callback route owns the PKCE exchange', () => {
  assert.equal(isOAuthCallbackPath('/auth/callback'), true);
  assert.equal(isOAuthCallbackPath('/auth/callback/'), true);
  assert.equal(isOAuthCallbackPath('/arena/room-1'), false);
  assert.equal(isOAuthCallbackPath(''), false);
  assert.equal(shouldAutoDetectSession('/'), true);
  assert.equal(shouldAutoDetectSession('/auth/callback'), false);
});

test('authorize responses: redirects pass, provider errors become calm copy', () => {
  assert.deepEqual(classifyAuthorizeResponse(302, ''), { ok: true });
  assert.deepEqual(classifyAuthorizeResponse(0, '', 'opaqueredirect'), { ok: true });
  const disabled = classifyAuthorizeResponse(400, JSON.stringify({ code: 400, error_code: 'validation_failed', msg: 'Unsupported provider: provider is not enabled' }));
  assert.equal(disabled.ok, false);
  if (!disabled.ok) {
    assert.doesNotMatch(disabled.message, /\{"code"|validation_failed|Unsupported provider/i);
    assert.match(disabled.message, /not enabled|could not complete/i);
  }
  const server = classifyAuthorizeResponse(500, '<html>boom</html>');
  assert.equal(server.ok, false);
});

test('error bodies are parsed from JSON or plain text without leaking structure', () => {
  assert.deepEqual(providerErrorFromBody('{"error_code":"validation_failed","msg":"bad redirect"}'), { code: 'validation_failed', message: 'bad redirect' });
  assert.deepEqual(providerErrorFromBody('gateway down', 502), { code: 'http_502', message: 'gateway down' });
  assert.deepEqual(providerErrorFromBody(''), { code: 'oauth/unreadable', message: '' });
});

test('the authorize URL probe never follows the redirect', async () => {
  const calls: { url: string; init?: RequestInit }[] = [];
  const fetcher = (async (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    return { status: 302, type: 'opaqueredirect', text: async () => '' };
  }) as unknown as typeof fetch;
  assert.deepEqual(await inspectAuthorizeUrl('https://demo.supabase.co/auth/v1/authorize?provider=google', fetcher), { ok: true });
  assert.equal(calls[0].init?.redirect, 'manual');

  const rejected = await inspectAuthorizeUrl('https://demo.supabase.co/auth/v1/authorize', fakeFetch({ status: 400, text: async () => '{"error_code":"validation_failed","msg":"redirect not allowed"}' }));
  assert.equal(rejected.ok, false);

  const offline = await inspectAuthorizeUrl('https://demo.supabase.co/auth/v1/authorize', fakeFetch(async () => { throw new Error('cors'); }));
  assert.equal(offline.ok, false);
  if (!offline.ok) assert.match(offline.message, /reach the sign-in service|not enabled|could not complete/i);

  assert.equal((await inspectAuthorizeUrl('', fakeFetch({ status: 302 }))).ok, false);
});

test('startOAuthFlow navigates only after a healthy probe', async () => {
  const requested: unknown[] = [];
  const port = authPort({
    signInWithOAuth: async (input: unknown) => {
      requested.push(input);
      return { data: { provider: 'google', url: 'https://demo.supabase.co/auth/v1/authorize?provider=google' }, error: null };
    },
  });
  const navigated: string[] = [];
  const result = await startOAuthFlow(port, 'google', 'http://localhost:5173', {
    navigate: url => navigated.push(url),
    fetcher: fakeFetch({ status: 302, type: 'opaqueredirect' }),
  });
  assert.deepEqual(result, { redirected: true });
  assert.equal(navigated.length, 1);
  const input = requested[0] as { provider: string; options: { skipBrowserRedirect?: boolean; queryParams?: Record<string, string>; redirectTo?: string } };
  assert.equal(input.provider, 'google');
  assert.equal(input.options.skipBrowserRedirect, true);
  assert.deepEqual(input.options.queryParams, { access_type: 'offline', prompt: 'consent' });
  assert.equal(input.options.redirectTo, 'http://localhost:5173/auth/callback');
});

test('startOAuthFlow stays put when the authorize URL would render an error page', async () => {
  const navigated: string[] = [];
  const rejected = await startOAuthFlow(authPort(), 'google', 'http://localhost:5173', {
    navigate: url => navigated.push(url),
    fetcher: fakeFetch({ status: 400, text: async () => '{"error_code":"validation_failed","msg":"Unsupported provider"}' }),
  });
  assert.equal(rejected.redirected, false);
  if (!rejected.redirected) assert.doesNotMatch(rejected.error, /\{"|validation_failed|Unsupported provider/i);
  assert.equal(navigated.length, 0);

  const failedRequest = await startOAuthFlow(authPort({ signInWithOAuth: async () => ({ data: { provider: 'google', url: '' }, error: null }) }), 'google', 'http://localhost:5173', { navigate: url => navigated.push(url) });
  assert.equal(failedRequest.redirected, false);
  assert.equal(navigated.length, 0);

  const providerError = await startOAuthFlow(authPort({ signInWithOAuth: async () => ({ data: { provider: 'google', url: '' }, error: { code: 'validation_failed', message: 'bad' } }) }), 'google', 'http://localhost:5173', { navigate: url => navigated.push(url) });
  assert.equal(providerError.redirected, false);
});

test('a disabled provider is caught by the settings preflight without touching authorize', async () => {
  const calls: string[] = [];
  const fetcher = (async (url: string) => {
    calls.push(url);
    if (url.endsWith('/auth/v1/settings')) {
      return { ok: true, status: 200, json: async () => ({ external: { google: false } }) };
    }
    return { status: 400, type: 'basic', text: async () => '{"error_code":"validation_failed"}' };
  }) as unknown as typeof fetch;
  const navigated: string[] = [];
  const result = await startOAuthFlow(authPort(), 'google', 'http://localhost:5173', {
    navigate: url => navigated.push(url),
    fetcher,
    settings: { url: 'https://demo.supabase.co', anonKey: 'anon' },
  });
  assert.equal(result.redirected, false);
  assert.deepEqual(calls, ['https://demo.supabase.co/auth/v1/settings']);
  assert.equal(navigated.length, 0);
});

test('the callback exchanges the PKCE code exactly once', async () => {
  const codes: string[] = [];
  const port = authPort({
    exchangeCodeForSession: async (code: string) => {
      codes.push(code);
      return { data: { session: { access_token: 'fresh' } }, error: null };
    },
  });
  const outcome = await completeOAuthCallback(port, 'http://localhost:5173/auth/callback?code=pkce-code');
  assert.deepEqual(codes, ['pkce-code']);
  assert.equal(outcome.error, null);
  assert.equal(outcome.exchanged, true);
  assert.deepEqual(outcome.session, { access_token: 'fresh' });
});

test('a consumed code with a live session is not an error', async () => {
  const port = authPort({
    exchangeCodeForSession: async () => ({ data: { session: null }, error: { code: 'validation_failed', message: 'code already used' } }),
    getSession: async () => ({ data: { session: { access_token: 'restored' } } }),
  });
  const outcome = await completeOAuthCallback(port, 'http://localhost:5173/auth/callback?code=used');
  assert.equal(outcome.error, null);
  assert.deepEqual(outcome.session, { access_token: 'restored' });
});

test('callback provider errors are sanitised before they reach the UI', async () => {
  const port = authPort();
  const bad = await completeOAuthCallback(port, 'http://localhost:5173/auth/callback?error=validation_failed&error_description=%7B%22code%22%3A400%7D');
  assert.match(bad.error ?? '', /could not complete|not enabled/i);
  assert.doesNotMatch(bad.error ?? '', /\{"code"|validation_failed/i);
  assert.equal(bad.exchanged, false);

  const failed = await completeOAuthCallback(port, 'http://localhost:5173/auth/callback?code=abc');
  assert.equal(failed.error, null);

  const hashError = await completeOAuthCallback(port, 'http://localhost:5173/auth/callback#error=access_denied&error_description=The%20user%20denied%20the%20request');
  assert.ok(hashError.error);
  assert.doesNotMatch(hashError.error ?? '', /access_denied|error_description/i);
});

test('a failed exchange without a session becomes calm copy', async () => {
  const port = authPort({ exchangeCodeForSession: async () => ({ data: { session: null }, error: { code: 'validation_failed', message: 'bad verifier' } }) });
  const outcome = await completeOAuthCallback(port, 'http://localhost:5173/auth/callback?code=abc');
  assert.equal(outcome.exchanged, false);
  assert.ok(outcome.error);
  assert.doesNotMatch(outcome.error ?? '', /validation_failed|verifier/i);
});

test('recovery callbacks skip the exchange', async () => {
  let exchanged = false;
  const port = authPort({ exchangeCodeForSession: async () => { exchanged = true; return { data: { session: null }, error: null }; } });
  const outcome = await completeOAuthCallback(port, 'http://localhost:5173/auth/callback?type=recovery&code=abc');
  assert.equal(outcome.recovery, true);
  assert.equal(exchanged, false);
});

test('Management API helpers read public coordinates and name missing variables only', () => {
  assert.equal(projectRefFromUrl('https://lxrrvbdrhpfikbhmickj.supabase.co'), 'lxrrvbdrhpfikbhmickj');
  assert.equal(projectRefFromUrl('not a url'), null);
  assert.equal(managementAuthConfigUrl('abc123'), 'https://api.supabase.com/v1/projects/abc123/config/auth');
  assert.deepEqual(missingGoogleOAuthEnv({}), ['SUPABASE_ACCESS_TOKEN', 'GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET', 'SUPABASE_PROJECT_REF (or VITE_SUPABASE_URL)']);
  assert.deepEqual(missingGoogleOAuthEnv({ accessToken: 't', clientId: 'i', clientSecret: 's', projectRef: 'p' }), []);
});

test('the activation payload and fallback command never embed secret values', () => {
  assert.equal(googleAuthConfigPayload({ clientId: '', clientSecret: '' }), null);
  assert.deepEqual(googleAuthConfigPayload({ clientId: 'client-id', clientSecret: 'client-secret' }), {
    external_google_enabled: true,
    external_google_client_id: 'client-id',
    external_google_secret: 'client-secret',
  });
  const command = googleOAuthActivationCommand('demo-ref');
  assert.match(command, /external_google_enabled/);
  assert.match(command, /\$GOOGLE_CLIENT_ID/);
  assert.match(command, /\$GOOGLE_CLIENT_SECRET/);
  assert.match(command, /\$SUPABASE_ACCESS_TOKEN/);
  assert.match(command, /projects\/demo-ref\/config\/auth/);
  assert.doesNotMatch(command, /client-secret|actual-secret/i);
});
