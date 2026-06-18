import client from 'prom-client';

// Single prom-client registry for the whole app. Default Node/process metrics
// are collected too so /metrics is useful out of the box.
export const registry = new client.Registry();
client.collectDefaultMetrics({ register: registry });

// Requests by route + method + status. Route is the matched path template
// (e.g. /users/:id) not the raw URL, to keep cardinality bounded.
export const httpRequestsTotal = new client.Counter({
  name: 'http_requests_total',
  help: 'Total HTTP requests by route, method and status code',
  labelNames: ['route', 'method', 'status'] as const,
  registers: [registry],
});

// Latency histogram in seconds. Buckets span sub-ms cache hits up to the
// ~200ms cold path and a little beyond.
export const httpRequestDurationSeconds = new client.Histogram({
  name: 'http_request_duration_seconds',
  help: 'HTTP request latency in seconds by route and method',
  labelNames: ['route', 'method', 'status'] as const,
  buckets: [0.0005, 0.001, 0.005, 0.05, 0.1, 0.2, 0.3, 0.5, 1],
  registers: [registry],
});

// Cache hit/miss counter. Result label is 'hit' or 'miss'.
export const cacheEventsTotal = new client.Counter({
  name: 'cache_events_total',
  help: 'Cache lookups by result',
  labelNames: ['result'] as const,
  registers: [registry],
});

// Errors surfaced by the centralized handler, labelled by error code.
export const errorsTotal = new client.Counter({
  name: 'errors_total',
  help: 'Errors handled by the centralized error middleware',
  labelNames: ['code'] as const,
  registers: [registry],
});
