import { Router } from 'express';
import { getTimingSnapshot } from '../middleware/timing';
import type { UserService } from '../services/userService';
import type { VenueService } from '../services/venueService';
import type { CacheStats } from '../types';

export function createCacheRouter(
  service: UserService,
  venueService?: VenueService,
): Router {
  const router = Router();

  // DELETE /cache -> clear everything, report count removed. Includes the venue
  // cache when present so cache-status size returns to 0 across both resources.
  router.delete('/', (_req, res) => {
    const removed = service.clearCache() + (venueService?.clearCache() ?? 0);
    res.json({ message: 'Cache cleared', removed });
  });

  return router;
}

// GET /cache-status -> size, hits, misses, hit ratio, evictions, avg response.
// venueService is optional and additive: when present, its cache stats are
// summed in so a /venue cache hit is reflected here too. With no /venue traffic
// the venue cache is empty, so the reported numbers are identical to before.
export function createCacheStatusRouter(
  service: UserService,
  venueService?: VenueService,
): Router {
  const router = Router();

  router.get('/', (_req, res) => {
    const userStats = service.getStats();
    const venueStats: CacheStats = venueService?.getStats() ?? {
      hits: 0,
      misses: 0,
      size: 0,
      evictions: 0,
    };
    const stats: CacheStats = {
      hits: userStats.hits + venueStats.hits,
      misses: userStats.misses + venueStats.misses,
      size: userStats.size + venueStats.size,
      evictions: userStats.evictions + venueStats.evictions,
    };
    const lookups = stats.hits + stats.misses;
    // Guard divide-by-zero before any traffic.
    const hitRatio = lookups === 0 ? 0 : Number((stats.hits / lookups).toFixed(4));
    const timing = getTimingSnapshot();

    res.json({
      size: stats.size,
      hits: stats.hits,
      misses: stats.misses,
      hitRatio,
      evictions: stats.evictions,
      averageResponseTimeMs: timing.averageResponseTimeMs,
      recentAverageResponseTimeMs: timing.recentAverageResponseTimeMs,
      requestCount: timing.requestCount,
    });
  });

  return router;
}
