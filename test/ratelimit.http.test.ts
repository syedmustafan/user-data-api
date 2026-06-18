// Drive the rate limiter through the real HTTP stack with tight limits injected
// into the app (no env-import timing concerns).
import { afterAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { createApp, type BuiltApp } from '../src/app';

const built: BuiltApp = createApp({
  rateLimit: { sustainedMax: 10, burstMax: 5 },
});
const app = built.app;
afterAll(() => built.stop());

describe('rate limiting over HTTP', () => {
  it('returns 429 with Retry-After once the burst window is exceeded', async () => {
    // A fixed api key keys all these requests to one bucket regardless of IP.
    const key = 'burst-client';
    const send = () => request(app).get('/users/1').set('x-api-key', key);

    // First 5 within the burst window are allowed (200/404 are both fine; we
    // only care they are not rate limited).
    for (let i = 0; i < 5; i++) {
      const res = await send();
      expect(res.status).not.toBe(429);
    }

    // 6th trips the burst limit.
    const blocked = await send();
    expect(blocked.status).toBe(429);
    expect(blocked.headers['retry-after']).toBeDefined();
    expect(Number(blocked.headers['retry-after'])).toBeGreaterThan(0);
    expect(blocked.body.error.code).toBe('RATE_LIMITED');
  });
});
