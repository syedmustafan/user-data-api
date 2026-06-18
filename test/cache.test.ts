import { afterEach, describe, expect, it } from 'vitest';
import { LRUCache } from '../src/cache/LRUCache';

function makeCache(opts: { maxSize?: number; ttlMs?: number } = {}) {
  return new LRUCache<string, number>({
    maxSize: opts.maxSize ?? 3,
    ttlMs: opts.ttlMs ?? 60_000,
    sweepIntervalMs: 60_000,
  });
}

describe('LRUCache', () => {
  let cache: LRUCache<string, number>;
  afterEach(() => cache?.stopSweeper());

  it('returns undefined and counts a miss for absent keys', () => {
    cache = makeCache();
    expect(cache.get('nope')).toBeUndefined();
    expect(cache.getStats().misses).toBe(1);
  });

  it('returns the value and counts a hit when present and fresh', () => {
    cache = makeCache();
    cache.set('a', 1);
    expect(cache.get('a')).toBe(1);
    expect(cache.getStats().hits).toBe(1);
  });

  it('evicts the least recently used when over capacity', () => {
    cache = makeCache({ maxSize: 2 });
    cache.set('a', 1);
    cache.set('b', 2);
    // Touch 'a' so 'b' becomes least recently used.
    cache.get('a');
    cache.set('c', 3); // exceeds maxSize -> evicts 'b'
    expect(cache.get('b')).toBeUndefined();
    expect(cache.get('a')).toBe(1);
    expect(cache.get('c')).toBe(3);
    expect(cache.getStats().evictions).toBe(1);
  });

  it('expires entries after the TTL on lazy read', async () => {
    cache = makeCache({ ttlMs: 20 });
    cache.set('a', 1);
    await new Promise((r) => setTimeout(r, 35));
    expect(cache.get('a')).toBeUndefined();
  });

  it('clear() empties the cache and reports the count removed', () => {
    cache = makeCache();
    cache.set('a', 1);
    cache.set('b', 2);
    expect(cache.clear()).toBe(2);
    expect(cache.getStats().size).toBe(0);
  });
});
