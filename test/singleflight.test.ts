import { describe, expect, it, vi, afterEach } from 'vitest';
import { UserService } from '../src/services/userService';
import type { User } from '../src/types';

describe('single-flight coalescing', () => {
  let service: UserService;
  afterEach(() => service?.stop());

  it('hits the database exactly once for N concurrent cold requests', async () => {
    const dbSpy = vi.fn(async (id: number): Promise<User> => {
      await new Promise((r) => setTimeout(r, 50));
      return { id, name: 'Concurrent', email: 'c@example.com' };
    });

    service = new UserService(dbSpy);

    // Fire 20 concurrent requests for the same cold id.
    const results = await Promise.all(
      Array.from({ length: 20 }, () => service.getById(2)),
    );

    expect(dbSpy).toHaveBeenCalledTimes(1);
    // All callers get the same value.
    for (const r of results) expect(r.id).toBe(2);
  });

  it('clears the in-flight entry after settling so the cache then serves hits', async () => {
    const dbSpy = vi.fn(async (id: number): Promise<User> => {
      return { id, name: 'X', email: 'x@example.com' };
    });
    service = new UserService(dbSpy);

    // First call populates the cache; the second is served from cache, so the
    // db is still only hit once and the in-flight map did not leak the promise.
    await service.getById(1);
    await service.getById(1);

    expect(dbSpy).toHaveBeenCalledTimes(1);
    expect(service.getStats().hits).toBe(1);
  });
});
