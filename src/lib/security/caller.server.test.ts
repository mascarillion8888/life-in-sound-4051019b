import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ getUser: vi.fn(), createClient: vi.fn() }));
vi.mock("@supabase/supabase-js", () => ({ createClient: mocks.createClient }));

import {
  normalizeAccessToken,
  normalizeInt,
  normalizeText,
  normalizeTrackKey,
  resolveCaller,
  sha256Hex,
} from "./caller.server";

const TOKEN = "header.payload.signature";

describe("normalizeAccessToken", () => {
  it("accepts a JWT-shaped token and trims surrounding whitespace", () => {
    expect(normalizeAccessToken(`  ${TOKEN}  `)).toBe(TOKEN);
  });

  it.each([
    ["missing", undefined],
    ["null", null],
    ["empty", ""],
    ["non-string", 42],
    ["spaces inside", "two tokens"],
    ["oversized", `${TOKEN}${"a".repeat(5000)}`],
  ])("rejects a %s value", (_label, value) => {
    expect(normalizeAccessToken(value)).toBeNull();
  });
});

describe("normalizeText / normalizeTrackKey / normalizeInt", () => {
  it("strips control characters, collapses whitespace and caps length", () => {
    expect(normalizeText("  Sting\u0000\u001f —  Fragile \n")).toBe("Sting — Fragile");
    expect(normalizeText("abcdef", 3)).toBe("abc");
    expect(normalizeText(undefined)).toBe("");
  });

  it("never yields an empty track key", () => {
    expect(normalizeTrackKey("   ")).toBeNull();
    expect(normalizeTrackKey("itunes:42")).toBe("itunes:42");
    expect(normalizeTrackKey("x".repeat(500))).toHaveLength(200);
  });

  it("clamps integers to the inclusive range instead of fabricating values", () => {
    expect(normalizeInt(1987, 1800, 2100)).toBe(1987);
    expect(normalizeInt(1987.9, 1800, 2100)).toBe(1987);
    expect(normalizeInt(1200, 1800, 2100)).toBeNull();
    expect(normalizeInt("1987", 1800, 2100)).toBeNull();
    expect(normalizeInt(Number.NaN, 1800, 2100)).toBeNull();
  });
});

describe("sha256Hex", () => {
  it("is a stable one-way digest", async () => {
    const digest = await sha256Hex("private prompt");
    expect(digest).toMatch(/^[a-f0-9]{64}$/);
    expect(digest).toBe(await sha256Hex("private prompt"));
    expect(digest).not.toContain("private prompt");
  });
});

describe("resolveCaller", () => {
  beforeEach(() => {
    vi.stubEnv("VITE_SUPABASE_URL", "https://example.supabase.co");
    vi.stubEnv("VITE_SUPABASE_ANON_KEY", "anon-key");
    mocks.createClient.mockReset();
    mocks.getUser.mockReset();
  });
  afterEach(() => vi.unstubAllEnvs());

  it("returns null without a token, without touching Supabase", async () => {
    await expect(resolveCaller(undefined)).resolves.toBeNull();
    expect(mocks.createClient).not.toHaveBeenCalled();
  });

  it("returns null when the project env is missing", async () => {
    vi.stubEnv("VITE_SUPABASE_URL", "");
    await expect(resolveCaller(TOKEN)).resolves.toBeNull();
    expect(mocks.createClient).not.toHaveBeenCalled();
  });

  it("returns null when Supabase rejects the token", async () => {
    mocks.getUser.mockResolvedValue({ data: { user: null }, error: new Error("bad token") });
    mocks.createClient.mockReturnValue({ auth: { getUser: mocks.getUser } });
    await expect(resolveCaller(TOKEN)).resolves.toBeNull();
  });

  it("returns null when Supabase throws", async () => {
    mocks.getUser.mockRejectedValue(new Error("network down"));
    mocks.createClient.mockReturnValue({ auth: { getUser: mocks.getUser } });
    await expect(resolveCaller(TOKEN)).resolves.toBeNull();
  });

  it("exposes the verified user id and the anonymous flag", async () => {
    mocks.getUser.mockResolvedValue({
      data: { user: { id: "user-1", is_anonymous: true } },
      error: null,
    });
    const supabase = { auth: { getUser: mocks.getUser } };
    mocks.createClient.mockReturnValue(supabase);
    await expect(resolveCaller(TOKEN)).resolves.toEqual({
      userId: "user-1",
      isAnonymous: true,
      supabase,
    });
    expect(mocks.getUser).toHaveBeenCalledWith(TOKEN);
  });

  it("treats a permanent identity as non-anonymous", async () => {
    mocks.getUser.mockResolvedValue({ data: { user: { id: "user-2" } }, error: null });
    mocks.createClient.mockReturnValue({ auth: { getUser: mocks.getUser } });
    const caller = await resolveCaller(TOKEN);
    expect(caller?.isAnonymous).toBe(false);
  });
});
