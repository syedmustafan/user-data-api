import type { NextFunction, Request, Response } from 'express';
import { ZodError } from 'zod';
import { config } from '../config';
import { AppError, RateLimitError, ValidationError } from '../errors';
import { errorsTotal } from '../metrics/registry';

// Wraps an async route handler so a rejected promise reaches the centralized
// error middleware instead of hanging the request. Without this, an async throw
// is an unhandled rejection that Express never sees.
type AsyncRouteHandler = (
  req: Request,
  res: Response,
  next: NextFunction,
) => Promise<unknown>;

export function asyncHandler(handler: AsyncRouteHandler) {
  return (req: Request, res: Response, next: NextFunction): void => {
    handler(req, res, next).catch(next);
  };
}

interface ErrorBody {
  error: { code: string; message: string };
}

// Centralized error middleware. Maps every error to a consistent JSON shape and
// never leaks stack traces in production. Must keep the 4-arg signature for
// Express to treat it as an error handler.
export function errorHandler(
  err: unknown,
  _req: Request,
  res: Response,
  // next is unused but required so Express recognizes this as an error handler.
  _next: NextFunction,
): void {
  let statusCode = 500;
  let code = 'INTERNAL_ERROR';
  let message = 'Internal server error';

  if (err instanceof ZodError) {
    // Translate a zod failure into our ValidationError contract with a readable
    // summary of the first issue.
    statusCode = 400;
    code = new ValidationError('').code;
    const first = err.issues[0];
    message = first
      ? `${first.path.join('.') || 'body'}: ${first.message}`
      : 'Validation failed';
  } else if (err instanceof AppError) {
    statusCode = err.statusCode;
    code = err.code;
    message = err.message;
    if (err instanceof RateLimitError && !res.headersSent) {
      res.setHeader('Retry-After', String(err.retryAfterSeconds));
    }
  } else if (err instanceof Error && !config.isProduction) {
    // Surface the real message in non-production to aid debugging.
    message = err.message;
  }

  errorsTotal.inc({ code });

  // In production, include the stack only in server logs, never the response.
  if (statusCode >= 500) {
    // eslint-disable-next-line no-console -- server-side log of unexpected errors
    console.error(err);
  }

  const body: ErrorBody = { error: { code, message } };
  res.status(statusCode).json(body);
}
