# User Data API

An Express + TypeScript (strict) API that serves mock user data behind an LRU
cache with a 60 second TTL, coalesces concurrent requests for the same id,
throttles clients with a layered rate limiter, routes the simulated database
call through a bounded async queue, and exposes cache stats and Prometheus
metrics. No external infrastructure is required to run or test it.

## Run

```bash
pnpm install      # or npm install
pnpm dev          # ts-node-dev, http://localhost:3000
```

```bash
pnpm build        # clean tsc output into dist/
pnpm start        # node dist/src/server.js
pnpm typecheck    # tsc --noEmit
pnpm lint         # eslint, strict
pnpm test         # vitest + supertest
```

Configuration is environment driven with sane defaults (see `src/config.ts`):
`PORT`, `CACHE_TTL_MS`, `CACHE_MAX_SIZE`, `DB_DELAY_MS`, `QUEUE_CONCURRENCY`,
`RL_SUSTAINED_MAX`, `RL_BURST_MAX`, and the matching window sizes.

## Endpoints

| Method | Path            | Description                                                        |
| ------ | --------------- | ------------------------------------------------------------------ |
| GET    | `/users/:id`    | Fetch a user. Validates a positive integer id. Cache then db.      |
| POST   | `/users`        | Create a user (zod validated). Server assigns the id. 201.         |
| DELETE | `/cache`        | Clear the entire cache. Returns the count removed.                 |
| GET    | `/cache-status` | size, hits, misses, hit ratio, evictions, average response time.   |
| GET    | `/metrics`      | Prometheus exposition (prom-client).                               |
| GET    | `/health`       | Liveness probe.                                                    |

`/users` and `/cache` are rate limited. `/health`, `/metrics`, and
`/cache-status` are not, so they stay reachable under load.

## Observing the caching effect

The simulated database has a fixed 200ms delay, so the cache effect is visible
in latency:

```bash
curl -s -w " [%{time_total}s]\n" http://localhost:3000/users/1   # cold ~0.200s
curl -s -w " [%{time_total}s]\n" http://localhost:3000/users/1   # warm ~0.001s
curl -s http://localhost:3000/cache-status                        # hits incremented
```

## Driving the rate limit

The limiter keys on `x-api-key` (or `x-user-id`, else IP). Six requests inside
the 10 second burst window trip the burst limit:

```bash
for i in $(seq 1 6); do
  curl -s -D - -o /dev/null -H 'x-api-key: demo' http://localhost:3000/users/1 \
    | grep -iE 'HTTP/|retry-after'
done
# request 6 -> HTTP/1.1 429 with "Retry-After: 10"
```

## Caching strategy

`src/cache/LRUCache.ts` is a hand-rolled generic `LRUCache<K, V>` (the README's
production swap is the `lru-cache` npm package; we implement it here to show the
mechanics).

- **Backed by a `Map`.** Insertion order is recency: the first key is least
  recently used, the last is most recently used. On a `get` hit the entry is
  deleted and re-set, moving it to the most-recent position.
- **TTL.** Each entry stores an absolute `expiresAt` (now + 60s by default). Both
  the lazy read path and the background sweeper share the same `now > expiresAt`
  staleness test.
- **Lazy expiry.** Every `get` checks `expiresAt` and evicts a stale entry on the
  spot, counting it as a miss.
- **Background sweep.** A `setInterval` scans and drops expired entries every few
  seconds so memory is reclaimed even for keys that are never read again. The
  timer is `.unref()`'d so it never keeps the process (or a test runner) alive,
  and `stopSweeper()` is exposed for clean teardown.
- **Capacity bound.** When size exceeds `maxSize`, the least recently used (first
  `Map` key) is evicted.
- **Stats.** `getStats()` reports `hits`, `misses`, `size`, and `evictions`.

404s are never cached. A `NotFoundError` rejects the fetch, so the catch path
neither caches a value nor caches negatively; the next request for that id tries
again.

## Async processing: single-flight plus bounded queue

`src/services/userService.ts` orchestrates the read path
`cache -> single-flight -> queue -> database`.

- **Single-flight (request coalescing).** On a cold miss, the first request
  starts the fetch and stores its promise in an `inFlight: Map<id, Promise>`.
  Concurrent requests for the same id await that same promise instead of each
  hitting the 200ms database. The in-flight entry is cleared in a `finally` so a
  later request triggers a fresh fetch. Net effect: N concurrent cold requests
  for one id cause exactly one database read (asserted in
  `test/singleflight.test.ts`).
- **Bounded async queue.** `src/queue/AsyncQueue.ts` runs at most `concurrency`
  (default 5) tasks at once with a pending array for backpressure. Tasks are
  async functions, so the event loop is never blocked. This is the "or a simple
  array-based queue" path the brief allows; it keeps the submission runnable
  with zero infrastructure.
- **Production path.** BullMQ + Redis is the upgrade for durability and
  multi-instance fan-out (the same pattern as Celery + Redis in Django). It is
  named here, not used, because it would require Redis.

## Rate limiting: dual sliding windows

`src/middleware/rateLimit.ts` implements two sliding windows checked together,
keyed per client:

- **Sustained:** at most 10 requests per rolling 60 seconds.
- **Burst:** at most 5 requests per rolling 10 seconds.

A request is rejected with HTTP 429, a meaningful JSON message, and a
`Retry-After` header if **either** window is full. Retry-After is computed from
whichever window blocked: the time until that window's oldest relevant timestamp
ages out. Each client keeps one timestamp array; both windows are derived from
it by counting timestamps inside each window. Idle client buckets are swept on an
interval so memory does not grow with the number of distinct clients.

**Why dual windows here.** A single **token bucket** (capacity 5 for burst,
refill 10 per minute) is the elegant unifying alternative and would be a fine
production choice. We chose explicit dual windows because they map one-to-one
onto the two stated limits, make the `Retry-After` math obvious, and are easy to
reason about and test.

## Error handling

- Typed error classes (`NotFoundError` 404, `ValidationError` 400,
  `RateLimitError` 429) carry their status and a stable machine `code`.
- One centralized Express error middleware maps every error (including zod
  failures) to a consistent shape `{ "error": { "code", "message" } }` and never
  leaks stack traces in production.
- An `asyncHandler` wrapper routes async route rejections into that middleware.

## Tests

`vitest` + `supertest`, isolated per file so config (read from env at import) and
the module-level timing singleton do not leak across suites.

- **Cache hit vs miss** and average response time via `/cache-status`.
- **TTL** expiry on lazy read with a shortened TTL.
- **Single-flight**: 20 concurrent cold requests hit the spied database once.
- **Rate limit**: burst trips at the 6th request with `Retry-After`; sustained
  trips past 10 in 60 seconds (deterministic via an injected clock).
- **404** unknown id, **400** non-numeric id and invalid POST body, **201** valid
  POST that is then a cache hit, **DELETE /cache** empties the cache.

## Project structure

```
src/
  app.ts                  express app, middleware wiring, routes, error handler
  server.ts               listen + graceful shutdown (stop sweepers, close server)
  config.ts               TTL, capacity, rate-limit windows, db delay, concurrency
  cache/LRUCache.ts       generic typed LRU + TTL + sweeper + stats
  db/userStore.ts         mockUsers + simulated 200ms getUser + addUser
  services/userService.ts cache + single-flight + queue orchestration
  queue/AsyncQueue.ts     bounded-concurrency in-process queue
  middleware/rateLimit.ts dual-window limiter, per-client buckets, Retry-After
  middleware/timing.ts    response-time measure -> running avg + histogram
  middleware/errorHandler.ts
  metrics/registry.ts     prom-client metrics
  routes/users.ts
  routes/cache.ts
  errors.ts
  types.ts
test/                     vitest + supertest
```
