import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  ARGON2_DEFAULTS,
  AUTH_TAG_LENGTH,
  CryptoAuthenticationError,
  CryptoFormatError,
  IV_LENGTH,
  decryptAes256Gcm,
  deriveKey256,
  encryptAes256Gcm,
  hashPassword,
  openWithPassphrase,
  parseEncodedHash,
  parseEnvelope,
  randomBytes,
  sealWithPassphrase,
  serializeEnvelope,
  verifyPassword,
  type AesGcmEnvelope,
} from '../src/lib/crypto.ts';

const FAST = { memoryCost: 64, timeCost: 1, parallelism: 1 };

function flipFirstBit(bytes: Uint8Array): Uint8Array {
  const copy = bytes.slice();
  copy[0] ^= 0x01;
  return copy;
}

function flipLastBit(bytes: Uint8Array): Uint8Array {
  const copy = bytes.slice();
  copy[copy.length - 1] ^= 0x80;
  return copy;
}

function tamperedEnvelope(envelope: AesGcmEnvelope, field: 'salt' | 'iv' | 'authTag' | 'ciphertext'): AesGcmEnvelope {
  return { ...envelope, [field]: flipFirstBit(envelope[field]) };
}

function median(values: number[]): number {
  const sorted = values.slice().sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

test('password hashing defaults to OWASP Argon2id parameters with a 16-byte salt', async () => {
  const encoded = await hashPassword('Correct-Horse-Battery-9');
  assert.match(encoded, /^\$argon2id\$v=19\$m=65536,t=3,p=4\$/);
  const parsed = parseEncodedHash(encoded);
  assert.ok(parsed);
  assert.equal(parsed.memoryCost, ARGON2_DEFAULTS.memoryCost);
  assert.equal(parsed.timeCost, ARGON2_DEFAULTS.timeCost);
  assert.equal(parsed.parallelism, ARGON2_DEFAULTS.parallelism);
  assert.equal(parsed.salt.length, ARGON2_DEFAULTS.saltLength);
  assert.equal(parsed.hash.length, 32);
  assert.equal(await verifyPassword('Correct-Horse-Battery-9', encoded), true);
  assert.equal(await verifyPassword('Correct-Horse-Battery-8', encoded), false);
});

test('every password hash uses a unique random salt and never stores the plaintext', async () => {
  const [first, second] = await Promise.all([
    hashPassword('same-password', FAST),
    hashPassword('same-password', FAST),
  ]);
  assert.notEqual(first, second);
  assert.doesNotMatch(first, /same-password/);
  assert.notDeepEqual(parseEncodedHash(first)!.salt, parseEncodedHash(second)!.salt);
  assert.equal(await verifyPassword('same-password', first), true);
  assert.equal(await verifyPassword('same-password', second), true);
});

test('verifyPassword rejects wrong passwords, malformed hashes and empty input', async () => {
  const encoded = await hashPassword('right-password', FAST);
  assert.equal(await verifyPassword('wrong-password', encoded), false);
  assert.equal(await verifyPassword('', encoded), false);
  assert.equal(await verifyPassword('right-password', ''), false);
  assert.equal(await verifyPassword('right-password', 'not-an-argon2-hash'), false);
  assert.equal(await verifyPassword('right-password', '$argon2id$v=19$m=99999999,t=3,p=4$AAAA$AAAA'), false);
  const segments = encoded.split('$');
  segments[5] = (segments[5][0] === 'A' ? 'B' : 'A') + segments[5].slice(1);
  assert.equal(await verifyPassword('right-password', segments.join('$')), false);
});

test('hashPassword rejects empty passwords', async () => {
  await assert.rejects(() => hashPassword(''), TypeError);
});

test('deriveKey256 returns deterministic 32-byte keys bound to password and salt', async () => {
  const salt = randomBytes(16);
  const otherSalt = randomBytes(16);
  const key = await deriveKey256('vault-passphrase', salt, FAST);
  assert.equal(key.length, 32);
  assert.deepEqual(await deriveKey256('vault-passphrase', salt, FAST), key);
  assert.notDeepEqual(await deriveKey256('vault-passphrase', otherSalt, FAST), key);
  assert.notDeepEqual(await deriveKey256('other-passphrase', salt, FAST), key);
  await assert.rejects(() => deriveKey256('', salt, FAST), TypeError);
  await assert.rejects(() => deriveKey256('passphrase', new Uint8Array(4), FAST), TypeError);
});

test('AES-256-GCM round-trips with and without AAD', async () => {
  const key = await deriveKey256('vault-passphrase', randomBytes(16), FAST);
  const plain = await encryptAes256Gcm('private note', key);
  assert.equal(await decryptAes256Gcm(plain, key), 'private note');
  const bound = await encryptAes256Gcm('exam 42 answers', key, 'user:alice');
  assert.equal(await decryptAes256Gcm(bound, key, 'user:alice'), 'exam 42 answers');
  await assert.rejects(() => decryptAes256Gcm(bound, key, 'user:bob'), CryptoAuthenticationError);
  await assert.rejects(() => decryptAes256Gcm(bound, key), CryptoAuthenticationError);
  assert.equal(await decryptAes256Gcm(await encryptAes256Gcm('', key), key), '');
});

test('AES-256-GCM refuses weak, empty or wrongly sized keys', async () => {
  for (const length of [0, 1, 16, 24, 31, 33, 64]) {
    await assert.rejects(() => encryptAes256Gcm('x', new Uint8Array(length)), TypeError);
    await assert.rejects(() => decryptAes256Gcm({ version: 1, salt: new Uint8Array(0), iv: new Uint8Array(IV_LENGTH), authTag: new Uint8Array(AUTH_TAG_LENGTH), ciphertext: new Uint8Array(1) }, new Uint8Array(length)), TypeError);
  }
  await assert.rejects(() => encryptAes256Gcm('x', 'a'.repeat(32) as unknown as Uint8Array), TypeError);
  await assert.rejects(() => encryptAes256Gcm('x', null as unknown as Uint8Array), TypeError);
});

test('tampering with ciphertext, IV, salt, auth tag, version or AAD fails authentication with no plaintext', async () => {
  const key = await deriveKey256('vault-passphrase', randomBytes(16), FAST);
  const aad = 'user:alice:exam:42';
  const envelope = await encryptAes256Gcm('top secret answer', key, aad, randomBytes(16));
  assert.equal(await decryptAes256Gcm(envelope, key, aad), 'top secret answer');

  for (const field of ['salt', 'iv', 'authTag', 'ciphertext'] as const) {
    await assert.rejects(
      () => decryptAes256Gcm(tamperedEnvelope(envelope, field), key, aad),
      CryptoAuthenticationError,
      `${field} tampering must be detected`,
    );
  }

  await assert.rejects(
    () => decryptAes256Gcm({ ...envelope, authTag: flipLastBit(envelope.authTag) }, key, aad),
    CryptoAuthenticationError,
  );
  await assert.rejects(
    () => decryptAes256Gcm({ ...envelope, ciphertext: envelope.ciphertext.slice(0, -1) }, key, aad),
    CryptoAuthenticationError,
  );
  await assert.rejects(
    () => decryptAes256Gcm({ ...envelope, version: 2 as unknown as 1 }, key, aad),
    CryptoFormatError,
  );
  await assert.rejects(
    () => decryptAes256Gcm(envelope, key, `${aad}:tampered`),
    CryptoAuthenticationError,
  );
  const unrelatedKey = await deriveKey256('vault-passphrase', randomBytes(16), FAST);
  await assert.rejects(() => decryptAes256Gcm(envelope, unrelatedKey, aad), CryptoAuthenticationError);
});

test('ciphertexts cannot be swapped across users or exams', async () => {
  const salt = randomBytes(16);
  const aliceKey = await deriveKey256('shared-passphrase', salt, FAST);
  const bobKey = await deriveKey256('shared-passphrase', randomBytes(16), FAST);
  const aliceEnvelope = await encryptAes256Gcm('alice answer', aliceKey, 'user:alice', salt);
  await assert.rejects(() => decryptAes256Gcm(aliceEnvelope, aliceKey, 'user:bob'), CryptoAuthenticationError);
  await assert.rejects(() => decryptAes256Gcm(aliceEnvelope, bobKey, 'user:alice'), CryptoAuthenticationError);
  await assert.rejects(() => decryptAes256Gcm(aliceEnvelope, aliceKey, 'exam:other'), CryptoAuthenticationError);
});

test('identical plaintexts never produce identical IVs, ciphertexts or envelopes', async () => {
  const key = await deriveKey256('vault-passphrase', randomBytes(16), FAST);
  const envelopes = await Promise.all(Array.from({ length: 32 }, () => encryptAes256Gcm('the same note', key)));
  assert.equal(new Set(envelopes.map(envelope => Buffer.from(envelope.iv).toString('hex'))).size, envelopes.length);
  assert.equal(new Set(envelopes.map(envelope => Buffer.from(envelope.ciphertext).toString('hex'))).size, envelopes.length);
  assert.equal(new Set(envelopes.map(serializeEnvelope)).size, envelopes.length);
});

test('serialized envelopes round-trip and reject malformed payloads', async () => {
  const key = await deriveKey256('vault-passphrase', randomBytes(16), FAST);
  const envelope = await encryptAes256Gcm('round trip', key, 'context', randomBytes(16));
  assert.deepEqual(parseEnvelope(serializeEnvelope(envelope)), envelope);
  assert.equal(await decryptAes256Gcm(parseEnvelope(serializeEnvelope(envelope)), key, 'context'), 'round trip');

  assert.throws(() => parseEnvelope(''), CryptoFormatError);
  assert.throws(() => parseEnvelope('v2.AAAA.BBBB.CCCC.DDDD'), CryptoFormatError);
  assert.throws(() => parseEnvelope('v1.AAAA.BBBB.CCCC'), CryptoFormatError);
  assert.throws(() => parseEnvelope('v1.!!!!.BBBB.CCCC.DDDD'), CryptoFormatError);
  assert.throws(() => parseEnvelope(serializeEnvelope({ ...envelope, iv: randomBytes(8) })), CryptoFormatError);
  assert.throws(() => parseEnvelope(serializeEnvelope({ ...envelope, authTag: randomBytes(12) })), CryptoFormatError);
  assert.throws(() => parseEnvelope(serializeEnvelope({ ...envelope, salt: randomBytes(65) })), CryptoFormatError);
});

test('passphrase sealing embeds a fresh salt and binds the context', async () => {
  const sealed = await sealWithPassphrase('vault contents', 'correct horse', 'verdict-vault:alice', FAST);
  const envelope = parseEnvelope(sealed);
  assert.equal(envelope.salt.length, ARGON2_DEFAULTS.saltLength);
  assert.equal(envelope.iv.length, IV_LENGTH);
  assert.equal(envelope.authTag.length, AUTH_TAG_LENGTH);
  assert.equal(await openWithPassphrase(sealed, 'correct horse', 'verdict-vault:alice', FAST), 'vault contents');
  await assert.rejects(() => openWithPassphrase(sealed, 'wrong horse', 'verdict-vault:alice', FAST), CryptoAuthenticationError);
  await assert.rejects(() => openWithPassphrase(sealed, 'correct horse', 'verdict-vault:bob', FAST), CryptoAuthenticationError);
  const resealed = await sealWithPassphrase('vault contents', 'correct horse', 'verdict-vault:alice', FAST);
  assert.notEqual(resealed, sealed);
  assert.notDeepEqual(parseEnvelope(resealed).iv, envelope.iv);
});

test('password verification takes the same time whether the password matches or not', async () => {
  const cost = { memoryCost: 1024, timeCost: 1, parallelism: 1 };
  const encoded = await hashPassword('correct-horse', cost);
  const measure = async (candidate: string) => {
    const start = performance.now();
    await verifyPassword(candidate, encoded);
    return performance.now() - start;
  };
  await measure('warmup');
  const matching: number[] = [];
  const wrong: number[] = [];
  for (let index = 0; index < 9; index += 1) {
    matching.push(await measure('correct-horse'));
    wrong.push(await measure('wrong-horse'));
  }
  const matchingMedian = median(matching);
  const wrongMedian = median(wrong);
  assert.ok(matchingMedian > 0 && wrongMedian > 0);
  const ratio = Math.max(matchingMedian, wrongMedian) / Math.min(matchingMedian, wrongMedian);
  assert.ok(ratio < 4, `timing ratio ${ratio.toFixed(2)} suggests a data-dependent early exit`);
});
