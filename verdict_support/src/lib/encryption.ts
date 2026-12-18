// Custom symmetric encryption layer using non-monotonic, mixed-alphabet
// substitution functions. Client-side obfuscation for local storage of
// sensitive personal notes — not a replacement for TLS or server-side
// encryption at rest.
//
// Design:
//   * Function A and Function B are 4-character keyed substitution boxes built
//     from mixed alphabets derived from a user passphrase.
//   * Each character is shifted by keys from A and B (position-based, so
//     encryption is independently reversible per character), plus a
//     non-monotonic step derived from a PRNG seeded by passphrase + salt.
//   * Non-monotonic means the step does not increase/decrease predictably;
//     it bounces based on a sine+xor mixer, so the same plaintext byte
//     encrypts differently at different positions/rounds.

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789 .,!?\'-@#$%&*()+=[]{}|:;<>/\\`~"_';
const ALPHA_LEN = ALPHABET.length;

function charIndex(char: string): number {
  return ALPHABET.indexOf(char);
}

function indexChar(index: number): string {
  return ALPHABET[((index % ALPHA_LEN) + ALPHA_LEN) % ALPHA_LEN];
}

/** Simple xorshift32 PRNG seeded from a string, deterministic. */
export class SeededPRNG {
  private state: number;
  constructor(seed: string) {
    let h = 0x811c9dc5;
    for (let i = 0; i < seed.length; i++) {
      h ^= seed.charCodeAt(i);
      h = (h * 0x01000193) >>> 0;
    }
    this.state = h >>> 0;
  }
  next(): number {
    let x = this.state;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    this.state = x >>> 0;
    return this.state;
  }
  nextRange(max: number): number {
    return this.next() % max;
  }
}

/** Build a 4-character mixed-alphabet function box from a key string. */
function buildFunctionBox(key: string): string[] {
  const rng = new SeededPRNG(key);
  const pool = ALPHABET.split('');
  for (let i = pool.length - 1; i > 0; i--) {
    const j = rng.nextRange(i + 1);
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  return pool;
}

/** Non-monotonic round step: bounces around instead of changing monotonically. */
function nonMonotonicStep(rng: SeededPRNG, position: number, round: number): number {
  const sine = Math.abs(Math.sin(position * 0.618033 + round * 1.414213));
  const xorPart = rng.next() % 97;
  return (Math.floor(sine * 97) ^ xorPart) % ALPHA_LEN;
}

/** Encrypt a string. Deterministic for same passphrase + salt. */
export function encrypt(plaintext: string, passphrase: string, salt: string): string {
  const boxA = buildFunctionBox(`A:${passphrase}:${salt}`);
  const boxB = buildFunctionBox(`B:${passphrase}:${salt}`);
  const rng = new SeededPRNG(`${passphrase}|${salt}`);
  const rounds = 3 + (rng.next() % 4); // 3-6 rounds, non-fixed count
  let working = plaintext;

  for (let round = 0; round < rounds; round++) {
    const roundRng = new SeededPRNG(`${passphrase}|${salt}|r${round}`);
    let out = '';
    for (let i = 0; i < working.length; i++) {
      const ch = working[i];
      const idx = charIndex(ch);
      if (idx < 0) { out += ch; continue; }
      const step = nonMonotonicStep(roundRng, i, round);
      const a = charIndex(boxA[i % 4]);
      const b = charIndex(boxB[(i + round) % 4]);
      out += indexChar(idx + a + b + step);
    }
    working = out;
  }
  return working;
}

/** Decrypt by reversing the same rounds. */
export function decrypt(ciphertext: string, passphrase: string, salt: string): string {
  const boxA = buildFunctionBox(`A:${passphrase}:${salt}`);
  const boxB = buildFunctionBox(`B:${passphrase}:${salt}`);
  const rng = new SeededPRNG(`${passphrase}|${salt}`);
  const rounds = 3 + (rng.next() % 4);
  let working = ciphertext;

  for (let round = rounds - 1; round >= 0; round--) {
    const roundRng = new SeededPRNG(`${passphrase}|${salt}|r${round}`);
    let out = '';
    for (let i = 0; i < working.length; i++) {
      const ch = working[i];
      const v = charIndex(ch);
      if (v < 0) { out += ch; continue; }
      const step = nonMonotonicStep(roundRng, i, round);
      const a = charIndex(boxA[i % 4]);
      const b = charIndex(boxB[(i + round) % 4]);
      out += indexChar(v - a - b - step);
    }
    working = out;
  }
  return working;
}

/** Derive a stable storage salt from user id + creation timestamp. */
export function deriveSalt(userId: string, createdAt: string): string {
  const rng = new SeededPRNG(`${userId}:${createdAt}`);
  const chars = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
  let salt = '';
  for (let i = 0; i < 16; i++) salt += chars[rng.next() % chars.length];
  return salt;
}
