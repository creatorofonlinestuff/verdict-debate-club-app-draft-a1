// 64-bit SimHash for near-duplicate argument detection.
//
// Each token shingle is hashed to 64 bits and every bit votes with the
// shingle's weight. The sign of the vote becomes the fingerprint bit, so two
// texts that differ by a few words share almost all of their bits. Hamming
// distance then answers "is this the same argument, edited?" in microseconds -
// no embedding model, no network round trip, fully deterministic.
//
// The fingerprint is exposed as a bigint (ES2022 target) but all hot-path
// arithmetic runs on two 32-bit halves so a lookup never allocates.

export const SIMHASH_BITS = 64;
export const DEFAULT_NEAR_DUPLICATE_DISTANCE = 6;

const MASK_64 = (1n << 64n) - 1n;

/** MurmurHash3 (x86, 32-bit) over UTF-16 code units. */
function murmur3(input: string, seed: number): number {
  let hash = seed >>> 0;
  for (let index = 0; index < input.length; index += 1) {
    let unit = input.charCodeAt(index);
    unit = Math.imul(unit, 0xcc9e2d51);
    unit = (unit << 15) | (unit >>> 17);
    unit = Math.imul(unit, 0x1b873593);
    hash ^= unit;
    hash = (hash << 13) | (hash >>> 19);
    hash = (Math.imul(hash, 5) + 0xe6546b64) | 0;
  }
  hash ^= input.length;
  hash ^= hash >>> 16;
  hash = Math.imul(hash, 0x85ebca6b);
  hash ^= hash >>> 13;
  hash = Math.imul(hash, 0xc2b2ae35);
  hash ^= hash >>> 16;
  return hash >>> 0;
}

/** Deterministic 64-bit token hash as [high, low] 32-bit halves. */
export function hash64(token: string): { hi: number; lo: number } {
  return { hi: murmur3(token, 0x9e3779b9), lo: murmur3(token, 0x85ebca6b) };
}

/** Words plus word bigrams and trigrams: order matters, one edit moves few shingles. */
export function simhashFeatures(text: string): string[] {
  const words = String(text ?? '')
    .toLowerCase()
    .normalize('NFKC')
    .match(/[\p{L}\p{N}]+/gu) ?? [];
  const features: string[] = [];
  for (const word of words) features.push(word);
  for (let index = 0; index + 1 < words.length; index += 1) features.push(`${words[index]} ${words[index + 1]}`);
  for (let index = 0; index + 2 < words.length; index += 1) features.push(`${words[index]} ${words[index + 1]} ${words[index + 2]}`);
  return features;
}

/** SimHash over explicit weighted features (useful for tests and custom n-grams). */
export function simhashWeighted(features: Iterable<readonly [string, number]>): bigint {
  const votes = new Float64Array(SIMHASH_BITS);
  for (const [feature, weight] of features) {
    const value = Number.isFinite(weight) ? weight : 0;
    if (!value) continue;
    const { hi, lo } = hash64(feature);
    for (let bit = 0; bit < 32; bit += 1) {
      const vote = ((lo >>> bit) & 1) === 1 ? value : -value;
      votes[bit] += vote;
      votes[bit + 32] += ((hi >>> bit) & 1) === 1 ? value : -value;
    }
  }
  let hi = 0;
  let lo = 0;
  for (let bit = 0; bit < 32; bit += 1) {
    if (votes[bit] > 0) lo = (lo | (1 << bit)) >>> 0;
    if (votes[bit + 32] > 0) hi = (hi | (1 << bit)) >>> 0;
  }
  return (BigInt(hi) << 32n) | BigInt(lo);
}

/** 64-bit SimHash of a text. Identical text always produces the identical value. */
export function simhash64(text: string): bigint {
  return simhashWeighted(simhashFeatures(text).map(feature => [feature, 1] as const));
}

/** Number of set bits in a 32-bit word (SWAR popcount). */
export function popcount32(value: number): number {
  let word = value >>> 0;
  word -= (word >>> 1) & 0x55555555;
  word = (word & 0x33333333) + ((word >>> 2) & 0x33333333);
  return (((word + (word >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24;
}

/** Hamming distance between two 64-bit fingerprints (0 = identical). */
export function hammingDistance(left: bigint, right: bigint): number {
  const difference = (left ^ right) & MASK_64;
  return popcount32(Number(difference & 0xffffffffn)) + popcount32(Number((difference >> 32n) & 0xffffffffn));
}

/** True when the fingerprints are within `threshold` bits of each other. */
export function isNearDuplicate(left: bigint, right: bigint, threshold = DEFAULT_NEAR_DUPLICATE_DISTANCE): boolean {
  return hammingDistance(left, right) <= Math.max(0, Math.floor(threshold));
}

/** Fixed-width hex for display, logs and cache keys. */
export function simhashHex(fingerprint: bigint): string {
  return (fingerprint & MASK_64).toString(16).padStart(16, '0');
}

type IndexEntry<T> = { value: T; fingerprint: bigint; savedAt: number };

/**
 * Bounded SimHash index with 16-bit banding.
 *
 * Two fingerprints within `bands - 1` bits must agree exactly on at least one
 * band (pigeonhole), so a threshold of 3 with 4 bands only compares real
 * candidates. Larger thresholds fall back to a bounded linear scan, which is
 * still microseconds for a few hundred entries.
 */
export class SimHashIndex<T> {
  private entries = new Map<T, IndexEntry<T>>();
  private buckets = new Map<string, IndexEntry<T>[]>();
  private maxEntries: number;
  private bands: number;
  private threshold: number;
  private now: () => number;
  private ttlMs: number;

  constructor(options: { maxEntries?: number; bands?: number; threshold?: number; now?: () => number; ttlMs?: number } = {}) {
    this.maxEntries = Math.max(1, Math.floor(options.maxEntries ?? 256));
    this.bands = Math.max(1, Math.min(8, Math.floor(options.bands ?? 4)));
    this.threshold = Math.max(0, Math.floor(options.threshold ?? 3));
    this.now = options.now ?? Date.now;
    this.ttlMs = Math.max(0, options.ttlMs ?? 0);
  }

  get size(): number {
    return this.entries.size;
  }

  /** Insert or refresh one value. Bounded: the oldest entry is evicted first. */
  set(value: T, fingerprint: bigint): void {
    this.delete(value);
    const entry: IndexEntry<T> = { value, fingerprint: fingerprint & MASK_64, savedAt: this.now() };
    this.entries.set(value, entry);
    for (let band = 0; band < this.bands; band += 1) {
      const key = `${band}:${this.bandOf(entry.fingerprint, band)}`;
      const bucket = this.buckets.get(key);
      if (bucket) bucket.push(entry);
      else this.buckets.set(key, [entry]);
    }
    while (this.entries.size > this.maxEntries) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) break;
      this.delete(oldest);
    }
  }

  delete(value: T): boolean {
    const entry = this.entries.get(value);
    if (!entry) return false;
    this.entries.delete(value);
    for (let band = 0; band < this.bands; band += 1) {
      const key = `${band}:${this.bandOf(entry.fingerprint, band)}`;
      const bucket = this.buckets.get(key);
      if (!bucket) continue;
      const next = bucket.filter(item => item !== entry);
      if (next.length) this.buckets.set(key, next);
      else this.buckets.delete(key);
    }
    return true;
  }

  clear(): void {
    this.entries.clear();
    this.buckets.clear();
  }

  private bandOf(fingerprint: bigint, band: number): number {
    return Number((fingerprint >> BigInt(band * 16)) & 0xffffn);
  }

  /** All entries within `threshold` bits, nearest first. */
  query(fingerprint: bigint, threshold = this.threshold): Array<{ value: T; distance: number }> {
    const target = fingerprint & MASK_64;
    const limit = Math.max(0, Math.floor(threshold));
    const now = this.now();
    const candidates = new Set<IndexEntry<T>>();
    if (limit < this.bands) {
      for (let band = 0; band < this.bands; band += 1) {
        const bucket = this.buckets.get(`${band}:${this.bandOf(target, band)}`);
        if (bucket) for (const entry of bucket) candidates.add(entry);
      }
    } else {
      for (const entry of this.entries.values()) candidates.add(entry);
    }
    const matches: Array<{ value: T; distance: number }> = [];
    for (const entry of candidates) {
      if (this.ttlMs > 0 && now - entry.savedAt > this.ttlMs) continue;
      const distance = hammingDistance(target, entry.fingerprint);
      if (distance <= limit) matches.push({ value: entry.value, distance });
    }
    return matches.sort((left, right) => left.distance - right.distance);
  }

  /** Closest entry within the threshold, or null. */
  nearest(fingerprint: bigint, threshold = this.threshold): { value: T; distance: number } | null {
    return this.query(fingerprint, threshold)[0] ?? null;
  }
}
