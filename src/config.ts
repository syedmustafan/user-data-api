// Central tunables. Everything that a test might want to shrink (TTL, windows,
// db delay) lives here and reads from env so test config can override without
// touching call sites. Defaults match the spec.

function intFromEnv(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const parsed = Number.parseInt(raw, 10);
  // Guard against NaN from a malformed env value rather than silently using 0.
  return Number.isFinite(parsed) ? parsed : fallback;
}

export const config = {
  port: intFromEnv('PORT', 4000),

  // Cache
  cacheTtlMs: intFromEnv('CACHE_TTL_MS', 60_000), // 60s per spec
  cacheMaxSize: intFromEnv('CACHE_MAX_SIZE', 1000),
  cacheSweepIntervalMs: intFromEnv('CACHE_SWEEP_INTERVAL_MS', 5_000),

  // Simulated database latency.
  dbDelayMs: intFromEnv('DB_DELAY_MS', 200),

  // Async queue bounded concurrency.
  queueConcurrency: intFromEnv('QUEUE_CONCURRENCY', 5),

  // Layered rate limiter: sustained 10/60s, burst 5/10s.
  rateLimit: {
    sustainedMax: intFromEnv('RL_SUSTAINED_MAX', 10),
    sustainedWindowMs: intFromEnv('RL_SUSTAINED_WINDOW_MS', 60_000),
    burstMax: intFromEnv('RL_BURST_MAX', 5),
    burstWindowMs: intFromEnv('RL_BURST_WINDOW_MS', 10_000),
    // Drop client buckets untouched for longer than the sustained window so
    // memory does not grow with the number of distinct clients seen.
    idleSweepMs: intFromEnv('RL_IDLE_SWEEP_MS', 120_000),
  },

  // CORS allow-list for the integrated frontend. Defaults to the Vite dev
  // origin. CORS_ORIGIN can override (comma-separated) or be set to '*' to keep
  // the original allow-all behavior. Always permits the frontend dev origin.
  corsOrigins: (process.env.CORS_ORIGIN ?? 'http://localhost:5173')
    .split(',')
    .map((o) => o.trim())
    .filter((o) => o.length > 0),

  isProduction: process.env.NODE_ENV === 'production',
} as const;

export type AppConfig = typeof config;
