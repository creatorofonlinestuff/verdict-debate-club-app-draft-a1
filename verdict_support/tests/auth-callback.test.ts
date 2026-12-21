import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readOAuthCallback, resolveOAuthRole, stripOAuthErrorParams } from '../src/lib/auth/callback.ts';
import { probeOAuthProvider, providerEnabledFromSettings } from '../src/lib/auth/oauth-health.ts';

test('an unsupported provider becomes calm fallback copy', () => {
  const callback = readOAuthCallback('http://localhost:3000/?error=unsupported_provider&error_description=Unsupported%20provider%20google');
  assert.match(callback.error ?? '', /not enabled/);
  assert.doesNotMatch(callback.error ?? '', /unsupported_provider|Unsupported provider google/i);
  assert.equal(callback.errorCode, 'unsupported_provider');
});

test('validation_failed never leaks raw provider JSON', () => {
  const callback = readOAuthCallback('http://localhost:3000/?error=validation_failed&error_description=%7B%22code%22%3A400%2C%22msg%22%3A%22invalid%22%7D');
  assert.match(callback.error ?? '', /could not complete/);
  assert.doesNotMatch(callback.error ?? '', /\{"code"|400|invalid/);
});

test('network errors point back to a usable route', () => {
  const callback = readOAuthCallback('http://localhost:3000/?error=server_error&error_description=fetch%20failed');
  assert.match(callback.error ?? '', /reach the sign-in service/);
});

test('recovery signals are read from both query and hash', () => {
  assert.equal(readOAuthCallback('http://localhost:3000/?type=recovery&code=abc').recovery, true);
  assert.equal(readOAuthCallback('http://localhost:3000/#type=recovery&access_token=abc').recovery, true);
  assert.equal(readOAuthCallback('http://localhost:3000/').recovery, false);
});

test('a PKCE callback keeps its code while errors are stripped', () => {
  const cleaned = stripOAuthErrorParams('http://localhost:3000/?code=browser-code&error=validation_failed&error_description=bad#type=recovery');
  const parsed = new URL(cleaned);
  assert.equal(parsed.searchParams.get('code'), 'browser-code');
  assert.equal(parsed.searchParams.has('error'), false);
  assert.equal(parsed.searchParams.has('error_description'), false);
  assert.equal(parsed.hash, '#type=recovery');
});

test('hash errors are stripped without losing a valid token', () => {
  const cleaned = stripOAuthErrorParams('http://localhost:3000/#access_token=token&error=server_error&error_code=500');
  const parsed = new URL(cleaned);
  assert.equal(parsed.hash, '#access_token=token');
});

test('without a pending choice the restored profile wins', () => {
  assert.deepEqual(resolveOAuthRole(null, 'mentor'), { role: 'mentor', mismatch: false, source: 'profile' });
  assert.deepEqual(resolveOAuthRole(undefined, 'club_admin'), { role: 'club_admin', mismatch: false, source: 'profile' });
});

test('a matching pending role hydrates cleanly', () => {
  assert.deepEqual(resolveOAuthRole('student', 'student'), { role: 'student', mismatch: false, source: 'pending' });
  assert.deepEqual(resolveOAuthRole('club_admin', 'club_admin'), { role: 'club_admin', mismatch: false, source: 'pending' });
});

test('a mismatched pending role is reported instead of silently switching', () => {
  assert.deepEqual(resolveOAuthRole('mentor', 'student'), { role: 'mentor', mismatch: true, source: 'pending' });
  assert.deepEqual(resolveOAuthRole('club_admin', 'mentor'), { role: 'club_admin', mismatch: true, source: 'pending' });
});

test('malformed roles collapse to the student profile', () => {
  assert.deepEqual(resolveOAuthRole('judge', 'nonsense'), { role: 'student', mismatch: false, source: 'profile' });
});

test('provider settings are parsed defensively', () => {
  assert.equal(providerEnabledFromSettings({ external: { google: true } }, 'google'), true);
  assert.equal(providerEnabledFromSettings({ external: { google: false } }, 'google'), false);
  assert.equal(providerEnabledFromSettings({ external: { azure: { enabled: true } } }, 'azure'), true);
  assert.equal(providerEnabledFromSettings({ external: {} }, 'google'), null);
  assert.equal(providerEnabledFromSettings(null, 'google'), null);
});

test('provider preflight distinguishes disabled from unreachable', async () => {
  const calls: { url: string; headers: Record<string, string> }[] = [];
  const fetcher = (async (url: string, init: { headers: Record<string, string> }) => {
    calls.push({ url, headers: init.headers });
    return { ok: true, json: async () => ({ external: { google: false } }) };
  }) as unknown as typeof fetch;
  assert.equal(await probeOAuthProvider('google', { url: 'https://demo.supabase.co/', anonKey: 'public-anon' }, fetcher), false);
  assert.equal(calls[0].url, 'https://demo.supabase.co/auth/v1/settings');
  assert.equal(calls[0].headers.apikey, 'public-anon');
  assert.equal(await probeOAuthProvider('google', { url: '', anonKey: '' }, fetcher), null);
  const broken = (async () => { throw new Error('offline'); }) as unknown as typeof fetch;
  assert.equal(await probeOAuthProvider('google', { url: 'https://demo.supabase.co', anonKey: 'public-anon' }, broken), null);
});
