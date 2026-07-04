/**
 * Retry policy with exponential backoff and jitter.
 *
 * Centralizes how the scraper reacts to transient failures — chiefly HTTP 429
 * (Too Many Requests) — so navigation, extraction, and download code stays free
 * of retry boilerplate.
 */

import { sleep } from "./rate-limiter";
import { logger } from "./logger";

/** Thrown when a request keeps failing after the configured retry budget. */
export class RateLimitExhaustedError extends Error {
  readonly attempts: number;
  readonly lastStatus?: number;

  constructor(message: string, attempts: number, lastStatus?: number) {
    super(message);
    this.name = "RateLimitExhaustedError";
    this.attempts = attempts;
    this.lastStatus = lastStatus;
  }
}

export interface RetryPolicy {
  /** Maximum number of attempts (1 = no retry). */
  maxRetries: number;
  /** Base delay (ms) for the exponential term. */
  baseBackoffMs: number;
  /** Upper bound (ms) for a single wait. */
  maxBackoffMs: number;
}

/**
 * Compute the wait before the next attempt.
 *
 * Applies full jitter to an exponentially increasing base delay and clamps it
 * to a ceiling. A server-provided `Retry-After` is then treated as a hard floor
 * that is always honored, even if it exceeds the ceiling — the server's
 * explicit instruction takes precedence over our own backoff bounds.
 *
 * @param attempt      Zero-based index of the attempt that just failed.
 * @param retryAfterMs Delay requested by the server via `Retry-After`, if any.
 */
export function computeBackoffMs(
  attempt: number,
  policy: RetryPolicy,
  retryAfterMs?: number,
): number {
  const exponential = policy.baseBackoffMs * Math.pow(2, attempt);
  // Full jitter on the exponential term: random value in [0, exponential]
  // smooths out synchronized retries.
  const jittered = Math.random() * exponential;
  const backoff = Math.min(Math.round(jittered), policy.maxBackoffMs);
  // Retry-After is a floor: never wait less than the server asked for.
  return Math.max(backoff, retryAfterMs ?? 0);
}

/**
 * Parse a `Retry-After` header value into milliseconds.
 * Supports both the delta-seconds and HTTP-date forms.
 */
export function parseRetryAfter(headerValue: unknown): number | undefined {
  if (typeof headerValue !== "string" || headerValue.trim() === "") {
    return undefined;
  }
  const asSeconds = Number(headerValue);
  if (Number.isFinite(asSeconds)) {
    return Math.max(0, asSeconds * 1000);
  }
  const asDate = Date.parse(headerValue);
  if (Number.isFinite(asDate)) {
    return Math.max(0, asDate - Date.now());
  }
  return undefined;
}

/**
 * Execute an async operation with retry-on-429 semantics.
 *
 * The operation is invoked with the current attempt index. It should throw a
 * {@link RetryableError}-like object (carrying `status` and optional
 * `retryAfterMs`) to request a retry; any other throw propagates immediately.
 * When the budget is exhausted, a {@link RateLimitExhaustedError} is thrown.
 */
export interface RetryableError {
  status?: number;
  retryAfterMs?: number;
  retryable: boolean;
  message: string;
  /** Human-readable cause when there is no HTTP status (e.g. "timeout"). */
  reason?: string;
}

export async function withRetry<T>(
  operation: (attempt: number) => Promise<T>,
  policy: RetryPolicy,
  describe: string,
): Promise<T> {
  let lastStatus: number | undefined;

  for (let attempt = 0; attempt < policy.maxRetries; attempt++) {
    try {
      return await operation(attempt);
    } catch (err) {
      const retryable = err as Partial<RetryableError>;
      if (!retryable || retryable.retryable !== true) {
        // Not a rate-limit/transient error: let the caller handle it.
        throw err;
      }
      lastStatus = retryable.status;
      const isLastAttempt = attempt === policy.maxRetries - 1;
      if (isLastAttempt) break;

      const waitMs = computeBackoffMs(attempt, policy, retryable.retryAfterMs);
      const cause = retryable.status
        ? `status ${retryable.status}`
        : (retryable.reason ?? "network error");
      logger.warn(
        `${describe}: ${cause} (attempt ${attempt + 1}/${
          policy.maxRetries
        }); backing off ${waitMs}ms`,
      );
      await sleep(waitMs);
    }
  }

  throw new RateLimitExhaustedError(
    `${describe}: exhausted ${policy.maxRetries} attempts`,
    policy.maxRetries,
    lastStatus,
  );
}
