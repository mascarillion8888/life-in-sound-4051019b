import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getUser: vi.fn(),
  rpc: vi.fn(),
  serviceRpc: vi.fn(),
  createClient: vi.fn(),
  requestIp: vi.fn(),
}));
vi.mock("@supabase/supabase-js", () => ({ createClient: mocks.createClient }));
vi.mock("@/lib/security/request-ip.server", () => ({ requestIp: mocks.requestIp }));

import {
  authorizeCardGeneration,
  refundGeneration,
  reserveGeneration,
} from "./generation-security.server";
import { __resetRateLimits } from "@/lib/security/rate-limit.server";

const TOKEN = "header.payload.signature";
const CARD_CLAIM_ID = "00000000-0000-4000-8000-000000000001";

function caller(isAnonymous = true) {
  return {
    userId: "anonymous-user-1",
    isAnonymous,
    supabase: { auth: { getUser: mocks.getUser }, rpc: mocks.rpc },
  } as unknown as Parameters<typeof reserveGeneration>[0];
}

describe("authorizeCardGeneration", () => {
  beforeEach(() => {
    __resetRateLimits();
    vi.stubEnv("VITE_SUPABASE_URL", "https://example.supabase.co");
    vi.stubEnv("VITE_SUPABASE_ANON_KEY", "anon-key");
    mocks.getUser.mockReset().mockResolvedValue({
      data: { user: { id: "anonymous-user-1", is_anonymous: true } },
      error: null,
    });
    mocks.rpc.mockReset().mockResolvedValue({ data: CARD_CLAIM_ID, error: null });
    mocks.serviceRpc.mockReset().mockResolvedValue({ data: true, error: null });
    mocks.createClient
      .mockReset()
      .mockImplementation((_url: string, key: string) =>
        key === "service-key"
          ? { rpc: mocks.serviceRpc }
          : { auth: { getUser: mocks.getUser }, rpc: mocks.rpc },
      );
    mocks.requestIp.mockReset().mockReturnValue("203.0.113.7");
  });
  afterEach(() => vi.unstubAllEnvs());

  it("fails closed without a token and never contacts Supabase", async () => {
    await expect(authorizeCardGeneration(null, "itunes:42")).resolves.toBeNull();
    expect(mocks.createClient).not.toHaveBeenCalled();
  });

  it("rejects a malformed token before any network call", async () => {
    await expect(authorizeCardGeneration("not a jwt!", "itunes:42")).resolves.toBeNull();
    expect(mocks.createClient).not.toHaveBeenCalled();
  });

  it("rejects invalid sessions before reserving quota", async () => {
    mocks.getUser.mockResolvedValueOnce({
      data: { user: null },
      error: new Error("invalid token"),
    });
    await expect(authorizeCardGeneration(TOKEN, "itunes:42")).resolves.toBeNull();
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("rejects when the atomic quota reservation denies the request", async () => {
    mocks.rpc.mockResolvedValueOnce({ data: null, error: null });
    await expect(authorizeCardGeneration(TOKEN, "itunes:42", "prompt")).resolves.toBeNull();
  });

  it("fails closed when the quota function is unavailable (paid work)", async () => {
    mocks.rpc.mockResolvedValueOnce({ data: null, error: { message: "function not found" } });
    await expect(authorizeCardGeneration(TOKEN, "itunes:42", "prompt")).resolves.toBeNull();
  });

  it("accepts anonymous identities and stores only a one-way prompt digest", async () => {
    const access = await authorizeCardGeneration(TOKEN, "itunes:42", "private prompt");
    expect(access?.userId).toBe("anonymous-user-1");
    expect(access?.reservationKey).toMatch(/^itunes:42:[a-f0-9]{64}$/);
    expect(access?.claimId).toBe(CARD_CLAIM_ID);
    expect(mocks.rpc).toHaveBeenCalledWith("reserve_card_generation", {
      p_track_key: expect.stringMatching(/^itunes:42:[a-f0-9]{64}$/),
    });
    expect(JSON.stringify(mocks.rpc.mock.calls)).not.toContain("private prompt");
  });

  it("throttles a burst of anonymous requests for the same user", async () => {
    await expect(authorizeCardGeneration(TOKEN, "itunes:1")).resolves.not.toBeNull();
    await expect(authorizeCardGeneration(TOKEN, "itunes:2")).resolves.not.toBeNull();
    // Anonymous burst window is 2/minute — the third attempt never reaches the DB.
    await expect(authorizeCardGeneration(TOKEN, "itunes:3")).resolves.toBeNull();
    expect(mocks.rpc).toHaveBeenCalledTimes(2);
  });

  it("throttles anonymous identities minted in a loop from one IP", async () => {
    // 10 anonymous reservations per hour per IP; the 11th distinct identity is
    // refused even though its own per-user window is empty.
    for (let i = 0; i < 10; i++) {
      mocks.getUser.mockResolvedValueOnce({
        data: { user: { id: `anon-${i}`, is_anonymous: true } },
        error: null,
      });
      await expect(authorizeCardGeneration(TOKEN, `itunes:${i}`)).resolves.not.toBeNull();
    }
    mocks.getUser.mockResolvedValueOnce({
      data: { user: { id: "anon-final", is_anonymous: true } },
      error: null,
    });
    await expect(authorizeCardGeneration(TOKEN, "itunes:final")).resolves.toBeNull();
  });

  it("refunds the exact claim for its owner through the service-role RPC", async () => {
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "service-key");
    const access = await authorizeCardGeneration(TOKEN, "itunes:42", "prompt");
    expect(access).not.toBeNull();
    await refundGeneration(access);
    expect(mocks.serviceRpc).toHaveBeenCalledWith("release_card_generation", {
      p_user_id: "anonymous-user-1",
      p_claim_id: access?.claimId,
    });
  });

  it("never refunds through the caller's own client — that path is client-callable", async () => {
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "service-key");
    const access = await authorizeCardGeneration(TOKEN, "itunes:42", "prompt");
    mocks.rpc.mockClear();
    await refundGeneration(access);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("skips the refund entirely when no service-role key is configured", async () => {
    const access = await authorizeCardGeneration(TOKEN, "itunes:42", "prompt");
    mocks.rpc.mockClear();
    await refundGeneration(access);
    expect(mocks.serviceRpc).not.toHaveBeenCalled();
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("refunds nothing when there was no claim", async () => {
    await refundGeneration(null);
    expect(mocks.serviceRpc).not.toHaveBeenCalled();
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
});

describe("reserveGeneration — one-shot claims", () => {
  beforeEach(() => {
    __resetRateLimits();
    mocks.rpc.mockReset();
    mocks.requestIp.mockReset().mockReturnValue(null);
  });

  it("denies the replay of an already-spent claim", async () => {
    mocks.rpc.mockResolvedValueOnce({ data: CARD_CLAIM_ID, error: null });
    await expect(reserveGeneration(caller(false), "itunes:9", "p")).resolves.not.toBeNull();
    // The database reports "already reserved" for the second attempt.
    mocks.rpc.mockResolvedValueOnce({ data: null, error: null });
    await expect(reserveGeneration(caller(false), "itunes:9", "p")).resolves.toBeNull();
  });

  it("rejects an empty track key", async () => {
    await expect(reserveGeneration(caller(false), "   ", "p")).resolves.toBeNull();
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
});
