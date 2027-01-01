/**
 * Durable quota reservations (migration 0008, RPCs run as the caller).
 *
 * Every reservation is a *one-shot* claim: the database returns a claim when it
 * inserted a fresh row, so replaying the same request cannot buy a second
 * provider call.
 *
 * Refunds run on a different trust path on purpose. `release_*` is executable
 * by `service_role` only, because a client that could delete its own claim
 * would reset its own daily cap. The Supabase secret key is read server-side from
 * `SUPABASE_SECRET_KEY` (preferred) or the legacy `SUPABASE_SERVICE_ROLE_KEY`
 * fallback. Neither is `VITE_`-prefixed or reaches the browser —
 * `npm run check:bundle` enforces that. Without a key a
 * refund is skipped (the claim stays spent), which fails safe for the quota.
 *
 * `unavailable` means the RPC could not be reached or is missing (migration not
 * applied). Every paid path treats that as a denial: no reserve, no provider.
 */
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

import { supabaseServerEnv, type Caller } from "./caller.server";

export type QuotaOutcome = "reserved" | "denied" | "unavailable";
export type CardClaimId = string;
export type CardReservation =
  | { outcome: "reserved"; claim: CardClaimId }
  | {
      outcome: "denied" | "unavailable";
    };

export const LLM_BUCKETS = ["analysis", "story", "mood", "insight"] as const;
export type LlmBucket = (typeof LLM_BUCKETS)[number];

/** Id of one durable LLM claim — the only thing a refund may name. */
export type LlmClaimId = number | string;

export type LlmReservation =
  { outcome: "reserved"; claim: LlmClaimId } | { outcome: "denied" | "unavailable" };

async function callRpc(caller: Caller, fn: string, args: Record<string, unknown>) {
  try {
    const { data, error } = await caller.supabase.rpc(fn, args);
    if (error) return { error: true as const, data: null };
    return { error: false as const, data };
  } catch {
    return { error: true as const, data: null };
  }
}

/**
 * Server-only client for the refund RPCs. Returns null when the service-role
 * key is not configured, in which case the refund is skipped — never downgraded
 * to the caller's client, which would reintroduce the client-callable path.
 */
function serviceClient(): SupabaseClient | null {
  const env = supabaseServerEnv();
  const serviceKey = process.env.SUPABASE_SECRET_KEY ?? process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!env || !serviceKey) return null;
  return createClient(env.url, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

async function callServiceRpc(fn: string, args: Record<string, unknown>): Promise<boolean> {
  const client = serviceClient();
  if (!client) return false;
  try {
    const { data, error } = await client.rpc(fn, args);
    return !error && data === true;
  } catch {
    return false;
  }
}

export async function reserveCardQuota(
  caller: Caller,
  reservationKey: string,
): Promise<CardReservation> {
  const result = await callRpc(caller, "reserve_card_generation", { p_track_key: reservationKey });
  if (result.error) return { outcome: "unavailable" };
  if (
    typeof result.data !== "string" ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(result.data)
  ) {
    return { outcome: "denied" };
  }
  return { outcome: "reserved", claim: result.data };
}

/** Refund only the immutable id returned for the original reservation. */
export async function releaseCardQuota(userId: string, claimId: CardClaimId): Promise<boolean> {
  return callServiceRpc("release_card_generation", {
    p_user_id: userId,
    p_claim_id: claimId,
  });
}

export async function reserveLlmQuota(
  caller: Caller,
  bucket: LlmBucket,
  requestKey: string,
): Promise<LlmReservation> {
  // The key is a SHA-256 digest produced by authorizeLlmCall; never send raw prompt text.
  if (!/^[a-f0-9]{64}$/.test(requestKey)) return { outcome: "denied" };
  const result = await callRpc(caller, "reserve_llm_call", {
    p_bucket: bucket,
    p_request_key: requestKey,
  });
  if (result.error) return { outcome: "unavailable" };
  if (result.data === null || result.data === undefined || result.data === false) {
    return { outcome: "denied" };
  }
  return { outcome: "reserved", claim: result.data as LlmClaimId };
}

/** Refund exactly one claim id. Never falls back to the caller's client. */
export async function releaseLlmQuota(userId: string, claim: LlmClaimId): Promise<boolean> {
  return callServiceRpc("release_llm_call", {
    p_user_id: userId,
    p_reservation_id: claim,
  });
}
