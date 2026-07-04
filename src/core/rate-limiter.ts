/**
 * Proactive request throttling.
 *
 * Combines two mechanisms to reduce the chance of tripping the server's rate
 * limit before it happens:
 *   - a minimum delay between the *start* of consecutive requests, and
 *   - a cap on the number of concurrent in-flight requests.
 *
 * This is deliberately simple (no external queue library) to stay within the
 * challenge's allowed dependencies.
 */

/** Sleep helper returning a promise that resolves after `ms` milliseconds. */
export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class RateLimiter {
  private readonly minDelayMs: number;
  private readonly maxConcurrency: number;

  /** Timestamp (ms) after which the next request is allowed to start. */
  private nextAllowedAt = 0;
  /** Number of requests currently in flight. */
  private active = 0;
  /** FIFO queue of resolvers waiting for a concurrency slot. */
  private readonly waiters: Array<() => void> = [];

  constructor(minDelayMs: number, maxConcurrency = 1) {
    this.minDelayMs = Math.max(0, minDelayMs);
    this.maxConcurrency = Math.max(1, maxConcurrency);
  }

  /**
   * Acquire a slot before issuing a request. Resolves once both the
   * concurrency limit and the minimum spacing allow the request to proceed.
   * The caller MUST invoke `release()` (via the returned function) afterwards.
   */
  async acquire(): Promise<() => void> {
    await this.acquireSlot();
    await this.waitForSpacing();
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.releaseSlot();
    };
  }

  /** Wait until a concurrency slot is available. */
  private acquireSlot(): Promise<void> {
    if (this.active < this.maxConcurrency) {
      this.active++;
      return Promise.resolve();
    }
    return new Promise<void>((resolve) => {
      this.waiters.push(() => {
        this.active++;
        resolve();
      });
    });
  }

  /** Release a concurrency slot and wake the next waiter, if any. */
  private releaseSlot(): void {
    this.active--;
    const next = this.waiters.shift();
    if (next) next();
  }

  /** Enforce the minimum spacing between consecutive request starts. */
  private async waitForSpacing(): Promise<void> {
    const now = Date.now();
    const startAt = Math.max(now, this.nextAllowedAt);
    // Reserve this request's start slot before actually waiting.
    this.nextAllowedAt = startAt + this.minDelayMs;
    const waitMs = startAt - now;
    if (waitMs > 0) await sleep(waitMs);
  }
}
