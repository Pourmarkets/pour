export const HOT_ROUTE_CACHE_CONTROL = 'public, max-age=2, stale-while-revalidate=5';
export const DEFAULT_HOT_ROUTE_CACHE_TTL_MS = 2_000;
const DEFAULT_MAX_CACHE_ENTRIES = 500;

interface CacheEntry {
  readonly value: unknown;
  readonly expiresAtMs: number;
}

export interface SingleFlightTtlCacheOptions {
  readonly ttlMs: number;
  readonly maxEntries?: number;
  readonly nowMs?: () => number;
}

/** Bounded in-memory TTL cache with single-flight deduplication for hot read routes. */
export class SingleFlightTtlCache {
  private readonly ttlMs: number;
  private readonly maxEntries: number;
  private readonly nowMs: () => number;
  private readonly entries = new Map<string, CacheEntry>();
  private readonly inFlight = new Map<string, Promise<unknown>>();

  constructor(options: SingleFlightTtlCacheOptions) {
    this.ttlMs = options.ttlMs;
    this.maxEntries = options.maxEntries ?? DEFAULT_MAX_CACHE_ENTRIES;
    this.nowMs = options.nowMs ?? (() => Date.now());
  }

  getOrLoad<T>(key: string, loader: () => Promise<T>): Promise<T> {
    if (this.ttlMs <= 0) {
      return loader();
    }

    const now = this.nowMs();
    const cached = this.entries.get(key);
    if (cached) {
      if (now < cached.expiresAtMs) {
        return Promise.resolve(cached.value as T);
      }
      this.entries.delete(key);
    }

    const existing = this.inFlight.get(key);
    if (existing) {
      return existing as Promise<T>;
    }

    const pending = loader()
      .then((value) => {
        this.set(key, value);
        return value;
      })
      .finally(() => {
        if (this.inFlight.get(key) === pending) {
          this.inFlight.delete(key);
        }
      });

    this.inFlight.set(key, pending);
    return pending;
  }

  delete(key: string): void {
    this.entries.delete(key);
  }

  deleteByPrefix(prefix: string): void {
    for (const key of this.entries.keys()) {
      if (key.startsWith(prefix)) {
        this.entries.delete(key);
      }
    }
  }

  private set(key: string, value: unknown): void {
    const now = this.nowMs();
    if (this.entries.size >= this.maxEntries && !this.entries.has(key)) {
      for (const [k, entry] of this.entries.entries()) {
        if (entry.expiresAtMs <= now) {
          this.entries.delete(k);
        }
      }
      if (this.entries.size >= this.maxEntries) {
        const oldestKey = this.entries.keys().next().value;
        if (oldestKey !== undefined) {
          this.entries.delete(oldestKey);
        }
      }
    }
    this.entries.set(key, { value, expiresAtMs: now + this.ttlMs });
  }
}
