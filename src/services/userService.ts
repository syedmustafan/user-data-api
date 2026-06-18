import { config } from '../config';
import { LRUCache } from '../cache/LRUCache';
import { AsyncQueue } from '../queue/AsyncQueue';
import { addUser, getUser as defaultGetUser } from '../db/userStore';
import { cacheEventsTotal } from '../metrics/registry';
import type { CacheStats, CreateUserInput, User } from '../types';

// Lets tests inject a spy in place of the real db read so they can assert how
// many times the "database" was actually hit under single-flight.
type GetUserFn = (id: number) => Promise<User>;

/**
 * Orchestrates the read path: cache -> single-flight -> queue -> database.
 *
 * Single-flight (request coalescing) is the headline concept. On a cold miss
 * for an id, the FIRST request starts the work and stores its promise in
 * inFlight. Concurrent requests for the same id find that promise and await it
 * instead of launching their own db call. The entry is cleared in a finally so
 * a later request re-triggers a fresh fetch. Net effect: N concurrent misses
 * for one id cause exactly one database read.
 */
export class UserService {
  readonly cache: LRUCache<number, User>;
  private readonly queue: AsyncQueue;
  private readonly getUser: GetUserFn;

  // Keyed by id. Holds the in-progress promise so concurrent callers share it.
  private readonly inFlight = new Map<number, Promise<User>>();

  constructor(getUserFn: GetUserFn = defaultGetUser) {
    this.cache = new LRUCache<number, User>({
      maxSize: config.cacheMaxSize,
      ttlMs: config.cacheTtlMs,
      sweepIntervalMs: config.cacheSweepIntervalMs,
    });
    this.queue = new AsyncQueue(config.queueConcurrency);
    this.getUser = getUserFn;
  }

  async getById(id: number): Promise<User> {
    // 1. Cache fast path.
    const cached = this.cache.get(id);
    if (cached !== undefined) {
      cacheEventsTotal.inc({ result: 'hit' });
      return cached;
    }
    cacheEventsTotal.inc({ result: 'miss' });

    // 2. Coalesce: if a fetch for this id is already running, await it.
    const existing = this.inFlight.get(id);
    if (existing !== undefined) {
      return existing;
    }

    // 3. Start a new fetch. Route the db read through the bounded queue so we
    //    never blow past concurrency under load. Cache on success.
    const fetchPromise = this.queue
      .enqueue(() => this.getUser(id))
      .then((user) => {
        // Only cache successful lookups. A NotFoundError rejects and is never
        // cached (no negative caching), per the spec's "never cache a 404".
        this.cache.set(id, user);
        return user;
      })
      .finally(() => {
        // Clear the in-flight slot whether the fetch resolved or rejected, so
        // failures do not get stuck and the next request retries.
        this.inFlight.delete(id);
      });

    this.inFlight.set(id, fetchPromise);
    return fetchPromise;
  }

  /** Create a user, prime the cache with it, and return it. */
  create(input: CreateUserInput): User {
    const user = addUser(input);
    // Prime the cache so an immediate GET is a hit, as the test expects.
    this.cache.set(user.id, user);
    return user;
  }

  clearCache(): number {
    return this.cache.clear();
  }

  getStats(): CacheStats {
    return this.cache.getStats();
  }

  /** Stop background work for clean shutdown / test teardown. */
  stop(): void {
    this.cache.stopSweeper();
  }
}
