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
 * Fail closed: the durable reservation is the only thing that authorizes a
 * provider call. When it cannot be obtained — quota exhausted, RPC missing,
 * database unreachable — the call is denied and no provider is contacted, so a
 * second isolate can never widen the ceiling with local counters. The server
 * functions turn that denial into their existing nullable result, which the UI
 * already answers with the deterministic fallback.
 *
 * One logical request, one durable claim: the in-process single-flight shares
 * the result with same-isolate followers. The database also enforces a unique
 * (user, bucket, request_key) claim, so a replay from another isolate is denied
 * before provider work instead of spending a second claim.
 */
import { normalizeAccessToken, resolveCaller, sha256Hex, type Caller } from "./caller.server";
import { reserveLlmQuota, releaseLlmQuota, type LlmBucket, type LlmClaimId } from "./quota.server";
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

/** A verified caller with a fingerprinted request — no claim spent yet. */
export type LlmAdmission = {
  caller: Caller;
  bucket: LlmBucket;
  /** One-way digest of the request identity — dedupe key, never raw text. */
  identity: string;
};

export type LlmGrant = LlmAdmission & {
  /** The exact durable claim; the only thing a refund may name. */
  claim: LlmClaimId;
};

const INFLIGHT = new Map<string, Promise<unknown>>();
const MAX_INFLIGHT = 200;

/**
 * Steps 1–3: verify the session and shape the burst. Deliberately does not
 * reserve — the claim belongs to the shared window in `dedupeLlmCall`, so a
 * follower cannot spend one.
 */
export async function authorizeLlmCall(
  accessToken: unknown,
  bucket: LlmBucket,
  identity: string,
): Promise<LlmAdmission | null> {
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

  return { caller, bucket, identity: await sha256Hex(identity) };
}

/** Refund the grant's own claim after a provider call produced nothing. */
export async function releaseLlmCall(grant: LlmGrant | null): Promise<void> {
  if (!grant) return;
  await releaseLlmQuota(grant.caller.userId, grant.claim);
}

/**
 * Steps 4–5: reserve one durable claim and run the provider call, collapsing
 * concurrent identical requests (same user + bucket + identity) into a single
 * claim and a single provider call.
 *
 * The claim is taken *inside* the shared window, so a follower never reserves:
 * N concurrent copies of one logical request cost one quota unit, not N. The
 * follower receives the leader's result, which is correct because the identity
 * (and therefore the prompt) is identical. Different users never share an
 * entry — the key is user-scoped. Across server isolates, the unique request
 * key in migration 0008 prevents a second reservation; that isolate returns
 * the controlled fallback rather than starting a duplicate provider call.
 *
 * At the in-flight ceiling, new distinct work is denied rather than evicting a
 * still-running entry. Eviction would let a replay of the evicted identity
 * reserve a second durable claim and start a duplicate provider call.
 *
 * `null` means "no claim" (denied, quota unreachable, capacity full, or the
 * provider path threw): the caller returns its controlled fallback and no
 * provider is contacted without a claim.
 */
export async function dedupeLlmCall<T>(
  admission: LlmAdmission,
  run: (grant: LlmGrant) => Promise<T>,
): Promise<T | null> {
  if (!/^[a-f0-9]{64}$/.test(admission.identity)) return null;
  const key = `${admission.caller.userId}:${admission.bucket}:${admission.identity}`;
  const pending = INFLIGHT.get(key);
  if (pending) return pending as Promise<T | null>;
  if (INFLIGHT.size >= MAX_INFLIGHT) return null;

  const work = (async (): Promise<T | null> => {
    const reservation = await reserveLlmQuota(
      admission.caller,
      admission.bucket,
      admission.identity,
    );
    // No durable claim, no provider call — including when the RPC is missing.
    if (reservation.outcome !== "reserved") return null;

    const grant: LlmGrant = { ...admission, claim: reservation.claim };
    try {
      return await run(grant);
    } catch {
      await releaseLlmCall(grant);
      return null;
    }
  })();

  INFLIGHT.set(key, work);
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
