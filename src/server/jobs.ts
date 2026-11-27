// In-process job queue (NFR-04): an API handler enqueues work and responds immediately; jobs run
// one at a time on a later turn of the event loop. Tests and scenarios await `idle()` so results
// stay deterministic, and `hold()` keeps jobs pending to prove a response did not wait for them.

interface Job {
  name: string;
  run: () => void | Promise<void>;
}

export class JobQueue {
  #queue: Job[] = [];
  #running: string | null = null;
  #holds = 0;
  #idleWaiters: (() => void)[] = [];
  #queuedIdleWaiters: (() => void)[] = [];
  #scheduled = false;
  #background = new Set<symbol>();

  /** Track slow external work without blocking matching or clock jobs. Callers own room ordering. */
  background(name: string, run: () => Promise<void>): void {
    const token = Symbol(name);
    this.#background.add(token);
    void Promise.resolve()
      .then(run)
      .catch(() => console.error(`작업 실패 (${name})`))
      .finally(() => {
        this.#background.delete(token);
        if (this.size === 0) for (const resolve of this.#idleWaiters.splice(0)) resolve();
      });
  }

  /**
   * Queues `run`. With `coalesce`, a job of the same name that is still waiting to start absorbs
   * this one (a job that is already running does not: it may have read its input already).
   */
  enqueue(name: string, run: () => void | Promise<void>, options: { coalesce?: boolean } = {}): void {
    if (options.coalesce && this.#queue.some((job) => job.name === name)) return;
    this.#queue.push({ name, run });
    this.#schedule();
  }

  /** True while a job with this name is waiting or running. */
  isPending(name: string): boolean {
    return this.#running === name || this.#queue.some((job) => job.name === name);
  }

  get size(): number {
    return this.#queue.length + (this.#running === null ? 0 : 1) + this.#background.size;
  }

  /** Keeps queued jobs from starting until the returned release function is called. */
  hold(): () => void {
    this.#holds += 1;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.#holds -= 1;
      this.#schedule();
    };
  }

  /** Resolves once no job is queued or running. */
  idle(): Promise<void> {
    if (this.size === 0) return Promise.resolve();
    return new Promise((resolve) => this.#idleWaiters.push(resolve));
  }

  /** Matching and queued work only; API responses must not wait for external integrations. */
  queuedIdle(): Promise<void> {
    if (this.#queue.length === 0 && this.#running === null) return Promise.resolve();
    return new Promise((resolve) => this.#queuedIdleWaiters.push(resolve));
  }

  #schedule(): void {
    if (this.#scheduled || this.#running !== null || this.#holds > 0 || this.#queue.length === 0) return;
    this.#scheduled = true;
    setImmediate(() => {
      this.#scheduled = false;
      void this.#drain();
    });
  }

  async #drain(): Promise<void> {
    while (this.#holds === 0 && this.#running === null) {
      const job = this.#queue.shift();
      if (!job) break;
      this.#running = job.name;
      try {
        await job.run();
      } catch (error) {
        // A failed job changes nothing (its transaction rolled back); the next job retries the work.
        console.error(`작업 실패 (${job.name})`, error);
      } finally {
        this.#running = null;
      }
    }
    if (this.#queue.length === 0 && this.#running === null) {
      for (const resolve of this.#queuedIdleWaiters.splice(0)) resolve();
    }
    if (this.size === 0) {
      for (const resolve of this.#idleWaiters.splice(0)) resolve();
    }
  }
}
