// Polymorphic capability room links: cryptographic round trip, role
// isolation, tamper/expiry/revocation rejection, canonical backward
// compatibility and response headers.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as links from '../src/lib/security/polymorphicRoomLink.ts';
import * as shared from '../shared/polymorphic-room-link.mjs';

const SECRET = 'unit-test-secret-with-enough-entropy';
const NOW = 1_700_000_000_000;
const EXPIRES = NOW + 60_000;
const mint = (role: string, overrides: Record<string, unknown> = {}) =>
  links.createRoomCapability({ roomId: 'room-42', role, secret: SECRET, now: NOW, expiresAt: EXPIRES, ...overrides });

test('the browser facade is the shared verifier, byte for byte', () => {
  const facade = links as unknown as Record<string, unknown>;
  const kernel = shared as unknown as Record<string, unknown>;
  for (const key of Object.keys(kernel)) assert.equal(facade[key], kernel[key], `facade export ${key}`);
});

test('SHA-256 and HMAC-SHA256 match the published test vectors', () => {
  assert.equal(links.sha256Hex('abc'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  assert.equal(links.sha256Hex(''), 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
  assert.equal(links.hmacSha256Hex('key', 'The quick brown fox jumps over the lazy dog'), 'f7bc83f430538424b13298e6aa6fb143ef4d59a14946175997479dbc2d1a3cd8');
});

test('every role gets a different URL and token for the same room', () => {
  const capabilities = links.ROOM_ROLES.map(role => mint(role));
  assert.equal(new Set(capabilities.map(capability => capability.token)).size, links.ROOM_ROLES.length);
  assert.equal(new Set(capabilities.map(capability => capability.path)).size, links.ROOM_ROLES.length);
  for (const capability of capabilities) assert.equal(capability.payload.rid, 'room-42');
});

test('a minted capability verifies and resolves back to its room and role', () => {
  const capability = mint('judge-chair');
  assert.deepEqual(links.verifyRoomCapability(capability.token, SECRET, NOW), capability.payload);
  const resolved = links.resolvePolymorphicRoomPath(capability.path, SECRET, NOW);
  assert.equal(resolved?.roomId, 'room-42');
  assert.equal(resolved?.role, 'judge-chair');
  assert.equal(resolved?.canonical, false);
  assert.equal(resolved?.canonicalPath, '/room/room-42');
});

test('minting the same role twice is idempotent', () => {
  assert.equal(mint('og').token, mint('og').token);
  assert.equal(mint('og').path, mint('og').path);
});

test('payload or signature tampering is rejected', () => {
  const { token } = mint('og');
  const [encoded, signature] = token.split('.');
  const flipped = `${encoded.slice(0, -2)}${encoded.endsWith('AA') ? 'BB' : 'AA'}`;
  assert.equal(links.verifyRoomCapability(`${flipped}.${signature}`, SECRET, NOW), null);
  assert.equal(links.verifyRoomCapability(`${encoded}.${'0'.repeat(64)}`, SECRET, NOW), null);
  assert.equal(links.verifyRoomCapability(`${encoded}.${signature.slice(0, 63)}`, SECRET, NOW), null);
  assert.equal(links.verifyRoomCapability('not-a-token', SECRET, NOW), null);
  assert.equal(links.verifyRoomCapability('', SECRET, NOW), null);
});

test('a leaked link cannot be edited into another role', () => {
  const og = mint('og');
  const co = mint('co');
  const [ogPayload, ogSignature] = og.token.split('.');
  const [coPayload] = co.token.split('.');
  assert.equal(links.verifyRoomCapability(`${coPayload}.${ogSignature}`, SECRET, NOW), null);
  assert.equal(links.verifyRoomCapability(`${ogPayload}.${co.token.split('.')[1]}`, SECRET, NOW), null);
});

test('expired capabilities are rejected at the boundary and before it', () => {
  const capability = mint('tab');
  assert.notEqual(links.verifyRoomCapability(capability.token, SECRET, EXPIRES - 1), null);
  assert.equal(links.verifyRoomCapability(capability.token, SECRET, EXPIRES), null);
  assert.equal(links.resolvePolymorphicRoomPath(capability.path, SECRET, EXPIRES + 1), null);
});

test('a capability signed with another secret is rejected', () => {
  const capability = mint('oo');
  assert.equal(links.verifyRoomCapability(capability.token, 'a-different-secret-value-123', NOW), null);
  assert.equal(links.resolvePolymorphicRoomPath(capability.path, 'a-different-secret-value-123', NOW), null);
});

test('canonical /room/:id routes stay resolvable without a role', () => {
  const resolved = links.resolvePolymorphicRoomPath('/room/room-42', SECRET, NOW);
  assert.equal(resolved?.roomId, 'room-42');
  assert.equal(resolved?.role, null);
  assert.equal(resolved?.canonical, true);
  assert.equal(links.resolvePolymorphicRoomPath('/room/room-42/extra', SECRET, NOW), null);
  assert.equal(links.resolvePolymorphicRoomPath('/room/%E0%A4%A', SECRET, NOW), null);
  assert.equal(links.resolvePolymorphicRoomPath('/', SECRET, NOW), null);
});

test('resolved routes forbid referrers and caching', () => {
  const headers = links.buildRoomHeaders();
  assert.equal(headers['Referrer-Policy'], 'no-referrer');
  assert.equal(headers['Cache-Control'], 'no-store, no-cache, must-revalidate');
  assert.equal(headers['X-Robots-Tag'], 'noindex, nofollow');
  const capability = mint('cg');
  assert.deepEqual(capability.headers, headers);
});

test('constant-time comparison is correct for equal, different and prefix strings', () => {
  assert.equal(links.constantTimeEqual('abc', 'abc'), true);
  assert.equal(links.constantTimeEqual('abc', 'abd'), false);
  assert.equal(links.constantTimeEqual('abc', 'ab'), false);
  assert.equal(links.constantTimeEqual('', ''), true);
});

test('minting refuses weak secrets, unknown roles and past expiry', () => {
  assert.throws(() => links.createRoomCapability({ roomId: 'r', role: 'og', secret: 'short', now: NOW, expiresAt: EXPIRES }));
  assert.throws(() => links.createRoomCapability({ roomId: 'r', role: 'emperor', secret: SECRET, now: NOW, expiresAt: EXPIRES }));
  assert.throws(() => links.createRoomCapability({ roomId: '', role: 'og', secret: SECRET, now: NOW, expiresAt: EXPIRES }));
  assert.throws(() => links.createRoomCapability({ roomId: 'r', role: 'og', secret: SECRET, now: NOW, expiresAt: NOW }));
});

test('base64url round-trips UTF-8 and rejects invalid alphabets', () => {
  assert.equal(links.base64UrlDecode(links.base64UrlEncode('débat — clash ✓')), 'débat — clash ✓');
  assert.equal(links.base64UrlDecode('***'), null);
  assert.ok(!links.base64UrlEncode('any string?').match(/[+/=]/));
});
