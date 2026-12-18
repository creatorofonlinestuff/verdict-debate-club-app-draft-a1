export const QUEUE_ALGORITHM = 'AES-256-GCM';
export const QUEUE_CRYPTO_VERSION = 1;
export const QUEUE_AAD_VERSION = 1;
export const QUEUE_STORE_NAME = 'sync_queue';
export const QUEUE_IV_LENGTH = 12;
export const QUEUE_KEY_LENGTH = 256;

const BASE64_PATTERN = /^[A-Za-z0-9+/]*={0,2}$/;

export class QueueCryptoError extends Error {
  readonly code: string;

  constructor(message: string, code = 'ERR_QUEUE_CRYPTO') {
    super(message);
    this.name = 'QueueCryptoError';
    this.code = code;
  }
}

export class QueueKeyUnavailableError extends QueueCryptoError {
  constructor(message = 'The offline queue is locked. Sign in again to unlock it.') {
    super(message, 'ERR_QUEUE_KEY_UNAVAILABLE');
    this.name = 'QueueKeyUnavailableError';
  }
}

export class QueueIntegrityError extends QueueCryptoError {
  constructor(message = 'The queued task failed its integrity check and was not executed.') {
    super(message, 'ERR_QUEUE_INTEGRITY');
    this.name = 'QueueIntegrityError';
  }
}

export interface QueueCryptoMeta {
  alg: typeof QUEUE_ALGORITHM;
  v: typeof QUEUE_CRYPTO_VERSION;
  iv_b64: string;
  aad_version: typeof QUEUE_AAD_VERSION;
}

export interface EncryptedQueueRecord {
  task_id: string;
  idempotency_key: string;
  created_at: string;
  crypto_meta: QueueCryptoMeta;
  ciphertext_b64: string;
}

export interface QueueContext {
  taskId: string;
  idempotencyKey: string;
  store?: string;
}

export interface LegacyQueueRow {
  task_id?: unknown;
  idempotency_key?: unknown;
  created_at?: unknown;
  payload?: unknown;
  [key: string]: unknown;
}

function getSubtle(): SubtleCrypto {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) throw new QueueCryptoError('WebCrypto (crypto.subtle) is not available in this environment.');
  return subtle;
}

function randomIv(): Uint8Array {
  if (!globalThis.crypto?.getRandomValues) throw new QueueCryptoError('A secure random source is not available in this environment.');
  const iv = new Uint8Array(QUEUE_IV_LENGTH);
  globalThis.crypto.getRandomValues(iv);
  return iv;
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function base64ToBytes(value: string): Uint8Array {
  if (typeof value !== 'string' || !BASE64_PATTERN.test(value)) throw new QueueIntegrityError('The queued task contains invalid base64 data.');
  let binary: string;
  try { binary = atob(value); }
  catch { throw new QueueIntegrityError('The queued task contains invalid base64 data.'); }
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

function encodeAad(context: Required<QueueContext>): Uint8Array {
  const encoder = new TextEncoder();
  const fields = [
    'queue-aad',
    `v${QUEUE_AAD_VERSION}`,
    `store:${context.store}`,
    `task:${context.taskId}`,
    `idem:${context.idempotencyKey}`,
  ].map(field => encoder.encode(field));
  const output = new Uint8Array(fields.reduce((total, field) => total + 4 + field.length, 0));
  const view = new DataView(output.buffer);
  let offset = 0;
  for (const field of fields) {
    view.setUint32(offset, field.length);
    offset += 4;
    output.set(field, offset);
    offset += field.length;
  }
  return output;
}

export class QueueKeyring {
  #key: CryptoKey | null = null;

  get locked(): boolean {
    return this.#key === null;
  }

  requireKey(): CryptoKey {
    if (!this.#key) throw new QueueKeyUnavailableError();
    return this.#key;
  }

  async unlockWithKey(key: CryptoKey): Promise<void> {
    if (!key || key.type !== 'secret' || key.algorithm?.name !== 'AES-GCM' || Number((key.algorithm as AesKeyAlgorithm).length) !== QUEUE_KEY_LENGTH) {
      throw new QueueCryptoError('The offline queue requires an AES-256-GCM session key.');
    }
    if (!key.usages.includes('encrypt') || !key.usages.includes('decrypt')) {
      throw new QueueCryptoError('The offline queue key must allow encrypt and decrypt.');
    }
    this.#key = key;
  }

  async unlockFromSecret(secret: Uint8Array, salt: Uint8Array, info = 'verdict:offline-queue:v1'): Promise<void> {
    this.#key = await deriveQueueKey(secret, salt, info);
  }

  lock(): void {
    this.#key = null;
  }
}

export const offlineQueueKeyring = new QueueKeyring();

export async function deriveQueueKey(secret: Uint8Array, salt: Uint8Array, info = 'verdict:offline-queue:v1'): Promise<CryptoKey> {
  if (!(secret instanceof Uint8Array) || secret.length < 16) throw new QueueCryptoError('The session secret must be at least 16 bytes.');
  if (!(salt instanceof Uint8Array) || salt.length < 8) throw new QueueCryptoError('The HKDF salt must be at least 8 bytes.');
  const subtle = getSubtle();
  const base = await subtle.importKey('raw', secret as BufferSource, 'HKDF', false, ['deriveKey']);
  return subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt: salt as BufferSource, info: new TextEncoder().encode(info) as BufferSource },
    base,
    { name: 'AES-GCM', length: QUEUE_KEY_LENGTH },
    false,
    ['encrypt', 'decrypt'],
  );
}

export async function encryptQueuePayload(
  payload: unknown,
  context: QueueContext,
  keyring: QueueKeyring = offlineQueueKeyring,
  createdAt = new Date().toISOString(),
): Promise<EncryptedQueueRecord> {
  if (!context?.taskId || !context.idempotencyKey) throw new QueueCryptoError('A queued task needs a task id and an idempotency key.');
  const key = keyring.requireKey();
  let serialized: string | undefined;
  try { serialized = JSON.stringify(payload); } catch { throw new QueueCryptoError('The queued task payload is not JSON-serializable.'); }
  if (serialized === undefined) throw new QueueCryptoError('The queued task payload is not JSON-serializable.');
  const iv = randomIv();
  const sealed = new Uint8Array(await getSubtle().encrypt(
    { name: 'AES-GCM', iv: iv as BufferSource, additionalData: encodeAad({ store: QUEUE_STORE_NAME, taskId: context.taskId, idempotencyKey: context.idempotencyKey }) as BufferSource, tagLength: 128 },
    key,
    new TextEncoder().encode(serialized) as BufferSource,
  ));
  return {
    task_id: context.taskId,
    idempotency_key: context.idempotencyKey,
    created_at: createdAt,
    crypto_meta: { alg: QUEUE_ALGORITHM, v: QUEUE_CRYPTO_VERSION, iv_b64: bytesToBase64(iv), aad_version: QUEUE_AAD_VERSION },
    ciphertext_b64: bytesToBase64(sealed),
  };
}

export async function decryptQueuePayload(
  record: EncryptedQueueRecord,
  keyring: QueueKeyring = offlineQueueKeyring,
  store = QUEUE_STORE_NAME,
): Promise<unknown> {
  const key = keyring.requireKey();
  if (!record || typeof record !== 'object') throw new QueueIntegrityError('The queued task is malformed.');
  const meta = record.crypto_meta;
  if (!meta || meta.alg !== QUEUE_ALGORITHM || meta.v !== QUEUE_CRYPTO_VERSION || meta.aad_version !== QUEUE_AAD_VERSION) {
    throw new QueueIntegrityError('The queued task uses unsupported or missing encryption metadata.');
  }
  if (typeof record.task_id !== 'string' || !record.task_id || typeof record.idempotency_key !== 'string' || !record.idempotency_key) {
    throw new QueueIntegrityError('The queued task is missing its identity fields.');
  }
  const iv = base64ToBytes(meta.iv_b64);
  const sealed = base64ToBytes(record.ciphertext_b64);
  if (iv.length !== QUEUE_IV_LENGTH) throw new QueueIntegrityError('The queued task has an invalid IV.');
  if (sealed.length < 16) throw new QueueIntegrityError('The queued task is too short to contain an authentication tag.');
  let plaintext: ArrayBuffer;
  try {
    plaintext = await getSubtle().decrypt(
      { name: 'AES-GCM', iv: iv as BufferSource, additionalData: encodeAad({ store, taskId: record.task_id, idempotencyKey: record.idempotency_key }) as BufferSource, tagLength: 128 },
      key,
      sealed as BufferSource,
    );
  } catch {
    throw new QueueIntegrityError('The queued task failed authentication. It was tampered with, or belongs to another session, user or queue.');
  }
  try { return JSON.parse(new TextDecoder().decode(plaintext)); }
  catch { throw new QueueIntegrityError('The queued task decrypted to invalid JSON.'); }
}

export function isEncryptedQueueRecord(value: unknown): value is EncryptedQueueRecord {
  if (!value || typeof value !== 'object') return false;
  const record = value as Partial<EncryptedQueueRecord>;
  return typeof record.task_id === 'string'
    && typeof record.idempotency_key === 'string'
    && typeof record.ciphertext_b64 === 'string'
    && Boolean(record.crypto_meta)
    && record.crypto_meta?.alg === QUEUE_ALGORITHM
    && record.crypto_meta?.v === QUEUE_CRYPTO_VERSION;
}

export async function migrateLegacyQueueRows(
  rows: LegacyQueueRow[],
  keyring: QueueKeyring = offlineQueueKeyring,
): Promise<{ migrated: EncryptedQueueRecord[]; skipped: number }> {
  const migrated: EncryptedQueueRecord[] = [];
  let skipped = 0;
  for (const row of rows) {
    if (!row || typeof row !== 'object' || isEncryptedQueueRecord(row)) { skipped += 1; continue; }
    const taskId = typeof row.task_id === 'string' && row.task_id ? row.task_id : null;
    if (!taskId || row.payload === undefined) { skipped += 1; continue; }
    let payload: unknown = row.payload;
    for (let depth = 0; depth < 3 && typeof payload === 'string'; depth += 1) {
      try { payload = JSON.parse(payload); } catch { break; }
    }
    migrated.push(await encryptQueuePayload(
      payload,
      { taskId, idempotencyKey: String(row.idempotency_key ?? taskId) },
      keyring,
      typeof row.created_at === 'string' ? row.created_at : new Date().toISOString(),
    ));
  }
  return { migrated, skipped };
}

export function purgeLegacyLocalStorage(storage: Pick<Storage, 'getItem' | 'removeItem'>, keys: string[]): string[] {
  const removed: string[] = [];
  for (const key of keys) {
    if (typeof key !== 'string' || !key) continue;
    if (storage.getItem(key) === null) continue;
    storage.removeItem(key);
    removed.push(key);
  }
  return removed;
}
