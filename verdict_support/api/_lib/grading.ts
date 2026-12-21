// Server-side helpers for the compact grading transport: re-exports the pure
// frame codec shared with the local server and adds a bounded warm-instance
// cache keyed by SHA-256(normalisedArgument + rubricHash).

import {
  gradingCacheKey, gradingFrames, rubricHashFor,
  type Grade,
} from '../../shared/grading-frames.mjs';

export { gradingCacheKey, gradingFrames, rubricHashFor };
export type { Grade };

export function isGrade(value: unknown): value is Grade {
  const record = value && typeof value === 'object' ? value as { criteria?: unknown } : null;
  if (!record || !Array.isArray(record.criteria) || !record.criteria.length) return false;
  return record.criteria.every(entry => {
    const item = entry && typeof entry === 'object' ? entry as { id?: unknown; score?: unknown; max?: unknown } : null;
    if (!item) return false;
    return typeof item.id === 'string' && Number.isFinite(Number(item.score)) && Number.isFinite(Number(item.max ?? 5));
  });
}

export type GradeCacheStats = { size: number; hits: number; misses: number; hitRate: number; maxEntries: number };

/** Bounded LRU + TTL cache: identical re-submissions never spend model tokens. */
export class BoundedGradeCache {
  private store = new Map<string, { grade: Grade; savedAt: number }>();
  private hits = 0;
  private misses = 0;
  private maxEntries: number;
  private ttlMs: number;
  private now: () => number;

  constructor(options: { maxEntries?: number; ttlMs?: number; now?: () => number } = {}) {
    this.maxEntries = Math.max(1, options.maxEntries ?? 100);
    this.ttlMs = Math.max(1000, options.ttlMs ?? 10 * 60_000);
    this.now = options.now ?? Date.now;
  }

  get(key: string): Grade | null {
    const entry = this.store.get(key);
    if (!entry || this.now() - entry.savedAt > this.ttlMs) {
      if (entry) this.store.delete(key);
      this.misses += 1;
      return null;
    }
    this.hits += 1;
    this.store.delete(key);
    this.store.set(key, entry);
    return entry.grade;
  }

  set(key: string, grade: Grade): void {
    this.store.delete(key);
    this.store.set(key, { grade, savedAt: this.now() });
    while (this.store.size > this.maxEntries) {
      const oldest = this.store.keys().next().value;
      if (oldest === undefined) break;
      this.store.delete(oldest);
    }
  }

  clear(): void {
    this.store.clear();
    this.hits = 0;
    this.misses = 0;
  }

  stats(): GradeCacheStats {
    const total = this.hits + this.misses;
    return {
      size: this.store.size,
      hits: this.hits,
      misses: this.misses,
      hitRate: total ? Math.round((this.hits / total) * 100) / 100 : 0,
      maxEntries: this.maxEntries,
    };
  }
}
