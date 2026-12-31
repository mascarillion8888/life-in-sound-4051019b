/**
 * In-process sliding-window limiter — the cheap first gate in front of every
 * paid provider call.
 *
 * Scope and limits are deliberate: this map lives in one server process, so on
 * a multi-instance deployment (Vercel) it is a burst/shape control, not the
 * durable quota (that is `quota.server.ts` + migration 0008). The map is
 * bounded so a flood of distinct keys cannot grow it without limit.
 */

const MAX_TRACKED_KEYS = 2000;

const HITS = new Map<string, number[]>();

export type RateLimitResult = { ok: boolean; retryAfterMs: number };

function evictOldest(): void {
  // Map preserves insertion order; the first key is the least recently touched.
  const oldest = HITS.keys().next();
  if (!oldest.done) HITS.delete(oldest.value);
}

/**
 * Record one hit and report whether the caller is still inside `limit` hits per
 * `windowMs`. Timestamps are pruned on every call, so idle keys drain away.
 */
export function hitRateLimit(
  key: string,
  limit: number,
  windowMs: number,
  now = Date.now(),
): RateLimitResult {
  if (limit <= 0) return { ok: false, retryAfterMs: windowMs };
  const cutoff = now - windowMs;
  const recent = (HITS.get(key) ?? []).filter((stamp) => stamp > cutoff);

  if (recent.length >= limit) {
    HITS.delete(key);
    HITS.set(key, recent);
    return { ok: false, retryAfterMs: Math.max(0, recent[0] + windowMs - now) };
  }

  recent.push(now);
  HITS.delete(key);
  HITS.set(key, recent);
  while (HITS.size > MAX_TRACKED_KEYS) evictOldest();
  return { ok: true, retryAfterMs: 0 };
}

/** Test-only: drop every tracked window. */
export function __resetRateLimits(): void {
  HITS.clear();
}

/** Test-only: inspect the bound. */
export function __rateLimitKeyCount(): number {
  return HITS.size;
}
