// Polymorphic capability room links.
//
// Enumerable /room/:id URLs are replaced by signed, human-readable decoy paths
// such as
//
//   /chamber/<decoy-motion-slug>/<token>/<role-alias>
//   /session/<decoy-words>/<token>
//
// where token = base64url(payload) + "." + HMAC-SHA256(secret, base64url(payload)).
// The payload binds roomId, role, expiry and nonce, so each role gets a
// completely different URL for the same room and a leaked link cannot be
// edited into another role. Canonical /room/:id routes stay resolvable for
// backward compatibility, and resolved responses carry no-referrer / no-store
// headers so the capability never leaks through a proxy or a browser cache.
//
// Plain JS with no imports: the Vercel serverless layer and the browser share
// this exact verifier. SHA-256 and HMAC are implemented here (FIPS 180-4 /
// RFC 2104) because shared/ code cannot import TypeScript from src/lib.

export const ROOM_ROLES = Object.freeze(['og', 'oo', 'cg', 'co', 'judge-chair', 'judge-wing', 'tab', 'spectator']);

export const ROLE_ALIASES = Object.freeze({
  og: 'opening-government',
  oo: 'opening-opposition',
  cg: 'closing-government',
  co: 'closing-opposition',
  'judge-chair': 'chair',
  'judge-wing': 'wing',
  tab: 'tab-desk',
  spectator: 'observer',
});

/** Strict capability families: a judge token can never act as a debater. */
export const ROLE_FAMILIES = Object.freeze({
  debater: Object.freeze(['og', 'oo', 'cg', 'co']),
  judge: Object.freeze(['judge-chair', 'judge-wing']),
  chair: Object.freeze(['judge-chair']),
  tab: Object.freeze(['tab']),
  spectator: Object.freeze(['og', 'oo', 'cg', 'co', 'judge-chair', 'judge-wing', 'tab', 'spectator']),
});

export const CAPABILITY_VERSION = 1;
export const DEFAULT_TTL_MS = 6 * 60 * 60 * 1000;
export const MIN_SECRET_LENGTH = 16;

const DECOY_ADJECTIVES = Object.freeze(['quiet', 'amber', 'hollow', 'lucid', 'brisk', 'woven', 'patient', 'narrow', 'silver', 'candid']);
const DECOY_NOUNS = Object.freeze(['harbor', 'ledger', 'meadow', 'signal', 'atlas', 'quartz', 'lantern', 'orchard', 'cipher', 'meridian']);
const DECOY_VERBS = Object.freeze(['noticed', 'weighed', 'answered', 'framed', 'opened', 'settled', 'traced', 'mended']);

// ---------------------------------------------------------------------------
// SHA-256 (FIPS 180-4) and HMAC-SHA256 (RFC 2104)
// ---------------------------------------------------------------------------

const SHA256_K = Object.freeze([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

const rotr = (value, bits) => ((value >>> bits) | (value << (32 - bits))) >>> 0;

const utf8 = value => new TextEncoder().encode(String(value));

/** SHA-256 over raw bytes, returned as a Uint8Array of 32 bytes. */
export function sha256Bytes(bytes) {
  const input = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes ?? []);
  const length = input.length;
  const paddedLength = (((length + 8) >> 6) + 1) << 6;
  const buffer = new Uint8Array(paddedLength);
  buffer.set(input);
  buffer[length] = 0x80;
  const bitLength = length * 8;
  const high = Math.floor(bitLength / 2 ** 32);
  const low = bitLength >>> 0;
  buffer[paddedLength - 8] = (high >>> 24) & 0xff;
  buffer[paddedLength - 7] = (high >>> 16) & 0xff;
  buffer[paddedLength - 6] = (high >>> 8) & 0xff;
  buffer[paddedLength - 5] = high & 0xff;
  buffer[paddedLength - 4] = (low >>> 24) & 0xff;
  buffer[paddedLength - 3] = (low >>> 16) & 0xff;
  buffer[paddedLength - 2] = (low >>> 8) & 0xff;
  buffer[paddedLength - 1] = low & 0xff;

  const state = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
  const words = new Uint32Array(64);
  for (let offset = 0; offset < paddedLength; offset += 64) {
    for (let index = 0; index < 16; index += 1) {
      const base = offset + index * 4;
      words[index] = ((buffer[base] << 24) | (buffer[base + 1] << 16) | (buffer[base + 2] << 8) | buffer[base + 3]) >>> 0;
    }
    for (let index = 16; index < 64; index += 1) {
      const s0 = (rotr(words[index - 15], 7) ^ rotr(words[index - 15], 18) ^ (words[index - 15] >>> 3)) >>> 0;
      const s1 = (rotr(words[index - 2], 17) ^ rotr(words[index - 2], 19) ^ (words[index - 2] >>> 10)) >>> 0;
      words[index] = (words[index - 16] + s0 + words[index - 7] + s1) >>> 0;
    }
    let [a, b, c, d, e, f, g, h] = state;
    for (let index = 0; index < 64; index += 1) {
      const s1 = (rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)) >>> 0;
      const ch = ((e & f) ^ (~e & g)) >>> 0;
      const temp1 = (h + s1 + ch + SHA256_K[index] + words[index]) >>> 0;
      const s0 = (rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)) >>> 0;
      const maj = ((a & b) ^ (a & c) ^ (b & c)) >>> 0;
      const temp2 = (s0 + maj) >>> 0;
      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }
    state[0] = (state[0] + a) >>> 0;
    state[1] = (state[1] + b) >>> 0;
    state[2] = (state[2] + c) >>> 0;
    state[3] = (state[3] + d) >>> 0;
    state[4] = (state[4] + e) >>> 0;
    state[5] = (state[5] + f) >>> 0;
    state[6] = (state[6] + g) >>> 0;
    state[7] = (state[7] + h) >>> 0;
  }
  const output = new Uint8Array(32);
  state.forEach((value, index) => {
    output[index * 4] = (value >>> 24) & 0xff;
    output[index * 4 + 1] = (value >>> 16) & 0xff;
    output[index * 4 + 2] = (value >>> 8) & 0xff;
    output[index * 4 + 3] = value & 0xff;
  });
  return output;
}

const toHex = bytes => [...bytes].map(byte => byte.toString(16).padStart(2, '0')).join('');

/** SHA-256 of a UTF-8 string as lowercase hex. */
export const sha256Hex = value => toHex(sha256Bytes(utf8(value)));

/** HMAC-SHA256 of a UTF-8 message under a UTF-8 key, as lowercase hex. */
export function hmacSha256Hex(secret, message) {
  let key = utf8(secret);
  if (key.length > 64) key = sha256Bytes(key);
  const padded = new Uint8Array(64);
  padded.set(key);
  const inner = new Uint8Array(64 + utf8(message).length);
  const outer = new Uint8Array(64 + 32);
  for (let index = 0; index < 64; index += 1) {
    inner[index] = padded[index] ^ 0x36;
    outer[index] = padded[index] ^ 0x5c;
  }
  inner.set(utf8(message), 64);
  outer.set(sha256Bytes(inner), 64);
  return toHex(sha256Bytes(outer));
}

/** Length-independent constant-time string comparison. */
export function constantTimeEqual(left, right) {
  const a = String(left ?? '');
  const b = String(right ?? '');
  const length = Math.max(a.length, b.length);
  let difference = a.length ^ b.length;
  for (let index = 0; index < length; index += 1) {
    difference |= (a.charCodeAt(index) || 0) ^ (b.charCodeAt(index) || 0);
  }
  return difference === 0;
}

/**
 * Percent-decode without ever throwing: malformed sequences (%E0%A4%A, %ZZ,
 * truncated UTF-8, null bytes) return null so a resolver can answer with a
 * clean 404 instead of an unhandled URIError.
 */
export function safeDecodeURIComponent(value) {
  const raw = String(value ?? '');
  if (raw.includes('\0') || /%00/i.test(raw)) return null;
  try {
    return decodeURIComponent(raw);
  } catch {
    return null;
  }
}

/**
 * Strict role capability isolation. A token minted for one family never
 * authorises another: a judge capability cannot act as a debater, a spectator
 * cannot open a judge ballot, and only a chair token satisfies a chair action.
 */
export function capabilityAllowsRole(capabilityRole, requiredRole) {
  const role = String(capabilityRole ?? '');
  const required = String(requiredRole ?? '');
  if (!ROOM_ROLES.includes(role)) return false;
  const family = ROLE_FAMILIES[required];
  return family ? family.includes(role) : false;
}

// ---------------------------------------------------------------------------
// Base64url (RFC 4648 section 5) without Buffer or btoa
// ---------------------------------------------------------------------------

const BASE64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

export function base64UrlEncode(value) {
  const bytes = typeof value === 'string' ? utf8(value) : value instanceof Uint8Array ? value : new Uint8Array(value ?? []);
  let output = '';
  for (let index = 0; index < bytes.length; index += 3) {
    const a = bytes[index];
    const b = bytes[index + 1];
    const c = bytes[index + 2];
    output += BASE64_ALPHABET[a >> 2];
    output += BASE64_ALPHABET[((a & 3) << 4) | ((b ?? 0) >> 4)];
    if (index + 1 < bytes.length) output += BASE64_ALPHABET[((b & 15) << 2) | ((c ?? 0) >> 6)];
    if (index + 2 < bytes.length) output += BASE64_ALPHABET[c & 63];
  }
  return output;
}

export function base64UrlDecode(value) {
  const clean = String(value ?? '').replace(/=+$/, '');
  const bytes = [];
  let buffer = 0;
  let bits = 0;
  for (const character of clean) {
    const index = BASE64_ALPHABET.indexOf(character);
    if (index < 0) return null;
    buffer = (buffer << 6) | index;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      bytes.push((buffer >> bits) & 0xff);
    }
  }
  try {
    return new TextDecoder().decode(new Uint8Array(bytes));
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Capability tokens and decoy paths
// ---------------------------------------------------------------------------

const isRecord = value => typeof value === 'object' && value !== null && !Array.isArray(value);
const finite = (value, fallback) => (Number.isFinite(Number(value)) ? Number(value) : fallback);

const normalizeRole = role => {
  const value = String(role ?? '').trim().toLowerCase();
  if (ROOM_ROLES.includes(value)) return value;
  const byAlias = Object.entries(ROLE_ALIASES).find(([, alias]) => alias === value);
  return byAlias ? byAlias[0] : null;
};

const requireSecret = secret => {
  const value = String(secret ?? '');
  if (value.length < MIN_SECRET_LENGTH) throw new Error(`A capability secret of at least ${MIN_SECRET_LENGTH} characters is required.`);
  return value;
};

const decoyWords = seed => {
  const hash = sha256Hex(seed);
  const pick = (list, offset) => list[parseInt(hash.slice(offset, offset + 2), 16) % list.length];
  return `${pick(DECOY_ADJECTIVES, 0)}-${pick(DECOY_NOUNS, 4)}-${pick(DECOY_VERBS, 8)}`;
};

/**
 * Mint one role-scoped capability link for a room.
 *
 * The token payload is `{ v, rid, role, exp, nonce }`; the nonce defaults to a
 * deterministic digest of room + role + expiry so re-minting the same link is
 * idempotent while different roles always differ. The decoy slug is derived
 * from the nonce and carries no authority - only the signed token does.
 */
export function createRoomCapability(input = {}) {
  const secret = requireSecret(input.secret);
  const roomId = String(input.roomId ?? '').trim().slice(0, 64);
  if (!roomId) throw new Error('roomId is required.');
  const role = normalizeRole(input.role);
  if (!role) throw new Error('Unknown room role.');
  const now = Math.trunc(finite(input.now, Date.now()));
  const expiresAt = Math.trunc(finite(input.expiresAt, now + finite(input.ttlMs, DEFAULT_TTL_MS)));
  if (expiresAt <= now) throw new Error('expiresAt must be in the future.');
  const nonce = String(input.nonce ?? sha256Hex(`${roomId}:${role}:${expiresAt}:${secret}`).slice(0, 16)).replace(/[^a-zA-Z0-9]/g, '').slice(0, 24);
  if (!nonce) throw new Error('nonce is required.');
  const payload = { v: CAPABILITY_VERSION, rid: roomId, role, exp: expiresAt, nonce };
  const encoded = base64UrlEncode(JSON.stringify(payload));
  const signature = hmacSha256Hex(secret, encoded);
  const token = `${encoded}.${signature}`;
  const slug = decoyWords(`${roomId}:${nonce}`);
  const roleAlias = ROLE_ALIASES[role];
  const path = role === 'tab'
    ? `/session/${decoyWords(`${nonce}:${roomId}`)}/${token}`
    : `/chamber/${slug}/${token}/${roleAlias}`;
  return {
    token,
    path,
    canonicalPath: `/room/${encodeURIComponent(roomId)}`,
    payload,
    roleAlias,
    headers: buildRoomHeaders(),
  };
}

/**
 * Verify a capability token in constant time. Returns the payload or null for
 * a malformed token, a bad signature, an expired capability or an unknown
 * role. The signature is compared with constantTimeEqual, never `===`.
 */
export function verifyRoomCapability(token, secret, now = Date.now()) {
  const secretValue = String(secret ?? '');
  if (secretValue.length < MIN_SECRET_LENGTH) return null;
  const raw = String(token ?? '');
  const parts = raw.split('.');
  if (parts.length !== 2) return null;
  const [encoded, signature] = parts;
  if (!encoded || signature.length !== 64) return null;
  const expected = hmacSha256Hex(secretValue, encoded);
  if (!constantTimeEqual(signature.toLowerCase(), expected)) return null;
  const decoded = base64UrlDecode(encoded);
  if (!decoded) return null;
  let payload;
  try {
    payload = JSON.parse(decoded);
  } catch {
    return null;
  }
  if (!isRecord(payload) || payload.v !== CAPABILITY_VERSION) return null;
  if (typeof payload.rid !== 'string' || !payload.rid) return null;
  if (!ROOM_ROLES.includes(payload.role)) return null;
  if (!Number.isFinite(payload.exp) || payload.exp <= Math.trunc(finite(now, Date.now()))) return null;
  if (typeof payload.nonce !== 'string' || !payload.nonce) return null;
  return { v: payload.v, rid: payload.rid, role: payload.role, exp: payload.exp, nonce: payload.nonce };
}

/** Headers every resolved capability route must send. */
export function buildRoomHeaders() {
  return {
    'Referrer-Policy': 'no-referrer',
    'Cache-Control': 'no-store, no-cache, must-revalidate',
    'X-Robots-Tag': 'noindex, nofollow',
    'X-Content-Type-Options': 'nosniff',
  };
}

/**
 * Uniform neutral 404 for invalid, expired, revoked or tampered capability
 * paths. It is byte-identical for every rejection reason so an attacker cannot
 * use the response as an oracle, and it carries the same anti-cache /
 * anti-index headers as a resolved room.
 */
export function neutralCapabilityResponse() {
  return {
    status: 404,
    body: { error: 'Not found' },
    headers: buildRoomHeaders(),
  };
}

/**
 * Resolve a request path to a room capability.
 *
 * Accepts the polymorphic shapes `/chamber/<decoy>/<token>/<alias>` and
 * `/session/<decoy>/<token>`, plus the canonical `/room/<id>` for backward
 * compatibility (role null). Invalid, expired or tampered links resolve to
 * null so the caller can answer with a uniform neutral 404.
 */
export function resolvePolymorphicRoomPath(path, secret, now = Date.now()) {
  const clean = String(path ?? '').split('?')[0].split('#')[0].replace(/\/+$/, '');
  const canonical = /^\/room\/([^/]+)$/.exec(clean);
  if (canonical) {
    // Malformed percent-encoding, null bytes and (double-encoded) traversal
    // are invalid links, not server errors.
    const roomId = safeDecodeURIComponent(canonical[1]);
    if (roomId === null) return null;
    if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/.test(roomId)) return null;
    if (roomId.includes('..') || /%2e|%2f|%5c|%00/i.test(roomId)) return null;
    return {
      roomId,
      role: null,
      canonical: true,
      canonicalPath: `/room/${encodeURIComponent(roomId)}`,
      headers: buildRoomHeaders(),
    };
  }
  const segments = clean.split('/').filter(Boolean);
  if (segments.length < 3 || segments[0] !== 'chamber' && segments[0] !== 'session') return null;
  const token = segments[2];
  const payload = verifyRoomCapability(token, secret, now);
  if (!payload) return null;
  return {
    roomId: payload.rid,
    role: payload.role,
    canonical: false,
    canonicalPath: `/room/${encodeURIComponent(payload.rid)}`,
    expiresAt: payload.exp,
    nonce: payload.nonce,
    headers: buildRoomHeaders(),
  };
}
