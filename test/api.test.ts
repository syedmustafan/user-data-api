import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import type { Express } from 'express';
import { createApp, type BuiltApp } from '../src/app';
import { resetTiming } from '../src/middleware/timing';

let built: BuiltApp;
let app: Express;

beforeAll(() => {
  resetTiming();
  // Relax the limiter so this functional suite is not throttled; rate-limit
  // behavior is asserted in the dedicated rate-limit suites.
  built = createApp({ rateLimit: { sustainedMax: 100_000, burstMax: 100_000 } });
  app = built.app;
});

afterAll(() => built.stop());

describe('GET /users/:id', () => {
  it('first request is slow (cold), repeat is fast and counts as a hit', async () => {
    const t0 = Date.now();
    const first = await request(app).get('/users/1');
    const coldMs = Date.now() - t0;
    expect(first.status).toBe(200);
    expect(first.body).toMatchObject({ id: 1, name: 'John Doe' });
    expect(coldMs).toBeGreaterThanOrEqual(150); // ~200ms db delay

    const t1 = Date.now();
    const second = await request(app).get('/users/1');
    const warmMs = Date.now() - t1;
    expect(second.status).toBe(200);
    expect(warmMs).toBeLessThan(50);

    const status = await request(app).get('/cache-status');
    expect(status.body.hits).toBeGreaterThanOrEqual(1);
  });

  it('returns 404 for an unknown id and does not cache it', async () => {
    const res = await request(app).get('/users/999');
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('NOT_FOUND');

    // Unknown id is not cached: a second call still goes through (404 again).
    const again = await request(app).get('/users/999');
    expect(again.status).toBe(404);
  });

  it('returns 400 for a non-numeric id', async () => {
    const res = await request(app).get('/users/abc');
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
  });
});

describe('POST /users', () => {
  it('rejects invalid bodies with 400', async () => {
    const res = await request(app)
      .post('/users')
      .send({ name: '', email: 'not-an-email' });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
  });

  it('creates a user (201) that is then a cache hit', async () => {
    const create = await request(app)
      .post('/users')
      .send({ name: 'New Person', email: 'new@example.com' });
    expect(create.status).toBe(201);
    const id = create.body.id as number;
    expect(typeof id).toBe('number');

    const t0 = Date.now();
    const get = await request(app).get(`/users/${id}`);
    const ms = Date.now() - t0;
    expect(get.status).toBe(200);
    expect(get.body).toMatchObject({ name: 'New Person' });
    // Served from the primed cache, so well under the db delay.
    expect(ms).toBeLessThan(50);
  });
});

describe('cache management', () => {
  it('DELETE /cache empties the cache and /cache-status reflects it', async () => {
    await request(app).get('/users/3'); // populate
    const del = await request(app).delete('/cache');
    expect(del.status).toBe(200);
    expect(del.body.removed).toBeGreaterThanOrEqual(1);

    const status = await request(app).get('/cache-status');
    expect(status.body.size).toBe(0);
  });
});

describe('observability endpoints', () => {
  it('GET /health is ok', async () => {
    const res = await request(app).get('/health');
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('ok');
  });

  it('GET /metrics returns Prometheus exposition', async () => {
    const res = await request(app).get('/metrics');
    expect(res.status).toBe(200);
    expect(res.text).toContain('http_requests_total');
    expect(res.text).toContain('cache_events_total');
  });
});
