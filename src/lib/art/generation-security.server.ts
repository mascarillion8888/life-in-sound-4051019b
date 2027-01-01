/**
 * Card generation authorization + quota.
 *
 * One call does four things, in this order, before any paid provider work:
 *   1. verifies the caller's Supabase session (anonymous identities allowed);
 *   2. applies a per-user burst window (tighter for anonymous callers);
 *   3. applies a per-IP window for anonymous callers — anonymous ids are free
 *      to mint, so a per-user cap alone would not bound a Sybil loop;
 *   4. reserves one ONE-SHOT claim keyed by track + prompt digest.
 *
 * The claim is one-shot on purpose: a replayed request gets `denied`, so one
 * reservation can never buy a second LLM/image call. `refundGeneration` gives
 * the claim back when the provider produced nothing.
 */
import {
  normalizeAccessToken,
  normalizeTrackKey,
  resolveCaller,
  sha256Hex,
  type Caller,
} from "@/lib/security/caller.server";
import { releaseCardQuota, reserveCardQuota } from "@/lib/security/quota.server";
import { hitRateLimit } from "@/lib/security/rate-limit.server";
import { requestIp } from "@/lib/security/request-ip.server";

const USER_BURST = { limit: 6, windowMs: 60_000 };
const ANON_BURST = { limit: 2, windowMs: 60_000 };
const ANON_IP_BURST = { limit: 10, windowMs: 3_600_000 };

export type GenerationAccess = {
  caller: Caller;
  userId: string;
  /** Deterministic request identity, stored without raw prompt text. */
  reservationKey: string;
  /** Immutable database claim id; a stale refund cannot delete a later retry. */
  claimId: string;
};

/**
 * Reserve one generation claim for an already-verified caller.
 * Returns null when the burst window or the durable quota denies it, and also
 * when the quota function is unavailable (paid work fails closed).
 */
export async function reserveGeneration(
  caller: Caller,
  trackKey: string,
  promptIdentity: string,
): Promise<GenerationAccess | null> {
  const key = normalizeTrackKey(trackKey);
  if (!key) return null;

  const burst = caller.isAnonymous ? ANON_BURST : USER_BURST;
  if (!hitRateLimit(`card:${caller.userId}`, burst.limit, burst.windowMs).ok) return null;

  if (caller.isAnonymous) {
    const ip = requestIp();
    if (ip && !hitRateLimit(`card-ip:${ip}`, ANON_IP_BURST.limit, ANON_IP_BURST.windowMs).ok) {
      return null;
    }
  }

  // Store only a one-way digest; raw memories/prompts never enter quota data.
  const digest = await sha256Hex(`${key}::${promptIdentity}`);
  const reservationKey = `${key.slice(0, 120)}:${digest}`;

  const outcome = await reserveCardQuota(caller, reservationKey);
  if (outcome.outcome !== "reserved") return null;

  return { caller, userId: caller.userId, reservationKey, claimId: outcome.claim };
}

/** Verify the token, then reserve. Convenience for single-shot entry points. */
export async function authorizeCardGeneration(
  accessToken: unknown,
  trackKey: string,
  promptIdentity = "",
): Promise<GenerationAccess | null> {
  if (!normalizeAccessToken(accessToken)) return null;
  const caller = await resolveCaller(accessToken);
  if (!caller) return null;
  return reserveGeneration(caller, trackKey, promptIdentity);
}

/**
 * Give this claim back after a failed provider call.
 *
 * Runs on the service-role path: `release_card_generation` is not executable by
 * clients (that would let them reset their own daily cap), and it names the
 * immutable claim id, so a delayed refund cannot release a later retry's claim.
 */
export async function refundGeneration(access: GenerationAccess | null): Promise<void> {
  if (!access) return;
  await releaseCardQuota(access.userId, access.claimId);
}
