import { Router } from 'express';
import type { VenueService } from '../services/venueService';

// GET /venue -> the cached venue document. Additive endpoint for the full-stack
// integration; mounted behind the shared rate limiter in app.ts so it exercises
// the existing cache + rate-limit infrastructure on a second resource.
export function createVenueRouter(service: VenueService): Router {
  const router = Router();

  router.get('/', (_req, res) => {
    res.json(service.getVenue());
  });

  return router;
}
