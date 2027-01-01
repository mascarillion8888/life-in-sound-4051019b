/**
 * Handler-level boundary tests for `generateCardArtwork`.
 *
 * The guard module and the artwork core are covered separately; these prove the
 * *wiring*: no session or no durable claim means the provider is never called,
 * and a repeated request is served from the server cache instead of buying a
 * second image.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { CardArtworkInput } from "./cardArtwork.server";

const mocks = vi.hoisted(() => ({
  resolveCaller: vi.fn(),
  reserveGeneration: vi.fn(),
  refundGeneration: vi.fn(),
}));

vi.mock("@/lib/security/caller.server", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/security/caller.server")>();
  return { ...actual, resolveCaller: mocks.resolveCaller };
});
vi.mock("./generation-security.server", () => ({
  reserveGeneration: mocks.reserveGeneration,
  refundGeneration: mocks.refundGeneration,
}));

import { __clearCardArtworkServerCache, runCardArtwork } from "./cardArtwork.server";

function input(overrides: Partial<CardArtworkInput> = {}): CardArtworkInput {
  return {
    trackKey: "itunes:42",
    artist: "Sting",
    title: "Fragile",
    album: null,
    genre: "rock",
    releaseYear: 1987,
    cardIndex: undefined,
    birthYear: 1979,
    encounterAge: 8,
    discoveredLater: false,
    accessToken: "valid-token",
    ...overrides,
  };
}

function geminiImageOk(b64 = "aGVsbG8=") {
  return new Response(
    JSON.stringify({
      candidates: [{ content: { parts: [{ inlineData: { data: b64, mimeType: "image/png" } }] } }],
    }),
    { status: 200 },
  );
}

const caller = { userId: "user-1", isAnonymous: false, supabase: {} };
const access = { caller, userId: "user-1", reservationKey: "itunes:42:digest" };

describe("generateCardArtwork — handler boundary", () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    __clearCardArtworkServerCache();
    mocks.resolveCaller.mockReset();
    mocks.reserveGeneration.mockReset();
    mocks.refundGeneration.mockReset();
    fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
  });

  it("denies without a verified session: no claim, no provider call", async () => {
    mocks.resolveCaller.mockResolvedValue(null);
    await expect(runCardArtwork(input())).resolves.toEqual({ image: null });
    expect(mocks.reserveGeneration).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("denies when the durable quota refuses: no provider call", async () => {
    mocks.resolveCaller.mockResolvedValue(caller);
    mocks.reserveGeneration.mockResolvedValue(null);
    await expect(runCardArtwork(input())).resolves.toEqual({ image: null });
    expect(mocks.reserveGeneration).toHaveBeenCalledOnce();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(mocks.refundGeneration).not.toHaveBeenCalled();
  });

  it("generates once for an authorized caller, without a refund", async () => {
    process.env.GEMINI_API_KEY = "test-key";
    mocks.resolveCaller.mockResolvedValue(caller);
    mocks.reserveGeneration.mockResolvedValue(access);
    fetchMock.mockResolvedValue(geminiImageOk());

    await expect(runCardArtwork(input())).resolves.toEqual({
      image: "data:image/png;base64,aGVsbG8=",
    });
    expect(mocks.reserveGeneration).toHaveBeenCalledOnce();
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(mocks.refundGeneration).not.toHaveBeenCalled();
    delete process.env.GEMINI_API_KEY;
  });

  it("serves a repeat from the cache: one claim, one provider call", async () => {
    process.env.GEMINI_API_KEY = "test-key";
    mocks.resolveCaller.mockResolvedValue(caller);
    mocks.reserveGeneration.mockResolvedValue(access);
    fetchMock.mockResolvedValue(geminiImageOk());

    const first = await runCardArtwork(input());
    const second = await runCardArtwork(input());

    expect(first).toEqual(second);
    expect(mocks.reserveGeneration).toHaveBeenCalledOnce();
    expect(fetchMock).toHaveBeenCalledOnce();
    delete process.env.GEMINI_API_KEY;
  });

  it("refunds the claim when the provider returns nothing", async () => {
    process.env.GEMINI_API_KEY = "test-key";
    mocks.resolveCaller.mockResolvedValue(caller);
    mocks.reserveGeneration.mockResolvedValue(access);
    fetchMock.mockResolvedValue(new Response("nope", { status: 500 }));

    await expect(runCardArtwork(input())).resolves.toEqual({ image: null });
    expect(mocks.refundGeneration).toHaveBeenCalledWith(access);
    delete process.env.GEMINI_API_KEY;
  });
});
