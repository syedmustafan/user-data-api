import type { NextFunction, Request, Response } from 'express';
import {
  httpRequestDurationSeconds,
  httpRequestsTotal,
} from '../metrics/registry';

// Maintains a running average response time and a small ring buffer of recent
// latencies for /cache-status, and feeds the prom-client histogram/counter.
// Kept as a module-level singleton because timing is a cross-cutting concern
// and there is one app per process.

const RING_SIZE = 100;
const latencyRing: number[] = [];
let ringIndex = 0;

let totalCount = 0;
let runningAvgMs = 0;

function record(ms: number): void {
  // Incremental running average: avg += (x - avg) / n. Avoids storing every
  // sample and avoids overflow from a growing sum.
  totalCount++;
  runningAvgMs += (ms - runningAvgMs) / totalCount;

  // Ring buffer of the most recent samples for a windowed view.
  latencyRing[ringIndex] = ms;
  ringIndex = (ringIndex + 1) % RING_SIZE;
}

export interface TimingSnapshot {
  averageResponseTimeMs: number;
  recentAverageResponseTimeMs: number;
  requestCount: number;
}

export function getTimingSnapshot(): TimingSnapshot {
  const recentAvg =
    latencyRing.length === 0
      ? 0
      : latencyRing.reduce((a, b) => a + b, 0) / latencyRing.length;
  return {
    averageResponseTimeMs: Number(runningAvgMs.toFixed(3)),
    recentAverageResponseTimeMs: Number(recentAvg.toFixed(3)),
    requestCount: totalCount,
  };
}

// Test helper to reset timing state between cases.
export function resetTiming(): void {
  latencyRing.length = 0;
  ringIndex = 0;
  totalCount = 0;
  runningAvgMs = 0;
}

export function timingMiddleware(
  req: Request,
  res: Response,
  next: NextFunction,
): void {
  const start = process.hrtime.bigint();

  res.on('finish', () => {
    const elapsedNs = Number(process.hrtime.bigint() - start);
    const elapsedMs = elapsedNs / 1e6;
    record(elapsedMs);

    // Prefer the matched route template over the raw path to bound label
    // cardinality. Falls back to the path if no route matched (e.g. 404).
    const route = req.route?.path ?? (req.baseUrl + req.path || req.path);
    const labels = {
      route: String(route),
      method: req.method,
      status: String(res.statusCode),
    };
    httpRequestsTotal.inc(labels);
    httpRequestDurationSeconds.observe(labels, elapsedMs / 1000);
  });

  next();
}
