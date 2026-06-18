import type { NextFunction, Request, Response } from 'express';
import { config } from '../config';
import { RateLimitError } from '../errors';

// Layered rate limiter: two sliding windows checked together per client.
//
//   Sustained: at most 10 requests per rolling 60s.
//   Burst:     at most 5 requests per rolling 10s.
//
// A request is rejected with 429 if EITHER window is full. Retry-After is
// computed from whichever window blocked (the time until its oldest relevant
// timestamp ages out).
//
// Implementation: one timestamp array per client. Both windows are derived from
// the same array by counting how many timestamps fall inside each window. This
// is the literal, easy-to-reason-about reading of the spec. A single token
// bucket (capacity 5, refill 10/min) is the elegant unifying alternative; we
// chose explicit dual windows because they map one-to-one onto the two stated
// limits and make the Retry-After math obvious. See README.

interface Bucket {
  // Sorted-ascending request timestamps (ms). Pruned to the larger window.
  timestamps: number[];
  // Last time this bucket was touched, for idle sweeping.
  lastSeen: number;
}

export interface RateLimiterOptions {
  sustainedMax: number;
  sustainedWindowMs: number;
  burstMax: number;
  burstWindowMs: number;
  idleSweepMs: number;
}

export class RateLimiter {
  private readonly buckets = new Map<string, Bucket>();
  private readonly opts: RateLimiterOptions;
  private readonly sweeper: ReturnType<typeof setInterval>;
  // The longest window; timestamps older than this are useless to either check.
  private readonly maxWindowMs: number;

  constructor(opts: RateLimiterOptions) {
    this.opts = opts;
    this.maxWindowMs = Math.max(opts.sustainedWindowMs, opts.burstWindowMs);

    // Periodically drop buckets that have not been seen for a while so memory
    // does not grow with the number of distinct clients.
    this.sweeper = setInterval(() => this.sweepIdle(), opts.idleSweepMs);
    this.sweeper.unref();
  }

  // Identify the client: prefer an explicit api key / user id header, else IP.
  private keyFor(req: Request): string {
    const apiKey = req.header('x-api-key');
    if (apiKey) return `key:${apiKey}`;
    const userId = req.header('x-user-id');
    if (userId) return `user:${userId}`;
    return `ip:${req.ip ?? 'unknown'}`;
  }

  /**
   * Check and record one request. Returns null if allowed, or a RateLimitError
   * (with a computed Retry-After) if either window is full. Does not record the
   * timestamp when blocked, so a blocked client does not push back its own
   * recovery time.
   */
  check(key: string, now = Date.now()): RateLimitError | null {
    let bucket = this.buckets.get(key);
    if (bucket === undefined) {
      bucket = { timestamps: [], lastSeen: now };
      this.buckets.set(key, bucket);
    }
    bucket.lastSeen = now;

    // Prune timestamps outside the largest window; the rest serve both checks.
    const cutoff = now - this.maxWindowMs;
    bucket.timestamps = bucket.timestamps.filter((t) => t > cutoff);

    const sustainedStart = now - this.opts.sustainedWindowMs;
    const burstStart = now - this.opts.burstWindowMs;

    const sustainedCount = bucket.timestamps.filter((t) => t > sustainedStart)
      .length;
    const burstCount = bucket.timestamps.filter((t) => t > burstStart).length;

    // Burst trips: oldest timestamp inside the burst window must age out.
    if (burstCount >= this.opts.burstMax) {
      const oldestInBurst = bucket.timestamps.find((t) => t > burstStart);
      const retryAfter = this.retrySeconds(oldestInBurst, this.opts.burstWindowMs, now);
      return new RateLimitError(
        `Burst limit exceeded: max ${this.opts.burstMax} requests per ${
          this.opts.burstWindowMs / 1000
        }s. Retry in ${retryAfter}s.`,
        retryAfter,
      );
    }

    // Sustained trips: oldest timestamp inside the sustained window must age out.
    if (sustainedCount >= this.opts.sustainedMax) {
      const oldestInSustained = bucket.timestamps.find((t) => t > sustainedStart);
      const retryAfter = this.retrySeconds(
        oldestInSustained,
        this.opts.sustainedWindowMs,
        now,
      );
      return new RateLimitError(
        `Sustained limit exceeded: max ${this.opts.sustainedMax} requests per ${
          this.opts.sustainedWindowMs / 1000
        }s. Retry in ${retryAfter}s.`,
        retryAfter,
      );
    }

    // Allowed: record this request.
    bucket.timestamps.push(now);
    return null;
  }

  // Seconds until the given oldest timestamp leaves its window. Always >= 1 so
  // Retry-After is never 0 when we just blocked the caller.
  private retrySeconds(oldest: number | undefined, windowMs: number, now: number): number {
    if (oldest === undefined) return Math.ceil(windowMs / 1000);
    const msUntilFree = oldest + windowMs - now;
    return Math.max(1, Math.ceil(msUntilFree / 1000));
  }

  private sweepIdle(): void {
    const cutoff = Date.now() - this.opts.idleSweepMs;
    for (const [key, bucket] of this.buckets) {
      if (bucket.lastSeen < cutoff) {
        this.buckets.delete(key);
      }
    }
  }

  stop(): void {
    clearInterval(this.sweeper);
  }

  /** Express middleware bound to this limiter instance. */
  middleware = (req: Request, res: Response, next: NextFunction): void => {
    const key = this.keyFor(req);
    const error = this.check(key);
    if (error !== null) {
      // Standard header so well-behaved clients back off.
      res.setHeader('Retry-After', String(error.retryAfterSeconds));
      next(error);
      return;
    }
    next();
  };
}

// Build a limiter from config, allowing callers (tests) to override any field.
export function createRateLimiter(
  overrides: Partial<RateLimiterOptions> = {},
): RateLimiter {
  return new RateLimiter({
    sustainedMax: config.rateLimit.sustainedMax,
    sustainedWindowMs: config.rateLimit.sustainedWindowMs,
    burstMax: config.rateLimit.burstMax,
    burstWindowMs: config.rateLimit.burstWindowMs,
    idleSweepMs: config.rateLimit.idleSweepMs,
    ...overrides,
  });
}
