import { Router } from 'express';
import { z } from 'zod';
import { asyncHandler } from '../middleware/errorHandler';
import { ValidationError } from '../errors';
import type { UserService } from '../services/userService';

// Body schema for POST /users. id is server-assigned so it is not accepted.
const createUserSchema = z.object({
  name: z.string().trim().min(1, 'name is required'),
  email: z.string().email('email must be a valid email address'),
});

export function createUsersRouter(service: UserService): Router {
  const router = Router();

  // GET /users/:id
  router.get(
    '/:id',
    asyncHandler(async (req, res) => {
      const raw = req.params.id;
      // Validate a positive integer. Reject decimals, signs, and non-numerics
      // rather than letting Number() silently coerce them.
      if (!/^\d+$/.test(raw)) {
        throw new ValidationError(`Invalid user id: ${raw}. Must be a positive integer.`);
      }
      const id = Number.parseInt(raw, 10);
      if (id < 1) {
        throw new ValidationError('User id must be a positive integer.');
      }

      // A NotFoundError thrown here propagates to the error handler as a 404.
      // It is never cached, satisfying "never cache a 404".
      const user = await service.getById(id);
      res.json(user);
    }),
  );

  // POST /users
  router.post(
    '/',
    asyncHandler(async (req, res) => {
      // zod parse throws ZodError on invalid input, mapped to 400 centrally.
      const input = createUserSchema.parse(req.body);
      const user = service.create(input);
      res.status(201).json(user);
    }),
  );

  return router;
}
