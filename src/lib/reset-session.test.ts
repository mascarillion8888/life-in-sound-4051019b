import { beforeEach, describe, expect, it } from "vitest";

import { JOURNEY_STORAGE_KEY, loadJourney, saveJourney } from "./journey-storage";
import { LIFE_FEED_STORAGE_KEY, loadLifeFeed } from "./life-feed";
import { resetJourneySession } from "./reset-session";

function seedJourney() {
  window.localStorage.setItem(
    JOURNEY_STORAGE_KEY,
    JSON.stringify({
      current: 8,
      answers: { 1: "Song A" },
      songs: { 1: { provider: "manual", providerId: "id-a", title: "Song A", artist: "" } },
      encounters: { 1: [] },
      encounters_conflicts: { 1: [] },
    }),
  );
}

function seedFeed() {
  const baseAnswers = Object.fromEntries(
    Array.from({ length: 8 }, (_, index) => [index + 1, `Song ${index + 1}`]),
  );
  window.localStorage.setItem(
    LIFE_FEED_STORAGE_KEY,
    JSON.stringify({
      baseAnswers,
      baseSongs: {},
      entries: [
        {
          id: "entry-1",
          song: {
            provider: "manual",
            providerId: "id-entry",
            title: "Entry",
            artist: "",
            album: null,
            artworkUrl: null,
            isrc: null,
          },
          note: "kept across reset",
          insight: null,
          addedAt: "2026-01-02T00:00:00.000Z",
        },
      ],
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-02T00:00:00.000Z",
    }),
  );
}

describe("resetJourneySession", () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it("wipes journey progress but preserves the life feed", async () => {
    seedJourney();
    seedFeed();
    const feedBefore = window.localStorage.getItem(LIFE_FEED_STORAGE_KEY);

    await resetJourneySession(null);

    expect(window.localStorage.getItem(JOURNEY_STORAGE_KEY)).toBeNull();
    expect(window.localStorage.getItem(LIFE_FEED_STORAGE_KEY)).toBe(feedBefore);
    expect(loadLifeFeed()?.entries).toHaveLength(1);
    expect(loadLifeFeed()?.entries[0].note).toBe("kept across reset");
  });

  it("starts the next journey from a clean baseline", async () => {
    seedJourney();
    seedFeed();

    await resetJourneySession(null);
    expect(loadJourney()).toBeNull();

    saveJourney({ current: 1, answers: {}, songs: {} });
    expect(loadJourney()).toEqual({ current: 1, answers: {}, songs: {} });
    expect(loadLifeFeed()?.entries).toHaveLength(1);
  });

  it("preserves unrelated keys — the language preference survives a reset", async () => {
    window.localStorage.setItem("soundmap:language", "de");
    seedJourney();

    await resetJourneySession(null);

    expect(window.localStorage.getItem("soundmap:language")).toBe("de");
    expect(window.localStorage.getItem(JOURNEY_STORAGE_KEY)).toBeNull();
  });

  it("clears local journey state for an authenticated user and keeps the feed", async () => {
    // No Supabase env in tests — getSupabase() is null, so the remote delete
    // is skipped and the local clear is the observable behavior.
    seedJourney();
    seedFeed();
    const feedBefore = window.localStorage.getItem(LIFE_FEED_STORAGE_KEY);

    await resetJourneySession("user-123");

    expect(window.localStorage.getItem(JOURNEY_STORAGE_KEY)).toBeNull();
    expect(window.localStorage.getItem(LIFE_FEED_STORAGE_KEY)).toBe(feedBefore);
  });

  it("preserves the collection and language preference as well", async () => {
    window.localStorage.setItem("soundmap.collection.v1", JSON.stringify({ entries: [] }));
    window.localStorage.setItem("soundmap:language", "de");
    seedJourney();

    await resetJourneySession(null);

    expect(window.localStorage.getItem("soundmap.collection.v1")).not.toBeNull();
    expect(window.localStorage.getItem("soundmap:language")).toBe("de");
    expect(window.localStorage.getItem(JOURNEY_STORAGE_KEY)).toBeNull();
  });

  it("is a no-op when storage is already empty", async () => {
    await expect(resetJourneySession(null)).resolves.toBeUndefined();
    expect(window.localStorage.length).toBe(0);
  });
});
