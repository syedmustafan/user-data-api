import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { config } from '../config';
import { LRUCache } from '../cache/LRUCache';
import { cacheEventsTotal } from '../metrics/registry';
import type { CacheStats, Venue } from '../types';

// Additive second resource for the full-stack integration. The venue document
// is served through the SAME LRUCache + TTL machinery the user read-path uses,
// demonstrating the cache infrastructure on a non-user resource. It is fronted
// by the shared rate limiter at the route layer (see app.ts), so /venue is
// throttled identically to /users.
//
// Standalone safety: nothing here runs unless GET /venue is hit, and the venue
// cache is a separate instance, so existing user/cache/rate-limit behavior and
// tests are untouched.

const VENUE_CACHE_KEY = 'venue';

// Single fixed source on disk, copied from the frontend's public/venue.json.
// Resolved from this file's location: src/services -> ../../data in dev, and
// dist/src/services -> ../../../data when running the compiled build. The first
// existing candidate wins so both `pnpm dev` and `pnpm start` find it.
function resolveVenueFile(): string {
  const candidates = [
    join(__dirname, '..', '..', 'data', 'venue.json'), // src/services -> repo/data
    join(__dirname, '..', '..', '..', 'data', 'venue.json'), // dist/src/services -> repo/data
    join(process.cwd(), 'data', 'venue.json'), // fallback: run from repo root
  ];
  return candidates.find((p) => existsSync(p)) ?? candidates[0]!;
}

const VENUE_FILE = resolveVenueFile();

export class VenueService {
  // Same generic cache as the user path, sized for a single small document but
  // honoring the shared TTL/sweep config so expiry behavior is identical.
  private readonly cache = new LRUCache<string, Venue>({
    maxSize: config.cacheMaxSize,
    ttlMs: config.cacheTtlMs,
    sweepIntervalMs: config.cacheSweepIntervalMs,
  });

  // Lazily parsed disk read, memoized so we touch the filesystem at most once
  // per process even across TTL expiries.
  private fromDisk: Venue | undefined;

  /** Return the venue, served from cache on repeat reads (a cache hit). */
  getVenue(): Venue {
    const cached = this.cache.get(VENUE_CACHE_KEY);
    if (cached !== undefined) {
      cacheEventsTotal.inc({ result: 'hit' });
      return cached;
    }
    cacheEventsTotal.inc({ result: 'miss' });

    const venue = this.load();
    this.cache.set(VENUE_CACHE_KEY, venue);
    return venue;
  }

  getStats(): CacheStats {
    return this.cache.getStats();
  }

  clearCache(): number {
    return this.cache.clear();
  }

  stop(): void {
    this.cache.stopSweeper();
  }

  private load(): Venue {
    if (this.fromDisk === undefined) {
      this.fromDisk = JSON.parse(readFileSync(VENUE_FILE, 'utf-8')) as Venue;
    }
    return this.fromDisk;
  }
}
