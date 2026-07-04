/**
 * Resilient HTTP client.
 *
 * Wraps a single axios instance with:
 *   - a persistent cookie jar (required to keep the JSF session / ViewState),
 *   - a shared {@link RateLimiter} for proactive throttling,
 *   - centralized retry-on-429 using exponential backoff.
 *
 * Every outbound request in the scraper goes through this client so that
 * session handling and rate-limit resilience are uniform and defined in one
 * place.
 */

import axios, {
  type AxiosInstance,
  type AxiosRequestConfig,
  type AxiosResponse,
} from "axios";
import { wrapper } from "axios-cookiejar-support";
import { CookieJar } from "tough-cookie";

import type { ScraperConfig } from "../config";
import { RateLimiter } from "./rate-limiter";
import {
  parseRetryAfter,
  withRetry,
  type RetryableError,
  type RetryPolicy,
} from "./retry";
import { logger } from "./logger";

/** HTTP status codes that justify a retry with backoff. */
const RETRYABLE_STATUS = new Set([429, 503]);

export class HttpClient {
  private readonly axiosInstance: AxiosInstance;
  private readonly limiter: RateLimiter;
  private readonly retryPolicy: RetryPolicy;
  private readonly requestTimeoutMs: number;
  readonly jar: CookieJar;

  constructor(config: ScraperConfig) {
    this.jar = new CookieJar();
    this.limiter = new RateLimiter(
      config.minRequestDelayMs,
      config.maxConcurrency,
    );
    this.requestTimeoutMs = config.requestTimeoutMs;
    this.retryPolicy = {
      maxRetries: config.maxRetries,
      baseBackoffMs: config.baseBackoffMs,
      maxBackoffMs: config.maxBackoffMs,
    };

    this.axiosInstance = wrapper(
      axios.create({
        timeout: config.requestTimeoutMs,
        jar: this.jar,
        withCredentials: true,
        // Treat only 5xx as thrown by axios; we inspect 4xx (incl. 429)
        // ourselves so the retry layer can decide what is retryable.
        validateStatus: () => true,
        maxRedirects: 5,
        headers: {
          "User-Agent": config.userAgent,
          "Accept-Language": "es-PE,es;q=0.9,en;q=0.8",
        },
      }),
    );
  }

  /**
   * Perform a request with throttling and retry-on-429.
   *
   * Throttle spacing is re-applied on every attempt (not just the first) so
   * retries also respect the configured minimum delay. A non-retryable HTTP
   * error status is returned to the caller as a normal response for it to
   * handle; retryable statuses drive the backoff loop.
   */
  async request<T = unknown>(
    reqConfig: AxiosRequestConfig,
    describe = `${reqConfig.method ?? "GET"} ${reqConfig.url ?? ""}`,
  ): Promise<AxiosResponse<T>> {
    return withRetry<AxiosResponse<T>>(
      async () => {
        const release = await this.limiter.acquire();
        try {
          const response = await this.axiosInstance.request<T>(reqConfig);
          if (RETRYABLE_STATUS.has(response.status)) {
            const retryAfterMs = parseRetryAfter(
              response.headers?.["retry-after"],
            );
            const error: RetryableError = {
              retryable: true,
              status: response.status,
              retryAfterMs,
              message: `${describe} -> HTTP ${response.status}`,
            };
            throw error;
          }
          return response;
        } catch (err) {
          // Re-throw our synthetic retryable error untouched.
          if ((err as RetryableError)?.retryable === true) throw err;
          // Network-level errors (timeouts, resets) are treated as retryable.
          const message = err instanceof Error ? err.message : String(err);
          const code = (err as { code?: string })?.code;
          const isTimeout =
            code === "ECONNABORTED" ||
            code === "ETIMEDOUT" ||
            /timeout/i.test(message);
          const reason = isTimeout
            ? `timeout after ${this.requestTimeoutMs}ms (server not responding)`
            : `network error: ${message}`;
          logger.debug(`${describe}: ${reason}`);
          const networkError: RetryableError = {
            retryable: true,
            reason,
            message: `${describe} -> ${message}`,
          };
          throw networkError;
        } finally {
          release();
        }
      },
      this.retryPolicy,
      describe,
    );
  }

  /** Convenience GET returning the full response. */
  get<T = unknown>(
    url: string,
    config: AxiosRequestConfig = {},
  ): Promise<AxiosResponse<T>> {
    return this.request<T>({ ...config, method: "GET", url });
  }

  /** Convenience POST returning the full response. */
  post<T = unknown>(
    url: string,
    data?: unknown,
    config: AxiosRequestConfig = {},
  ): Promise<AxiosResponse<T>> {
    return this.request<T>({ ...config, method: "POST", url, data });
  }
}
