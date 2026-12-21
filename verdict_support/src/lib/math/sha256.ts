// Portable SHA-256 for the shared fairness core.
//
// Web can reach for @noble/hashes, but the same modules also run inside React
// Native (Hermes has no WebCrypto) and in plain Node tests. This is the FIPS
// 180-4 compression function written against 32-bit integer ops only: no
// TextEncoder, no Buffer, no DOM - so one implementation serves every runtime.
// It is used for blind-ballot commitments and alias derivation, never as a
// replacement for the platform's authenticated-encryption vault.

const K = [
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
] as const;

const rotr = (value: number, bits: number): number => (value >>> bits) | (value << (32 - bits));

/** UTF-8 without TextEncoder, so Hermes and Node agree byte for byte. */
export function utf8Bytes(input: string): number[] {
  const bytes: number[] = [];
  const text = String(input ?? '');
  for (let index = 0; index < text.length; index += 1) {
    const code = text.codePointAt(index) ?? 0;
    if (code > 0xffff) index += 1;
    if (code < 0x80) bytes.push(code);
    else if (code < 0x800) bytes.push(0xc0 | (code >> 6), 0x80 | (code & 63));
    else if (code < 0x10000) bytes.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 63), 0x80 | (code & 63));
    else bytes.push(0xf0 | (code >> 18), 0x80 | ((code >> 12) & 63), 0x80 | ((code >> 6) & 63), 0x80 | (code & 63));
  }
  return bytes;
}

/** SHA-256 over raw bytes, returning the 32-byte digest. */
export function sha256Bytes(input: Uint8Array | number[]): Uint8Array {
  const bytes = Array.from(input, value => value & 0xff);
  const bitLength = bytes.length * 8;
  bytes.push(0x80);
  while (bytes.length % 64 !== 56) bytes.push(0);
  const high = Math.floor(bitLength / 0x100000000);
  const low = bitLength >>> 0;
  bytes.push((high >>> 24) & 0xff, (high >>> 16) & 0xff, (high >>> 8) & 0xff, high & 0xff);
  bytes.push((low >>> 24) & 0xff, (low >>> 16) & 0xff, (low >>> 8) & 0xff, low & 0xff);

  const state = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
  const words = new Array<number>(64).fill(0);
  for (let offset = 0; offset < bytes.length; offset += 64) {
    for (let index = 0; index < 16; index += 1) {
      const at = offset + index * 4;
      words[index] = ((bytes[at] << 24) | (bytes[at + 1] << 16) | (bytes[at + 2] << 8) | bytes[at + 3]) >>> 0;
    }
    for (let index = 16; index < 64; index += 1) {
      const s0 = rotr(words[index - 15], 7) ^ rotr(words[index - 15], 18) ^ (words[index - 15] >>> 3);
      const s1 = rotr(words[index - 2], 17) ^ rotr(words[index - 2], 19) ^ (words[index - 2] >>> 10);
      words[index] = (words[index - 16] + s0 + words[index - 7] + s1) >>> 0;
    }
    let [a, b, c, d, e, f, g, h] = state;
    for (let index = 0; index < 64; index += 1) {
      const s1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const choice = (e & f) ^ (~e & g);
      const temp1 = (h + s1 + choice + K[index] + words[index]) >>> 0;
      const s0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const majority = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (s0 + majority) >>> 0;
      h = g; g = f; f = e; e = (d + temp1) >>> 0;
      d = c; c = b; b = a; a = (temp1 + temp2) >>> 0;
    }
    state[0] = (state[0] + a) >>> 0; state[1] = (state[1] + b) >>> 0;
    state[2] = (state[2] + c) >>> 0; state[3] = (state[3] + d) >>> 0;
    state[4] = (state[4] + e) >>> 0; state[5] = (state[5] + f) >>> 0;
    state[6] = (state[6] + g) >>> 0; state[7] = (state[7] + h) >>> 0;
  }
  const digest = new Uint8Array(32);
  state.forEach((word, index) => {
    digest[index * 4] = (word >>> 24) & 0xff;
    digest[index * 4 + 1] = (word >>> 16) & 0xff;
    digest[index * 4 + 2] = (word >>> 8) & 0xff;
    digest[index * 4 + 3] = word & 0xff;
  });
  return digest;
}

export function bytesToHex(bytes: Uint8Array | number[]): string {
  return Array.from(bytes, value => (value & 0xff).toString(16).padStart(2, '0')).join('');
}

/** UTF-8 decoder paired with `utf8Bytes`, again without TextDecoder. */
export function utf8Decode(bytes: Uint8Array | number[]): string {
  const values = Array.from(bytes, value => value & 0xff);
  let text = '';
  for (let index = 0; index < values.length;) {
    const first = values[index];
    if (first < 0x80) { text += String.fromCharCode(first); index += 1; continue; }
    const width = first >= 0xf0 ? 4 : first >= 0xe0 ? 3 : 2;
    const points = values.slice(index + 1, index + width);
    const code = width === 2
      ? ((first & 0x1f) << 6) | (points[0] & 0x3f)
      : width === 3
        ? ((first & 0x0f) << 12) | ((points[0] & 0x3f) << 6) | (points[1] & 0x3f)
        : ((first & 0x07) << 18) | ((points[0] & 0x3f) << 12) | ((points[1] & 0x3f) << 6) | (points[2] & 0x3f);
    const safe = code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff) ? 0xfffd : code;
    text += String.fromCodePoint(safe);
    index += width;
  }
  return text;
}

export function hexToBytes(hex: string): number[] {
  const clean = String(hex ?? '').replace(/[^0-9a-f]/gi, '');
  const bytes: number[] = [];
  for (let index = 0; index + 1 < clean.length; index += 2) bytes.push(parseInt(clean.slice(index, index + 2), 16));
  return bytes;
}

/** Hex SHA-256 of a UTF-8 string (or raw bytes). */
export function sha256Hex(input: string | Uint8Array | number[]): string {
  return bytesToHex(sha256Bytes(typeof input === 'string' ? utf8Bytes(input) : input));
}
