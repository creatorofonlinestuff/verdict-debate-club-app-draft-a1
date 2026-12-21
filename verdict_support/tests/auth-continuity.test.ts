import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  base64UrlDecode, base64UrlEncode, cacheCloudSession, mintOfflineToken, readCachedSession,
  resolveAuthTier, signSessionToken, verifySessionToken, type SessionCache, type SessionClaims,
} from '../src/lib/auth-continuity.ts';

const SECRET = 'device-secret-for-tests-0123456789';
const claims: SessionClaims = { sub: 'user-1', email: 'student@example.com', role: 'student', displayName: 'A Student' };

function memoryCache(): SessionCache & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return { data, read: key => data.get(key) ?? null, write: (key, value) => { data.set(key, value); } };
}

test('base64url round-trips arbitrary bytes', () => {
  const bytes = Uint8Array.from([0, 1, 2, 250, 251, 252, 253, 254, 255]);
  const encoded = base64UrlEncode(bytes);
  assert.match(encoded, /^[A-Za-z0-9_-]+$/);
  assert.deepEqual([...base64UrlDecode(encoded)!], [...bytes]);
  assert.equal(base64UrlDecode('a'), null, 'impossible length is rejected');
  assert.equal(base64UrlDecode('!!!!'), null, 'invalid characters are rejected');
});

test('signed session tokens verify, expire and reject tampering', () => {
  const token = signSessionToken(claims, SECRET, { tier: 'cache', ttlSeconds: 600, now: 1000 });
  const valid = verifySessionToken(token, SECRET, 1200);
  assert.equal(valid.valid, true);
  assert.equal(valid.payload?.sub, 'user-1');
  assert.equal(valid.payload?.tier, 'cache');

  const [header, body, signature] = token.split('.');
  const tampered = `${header}.${body.slice(0, -2)}AA.${signature}`;
  assert.equal(verifySessionToken(tampered, SECRET, 1200).reason, 'signature');
  assert.equal(verifySessionToken(token, 'another-secret-that-is-long', 1200).reason, 'signature');
  assert.equal(verifySessionToken(token, SECRET, 5000).reason, 'expired');
  assert.equal(verifySessionToken(token, SECRET, 500).reason, 'not-yet-valid');
  assert.equal(verifySessionToken('not-a-token', SECRET, 1200).reason, 'malformed');
  assert.throws(() => signSessionToken(claims, 'short'), /at least 16/);
});

test('the auth tier falls back from cloud to cache to offline', () => {
  const cache = memoryCache();
  assert.equal(resolveAuthTier({ cloudSession: claims, cache, secret: SECRET, now: 1000 }).tier, 'cloud');

  const cached = resolveAuthTier({ cloudSession: null, cache, secret: SECRET, now: 1000 });
  assert.equal(cached.tier, 'none');
  assert.equal(cached.claims, null);

  cacheCloudSession(cache, claims, SECRET, { now: 1000, ttlSeconds: 600 });
  const tier2 = resolveAuthTier({ cloudSession: null, cache, secret: SECRET, now: 1200 });
  assert.equal(tier2.tier, 'cache');
  assert.equal(tier2.claims?.sub, 'user-1');
  assert.equal(tier2.canPromote, true);
  assert.equal(tier2.readOnly, false);

  const expiredCache = resolveAuthTier({ cloudSession: null, cache, secret: SECRET, now: 5000 });
  assert.equal(expiredCache.tier, 'none');

  mintOfflineToken(cache, claims, SECRET, { now: 1000, ttlSeconds: 86400 });
  const tier3 = resolveAuthTier({ cloudSession: null, cache, secret: SECRET, now: 5000 });
  assert.equal(tier3.tier, 'offline');
  assert.equal(tier3.readOnly, true);
  assert.equal(readCachedSession(cache, SECRET, 5000).reason, 'expired');
});

test('a blocked storage API degrades to no session instead of throwing', () => {
  const hostile: SessionCache = { read: () => { throw new Error('SecurityError'); }, write: () => { throw new Error('QuotaExceeded'); } };
  const resolved = resolveAuthTier({ cloudSession: null, cache: hostile, secret: SECRET, now: 1000 });
  assert.equal(resolved.tier, 'none');
});
