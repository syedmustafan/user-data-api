// In-process async queue with bounded concurrency.
//
// Why not Bull/BullMQ here: those need Redis, and the brief explicitly allows a
// simple in-process queue so the submission runs with zero infrastructure. The
// production upgrade is BullMQ + Redis for durability and multi-instance
// fan-out (the same shape as Celery + Redis). See README.
//
// The queue keeps the event loop non-blocking: tasks are async functions, and
// at most `concurrency` of them are in flight at once. Extra tasks wait in an
// array (backpressure) and are pumped as workers free up.

type Task<T> = () => Promise<T>;

interface QueuedJob {
  run: () => Promise<void>;
}

export class AsyncQueue {
  private readonly concurrency: number;
  private active = 0;
  private readonly pending: QueuedJob[] = [];

  constructor(concurrency: number) {
    if (concurrency < 1) {
      throw new Error('AsyncQueue concurrency must be at least 1');
    }
    this.concurrency = concurrency;
  }

  /**
   * Enqueue a task and get back a promise that settles with the task's result.
   * The returned promise rejects if the task rejects, so callers handle errors
   * exactly as if they had awaited the task directly.
   */
  enqueue<T>(task: Task<T>): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      // Wrap the task so the worker loop can run it uniformly and so that
      // resolve/reject are tied to this specific enqueue call.
      this.pending.push({
        run: async () => {
          try {
            resolve(await task());
          } catch (err) {
            reject(err);
          }
        },
      });
      this.pump();
    });
  }

  /** Number of tasks waiting plus running. Useful for tests and metrics. */
  get size(): number {
    return this.pending.length + this.active;
  }

  // Start as many queued jobs as the concurrency budget allows.
  private pump(): void {
    while (this.active < this.concurrency && this.pending.length > 0) {
      const job = this.pending.shift();
      if (job === undefined) break;
      this.active++;
      // Fire and forget: the job's own resolve/reject already routed the result
      // to the caller. We only need to decrement and re-pump when it finishes.
      void job.run().finally(() => {
        this.active--;
        this.pump();
      });
    }
  }
}
