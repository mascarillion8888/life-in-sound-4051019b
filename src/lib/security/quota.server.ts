/**
 * Durable quota reservations (migration 0008, RPCs run as the caller).
 *
 * Every reservation is a *one-shot* claim: the database returns true only when
 * it inserted a fresh row, so replaying the same request cannot buy a second
 * provider call. Failures refund the claim, so a provider outage never costs
 * the user quota.
 *
 * `unavailable` means the RPC could not be reached or is missing (migration not
 * applied). Card generation treats that as a denial (paid image work); the text
 * endpoints fall back to a strict in-process limit — see `llm-guard.server.ts`.
 */
import type { Caller } from "./caller.server";

export type QuotaOutcome = "reserved" | "denied" | "unavailable";

export const LLM_BUCKETS = ["analysis", "story", "mood", "insight"] as const;
export type LlmBucket = (typeof LLM_BUCKETS)[number];

async function callRpc(caller: Caller, fn: string, args: Record<string, unknown>) {
  try {
    const { data, error } = await caller.supabase.rpc(fn, args);
    if (error) return { error: true as const, data: null };
    return { error: false as const, data };
  } catch {
    return { error: true as const, data: null };
  }
}

export async function reserveCardQuota(
  caller: Caller,
  reservationKey: string,
): Promise<QuotaOutcome> {
  const result = await callRpc(caller, "reserve_card_generation", { p_track_key: reservationKey });
  if (result.error) return "unavailable";
  return result.data === true ? "reserved" : "denied";
}

/** Refund a reservation whose provider work produced nothing. Best effort. */
export async function releaseCardQuota(caller: Caller, reservationKey: string): Promise<void> {
  await callRpc(caller, "release_card_generation", { p_track_key: reservationKey });
}

export async function reserveLlmQuota(caller: Caller, bucket: LlmBucket): Promise<QuotaOutcome> {
  const result = await callRpc(caller, "reserve_llm_call", { p_bucket: bucket });
  if (result.error) return "unavailable";
  return result.data === true ? "reserved" : "denied";
}

export async function releaseLlmQuota(caller: Caller, bucket: LlmBucket): Promise<void> {
  await callRpc(caller, "release_llm_call", { p_bucket: bucket });
}
