import { argon2id } from 'hash-wasm';

export const ARGON2_DEFAULTS = Object.freeze({
  memoryCost: 65536,
  timeCost: 3,
  parallelism: 4,
  hashLength: 32,
  saltLength: 16,
});

export const KEY_LENGTH = 32;
export const IV_LENGTH = 12;
export const AUTH_TAG_LENGTH = 16;
export const ENVELOPE_VERSION = 1;
export const MAX_SALT_LENGTH = 64;

const ENCODED_HASH_PATTERN = /^\$argon2id\$v=19\$m=(\d{1,7}),t=(\d{1,2}),p=(\d{1,2})\$([A-Za-z0-9+/]+)\$([A-Za-z0-9+/]+)$/;
const ENVELOPE_PATTERN = /^v1\.([A-Za-z0-9_-]*)\.([A-Za-z0-9_-]*)\.([A-Za-z0-9_-]*)\.([A-Za-z0-9_-]*)$/;
const MAX_MEMORY_COST = 1048576;
const MAX_TIME_COST = 10;
const MAX_PARALLELISM = 16;

export class CryptoAuthenticationError extends Error {
  readonly code = 'ERR_CRYPTO_AUTH';

  constructor(message = 'Authentication failed: the data was tampered with or the key or context is wrong.') {
    super(message);
    this.name = 'CryptoAuthenticationError';
  }
}

export class CryptoFormatError extends Error {
  readonly code = 'ERR_CRYPTO_FORMAT';

  constructor(message = 'Malformed cryptographic payload.') {
    super(message);
    this.name = 'CryptoFormatError';
  }
}

export interface Argon2Cost {
  memoryCost?: number;
  timeCost?: number;
  parallelism?: number;
  hashLength?: number;
}

export interface ParsedEncodedHash {
  memoryCost: number;
  timeCost: number;
  parallelism: number;
  salt: Uint8Array;
  hash: Uint8Array;
}

export interface AesGcmEnvelope {
  version: 1;
  salt: Uint8Array;
  iv: Uint8Array;
  authTag: Uint8Array;
  ciphertext: Uint8Array;
}

function resolveCost(cost: Argon2Cost = {}) {
  const memoryCost = cost.memoryCost ?? ARGON2_DEFAULTS.memoryCost;
  const timeCost = cost.timeCost ?? ARGON2_DEFAULTS.timeCost;
  const parallelism = cost.parallelism ?? ARGON2_DEFAULTS.parallelism;
  const hashLength = cost.hashLength ?? ARGON2_DEFAULTS.hashLength;
  for (const [name, value] of Object.entries({ memoryCost, timeCost, parallelism, hashLength })) {
    if (!Number.isInteger(value) || value < 1) throw new TypeError(`Argon2 ${name} must be a positive integer.`);
  }
  if (memoryCost < 8 * parallelism) throw new TypeError('Argon2 memoryCost must be at least 8 * parallelism.');
  if (hashLength < 16 || hashLength > 64) throw new TypeError('Argon2 hashLength must be between 16 and 64 bytes.');
  return { memoryCost, timeCost, parallelism, hashLength };
}

export function randomBytes(length: number): Uint8Array {
  if (!Number.isInteger(length) || length < 1) throw new TypeError('randomBytes length must be a positive integer.');
  const subtleCrypto = globalThis.crypto;
  if (!subtleCrypto?.getRandomValues) throw new Error('A cryptographically secure random source is not available in this environment.');
  const bytes = new Uint8Array(length);
  subtleCrypto.getRandomValues(bytes);
  return bytes;
}

function getSubtle(): SubtleCrypto {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) throw new Error('WebCrypto (crypto.subtle) is not available in this environment.');
  return subtle;
}

function toBytes(value: string | Uint8Array): Uint8Array {
  return typeof value === 'string' ? new TextEncoder().encode(value) : value;
}

function concatBytes(...parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((sum, part) => sum + part.length, 0);
  const output = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    output.set(part, offset);
    offset += part.length;
  }
  return output;
}

function lengthPrefix(length: number): Uint8Array {
  return new Uint8Array([(length >>> 24) & 0xff, (length >>> 16) & 0xff, (length >>> 8) & 0xff, length & 0xff]);
}

export function constantTimeEqual(left: Uint8Array, right: Uint8Array): boolean {
  if (left.length !== right.length) return false;
  let difference = 0;
  for (let index = 0; index < left.length; index += 1) difference |= left[index] ^ right[index];
  return difference === 0;
}

function phcBase64ToBytes(value: string): Uint8Array {
  const padded = value + '='.repeat((4 - (value.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

export function parseEncodedHash(encoded: string): ParsedEncodedHash | null {
  const match = ENCODED_HASH_PATTERN.exec(String(encoded));
  if (!match) return null;
  const memoryCost = Number(match[1]);
  const timeCost = Number(match[2]);
  const parallelism = Number(match[3]);
  if (memoryCost < 8 || memoryCost > MAX_MEMORY_COST) return null;
  if (timeCost < 1 || timeCost > MAX_TIME_COST) return null;
  if (parallelism < 1 || parallelism > MAX_PARALLELISM) return null;
  if (memoryCost < 8 * parallelism) return null;
  const salt = phcBase64ToBytes(match[4]);
  const hash = phcBase64ToBytes(match[5]);
  if (salt.length < 8 || salt.length > MAX_SALT_LENGTH) return null;
  if (hash.length < 16 || hash.length > 64) return null;
  return { memoryCost, timeCost, parallelism, salt, hash };
}

export async function hashPassword(plain: string, cost: Argon2Cost = {}): Promise<string> {
  if (typeof plain !== 'string' || plain.length === 0) throw new TypeError('Password must be a non-empty string.');
  const params = resolveCost(cost);
  return argon2id({
    password: plain,
    salt: randomBytes(ARGON2_DEFAULTS.saltLength),
    memorySize: params.memoryCost,
    iterations: params.timeCost,
    parallelism: params.parallelism,
    hashLength: params.hashLength,
    outputType: 'encoded',
  });
}

export async function verifyPassword(plain: string, encodedHash: string): Promise<boolean> {
  if (typeof plain !== 'string' || plain.length === 0) return false;
  const parsed = parseEncodedHash(encodedHash);
  if (!parsed) return false;
  const candidate = await argon2id({
    password: plain,
    salt: parsed.salt,
    memorySize: parsed.memoryCost,
    iterations: parsed.timeCost,
    parallelism: parsed.parallelism,
    hashLength: parsed.hash.length,
    outputType: 'binary',
  });
  return constantTimeEqual(candidate, parsed.hash);
}

export async function deriveKey256(password: string, salt: string | Uint8Array, cost: Argon2Cost = {}): Promise<Uint8Array> {
  if (typeof password !== 'string' || password.length === 0) throw new TypeError('Password must be a non-empty string.');
  const saltBytes = toBytes(salt);
  if (saltBytes.length < 8) throw new TypeError('Argon2 salt must be at least 8 bytes.');
  if (saltBytes.length > MAX_SALT_LENGTH) throw new TypeError(`Argon2 salt must be at most ${MAX_SALT_LENGTH} bytes.`);
  const params = resolveCost({ ...cost, hashLength: KEY_LENGTH });
  return argon2id({
    password,
    salt: saltBytes,
    memorySize: params.memoryCost,
    iterations: params.timeCost,
    parallelism: params.parallelism,
    hashLength: KEY_LENGTH,
    outputType: 'binary',
  });
}

function assertKey256(key: Uint8Array): Uint8Array {
  if (!(key instanceof Uint8Array) || key.length !== KEY_LENGTH) {
    throw new TypeError(`AES-256-GCM requires a ${KEY_LENGTH}-byte key.`);
  }
  return key;
}

function buildAdditionalData(version: number, salt: Uint8Array, iv: Uint8Array, aad?: string | Uint8Array): Uint8Array {
  const aadBytes = aad === undefined ? new Uint8Array(0) : toBytes(aad);
  return concatBytes(new Uint8Array([version, salt.length]), salt, iv, lengthPrefix(aadBytes.length), aadBytes);
}

export async function encryptAes256Gcm(
  plaintext: string,
  key256: Uint8Array,
  aad?: string | Uint8Array,
  salt: Uint8Array = new Uint8Array(0),
): Promise<AesGcmEnvelope> {
  assertKey256(key256);
  if (typeof plaintext !== 'string') throw new TypeError('Plaintext must be a string.');
  if (!(salt instanceof Uint8Array) || salt.length > MAX_SALT_LENGTH) throw new TypeError(`Envelope salt must be a Uint8Array of at most ${MAX_SALT_LENGTH} bytes.`);
  const iv = randomBytes(IV_LENGTH);
  const subtle = getSubtle();
  const key = await subtle.importKey('raw', key256 as BufferSource, 'AES-GCM', false, ['encrypt']);
  const sealed = new Uint8Array(await subtle.encrypt(
    { name: 'AES-GCM', iv: iv as BufferSource, additionalData: buildAdditionalData(ENVELOPE_VERSION, salt, iv, aad) as BufferSource, tagLength: AUTH_TAG_LENGTH * 8 },
    key,
    new TextEncoder().encode(plaintext) as BufferSource,
  ));
  return {
    version: ENVELOPE_VERSION,
    salt: salt.slice(),
    iv,
    authTag: sealed.slice(sealed.length - AUTH_TAG_LENGTH),
    ciphertext: sealed.slice(0, sealed.length - AUTH_TAG_LENGTH),
  };
}

export async function decryptAes256Gcm(
  envelope: AesGcmEnvelope,
  key256: Uint8Array,
  aad?: string | Uint8Array,
): Promise<string> {
  assertKey256(key256);
  if (!envelope || envelope.version !== ENVELOPE_VERSION) throw new CryptoFormatError('Unsupported envelope version.');
  const { salt, iv, authTag, ciphertext } = envelope;
  if (!(salt instanceof Uint8Array) || salt.length > MAX_SALT_LENGTH) throw new CryptoFormatError('Invalid envelope salt.');
  if (!(iv instanceof Uint8Array) || iv.length !== IV_LENGTH) throw new CryptoFormatError('Invalid envelope IV.');
  if (!(authTag instanceof Uint8Array) || authTag.length !== AUTH_TAG_LENGTH) throw new CryptoFormatError('Invalid envelope authentication tag.');
  if (!(ciphertext instanceof Uint8Array)) throw new CryptoFormatError('Invalid envelope ciphertext.');
  const subtle = getSubtle();
  const key = await subtle.importKey('raw', key256 as BufferSource, 'AES-GCM', false, ['decrypt']);
  let plaintext: ArrayBuffer;
  try {
    plaintext = await subtle.decrypt(
      { name: 'AES-GCM', iv: iv as BufferSource, additionalData: buildAdditionalData(envelope.version, salt, iv, aad) as BufferSource, tagLength: AUTH_TAG_LENGTH * 8 },
      key,
      concatBytes(ciphertext, authTag) as BufferSource,
    );
  } catch {
    throw new CryptoAuthenticationError();
  }
  return new TextDecoder('utf-8', { fatal: true }).decode(plaintext);
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function base64UrlToBytes(value: string): Uint8Array {
  const padded = value.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (value.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

export function serializeEnvelope(envelope: AesGcmEnvelope): string {
  return [
    `v${envelope.version}`,
    bytesToBase64Url(envelope.salt),
    bytesToBase64Url(envelope.iv),
    bytesToBase64Url(envelope.authTag),
    bytesToBase64Url(envelope.ciphertext),
  ].join('.');
}

export function parseEnvelope(serialized: string): AesGcmEnvelope {
  const match = ENVELOPE_PATTERN.exec(String(serialized));
  if (!match) throw new CryptoFormatError('Envelope is not a versioned AES-256-GCM payload.');
  const salt = base64UrlToBytes(match[1]);
  const iv = base64UrlToBytes(match[2]);
  const authTag = base64UrlToBytes(match[3]);
  const ciphertext = base64UrlToBytes(match[4]);
  if (salt.length > MAX_SALT_LENGTH) throw new CryptoFormatError('Envelope salt is too long.');
  if (iv.length !== IV_LENGTH) throw new CryptoFormatError('Envelope IV must be 12 bytes.');
  if (authTag.length !== AUTH_TAG_LENGTH) throw new CryptoFormatError('Envelope authentication tag must be 16 bytes.');
  return { version: ENVELOPE_VERSION, salt, iv, authTag, ciphertext };
}

export async function sealWithPassphrase(
  plaintext: string,
  passphrase: string,
  aad?: string | Uint8Array,
  cost: Argon2Cost = {},
): Promise<string> {
  const salt = randomBytes(ARGON2_DEFAULTS.saltLength);
  const key = await deriveKey256(passphrase, salt, cost);
  return serializeEnvelope(await encryptAes256Gcm(plaintext, key, aad, salt));
}

export async function openWithPassphrase(
  serialized: string,
  passphrase: string,
  aad?: string | Uint8Array,
  cost: Argon2Cost = {},
): Promise<string> {
  const envelope = parseEnvelope(serialized);
  if (envelope.salt.length < 8) throw new CryptoFormatError('Envelope is missing the key-derivation salt.');
  const key = await deriveKey256(passphrase, envelope.salt, cost);
  return decryptAes256Gcm(envelope, key, aad);
}
