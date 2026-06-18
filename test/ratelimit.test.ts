import { describe, expect, it } from 'vitest';
import { RateLimiter } from '../src/middleware/rateLimit';

// Test the limiter unit directly with an injected clock (the `now` arg) so the
// rolling windows are deterministic and the suite does not have to wait real
// seconds.
function makeLimiter() {
  return new RateLimiter({
    sustainedMax: 10,
    sustainedWindowMs: 60_000,
    burstMax: 5,
    burstWindowMs: 10_000,
    idleSweepMs: 120_000,
  });
}

describe('RateLimiter dual windows', () => {
  it('allows up to the burst limit then 429s with Retry-After', () => {
    const rl = makeLimiter();
    const now = 1_000_000;
    // 5 allowed within the 10s burst window.
    for (let i = 0; i < 5; i++) {
      expect(rl.check('k', now + i * 100)).toBeNull();
    }
    // 6th inside the same 10s window trips the burst limit.
    const blocked = rl.check('k', now + 600);
    expect(blocked).not.toBeNull();
    expect(blocked?.statusCode).toBe(429);
    expect(blocked?.retryAfterSeconds).toBeGreaterThan(0);
    rl.stop();
  });

  it('allows more than burst once the burst window slides, until sustained trips', () => {
    const rl = makeLimiter();
    let now = 2_000_000;
    // Send 10 requests spaced 5.5s apart. That spacing is wider than nothing yet
    // keeps at most two requests inside any 10s burst window (so burst never
    // trips), while all 10 land inside the 60s sustained window. The 10th is at
    // +49.5s and the 11th at +55s, all within 60s of the first.
    const spacing = 5_500;
    for (let i = 0; i < 10; i++) {
      expect(rl.check('k', now + i * spacing)).toBeNull();
    }
    // 11th request: 10 prior requests still inside the 60s window -> sustained trips.
    now = now + 10 * spacing;
    const blocked = rl.check('k', now);
    expect(blocked).not.toBeNull();
    expect(blocked?.message).toContain('Sustained');
    rl.stop();
  });

  it('keys clients independently', () => {
    const rl = makeLimiter();
    const now = 3_000_000;
    for (let i = 0; i < 5; i++) rl.check('a', now + i);
    // Client 'a' is at its burst cap, but 'b' is fresh.
    expect(rl.check('b', now)).toBeNull();
    rl.stop();
  });
});
