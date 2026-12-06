// @vitest-environment jsdom
import { render } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { Song } from "@/lib/song/types";

const { inferMoodMock } = vi.hoisted(() => ({ inferMoodMock: vi.fn() }));

vi.mock("@/lib/ai/moodInference", () => ({
  inferMood: (args: unknown) => inferMoodMock(args),
}));

import { __resetSongMoodAttempts, resolveSongMood } from "@/lib/ai/enrichSongMood";
import { SceneRoom } from "./SceneRoom";

function metalSong(): Song {
  return {
    provider: "itunes",
    providerId: "1986",
    title: "Master of Puppets",
    artist: "Metallica",
    album: null,
    artworkUrl: null,
    isrc: null,
    genre: "Metal",
    releaseYear: 1986,
  };
}

describe("mood → SceneRoom integration", () => {
  beforeEach(() => {
    inferMoodMock.mockReset();
    __resetSongMoodAttempts();
  });

  it("uses the inferred mood's backdrop for a metal track (Dark)", async () => {
    inferMoodMock.mockResolvedValue("Dark");
    const enriched = await resolveSongMood(metalSong());
    expect(enriched.mood).toBe("Dark");

    const { container } = render(
      <SceneRoom
        themeId="gothic"
        mood={enriched.mood}
        genre={enriched.genre}
        releaseYear={enriched.releaseYear}
      />,
    );

    const room = container.querySelector("[data-testid='scene-room-gothic']") as HTMLElement;
    expect(room.getAttribute("data-mood")).toBe("dark");
    const main = container.querySelector("[data-testid='scene-backdrop-main-dark']") as HTMLElement;
    expect(main).toBeTruthy();
    expect(main.style.backgroundImage).toContain("url(");
  });

  it("shows the neutral wall with data-mood='none' when inference never succeeds", async () => {
    inferMoodMock.mockResolvedValue(null);
    const song = metalSong();
    const enriched = await resolveSongMood(song, { retryDelaysMs: [] });
    expect(enriched).toBe(song);

    const { container } = render(
      <SceneRoom
        themeId="gothic"
        mood={enriched.mood ?? null}
        genre={enriched.genre}
        releaseYear={enriched.releaseYear}
      />,
    );

    const room = container.querySelector("[data-testid='scene-room-gothic']") as HTMLElement;
    expect(room.getAttribute("data-mood")).toBe("none");
    // Nothing claims the song's mood is "Dreamy"…
    expect(container.querySelector("[data-testid='scene-backdrop-main-dreamy']")).toBeNull();
    // …but the neutral wall is still rendered (never an empty frame).
    const main = container.querySelector("[data-testid='scene-backdrop-main-none']") as HTMLElement;
    expect(main).toBeTruthy();
    expect(main.style.backgroundImage).toContain("mood-backdrop-dreamy");
  });
});
