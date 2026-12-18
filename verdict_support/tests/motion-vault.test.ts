import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MotionVaultError, VAULT_PADDING_BLOCK, createMotionVault } from '../shared/motion-vault.mjs';

const FAST_ARGON = { argon: { memorySize: 64, iterations: 1, parallelism: 1 } };
const encoder = new TextEncoder();
const SECRET = encoder.encode('unit-test-master-secret-0123456789');
const CONTEXT = 'motion:room-1:motion-1:1700000000000';

test('seals and opens motions with both 512-byte and 1024-byte key material', async () => {
  const vault = await createMotionVault(SECRET, FAST_ARGON);
  for (const keySize of [512, 1024]) {
    const sealed = vault.seal('This house believes tests should be adversarial', CONTEXT, { keySize });
    assert.match(sealed, new RegExp(`^mv1\\.${keySize}\\.`));
    assert.equal(vault.open(sealed, CONTEXT), 'This house believes tests should be adversarial');
  }
  await assert.rejects(async () => vault.seal('x', CONTEXT, { keySize: 256 }), MotionVaultError);
});

test('envelopes hide payload length inside chaff blocks and never contain plaintext', async () => {
  const vault = await createMotionVault(SECRET, FAST_ARGON);
  const short = vault.seal('short', CONTEXT);
  const longer = vault.seal('a'.repeat(300), CONTEXT);
  assert.equal(short.split('.')[5].length, longer.split('.')[5].length);
  assert.equal(short.includes('short'), false);
  assert.equal(longer.includes('aaaa'), false);
  const big = vault.seal('x'.repeat(VAULT_PADDING_BLOCK * 2), CONTEXT);
  assert.equal(big.includes('xxxx'), false);
  assert.equal(vault.open(big, CONTEXT).length, VAULT_PADDING_BLOCK * 2);
});

test('tampering with any envelope component fails authentication', async () => {
  const vault = await createMotionVault(SECRET, FAST_ARGON);
  const sealed = vault.seal('tamper me', CONTEXT);
  const parts = sealed.split('.');
  const flip = (value: string) => {
    const bytes = Buffer.from(value, 'base64url');
    bytes[0] ^= 1;
    return bytes.toString('base64url');
  };
  for (const [index, label] of [[2, 'salt'], [3, 'nonce'], [4, 'tag'], [5, 'ciphertext'], [6, 'hmac']] as const) {
    const tampered = [...parts];
    tampered[index] = flip(parts[index]);
    assert.throws(() => vault.open(tampered.join('.'), CONTEXT), MotionVaultError, `${label} tampering must fail`);
  }
  assert.throws(() => vault.open(sealed, `${CONTEXT}:other`), MotionVaultError);
  assert.throws(() => vault.open(sealed, 'motion:other-room:motion-1:1700000000000'), MotionVaultError);
  assert.throws(() => vault.open('mv1.512.not-a-real-envelope', CONTEXT), MotionVaultError);
  assert.throws(() => vault.open('', CONTEXT), MotionVaultError);
});

test('a different master secret cannot open sealed motions', async () => {
  const vault = await createMotionVault(SECRET, FAST_ARGON);
  const other = await createMotionVault(encoder.encode('another-master-secret-987654321'), FAST_ARGON);
  const sealed = vault.seal('cross-vault', CONTEXT);
  assert.throws(() => other.open(sealed, CONTEXT), MotionVaultError);
});
