/**
 * Tests for the retry/backoff logic (src/core/retry.ts).
 *
 * The key invariant here is the one that was fixed after a real failure:
 * `Retry-After` must act as a FLOOR — the scraper must never wait less than the
 * server asked for, even when the exponential backoff (with jitter) or its
 * ceiling would compute a smaller value.
 */
import { test } from "node:test";
import assert from "node:assert/strict";

import { computeBackoffMs, parseRetryAfter } from "../src/core/retry";

const policy = { maxRetries: 5, baseBackoffMs: 1000, maxBackoffMs: 60000 };

test("backoff grows with attempt and stays within [0, exponential]", () => {
  // Full jitter: value in [0, base * 2^attempt]. Sample many draws.
  for (let attempt = 0; attempt < 5; attempt++) {
    const cap = policy.baseBackoffMs * Math.pow(2, attempt);
    for (let i = 0; i < 200; i++) {
      const ms = computeBackoffMs(attempt, policy);
      assert.ok(ms >= 0, `attempt ${attempt}: ${ms} >= 0`);
      assert.ok(ms <= cap, `attempt ${attempt}: ${ms} <= ${cap}`);
    }
  }
});

test("backoff is clamped to maxBackoffMs", () => {
  const tight = { maxRetries: 10, baseBackoffMs: 1000, maxBackoffMs: 2000 };
  for (let i = 0; i < 200; i++) {
    // attempt 8 -> exponential 256000, must be clamped to 2000
    assert.ok(computeBackoffMs(8, tight) <= 2000);
  }
});

test("Retry-After is honored as a floor, even above the ceiling", () => {
  const tight = { maxRetries: 5, baseBackoffMs: 20, maxBackoffMs: 200 };
  // Server asks for 2000ms; backoff ceiling is only 200ms.
  for (let i = 0; i < 200; i++) {
    const ms = computeBackoffMs(0, tight, 2000);
    assert.ok(ms >= 2000, `expected >= 2000, got ${ms}`);
  }
});

test("parseRetryAfter reads delta-seconds", () => {
  assert.equal(parseRetryAfter("2"), 2000);
  assert.equal(parseRetryAfter("0"), 0);
});

test("parseRetryAfter reads an HTTP-date", () => {
  const future = new Date(Date.now() + 5000).toUTCString();
  const ms = parseRetryAfter(future);
  assert.ok(ms !== undefined && ms > 3000 && ms <= 5000, `got ${ms}`);
});

test("parseRetryAfter returns undefined for junk/empty", () => {
  assert.equal(parseRetryAfter(""), undefined);
  assert.equal(parseRetryAfter(undefined), undefined);
  assert.equal(parseRetryAfter("not-a-date"), undefined);
});
