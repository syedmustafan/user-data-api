import type { CacheStats } from '../types';

// One stored slot. We keep an absolute expiry timestamp rather than a relative
// TTL so that lazy reads and the background sweeper share the exact same
// staleness test (now > expiresAt) with no per-entry timer.
interface Entry<V> {
  value: V;
  expiresAt: number;
}

export interface LRUCacheOptions {
  maxSize: number;
  ttlMs: number;
  // How often the background sweeper scans for expired entries.
  sweepIntervalMs: number;
}

/**
 * Generic LRU cache with TTL.
 *
 * Recency is tracked by Map insertion order: the first key is the least
 * recently used and the last key is the most recently used. On a hit we delete
 * and re-set the key, which moves it to the end (most recent). This is the
 * standard "Map as ordered set" trick and avoids a hand-rolled linked list.
 *
 * Expiry is enforced two ways, as the spec requires:
 *  - Lazy: every get() checks expiresAt and evicts on the spot if stale.
 *  - Background sweep: a setInterval scans and drops expired entries so memory
 *    is reclaimed even for keys that are never read again. The timer is
 *    .unref()'d so it never keeps the process (or a test runner) alive.
 */
export class LRUCache<K, V> {
  private readonly store = new Map<K, Entry<V>>();
  private readonly maxSize: number;
  private readonly ttlMs: number;
  private readonly sweeper: ReturnType<typeof setInterval>;

  private hits = 0;
  private misses = 0;
  private evictions = 0;

  constructor(options: LRUCacheOptions) {
    this.maxSize = options.maxSize;
    this.ttlMs = options.ttlMs;

    this.sweeper = setInterval(() => this.sweep(), options.sweepIntervalMs);
    // Do not let the sweeper hold the event loop open. Critical for tests that
    // would otherwise hang waiting for this interval to clear.
    this.sweeper.unref();
  }

  get(key: K): V | undefined {
    const entry = this.store.get(key);

    if (entry === undefined) {
      this.misses++;
      return undefined;
    }

    if (this.isExpired(entry)) {
      // Stale on read: evict and count as a miss. Do not count this as an
      // eviction stat (those track capacity pressure, not TTL expiry).
      this.store.delete(key);
      this.misses++;
      return undefined;
    }

    // Fresh hit: move to most-recently-used position by re-inserting.
    this.store.delete(key);
    this.store.set(key, entry);
    this.hits++;
    return entry.value;
  }

  set(key: K, value: V): void {
    // If the key already exists, delete first so the re-insert lands it at the
    // most-recent end rather than keeping its old position.
    if (this.store.has(key)) {
      this.store.delete(key);
    }

    this.store.set(key, { value, expiresAt: Date.now() + this.ttlMs });

    // Capacity eviction: while over the bound, drop the oldest (first) key.
    // A while loop tolerates a maxSize that was lowered at runtime.
    while (this.store.size > this.maxSize) {
      const oldest = this.store.keys().next().value as K;
      this.store.delete(oldest);
      this.evictions++;
    }
  }

  /** Remove a single key. Returns true if something was deleted. */
  delete(key: K): boolean {
    return this.store.delete(key);
  }

  /** Clear everything and report how many entries were removed. */
  clear(): number {
    const removed = this.store.size;
    this.store.clear();
    return removed;
  }

  getStats(): CacheStats {
    return {
      hits: this.hits,
      misses: this.misses,
      size: this.store.size,
      evictions: this.evictions,
    };
  }

  /** Stop the background sweeper. Call on shutdown and in test teardown. */
  stopSweeper(): void {
    clearInterval(this.sweeper);
  }

  private isExpired(entry: Entry<V>): boolean {
    return Date.now() > entry.expiresAt;
  }

  private sweep(): void {
    const now = Date.now();
    for (const [key, entry] of this.store) {
      if (now > entry.expiresAt) {
        this.store.delete(key);
      }
    }
  }
}
