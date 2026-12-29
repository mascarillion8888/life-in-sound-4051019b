/**
 * Authorization for the four LLM server functions (analysis, story, mood,
 * insight).
 *
 * Layered, cheapest first:
 *   1. verified Supabase session — anonymous identities included, no token = deny;
 *   2. per-user burst window (in-process);
 *   3. per-IP burst window for anonymous callers (Sybil control);
 *   4. durable per-user daily quota via `reserve_llm_call` (migration 0008).
 *
 * If the quota RPC is unreachable (migration not applied yet) the call is still
 * allowed under a much tighter in-process window, so deploying this change can
 * never silently switch the product's LLM features off — and can never leave
 * them unbounded either.
 */
import { normalizeAccessToken, resolveCaller, sha256Hex, type Caller } from "./caller.server";
import { reserveLlmQuota, releaseLlmQuota, type LlmBucket } from "./quota.server";
import { hitRateLimit } from "./rate-limit.server";
import { requestIp } from "./request-ip.server";

const BURST: Record<LlmBucket, { limit: number; windowMs: number }> = {
  analysis: { limit: 3, windowMs: 60_000 },
  story: { limit: 3, windowMs: 60_000 },
  mood: { limit: 24, windowMs: 60_000 },
  insight: { limit: 12, windowMs: 60_000 },
};

/** Per-IP ceiling for anonymous callers — anonymous ids are free to mint. */
const ANON_IP_BURST: Record<LlmBucket, { limit: number; windowMs: number }> = {
  analysis: { limit: 6, windowMs: 3_600_000 },
  story: { limit: 6, windowMs: 3_600_000 },
  mood: { limit: 80, windowMs: 3_600_000 },
  insight: { limit: 30, windowMs: 3_600_000 },
};

/** Used only while the durable quota function is missing. */
const DEGRADED: Record<LlmBucket, { limit: number; windowMs: number }> = {
  analysis: { limit: 6, windowMs: 3_600_000 },
  story: { limit: 6, windowMs: 3_600_000 },
  mood: { limit: 60, windowMs: 3_600_000 },
  insight: { limit: 20, windowMs: 3_600_000 },
};

export type LlmGrant = {
  caller: Caller;
  bucket: LlmBucket;
  /** One-way digest of the request identity — dedupe key, never raw text. */
  identity: string;
  /** True when the durable quota was not consulted (degraded mode). */
  degraded: boolean;
};

const INFLIGHT = new Map<string, Promise<unknown>>();
const MAX_INFLIGHT = 200;

export async function authorizeLlmCall(
  accessToken: unknown,
  bucket: LlmBucket,
  identity: string,
): Promise<LlmGrant | null> {
  const token = normalizeAccessToken(accessToken);
  if (!token) return null;

  const caller = await resolveCaller(token);
  if (!caller) return null;

  const burst = BURST[bucket];
  if (!hitRateLimit(`llm:${bucket}:${caller.userId}`, burst.limit, burst.windowMs).ok) {
    return null;
  }

  if (caller.isAnonymous) {
    const ip = requestIp();
    if (ip) {
      const ipWindow = ANON_IP_BURST[bucket];
      if (!hitRateLimit(`llm-ip:${bucket}:${ip}`, ipWindow.limit, ipWindow.windowMs).ok) {
        return null;
      }
    }
  }

  const digest = await sha256Hex(identity);
  const outcome = await reserveLlmQuota(caller, bucket);
  if (outcome === "denied") return null;

  const degraded = outcome === "unavailable";
  if (degraded) {
    const window = DEGRADED[bucket];
    if (
      !hitRateLimit(`llm-degraded:${bucket}:${caller.userId}`, window.limit, window.windowMs).ok
    ) {
      return null;
    }
  }

  return { caller, bucket, identity: digest, degraded };
}

/** Refund a claim whose provider call produced nothing. Best effort. */
export async function releaseLlmCall(grant: LlmGrant | null): Promise<void> {
  if (!grant || grant.degraded) return;
  await releaseLlmQuota(grant.caller, grant.bucket);
}

/**
 * Collapse concurrent identical requests (same user + bucket + identity) into
 * one provider call. Different users never share an entry.
 */
export async function dedupeLlmCall<T>(grant: LlmGrant, run: () => Promise<T>): Promise<T> {
  const key = `${grant.caller.userId}:${grant.bucket}:${grant.identity}`;
  const pending = INFLIGHT.get(key);
  if (pending) return pending as Promise<T>;

  const work = run();
  INFLIGHT.set(key, work);
  while (INFLIGHT.size > MAX_INFLIGHT) {
    const oldest = INFLIGHT.keys().next();
    if (oldest.done) break;
    INFLIGHT.delete(oldest.value);
  }
  try {
    return await work;
  } finally {
    if (INFLIGHT.get(key) === work) INFLIGHT.delete(key);
  }
}

/** Test-only: drop in-flight bookkeeping. */
export function __clearLlmInflight(): void {
  INFLIGHT.clear();
}
