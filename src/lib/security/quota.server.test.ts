/**
 * Trust boundary of the quota RPCs.
 *
 * Reserving runs as the caller (auth.uid() binds the claim to them). Refunding
 * runs as `service_role`, because a refund a client can trigger is a quota
 * reset. These tests prove the two paths never mix.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  createClient: vi.fn(),
  callerRpc: vi.fn(),
  serviceRpc: vi.fn(),
}));
vi.mock("@supabase/supabase-js", () => ({ createClient: mocks.createClient }));

import type { Caller } from "./caller.server";
import {
  releaseCardQuota,
  releaseLlmQuota,
  reserveCardQuota,
  reserveLlmQuota,
} from "./quota.server";

const REQUEST_KEY = "a".repeat(64);
const CARD_CLAIM_ID = "00000000-0000-4000-8000-000000000001";

function caller(): Caller {
  return {
    userId: "user-1",
    isAnonymous: false,
    supabase: { rpc: mocks.callerRpc },
  } as unknown as Caller;
}

describe("quota.server — reserve runs as the caller", () => {
  beforeEach(() => {
    mocks.callerRpc.mockReset();
    mocks.serviceRpc.mockReset();
    mocks.createClient
      .mockReset()
      .mockImplementation((_url: string, key: string) =>
        key === "service-key" || key === "secret-key"\n          ? { rpc: mocks.serviceRpc }\n          : { rpc: mocks.callerRpc },
      );
  });
  afterEach(() => vi.unstubAllEnvs());

  it("maps a fresh claim to `reserved`", async () => {
    mocks.callerRpc.mockResolvedValue({ data: CARD_CLAIM_ID, error: null });
    await expect(reserveCardQuota(caller(), "itunes:42:abc")).resolves.toEqual({
      outcome: "reserved",
      claim: CARD_CLAIM_ID,
    });
    expect(mocks.callerRpc).toHaveBeenCalledWith("reserve_card_generation", {
      p_track_key: "itunes:42:abc",
    });
  });

  it("maps a rejected claim to `denied`", async () => {
    mocks.callerRpc.mockResolvedValue({ data: null, error: null });
    await expect(reserveCardQuota(caller(), "itunes:42:abc")).resolves.toEqual({
      outcome: "denied",
    });
  });

  it("maps an unreachable RPC to `unavailable` — the caller must then deny", async () => {
    mocks.callerRpc.mockResolvedValue({ data: null, error: { message: "missing" } });
    await expect(reserveCardQuota(caller(), "itunes:42:abc")).resolves.toEqual({
      outcome: "unavailable",
    });
    mocks.callerRpc.mockRejectedValueOnce(new Error("network"));
    await expect(reserveCardQuota(caller(), "itunes:42:abc")).resolves.toEqual({
      outcome: "unavailable",
    });
  });

  it("returns the claim id for an LLM reservation", async () => {
    mocks.callerRpc.mockResolvedValue({ data: 42, error: null });
    await expect(reserveLlmQuota(caller(), "analysis", REQUEST_KEY)).resolves.toEqual({
      outcome: "reserved",
      claim: 42,
    });
    expect(mocks.callerRpc).toHaveBeenCalledWith("reserve_llm_call", {
      p_bucket: "analysis",
      p_request_key: REQUEST_KEY,
    });
  });

  it("rejects a non-hash request key before calling the RPC", async () => {
    await expect(reserveLlmQuota(caller(), "analysis", "raw prompt")).resolves.toEqual({
      outcome: "denied",
    });
    expect(mocks.callerRpc).not.toHaveBeenCalled();
  });

  it("treats a NULL claim (bucket full) as `denied`, not as a grant", async () => {
    mocks.callerRpc.mockResolvedValue({ data: null, error: null });
    await expect(reserveLlmQuota(caller(), "analysis", REQUEST_KEY)).resolves.toEqual({
      outcome: "denied",
    });
  });
});

describe("quota.server — refund runs as service_role only", () => {
  beforeEach(() => {
    vi.stubEnv("VITE_SUPABASE_URL", "https://example.supabase.co");
    vi.stubEnv("VITE_SUPABASE_ANON_KEY", "anon-key");
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "service-key");
    mocks.callerRpc.mockReset().mockResolvedValue({ data: true, error: null });
    mocks.serviceRpc.mockReset().mockResolvedValue({ data: true, error: null });
    mocks.createClient
      .mockReset()
      .mockImplementation((_url: string, key: string) =>
        key === "service-key" ? { rpc: mocks.serviceRpc } : { rpc: mocks.callerRpc },
      );
  });
  afterEach(() => vi.unstubAllEnvs());

  it("prefers the modern Supabase secret key and keeps the legacy fallback", async () => {
    vi.stubEnv("SUPABASE_SECRET_KEY", "secret-key");
    await releaseCardQuota("user-1", CARD_CLAIM_ID);
    expect(mocks.createClient).toHaveBeenCalledWith(
      "https://example.supabase.co",
      "secret-key",
      expect.anything(),
    );
  });

  it("builds the refund client with the service-role key", async () => {
    await releaseCardQuota("user-1", CARD_CLAIM_ID);
    expect(mocks.createClient).toHaveBeenCalledWith(
      "https://example.supabase.co",
      "service-key",
      expect.anything(),
    );
  });

  it("names the exact user + claim when refunding a card", async () => {
    await expect(releaseCardQuota("user-1", CARD_CLAIM_ID)).resolves.toBe(true);
    expect(mocks.serviceRpc).toHaveBeenCalledWith("release_card_generation", {
      p_user_id: "user-1",
      p_claim_id: CARD_CLAIM_ID,
    });
    expect(mocks.callerRpc).not.toHaveBeenCalled();
  });

  it("names the exact user + claim id when refunding an LLM call", async () => {
    await expect(releaseLlmQuota("user-1", 42)).resolves.toBe(true);
    expect(mocks.serviceRpc).toHaveBeenCalledWith("release_llm_call", {
      p_user_id: "user-1",
      p_reservation_id: 42,
    });
    expect(mocks.callerRpc).not.toHaveBeenCalled();
  });

  it("skips the refund when no service-role key exists instead of falling back", async () => {
    vi.unstubAllEnvs();
    vi.stubEnv("VITE_SUPABASE_URL", "https://example.supabase.co");
    vi.stubEnv("VITE_SUPABASE_ANON_KEY", "anon-key");
    await expect(releaseLlmQuota("user-1", 42)).resolves.toBe(false);
    await expect(releaseCardQuota("user-1", CARD_CLAIM_ID)).resolves.toBe(false);
    expect(mocks.serviceRpc).not.toHaveBeenCalled();
    expect(mocks.callerRpc).not.toHaveBeenCalled();
  });

  it("reports a failed refund instead of throwing", async () => {
    mocks.serviceRpc.mockRejectedValueOnce(new Error("boom"));
    await expect(releaseLlmQuota("user-1", 42)).resolves.toBe(false);
  });
});
