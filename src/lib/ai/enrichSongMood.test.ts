import { beforeEach, describe, expect, it, vi } from "vitest";

import type { Song } from "@/lib/song/types";

import { inferMood } from "./moodInference";
import { __resetSongMoodAttempts, resolveSongMood, songMoodKey } from "./enrichSongMood";

vi.mock("./moodInference", () => ({ inferMood: vi.fn() }));

const mockedInferMood = vi.mocked(inferMood);

function song(overrides: Partial<Song> = {}): Song {
  return {
    provider: "itunes",
    providerId: "42",
    title: "Dark Side of the Moon",
    artist: "Pink Floyd",
    album: null,
    artworkUrl: null,
    isrc: null,
    ...overrides,
  };
}

describe("resolveSongMood — journey-time mood enrichment", () => {
  beforeEach(() => {
    mockedInferMood.mockReset();
    __resetSongMoodAttempts();
  });

  it("stamps the inferred mood onto Song.mood", async () => {
    mockedInferMood.mockResolvedValue("Dark");
    const out = await resolveSongMood(song());
    expect(out.mood).toBe("Dark");
    expect(mockedInferMood).toHaveBeenCalledTimes(1);
  });

  it("leaves the Song untouched (same reference) when inference returns null — never guessed", async () => {
    mockedInferMood.mockResolvedValue(null);
    const s0 = song();
    const out = await resolveSongMood(s0, { retryDelaysMs: [0, 0] });
    expect(out).toBe(s0);
    expect(out.mood ?? null).toBeNull();
  });

  it("does not re-infer a song that already carries a mood", async () => {
    const s = song({ mood: "Romantic" });
    const out = await resolveSongMood(s);
    expect(out.mood).toBe("Romantic");
    expect(mockedInferMood).not.toHaveBeenCalled();
  });

  it("dedupes within a session: after the retry budget is exhausted, a repeat call does not re-call inference", async () => {
    mockedInferMood.mockResolvedValue(null);
    const opts = { retryDelaysMs: [0, 0] as const };
    await resolveSongMood(song(), opts);
    await resolveSongMood(song(), opts);
    // 1 initial attempt + 2 retries; the second resolveSongMood adds nothing.
    expect(mockedInferMood).toHaveBeenCalledTimes(3);
  });

  it("resolves cleanly when inference rejects — never throws, mood stays null", async () => {
    mockedInferMood.mockRejectedValue(new Error("boom"));
    const out = await resolveSongMood(song(), { retryDelaysMs: [0, 0] });
    expect(out.mood ?? null).toBeNull();
    expect(mockedInferMood).toHaveBeenCalledTimes(3);
  });

  it("retries a transient null and uses the successful attempt", async () => {
    mockedInferMood.mockResolvedValueOnce(null).mockResolvedValueOnce("Dark");
    const out = await resolveSongMood(song({ genre: "Metal", releaseYear: 1986 }), {
      retryDelaysMs: [0],
    });
    expect(out.mood).toBe("Dark");
    expect(mockedInferMood).toHaveBeenCalledTimes(2);
  });

  it("caches a success and never re-infers the same track", async () => {
    mockedInferMood.mockResolvedValue("Energetic");
    const opts = { retryDelaysMs: [0, 0] as const };
    const first = await resolveSongMood(song(), opts);
    const second = await resolveSongMood(song(), opts);
    expect(first.mood).toBe("Energetic");
    expect(second.mood).toBe("Energetic");
    expect(mockedInferMood).toHaveBeenCalledTimes(1);
  });

  it("re-applies the cached mood to a later moodless object with the same key", async () => {
    mockedInferMood.mockResolvedValue("Dark");
    await resolveSongMood(song(), { retryDelaysMs: [0] });
    const reMatched = song({ releaseYear: 1986 });
    const out = await resolveSongMood(reMatched, { retryDelaysMs: [0] });
    expect(out.mood).toBe("Dark");
    expect(mockedInferMood).toHaveBeenCalledTimes(1);
  });

  it("shares one in-flight request for concurrent calls of the same song", async () => {
    let release!: (mood: string | null) => void;
    mockedInferMood.mockImplementation(
      () =>
        new Promise<string | null>((resolve) => {
          release = resolve;
        }),
    );
    const a = resolveSongMood(song(), { retryDelaysMs: [] });
    const b = resolveSongMood(song(), { retryDelaysMs: [] });
    expect(mockedInferMood).toHaveBeenCalledTimes(1);
    release("Energetic");
    expect((await a).mood).toBe("Energetic");
    expect((await b).mood).toBe("Energetic");
    expect(mockedInferMood).toHaveBeenCalledTimes(1);
  });

  it("keying is stable per track and distinct per song", () => {
    expect(songMoodKey(song({ providerId: "7" }))).toBe("itunes:7");
    expect(songMoodKey(song({ provider: "manual", providerId: "manual-3" }))).toBe(
      "manual:pink floyd:dark side of the moon",
    );
  });
});
