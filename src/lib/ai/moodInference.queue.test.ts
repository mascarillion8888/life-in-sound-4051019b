import { beforeEach, describe, expect, it, vi } from "vitest";

const { inferMoodServerMock } = vi.hoisted(() => ({ inferMoodServerMock: vi.fn() }));

vi.mock("./moodInference.server", () => ({
  inferMoodServer: (args: unknown) => inferMoodServerMock(args),
}));

import { MAX_CONCURRENT_MOOD_INFERENCES, inferMood } from "./moodInference";

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("inferMood — bounded concurrency", () => {
  beforeEach(() => {
    inferMoodServerMock.mockReset();
  });

  it(`never runs more than ${MAX_CONCURRENT_MOOD_INFERENCES} inferences at once`, async () => {
    let active = 0;
    let peak = 0;
    const gates: Array<() => void> = [];

    inferMoodServerMock.mockImplementation(() => {
      active += 1;
      peak = Math.max(peak, active);
      return new Promise((resolve) => {
        gates.push(() => {
          active -= 1;
          resolve({ mood: "Dark" });
        });
      });
    });

    // The results page asks for 8 moods at once.
    const calls = Array.from({ length: 8 }, (_, i) =>
      inferMood({ title: `song-${i}`, artist: "artist", genre: "Metal" }),
    );

    await flush();
    expect(inferMoodServerMock).toHaveBeenCalledTimes(MAX_CONCURRENT_MOOD_INFERENCES);

    for (let i = 0; i < 8; i += 1) {
      gates.shift()?.();
      await flush();
    }

    const moods = await Promise.all(calls);
    expect(moods).toEqual(Array(8).fill("Dark"));
    expect(peak).toBe(MAX_CONCURRENT_MOOD_INFERENCES);
  });
});
