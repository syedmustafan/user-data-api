import cors from 'cors';
import express, { type Express } from 'express';
import { UserService } from './services/userService';
import { VenueService } from './services/venueService';
import {
  createRateLimiter,
  type RateLimiter,
  type RateLimiterOptions,
} from './middleware/rateLimit';
import { timingMiddleware } from './middleware/timing';
import { errorHandler } from './middleware/errorHandler';
import { createUsersRouter } from './routes/users';
import { createCacheRouter, createCacheStatusRouter } from './routes/cache';
import { createVenueRouter } from './routes/venue';
import { registry } from './metrics/registry';
import { config } from './config';
import type { User } from './types';

export interface AppDeps {
  // Optional injected db read so tests can spy on the single-flight call count.
  getUserFn?: (id: number) => Promise<User>;
  // Optional rate-limit overrides so functional tests can relax limits and the
  // rate-limit suite can tighten them, without env-import timing fragility.
  rateLimit?: Partial<RateLimiterOptions>;
}

// Bundles the app with the stateful pieces a caller must shut down (sweepers).
export interface BuiltApp {
  app: Express;
  service: UserService;
  venueService: VenueService;
  rateLimiter: RateLimiter;
  // Stop all background timers. Call on shutdown and in test teardown.
  stop(): void;
}

export function createApp(deps: AppDeps = {}): BuiltApp {
  const app = express();
  const service = new UserService(deps.getUserFn);
  const venueService = new VenueService();
  const rateLimiter = createRateLimiter(deps.rateLimit);

  // --- Global middleware -----------------------------------------------------
  // Allow-list CORS so the integrated frontend origin can read the API. A '*'
  // entry restores the original allow-all behavior (see config.corsOrigins).
  const allowAll = config.corsOrigins.includes('*');
  app.use(cors(allowAll ? undefined : { origin: config.corsOrigins }));
  app.use(express.json());
  // Timing wraps everything so even rate-limited and 404 responses are measured.
  app.use(timingMiddleware);

  // --- Health & metrics (not rate limited) ----------------------------------
  app.get('/health', (_req, res) => {
    res.json({ status: 'ok', uptimeSeconds: Math.round(process.uptime()) });
  });

  app.get('/metrics', async (_req, res, next) => {
    try {
      res.set('Content-Type', registry.contentType);
      res.end(await registry.metrics());
    } catch (err) {
      next(err);
    }
  });

  // --- Rate-limited API ------------------------------------------------------
  // Applied to data routes only; health and metrics stay reachable under load.
  app.use('/users', rateLimiter.middleware, createUsersRouter(service));
  app.use('/cache', rateLimiter.middleware, createCacheRouter(service, venueService));
  app.use('/cache-status', createCacheStatusRouter(service, venueService));
  // Additive: venue read served through the venue cache + shared rate limiter.
  app.use('/venue', rateLimiter.middleware, createVenueRouter(venueService));

  // --- Centralized error handler (last) -------------------------------------
  app.use(errorHandler);

  return {
    app,
    service,
    venueService,
    rateLimiter,
    stop() {
      service.stop();
      venueService.stop();
      rateLimiter.stop();
    },
  };
}
