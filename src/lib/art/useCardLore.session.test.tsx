// @vitest-environment jsdom
import { renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { Song } from "@/lib/song/types";

const { generateMock, sessionMocks } = vi.hoisted(() => ({
  generateMock: vi.fn(),
  sessionMocks: { getSession: vi.fn(), signInAnonymously: vi.fn(), unsubscribe: vi.fn() },
}));
vi.mock("./generateCard.server", () => ({
  generateCard: (args: unknown) => generateMock(args),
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
vi.mock("@/lib/supabase/cards-remote", () => ({
  invalidateCardsCache: vi.fn(),
  loadRemoteCards: vi.fn().mockResolvedValue([]),
  loadGalleryCards: vi.fn().mockResolvedValue([]),
}));

import { resetClientSession } from "@/lib/supabase/session";
import { __clearCardLoreCache, useCardLore } from "./useCardLore";

function song(): Song {
  return {
    provider: "itunes",
    providerId: "42",
    title: "Fragile",
    artist: "Sting",
    album: null,
    artworkUrl: null,
    isrc: null,
  };
}

const LORE = {
  lore: "A child hums along in the lamplight. The song never leaves the room.",
  image: null,
  scene: "gothic",
  persisted: false,
};

describe("useCardLore — session-scoped caching", () => {
  beforeEach(() => {
    resetClientSession();
    __clearCardLoreCache();
    generateMock.mockReset().mockResolvedValue(LORE);
    sessionMocks.getSession.mockReset().mockResolvedValue({
      data: { session: { user: { id: "user-1" }, access_token: "token-1" } },
    });
    sessionMocks.signInAnonymously.mockReset();
  });

  it("passes the caller's own access token to the server", async () => {
    const { result } = renderHook(() => useCardLore(song()));
    await waitFor(() => expect(result.current).not.toBeNull());
    const data = (generateMock.mock.calls[0][0] as { data: { accessToken: string } }).data;
    expect(data.accessToken).toBe("token-1");
  });

  it("never serves one account's lore to another on the same device", async () => {
    const first = renderHook(() => useCardLore(song()));
    await waitFor(() => expect(first.result.current).not.toBeNull());
    expect(generateMock).toHaveBeenCalledTimes(1);

    // A different account signs in on the same tab.
    sessionMocks.getSession.mockResolvedValue({
      data: { session: { user: { id: "user-2" }, access_token: "token-2" } },
    });
    resetClientSession();
    __clearCardLoreCache();
    const second = renderHook(() => useCardLore(song()));
    await waitFor(() => expect(second.result.current).not.toBeNull());

    expect(generateMock).toHaveBeenCalledTimes(2);
    const data = (generateMock.mock.calls[1][0] as { data: { accessToken: string } }).data;
    expect(data.accessToken).toBe("token-2");
  });

  it("shares one request between two mounts of the same card", async () => {
    let release: ((value: typeof LORE) => void) | undefined;
    generateMock.mockImplementation(
      () => new Promise<typeof LORE>((resolve) => (release = resolve)),
    );
    const first = renderHook(() => useCardLore(song()));
    const second = renderHook(() => useCardLore(song()));
    await waitFor(() => expect(generateMock).toHaveBeenCalledTimes(1));
    release?.(LORE);
    await waitFor(() => expect(first.result.current).toBe(LORE.lore));
    await waitFor(() => expect(second.result.current).toBe(LORE.lore));
    expect(generateMock).toHaveBeenCalledTimes(1);
  });

  it("sends a null token when no session can be resolved", async () => {
    sessionMocks.getSession.mockResolvedValue({ data: { session: null } });
    sessionMocks.signInAnonymously.mockResolvedValue({ data: { session: null } });
    renderHook(() => useCardLore(song()));
    await waitFor(() => expect(generateMock).toHaveBeenCalledTimes(1));
    const data = (generateMock.mock.calls[0][0] as { data: { accessToken: string | null } }).data;
    // No session → the server denies and the deterministic narrative stays.
    expect(data.accessToken).toBeNull();
  });
});
