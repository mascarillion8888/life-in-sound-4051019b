import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getUser: vi.fn(),
  rpc: vi.fn(),
  serviceRpc: vi.fn(),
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
  type LlmAdmission,
} from "./llm-guard.server";
import type { LlmBucket } from "./quota.server";
import { __resetRateLimits } from "./rate-limit.server";

const TOKEN = "header.payload.signature";

function session(id: string, isAnonymous = false) {
  mocks.getUser.mockResolvedValueOnce({
    data: { user: { id, is_anonymous: isAnonymous } },
    error: null,
  });
}

function admission(
  userId = "user-1",
  identity = "a".repeat(64),
  bucket: LlmBucket = "story",
): LlmAdmission {
  return {
    caller: { userId, isAnonymous: false, supabase: { rpc: mocks.rpc } } as never,
    bucket,
    identity,
  };
}

describe("authorizeLlmCall — session and burst only", () => {
  beforeEach(() => {
    __resetRateLimits();
    __clearLlmInflight();
    vi.stubEnv("VITE_SUPABASE_URL", "https://example.supabase.co");
    vi.stubEnv("VITE_SUPABASE_ANON_KEY", "anon-key");
    mocks.getUser.mockReset();
    mocks.rpc.mockReset().mockResolvedValue({ data: 17, error: null });
    mocks.serviceRpc.mockReset().mockResolvedValue({ data: true, error: null });
    mocks.createClient
      .mockReset()
      .mockImplementation((_url: string, key: string) =>
        key === "service-key"
          ? { rpc: mocks.serviceRpc }
          : { auth: { getUser: mocks.getUser }, rpc: mocks.rpc },
      );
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

  it("admits a verified caller with a request digest and spends no claim", async () => {
    session("user-1");
    const admitted = await authorizeLlmCall(TOKEN, "story", "prompt");
    expect(admitted?.caller.userId).toBe("user-1");
    expect(admitted?.identity).toMatch(/^[a-f0-9]{64}$/);
    // The claim belongs to the shared window: admission alone buys nothing.
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("applies a per-user burst window before anything else is spent", async () => {
    session("user-1");
    session("user-1");
    session("user-1");
    session("user-1");
    await expect(authorizeLlmCall(TOKEN, "analysis", "p1")).resolves.not.toBeNull();
    await expect(authorizeLlmCall(TOKEN, "analysis", "p2")).resolves.not.toBeNull();
    await expect(authorizeLlmCall(TOKEN, "analysis", "p3")).resolves.not.toBeNull();
    await expect(authorizeLlmCall(TOKEN, "analysis", "p4")).resolves.toBeNull();
    expect(mocks.rpc).not.toHaveBeenCalled();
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
    for (let i = 0; i < 6; i++) {
      session(`user-${i}`);
      await expect(authorizeLlmCall(TOKEN, "analysis", `p${i}`)).resolves.not.toBeNull();
    }
  });
});

describe("dedupeLlmCall — one claim per logical request", () => {
  beforeEach(() => {
    __clearLlmInflight();
    mocks.rpc.mockReset().mockResolvedValue({ data: 17, error: null });
  });

  it("rejects an invalid request digest before reserving quota", async () => {
    const run = vi.fn(async () => "value");
    await expect(dedupeLlmCall(admission("user-1", "not-a-hash"), run)).resolves.toBeNull();
    expect(mocks.rpc).not.toHaveBeenCalled();
    expect(run).not.toHaveBeenCalled();
  });

  it("reserves one claim and runs the provider once", async () => {
    const run = vi.fn(async (_grant: unknown) => "value");
    await expect(dedupeLlmCall(admission(), run)).resolves.toBe("value");
    expect(mocks.rpc).toHaveBeenCalledWith("reserve_llm_call", {
      p_bucket: "story",
      p_request_key: "a".repeat(64),
    });
    expect(run).toHaveBeenCalledOnce();
    expect(run.mock.calls[0][0]).toMatchObject({ claim: 17 });
  });

  it("collapses concurrent identical requests into one claim and one provider call", async () => {
    let settle!: (value: string) => void;
    const gate = new Promise<string>((resolve) => (settle = resolve));
    const run = vi.fn(() => gate);

    const first = dedupeLlmCall(admission(), run);
    const second = dedupeLlmCall(admission(), run);
    await vi.waitFor(() => expect(run).toHaveBeenCalledOnce());
    settle("shared");

    await expect(Promise.all([first, second])).resolves.toEqual(["shared", "shared"]);
    expect(mocks.rpc).toHaveBeenCalledOnce();
    expect(run).toHaveBeenCalledOnce();
  });

  it("keeps different requests apart: one claim each", async () => {
    const run = vi.fn(async () => "value");
    await Promise.all([
      dedupeLlmCall(admission("user-1", "b".repeat(64)), run),
      dedupeLlmCall(admission("user-1", "c".repeat(64)), run),
    ]);
    expect(mocks.rpc).toHaveBeenCalledTimes(2);
    expect(run).toHaveBeenCalledTimes(2);
  });

  it("never shares a claim between different users", async () => {
    let settle!: (value: string) => void;
    const gate = new Promise<string>((resolve) => (settle = resolve));
    const run = vi.fn(() => gate);
    const first = dedupeLlmCall(admission("user-1"), run);
    const second = dedupeLlmCall(admission("user-2"), run);
    await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(2));
    settle("value");
    await expect(Promise.all([first, second])).resolves.toEqual(["value", "value"]);
    expect(mocks.rpc).toHaveBeenCalledTimes(2);
    expect(run).toHaveBeenCalledTimes(2);
  });

  it("does not run the provider when the durable quota refuses", async () => {
    mocks.rpc.mockResolvedValueOnce({ data: null, error: null });
    const run = vi.fn(async () => "value");
    await expect(dedupeLlmCall(admission(), run)).resolves.toBeNull();
    expect(run).not.toHaveBeenCalled();
  });

  it("does not run the provider when the durable quota is unreachable", async () => {
    mocks.rpc.mockResolvedValueOnce({ data: null, error: { message: "function not found" } });
    const run = vi.fn(async () => "value");
    await expect(dedupeLlmCall(admission(), run)).resolves.toBeNull();
    expect(run).not.toHaveBeenCalled();
  });

  it("refunds its own claim and returns null when the provider path throws", async () => {
    vi.stubEnv("VITE_SUPABASE_URL", "https://example.supabase.co");
    vi.stubEnv("VITE_SUPABASE_ANON_KEY", "anon-key");
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "service-key");
    mocks.serviceRpc.mockReset().mockResolvedValue({ data: true, error: null });
    mocks.createClient
      .mockReset()
      .mockImplementation((_url: string, key: string) =>
        key === "service-key" ? { rpc: mocks.serviceRpc } : { rpc: mocks.rpc },
      );

    const run = vi.fn(async () => {
      throw new Error("provider exploded");
    });
    await expect(dedupeLlmCall(admission(), run)).resolves.toBeNull();
    expect(mocks.serviceRpc).toHaveBeenCalledWith("release_llm_call", {
      p_user_id: "user-1",
      p_reservation_id: 17,
    });
    vi.unstubAllEnvs();
  });

  it("denies new distinct work at the in-flight ceiling without evicting pending dedupe keys", async () => {
    let settle!: (value: string) => void;
    const gate = new Promise<string>((resolve) => (settle = resolve));
    const run = vi.fn(() => gate);
    const pending = Array.from({ length: 200 }, (_, index) =>
      dedupeLlmCall(admission("user-" + index, index.toString(16).padStart(64, "0")), run),
    );

    await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(200));
    await expect(
      dedupeLlmCall(admission("overflow-user", "f".repeat(64)), run),
    ).resolves.toBeNull();
    expect(mocks.rpc).toHaveBeenCalledTimes(200);
    expect(run).toHaveBeenCalledTimes(200);

    settle("shared");
    await expect(Promise.all(pending)).resolves.toHaveLength(200);
  });

  it("clears the in-flight window but durable idempotency denies a replay", async () => {
    mocks.rpc
      .mockResolvedValueOnce({ data: 17, error: null })
      .mockResolvedValueOnce({ data: null, error: null });
    const run = vi.fn(async () => "value");
    await expect(dedupeLlmCall(admission(), run)).resolves.toBe("value");
    await expect(dedupeLlmCall(admission(), run)).resolves.toBeNull();
    expect(mocks.rpc).toHaveBeenCalledTimes(2);
    expect(run).toHaveBeenCalledOnce();
  });
});

describe("releaseLlmCall", () => {
  beforeEach(() => {
    mocks.rpc.mockReset().mockResolvedValue({ data: 17, error: null });
    mocks.serviceRpc.mockReset().mockResolvedValue({ data: true, error: null });
    mocks.createClient
      .mockReset()
      .mockImplementation((_url: string, key: string) =>
        key === "service-key"
          ? { rpc: mocks.serviceRpc }
          : { auth: { getUser: mocks.getUser }, rpc: mocks.rpc },
      );
    vi.stubEnv("VITE_SUPABASE_URL", "https://example.supabase.co");
    vi.stubEnv("VITE_SUPABASE_ANON_KEY", "anon-key");
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "service-key");
  });
  afterEach(() => vi.unstubAllEnvs());

  it("refunds the grant's own claim through the service-role RPC", async () => {
    await releaseLlmCall({
      caller: { userId: "user-1", supabase: { rpc: mocks.rpc } },
      bucket: "story",
      identity: "d",
      claim: 17,
    } as never);
    expect(mocks.serviceRpc).toHaveBeenCalledWith("release_llm_call", {
      p_user_id: "user-1",
      p_reservation_id: 17,
    });
  });

  it("never refunds through the caller's own client", async () => {
    await releaseLlmCall({
      caller: { userId: "user-1", supabase: { rpc: mocks.rpc } },
      bucket: "story",
      identity: "d",
      claim: 17,
    } as never);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("skips the refund when no service-role key is configured", async () => {
    vi.unstubAllEnvs();
    vi.stubEnv("VITE_SUPABASE_URL", "https://example.supabase.co");
    vi.stubEnv("VITE_SUPABASE_ANON_KEY", "anon-key");
    await releaseLlmCall({
      caller: { userId: "user-1", supabase: { rpc: mocks.rpc } },
      bucket: "story",
      identity: "d",
      claim: 17,
    } as never);
    expect(mocks.serviceRpc).not.toHaveBeenCalled();
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("tolerates a null grant", async () => {
    await expect(releaseLlmCall(null)).resolves.toBeUndefined();
    expect(mocks.serviceRpc).not.toHaveBeenCalled();
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
});
