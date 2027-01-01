import { beforeEach, describe, expect, it } from "vitest";

import { __rateLimitKeyCount, __resetRateLimits, hitRateLimit } from "./rate-limit.server";

describe("hitRateLimit", () => {
  beforeEach(() => __resetRateLimits());

  it("allows up to the limit inside the window and denies the next hit", () => {
    const now = 1_000;
    expect(hitRateLimit("k", 2, 1_000, now).ok).toBe(true);
    expect(hitRateLimit("k", 2, 1_000, now + 1).ok).toBe(true);
    const denied = hitRateLimit("k", 2, 1_000, now + 2);
    expect(denied.ok).toBe(false);
    expect(denied.retryAfterMs).toBeGreaterThan(0);
  });

  it("forgets hits once the window has passed", () => {
    expect(hitRateLimit("k", 1, 1_000, 1_000).ok).toBe(true);
    expect(hitRateLimit("k", 1, 1_000, 1_500).ok).toBe(false);
    expect(hitRateLimit("k", 1, 1_000, 2_001).ok).toBe(true);
  });

  it("keeps independent windows per key", () => {
    expect(hitRateLimit("a", 1, 1_000, 1_000).ok).toBe(true);
    expect(hitRateLimit("b", 1, 1_000, 1_000).ok).toBe(true);
    expect(hitRateLimit("a", 1, 1_000, 1_000).ok).toBe(false);
  });

  it("denies everything for a zero limit", () => {
    expect(hitRateLimit("k", 0, 1_000, 1_000).ok).toBe(false);
  });

  it("bounds the number of tracked keys", () => {
    for (let i = 0; i < 2_500; i++) hitRateLimit(`key-${i}`, 5, 60_000, 1_000);
    expect(__rateLimitKeyCount()).toBeLessThanOrEqual(2_000);
  });
});
