import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getUser: vi.fn(),
  rpc: vi.fn(),
  createClient: vi.fn(),
  requestIp: vi.fn(),
}));
vi.mock("@supabase/supabase-js", () => ({ createClient: mocks.createClient }));
vi.mock("./request-ip.server", () => ({ requestIp: mocks.requestIp }));

import {
  __clearLlmInflight,
  authorizeLlmCall,
  dedupeLlmCall,
  releaseLlmCall,
} from "./llm-guard.server";
import { __resetRateLimits } from "./rate-limit.server";

const TOKEN = "header.payload.signature";

function session(id: string, isAnonymous = false) {
  mocks.getUser.mockResolvedValueOnce({
    data: { user: { id, is_anonymous: isAnonymous } },
    error: null,
  });
}

describe("authorizeLlmCall", () => {
  beforeEach(() => {
    __resetRateLimits();
    __clearLlmInflight();
    vi.stubEnv("VITE_SUPABASE_URL", "https://example.supabase.co");
    vi.stubEnv("VITE_SUPABASE_ANON_KEY", "anon-key");
    mocks.getUser.mockReset();
    mocks.rpc.mockReset().mockResolvedValue({ data: true, error: null });
    mocks.createClient.mockReset().mockReturnValue({
      auth: { getUser: mocks.getUser },
      rpc: mocks.rpc,
    });
    mocks.requestIp.mockReset().mockReturnValue("198.51.100.4");
  });
  afterEach(() => vi.unstubAllEnvs());

  it("denies a call with no token without contacting Supabase", async () => {
    await expect(authorizeLlmCall(null, "story", "prompt")).resolves.toBeNull();
    expect(mocks.createClient).not.toHaveBeenCalled();
  });

  it("denies a call whose session cannot be verified", async () => {
    mocks.getUser.mockResolvedValueOnce({ data: { user: null }, error: new Error("bad") });
    await expect(authorizeLlmCall(TOKEN, "story", "prompt")).resolves.toBeNull();
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("grants a verified caller and reserves durable quota", async () => {
    session("user-1");
    const grant = await authorizeLlmCall(TOKEN, "story", "prompt");
    expect(grant?.caller.userId).toBe("user-1");
    expect(grant?.degraded).toBe(false);
    expect(grant?.identity).toMatch(/^[a-f0-9]{64}$/);
    expect(mocks.rpc).toHaveBeenCalledWith("reserve_llm_call", { p_bucket: "story" });
  });

  it("denies when the durable quota refuses the call", async () => {
    session("user-1");
    mocks.rpc.mockResolvedValueOnce({ data: false, error: null });
    await expect(authorizeLlmCall(TOKEN, "story", "prompt")).resolves.toBeNull();
  });

  it("degrades to a strict local window when the quota function is missing", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
    try {
      mocks.rpc.mockResolvedValue({ data: null, error: { message: "function not found" } });
      // Degraded analysis window is 6/hour per user; stepping past each minute
      // keeps the 3/minute burst window out of the way.
      for (let i = 0; i < 6; i++) {
        if (i > 0 && i % 3 === 0) vi.setSystemTime(Date.now() + 61_000);
        session("user-1");
        const grant = await authorizeLlmCall(TOKEN, "analysis", `p${i}`);
        expect(grant?.degraded).toBe(true);
      }
      vi.setSystemTime(Date.now() + 61_000);
      session("user-1");
      await expect(authorizeLlmCall(TOKEN, "analysis", "p-final")).resolves.toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("applies a per-user burst window before the quota check", async () => {
    session("user-1");
    session("user-1");
    session("user-1");
    await expect(authorizeLlmCall(TOKEN, "analysis", "p1")).resolves.not.toBeNull();
    await expect(authorizeLlmCall(TOKEN, "analysis", "p2")).resolves.not.toBeNull();
    await expect(authorizeLlmCall(TOKEN, "analysis", "p3")).resolves.not.toBeNull();
    await expect(authorizeLlmCall(TOKEN, "analysis", "p4")).resolves.toBeNull();
    expect(mocks.rpc).toHaveBeenCalledTimes(3);
  });

  it("caps anonymous identities minted in a loop from one IP", async () => {
    for (let i = 0; i < 6; i++) {
      session(`anon-${i}`, true);
      await expect(authorizeLlmCall(TOKEN, "analysis", `p${i}`)).resolves.not.toBeNull();
    }
    session("anon-final", true);
    await expect(authorizeLlmCall(TOKEN, "analysis", "p-final")).resolves.toBeNull();
  });

  it("does not apply the IP gate to permanent accounts", async () => {
    for (let i = 0; i < 8; i++) {
      session(`user-${i}`);
      await expect(authorizeLlmCall(TOKEN, "analysis", `p${i}`)).resolves.not.toBeNull();
    }
  });
});

describe("dedupeLlmCall", () => {
  const grant = {
    caller: { userId: "user-1" },
    bucket: "story",
    identity: "digest-1",
    degraded: false,
  } as never;

  beforeEach(() => __clearLlmInflight());

  it("collapses concurrent identical requests into one provider call", async () => {
    const run = vi.fn(
      () => new Promise<string>((resolve) => setTimeout(() => resolve("shared"), 5)),
    );
    const [a, b] = await Promise.all([dedupeLlmCall(grant, run), dedupeLlmCall(grant, run)]);
    expect([a, b]).toEqual(["shared", "shared"]);
    expect(run).toHaveBeenCalledOnce();
  });

  it("never shares work between different users", async () => {
    const run = vi.fn(async () => "value");
    await Promise.all([
      dedupeLlmCall(grant, run),
      dedupeLlmCall({ ...(grant as object), caller: { userId: "user-2" } } as never, run),
    ]);
    expect(run).toHaveBeenCalledTimes(2);
  });

  it("clears the in-flight entry after completion so a retry runs again", async () => {
    const run = vi.fn(async () => "value");
    await dedupeLlmCall(grant, run);
    await dedupeLlmCall(grant, run);
    expect(run).toHaveBeenCalledTimes(2);
  });
});

describe("releaseLlmCall", () => {
  beforeEach(() => {
    mocks.rpc.mockReset().mockResolvedValue({ data: true, error: null });
    mocks.createClient.mockReturnValue({ auth: { getUser: mocks.getUser }, rpc: mocks.rpc });
  });

  it("refunds through the release RPC", async () => {
    await releaseLlmCall({
      caller: { supabase: { rpc: mocks.rpc } },
      bucket: "story",
      identity: "d",
      degraded: false,
    } as never);
    expect(mocks.rpc).toHaveBeenCalledWith("release_llm_call", { p_bucket: "story" });
  });

  it("skips the refund in degraded mode — no claim was ever made", async () => {
    await releaseLlmCall({
      caller: { supabase: { rpc: mocks.rpc } },
      bucket: "story",
      identity: "d",
      degraded: true,
    } as never);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("tolerates a null grant", async () => {
    await expect(releaseLlmCall(null)).resolves.toBeUndefined();
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
});
