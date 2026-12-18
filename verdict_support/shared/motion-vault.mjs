import { createCipheriv, createDecipheriv, createHmac, hkdfSync, randomBytes, timingSafeEqual } from 'node:crypto';
import { argon2id } from 'hash-wasm';

export const VAULT_VERSION = 'mv1';
export const VAULT_KEY_SIZES = Object.freeze([512, 1024]);
export const VAULT_SALT_LENGTH = 16;
export const VAULT_IV_LENGTH = 12;
export const VAULT_HMAC_LENGTH = 64;
export const VAULT_PADDING_BLOCK = 1024;

const MASTER_SALT = 'verdict-motion-vault-master-v2';
const MASTER_ARGON = Object.freeze({ memorySize: 65536, iterations: 3, parallelism: 4, hashLength: 64 });
const MAGIC = Buffer.from('MV1\0', 'binary');
const FRAME_HEADER = MAGIC.length + 4;

export class MotionVaultError extends Error {
  constructor(message, code = 'ERR_MOTION_VAULT') {
    super(message);
    this.name = 'MotionVaultError';
    this.code = code;
  }
}

function fail() {
  throw new MotionVaultError('Motion vault authentication failed. The sealed payload was tampered with or the context does not match.', 'ERR_MOTION_VAULT_AUTH');
}

export async function createMotionVault(secret, options = {}) {
  if (!(secret instanceof Uint8Array) || secret.length < 16) throw new MotionVaultError('Motion vault secret must be at least 16 bytes.');
  const argon = { ...MASTER_ARGON, ...(options.argon ?? {}) };
  const master = await argon2id({
    password: secret,
    salt: MASTER_SALT,
    memorySize: argon.memorySize,
    iterations: argon.iterations,
    parallelism: argon.parallelism,
    hashLength: argon.hashLength,
    outputType: 'binary',
  });
  const masterKey = Buffer.from(master);

  function derive(context, salt, keySize) {
    if (!VAULT_KEY_SIZES.includes(keySize)) throw new MotionVaultError(`Key material must be ${VAULT_KEY_SIZES.join(' or ')} bytes.`);
    const material = Buffer.from(hkdfSync('sha512', masterKey, salt, Buffer.from(`motion-vault:${context}`, 'utf8'), keySize));
    return {
      innerKey: material.subarray(0, 32),
      outerKey: material.subarray(32, 64),
      hmacKey: material.subarray(64, 128),
      chaffKey: material.subarray(128, 160),
      reservedKeyMaterial: material.subarray(160),
    };
  }

  function frame(plaintext, paddingBlock) {
    const payload = Buffer.from(String(plaintext), 'utf8');
    const block = Math.max(paddingBlock, FRAME_HEADER + payload.length);
    const padded = Math.ceil(block / paddingBlock) * paddingBlock;
    const output = Buffer.alloc(padded);
    MAGIC.copy(output, 0);
    output.writeUInt32BE(payload.length, MAGIC.length);
    payload.copy(output, FRAME_HEADER);
    randomBytes(padded - FRAME_HEADER - payload.length).copy(output, FRAME_HEADER + payload.length);
    return output;
  }

  function unframe(buffer) {
    if (buffer.length < FRAME_HEADER || !buffer.subarray(0, MAGIC.length).equals(MAGIC)) fail();
    const length = buffer.readUInt32BE(MAGIC.length);
    if (length > buffer.length - FRAME_HEADER) fail();
    return buffer.subarray(FRAME_HEADER, FRAME_HEADER + length).toString('utf8');
  }

  function seal(plaintext, context, options = {}) {
    const keySize = Number(options.keySize ?? 512);
    const paddingBlock = Number(options.paddingBlock ?? VAULT_PADDING_BLOCK);
    if (!context) throw new MotionVaultError('A sealing context is required.');
    if (!Number.isInteger(paddingBlock) || paddingBlock < 256 || paddingBlock > 16384) throw new MotionVaultError('Padding block must be between 256 and 16384 bytes.');
    const salt = randomBytes(VAULT_SALT_LENGTH);
    const keys = derive(context, salt, keySize);
    const innerIv = randomBytes(VAULT_IV_LENGTH);
    const innerAad = Buffer.from(`mv-inner:${context}:${keySize}`, 'utf8');
    const inner = createCipheriv('aes-256-gcm', keys.innerKey, innerIv);
    inner.setAAD(innerAad);
    const innerCiphertext = Buffer.concat([inner.update(frame(plaintext, paddingBlock)), inner.final()]);
    const innerTag = inner.getAuthTag();
    const outerNonce = randomBytes(VAULT_IV_LENGTH);
    const outerAad = Buffer.from(`mv-outer:${context}:${keySize}`, 'utf8');
    const outer = createCipheriv('chacha20-poly1305', keys.outerKey, outerNonce, { authTagLength: 16 });
    outer.setAAD(outerAad);
    const outerCiphertext = Buffer.concat([outer.update(Buffer.concat([innerIv, innerTag, innerCiphertext])), outer.final()]);
    const outerTag = outer.getAuthTag();
    const header = [
      VAULT_VERSION,
      keySize,
      salt.toString('base64url'),
      outerNonce.toString('base64url'),
      outerTag.toString('base64url'),
      outerCiphertext.toString('base64url'),
    ].join('.');
    const mac = createHmac('sha512', keys.hmacKey).update(header).digest('base64url');
    return `${header}.${mac}`;
  }

  function open(serialized, context) {
    if (!context) throw new MotionVaultError('A sealing context is required.');
    const parts = String(serialized ?? '').split('.');
    if (parts.length !== 7 || parts[0] !== VAULT_VERSION) fail();
    const keySize = Number(parts[1]);
    if (!VAULT_KEY_SIZES.includes(keySize)) fail();
    const salt = Buffer.from(parts[2], 'base64url');
    const outerNonce = Buffer.from(parts[3], 'base64url');
    const outerTag = Buffer.from(parts[4], 'base64url');
    const outerCiphertext = Buffer.from(parts[5], 'base64url');
    const mac = Buffer.from(parts[6], 'base64url');
    if (salt.length !== VAULT_SALT_LENGTH || outerNonce.length !== VAULT_IV_LENGTH || outerTag.length !== 16 || mac.length !== VAULT_HMAC_LENGTH || outerCiphertext.length < 16 + VAULT_IV_LENGTH) fail();
    const keys = derive(context, salt, keySize);
    const header = parts.slice(0, 6).join('.');
    const expectedMac = createHmac('sha512', keys.hmacKey).update(header).digest();
    if (!timingSafeEqual(mac, expectedMac)) fail();
    let outerPlain;
    try {
      const outer = createDecipheriv('chacha20-poly1305', keys.outerKey, outerNonce, { authTagLength: 16 });
      outer.setAAD(Buffer.from(`mv-outer:${context}:${keySize}`, 'utf8'));
      outer.setAuthTag(outerTag);
      outerPlain = Buffer.concat([outer.update(outerCiphertext), outer.final()]);
    } catch { fail(); }
    const innerIv = outerPlain.subarray(0, VAULT_IV_LENGTH);
    const innerTag = outerPlain.subarray(VAULT_IV_LENGTH, VAULT_IV_LENGTH + 16);
    const innerCiphertext = outerPlain.subarray(VAULT_IV_LENGTH + 16);
    let framed;
    try {
      const inner = createDecipheriv('aes-256-gcm', keys.innerKey, innerIv);
      inner.setAAD(Buffer.from(`mv-inner:${context}:${keySize}`, 'utf8'));
      inner.setAuthTag(innerTag);
      framed = Buffer.concat([inner.update(innerCiphertext), inner.final()]);
    } catch { fail(); }
    return unframe(framed);
  }

  return { seal, open };
}
