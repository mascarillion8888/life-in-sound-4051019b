// @vitest-environment jsdom
import { renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { Song } from "@/lib/song/types";

const { generateMock, sessionMocks } = vi.hoisted(() => ({
  generateMock: vi.fn(),
  sessionMocks: {
    getSession: vi.fn(),
    signInAnonymously: vi.fn(),
    unsubscribe: vi.fn(),
  },
}));
vi.mock("./cardArtwork.server", () => ({
  generateCardArtwork: (args: unknown) => generateMock(args),
}));
vi.mock("@/lib/supabase/client", () => ({
  getSupabase: () => ({
    auth: {
      getSession: sessionMocks.getSession,
      signInAnonymously: sessionMocks.signInAnonymously,
      onAuthStateChange: () => ({
        data: { subscription: { unsubscribe: sessionMocks.unsubscribe } },
      }),
    },
  }),
}));

import {
  __clearCardArtworkMemoryCache,
  cardArtworkCacheKey,
  cardArtworkKey,
  useCardArtwork,
} from "./useCardArtwork";
import { resetClientSession } from "@/lib/supabase/session";
import { buildMultidimensionalPrompt, cardArtworkSceneForGenre } from "./cardBlueprint";

function song(overrides: Partial<Song> = {}): Song {
  return {
    provider: "itunes",
    providerId: "42",
    title: "Fragile",
    artist: "Sting",
    album: null,
    artworkUrl: "https://example.com/art.jpg",
    isrc: null,
    ...overrides,
  };
}

const session = { user: { id: "user-1" }, access_token: "valid-session-token" };

describe("cardArtworkKey", () => {
  it("keys provider songs by provider track id", () => {
    expect(cardArtworkKey(song())).toBe("itunes:42");
  });
  it("keys manual songs by artist + title", () => {
    const manual = song({ provider: "manual", providerId: "manual-3", artist: "Sting" });
    expect(cardArtworkKey(manual)).toBe("manual:sting:fragile");
  });
});

describe("cardArtworkCacheKey", () => {
  it("isolates user, track and encounter prompt", () => {
    expect(cardArtworkCacheKey("user-a", "itunes:42", "prompt", "gothic")).not.toBe(
      cardArtworkCacheKey("user-b", "itunes:42", "prompt", "gothic"),
    );
    expect(cardArtworkCacheKey("user-a", "itunes:42", "prompt-a", "gothic")).not.toBe(
      cardArtworkCacheKey("user-a", "itunes:42", "prompt-b", "gothic"),
    );
  });
});

describe("useCardArtwork", () => {
  beforeEach(() => {
    resetClientSession();
    __clearCardArtworkMemoryCache();
    window.localStorage.clear();
    generateMock.mockReset();
    sessionMocks.getSession.mockReset().mockResolvedValue({ data: { session } });
    sessionMocks.signInAnonymously.mockReset().mockResolvedValue({ data: { session } });
    sessionMocks.unsubscribe.mockReset();
  });

  it("stays idle without a song", () => {
    const { result } = renderHook(() => useCardArtwork(null));
    expect(result.current.status).toBe("idle");
    expect(generateMock).not.toHaveBeenCalled();
  });

  it("uses a persisted painting only for the matching authenticated user and prompt", async () => {
    const currentSong = song();
    const encounter = {
      artist: currentSong.artist,
      songTitle: currentSong.title,
      birthYear: null,
      encounterAge: null,
      discoveredLater: false,
      genre: null,
      userMemory: null,
      mood: null,
      releaseYear: null,
      cardIndex: undefined,
    };
    const prompt = buildMultidimensionalPrompt(encounter);
    const scene = cardArtworkSceneForGenre(encounter);
    const cacheKey = cardArtworkCacheKey("user-1", "itunes:42", prompt, scene);
    window.localStorage.setItem(
      "soundmap.card-art.v1",
      JSON.stringify({ [cacheKey]: "data:image/png;base64,AA==" }),
    );

    const { result } = renderHook(() => useCardArtwork(currentSong));
    await waitFor(() => expect(result.current.status).toBe("ready"));
    expect(result.current.imageUrl).toBe("data:image/png;base64,AA==");
    expect(generateMock).not.toHaveBeenCalled();
  });

  it("generates with a verified session, then reuses the scoped memory cache", async () => {
    generateMock.mockResolvedValue({ image: "data:image/png;base64,BB==" });
    const first = renderHook(() => useCardArtwork(song()));
    await waitFor(() => expect(first.result.current.status).toBe("ready"));
    expect(first.result.current.imageUrl).toBe("data:image/png;base64,BB==");
    expect(generateMock).toHaveBeenCalledTimes(1);
    const args = generateMock.mock.calls[0][0] as { data: { accessToken: string } };
    expect(args.data.accessToken).toBe("valid-session-token");

    const persisted = JSON.parse(
      window.localStorage.getItem("soundmap.card-art.v1") ?? "{}",
    ) as Record<string, string>;
    expect(Object.keys(persisted)).toHaveLength(1);
    expect(Object.keys(persisted)[0]).toContain("user-1::itunes:42::");

    const second = renderHook(() => useCardArtwork(song()));
    await waitFor(() => expect(second.result.current.status).toBe("ready"));
    expect(generateMock).toHaveBeenCalledTimes(1);
  });

  it("creates an anonymous session if no session exists", async () => {
    sessionMocks.getSession.mockResolvedValueOnce({ data: { session: null } });
    generateMock.mockResolvedValue({ image: "data:image/png;base64,CC==" });
    const { result } = renderHook(() => useCardArtwork(song()));
    await waitFor(() => expect(result.current.status).toBe("ready"));
    expect(sessionMocks.signInAnonymously).toHaveBeenCalledOnce();
  });

  it("maps generation failure to the static placeholder", async () => {
    generateMock.mockResolvedValue({ image: null });
    const { result } = renderHook(() => useCardArtwork(song()));
    await waitFor(() => expect(result.current.status).toBe("unavailable"));
    expect(result.current.imageUrl).toBeNull();
  });

  it("mints at most one anonymous identity when several cards mount together", async () => {
    sessionMocks.getSession.mockResolvedValue({ data: { session: null } });
    const anonSession = { user: { id: "anon-1", is_anonymous: true }, access_token: "anon-token" };
    sessionMocks.signInAnonymously.mockResolvedValue({ data: { session: anonSession } });
    generateMock.mockResolvedValue({ image: "data:image/png;base64,DD==" });

    const cards = [song({ providerId: "1" }), song({ providerId: "2" }), song({ providerId: "3" })];
    const { result } = renderHook(() => ({
      a: useCardArtwork(cards[0]),
      b: useCardArtwork(cards[1]),
      c: useCardArtwork(cards[2]),
    }));

    await waitFor(() => expect(result.current.a.status).toBe("ready"));
    expect(sessionMocks.signInAnonymously).toHaveBeenCalledOnce();
    // Every card shares the one identity and its token.
    for (const call of generateMock.mock.calls) {
      expect((call[0] as { data: { accessToken: string } }).data.accessToken).toBe("anon-token");
    }
  });

  it("never sends prompt or scene text — the server derives the brief", async () => {
    generateMock.mockResolvedValue({ image: "data:image/png;base64,EE==" });
    const { result } = renderHook(() => useCardArtwork(song(), { encounterAge: 9 }));
    await waitFor(() => expect(result.current.status).toBe("ready"));
    const payload = (generateMock.mock.calls[0][0] as { data: Record<string, unknown> }).data;
    expect(payload).not.toHaveProperty("promptOverride");
    expect(payload).not.toHaveProperty("sceneOverride");
    expect(payload).not.toHaveProperty("aesthetic");
    expect(payload).toMatchObject({ trackKey: "itunes:42", encounterAge: 9 });
  });

  it("shares one request between two mounts of the same card", async () => {
    let release: ((value: { image: string }) => void) | undefined;
    generateMock.mockImplementation(
      () => new Promise<{ image: string }>((resolve) => (release = resolve)),
    );
    const first = renderHook(() => useCardArtwork(song()));
    const second = renderHook(() => useCardArtwork(song()));
    await waitFor(() => expect(generateMock).toHaveBeenCalledTimes(1));
    release?.({ image: "data:image/png;base64,FF==" });
    await waitFor(() => expect(first.result.current.status).toBe("ready"));
    await waitFor(() => expect(second.result.current.status).toBe("ready"));
    expect(generateMock).toHaveBeenCalledTimes(1);
  });

  it("keeps the previous account's painting out of the next account's cache", async () => {
    generateMock.mockResolvedValue({ image: "data:image/png;base64,GG==" });
    const first = renderHook(() => useCardArtwork(song()));
    await waitFor(() => expect(first.result.current.status).toBe("ready"));

    // A different account on the same device must not see that entry.
    sessionMocks.getSession.mockResolvedValue({
      data: { session: { user: { id: "user-2" }, access_token: "other-token" } },
    });
    __clearCardArtworkMemoryCache();
    const second = renderHook(() => useCardArtwork(song()));
    await waitFor(() => expect(second.result.current.status).toBe("ready"));
    expect(generateMock).toHaveBeenCalledTimes(2);
    const lastCall = generateMock.mock.calls[1][0] as { data: { accessToken: string } };
    expect(lastCall.data.accessToken).toBe("other-token");
  });
});
