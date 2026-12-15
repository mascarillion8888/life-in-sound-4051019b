import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  JOURNEY_STORAGE_KEY,
  clearJourney,
  hasJourneyProgress,
  isValidSong,
  loadJourney,
  mergeJourneys,
  saveJourney,
} from "./journey-storage";
import {
  planEncountersWrite,
  type EncounterMap,
  type MusicEncounter,
  type TrackRef,
} from "./encounters";
import type { Song } from "./song/types";

function song(over: Partial<Song> = {}): Song {
  return {
    provider: "musicbrainz",
    providerId: "11111111-2222-3333-4444-555555555555",
    title: "Upside Down",
    artist: "Jack Johnson",
    album: null,
    artworkUrl: null,
    releaseYear: null,
    previewUrl: null,
    isrc: null,
    genre: null,
    mood: null,
    ...over,
  };
}

function track(over: Partial<TrackRef> = {}): TrackRef {
  return {
    provider: "itunes",
    providerId: "14617433",
    title: "Upside Down",
    artist: "Jack Johnson",
    album: null,
    artworkUrl: null,
    releaseYear: 2002,
    isrc: null,
    genre: null,
    mood: null,
    ...over,
  };
}

function encounter(over: Partial<MusicEncounter> = {}): MusicEncounter {
  return {
    id: "e1",
    stageQuestionId: 1,
    age: { kind: "unknown" },
    tracks: [track()],
    ...over,
  };
}

function mapA(): EncounterMap {
  return { 1: [encounter()] };
}

describe("journey-storage localStorage layer", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  afterEach(() => {
    localStorage.clear();
  });

  it("round-trips a journey through localStorage", () => {
    const progress = { current: 3, answers: { 1: "Song A", 2: "Song B" }, songs: {} };
    saveJourney(progress);
    expect(loadJourney()).toEqual(progress);
  });

  it("returns null when nothing is stored", () => {
    expect(loadJourney()).toBeNull();
  });

  it("drops invalid answers while keeping valid ones", () => {
    localStorage.setItem(
      JOURNEY_STORAGE_KEY,
      JSON.stringify({
        current: 2,
        answers: { 1: "Keep", bad: "Drop", 2: "" },
      }),
    );
    const loaded = loadJourney();
    expect(loaded).toEqual({ current: 2, answers: { 1: "Keep" }, songs: {} });
  });

  it("clamps a bad current value back to 1", () => {
    localStorage.setItem(JOURNEY_STORAGE_KEY, JSON.stringify({ current: -5, answers: {} }));
    expect(loadJourney()).toEqual({ current: 1, answers: {}, songs: {} });
  });

  it("clearJourney removes the stored entry", () => {
    saveJourney({ current: 4, answers: { 1: "x" }, songs: {} });
    expect(loadJourney()).not.toBeNull();
    clearJourney();
    expect(loadJourney()).toBeNull();
  });

  it("hasJourneyProgress detects meaningful progress", () => {
    expect(hasJourneyProgress(null)).toBe(false);
    expect(hasJourneyProgress({ current: 1, answers: {}, songs: {} })).toBe(false);
    expect(hasJourneyProgress({ current: 2, answers: {}, songs: {} })).toBe(true);
    expect(hasJourneyProgress({ current: 1, answers: { 1: "x" }, songs: {} })).toBe(true);
  });
});

describe("journey-storage structured Song persistence", () => {
  beforeEach(() => {
    localStorage.clear();
  });
  afterEach(() => {
    localStorage.clear();
  });

  it("saves and loads a structured Song round-trip", () => {
    const progress = {
      current: 1,
      answers: { 1: "Upside Down" },
      songs: { 1: song() },
    };
    saveJourney(progress);
    expect(loadJourney()).toEqual(progress);
  });

  it("preserves nullable Song fields (album, artwork, isrc) when present", () => {
    const full = song({
      album: "Sing-A-Longs",
      artworkUrl: "https://example.com/art.jpg",
      isrc: "USCA10123456",
    });
    saveJourney({ current: 1, answers: { 1: full.title }, songs: { 1: full } });
    const loaded = loadJourney();
    expect(loaded?.songs[1]).toEqual(full);
  });

  it("preserves releaseYear and previewUrl on round-trip", () => {
    const full = song({
      provider: "itunes",
      providerId: "14617433",
      releaseYear: 2002,
      previewUrl: "https://audio-ssl.itunes.apple.com/itunes-assets/preview.m4a",
    });
    saveJourney({ current: 1, answers: { 1: full.title }, songs: { 1: full } });
    const loaded = loadJourney();
    expect(loaded?.songs[1]).toEqual(full);
  });

  it("coerces non-finite releaseYear and non-string previewUrl to null", () => {
    const weird = {
      ...song(),
      releaseYear: "2002" as unknown,
      previewUrl: 42,
    };
    localStorage.setItem(
      JOURNEY_STORAGE_KEY,
      JSON.stringify({ current: 1, answers: { 1: "x" }, songs: { 1: weird } }),
    );
    const loaded = loadJourney();
    expect(loaded?.songs[1]).toEqual({ ...song(), releaseYear: null, previewUrl: null });
  });

  it("rejects a malformed Song entry (missing artist) and keeps valid ones", () => {
    const valid = song();
    const malformed = {
      provider: "musicbrainz",
      providerId: "x",
      title: "No Artist",
    } as Partial<Song>;
    localStorage.setItem(
      JOURNEY_STORAGE_KEY,
      JSON.stringify({
        current: 1,
        answers: { 1: "Upside Down", 2: "No Artist" },
        songs: { 1: valid, 2: malformed },
      }),
    );
    const loaded = loadJourney();
    expect(loaded?.songs).toEqual({ 1: valid });
    // The malformed entry is dropped; its title string in answers is untouched.
    expect(loaded?.answers[2]).toBe("No Artist");
  });

  it("coerces a Song with non-string nullable fields to null", () => {
    const weird = {
      ...song(),
      album: 123,
      artworkUrl: undefined,
      isrc: null,
    };
    localStorage.setItem(
      JOURNEY_STORAGE_KEY,
      JSON.stringify({ current: 1, answers: { 1: "x" }, songs: { 1: weird } }),
    );
    const loaded = loadJourney();
    // Every nullable field survives the round-trip in its canonical null shape
    // — including the newer optional ones (releaseYear/previewUrl/genre/mood).
    expect(loaded?.songs[1]).toEqual({
      ...song(),
      album: null,
      artworkUrl: null,
      isrc: null,
      releaseYear: null,
      previewUrl: null,
      genre: null,
      mood: null,
    });
  });

  it("isValidSong accepts a full Song and rejects garbage", () => {
    expect(isValidSong(song())).toBe(true);
    expect(isValidSong(null)).toBe(false);
    expect(isValidSong({})).toBe(false);
    expect(isValidSong({ provider: "musicbrainz" })).toBe(false);
    expect(isValidSong({ ...song(), title: "" })).toBe(false);
  });

  it("isValidSong accepts a manual entry with an empty artist (per Song contract)", () => {
    // Manual entries the user did not split into artist + title legitimately
    // carry artist: "" — dropping them on load would lose the selected song and
    // leave a stale title-only answer behind.
    expect(isValidSong({ ...song(), provider: "manual", artist: "" })).toBe(true);
    // artist must still be a string — non-string values are rejected.
    expect(isValidSong({ ...song(), artist: null })).toBe(false);
    expect(isValidSong({ ...song(), artist: undefined })).toBe(false);
  });

  it("round-trips a manual song (empty artist) through localStorage without losing it", () => {
    const manual: Song = {
      provider: "manual",
      providerId: "manual-id",
      title: "My Childhood Song",
      artist: "",
      album: null,
      artworkUrl: null,
      releaseYear: null,
      previewUrl: null,
      isrc: null,
      genre: null,
      mood: null,
    };
    saveJourney({ current: 1, answers: { 1: manual.title }, songs: { 1: manual } });
    const loaded = loadJourney();
    expect(loaded?.songs[1]).toEqual(manual);
  });

  it("returns songs: {} when the stored songs field is absent", () => {
    localStorage.setItem(JOURNEY_STORAGE_KEY, JSON.stringify({ current: 1, answers: { 1: "x" } }));
    expect(loadJourney()?.songs).toEqual({});
  });

  it("preserves the verified flag on round-trip and coerces garbage to absent", () => {
    const verified = song({ provider: "itunes", providerId: "14617433", verified: true });
    saveJourney({ current: 1, answers: { 1: verified.title }, songs: { 1: verified } });
    expect(loadJourney()?.songs[1].verified).toBe(true);

    const garbage = { ...song(), verified: "yes" };
    localStorage.setItem(
      JOURNEY_STORAGE_KEY,
      JSON.stringify({ current: 1, answers: { 1: "x" }, songs: { 1: garbage } }),
    );
    expect(loadJourney()?.songs[1].verified).toBeUndefined();
  });

  it("round-trips EVERY Song field — releaseYear, previewUrl, genre, mood included", () => {
    const full = song({
      provider: "itunes",
      releaseYear: 1987,
      previewUrl: "https://itunes.apple.com/preview.m4a",
      genre: "Rock",
      mood: "melancholic",
    });
    saveJourney({ current: 1, answers: { 1: full.title }, songs: { 1: full } });
    const loaded = loadJourney();
    expect(loaded?.songs[1]).toEqual(full);
  });

  it("normalizes absent optional fields to their canonical shapes (null) on load", () => {
    localStorage.setItem(
      JOURNEY_STORAGE_KEY,
      JSON.stringify({
        current: 1,
        answers: { 1: "x" },
        songs: {
          1: {
            ...song(),
            genre: undefined,
            mood: undefined,
            releaseYear: undefined,
            previewUrl: undefined,
          },
        },
      }),
    );
    const loaded = loadJourney();
    expect(loaded?.songs[1]).toEqual({
      ...song(),
      releaseYear: null,
      previewUrl: null,
      genre: null,
      mood: null,
    });
  });

  it("coerces non-string genre/mood and non-number releaseYear to null", () => {
    localStorage.setItem(
      JOURNEY_STORAGE_KEY,
      JSON.stringify({
        current: 1,
        answers: { 1: "x" },
        songs: { 1: { ...song(), genre: 42, mood: {}, releaseYear: "1987" } },
      }),
    );
    const loaded = loadJourney();
    expect(loaded?.songs[1]).toEqual({
      ...song(),
      releaseYear: null,
      previewUrl: null,
      genre: null,
      mood: null,
    });
  });

  it("keeps empty-string genre/mood as null (never empty strings)", () => {
    localStorage.setItem(
      JOURNEY_STORAGE_KEY,
      JSON.stringify({
        current: 1,
        answers: { 1: "x" },
        songs: { 1: { ...song(), genre: "", mood: "" } },
      }),
    );
    expect(loadJourney()?.songs[1].genre).toBeNull();
    expect(loadJourney()?.songs[1].mood).toBeNull();
  });
});

describe("mergeJourneys reconciliation", () => {
  it("returns the non-null side when one is null", () => {
    const a = { current: 2, answers: { 1: "x" }, songs: {} };
    expect(mergeJourneys(a, null)).toEqual(a);
    expect(mergeJourneys(null, a)).toEqual(a);
    expect(mergeJourneys(null, null)).toBeNull();
  });

  it("prefers the snapshot with more answers", () => {
    const smaller = { current: 5, answers: { 1: "x" }, songs: {} };
    const bigger = { current: 1, answers: { 1: "x", 2: "y", 3: "z" }, songs: {} };
    expect(mergeJourneys(smaller, bigger)).toEqual(bigger);
  });

  it("breaks ties toward the higher current", () => {
    const low = { current: 2, answers: { 1: "x" }, songs: {} };
    const high = { current: 5, answers: { 1: "y" }, songs: {} };
    expect(mergeJourneys(low, high)).toEqual(high);
  });

  it("carries the winner's structured songs through the merge", () => {
    const withSongs = {
      current: 1,
      answers: { 1: "Upside Down", 2: "B" },
      songs: { 1: song() },
    };
    const withoutSongs = { current: 1, answers: { 1: "A" }, songs: {} };
    // withSongs has more answers → it wins, and its songs come along.
    expect(mergeJourneys(withoutSongs, withSongs)).toEqual(withSongs);
  });

  it("merges different encounter stages and keeps both songs mirrors", () => {
    const localSong = song({ provider: "itunes", providerId: "14617433" });
    const remoteSong = song({ provider: "itunes", providerId: "b", title: "Remote" });
    const local = {
      current: 1,
      answers: { 1: "local" },
      songs: { 1: localSong },
      encounters: mapA(),
      encounters_meta: { 1: { updatedAt: "2026-01-01T00:00:00.000Z" } },
    };
    const remote = {
      current: 2,
      answers: { 1: "remote", 2: "remote-2" },
      songs: { 2: remoteSong },
      encounters: {
        2: [
          encounter({
            id: "e2",
            stageQuestionId: 2,
            tracks: [track({ providerId: "b", title: "Remote" })],
          }),
        ],
      },
      encounters_meta: { 2: { updatedAt: "2026-01-02T00:00:00.000Z" } },
    };

    const merged = mergeJourneys(local, remote, {
      now: "2026-12-06T00:00:00.000Z",
      remoteRev: 4,
    });

    expect(Object.keys(merged!.encounters!)).toEqual(["1", "2"]);
    expect(merged!.songs[1]).toEqual(localSong);
    expect(merged!.songs[2]).toEqual(remoteSong);
    expect(merged!.encounters_rev).toBe(4);
  });

  it("keeps only the winning mirror song on a same-stage conflict", () => {
    const localSong = song({ provider: "itunes", providerId: "a", title: "Local" });
    const remoteSong = song({ provider: "itunes", providerId: "b", title: "Remote" });
    const local = {
      current: 1,
      answers: { 1: "local" },
      songs: { 1: localSong },
      encounters: { 1: [encounter({ tracks: [track({ providerId: "a", title: "Local" })] })] },
      encounters_meta: { 1: { updatedAt: "2026-01-02T00:00:00.000Z" } },
    };
    const remote = {
      current: 1,
      answers: { 1: "remote" },
      songs: { 1: remoteSong },
      encounters: { 1: [encounter({ tracks: [track({ providerId: "b", title: "Remote" })] })] },
      encounters_meta: { 1: { updatedAt: "2026-01-01T00:00:00.000Z" } },
    };

    const merged = mergeJourneys(local, remote, { now: "2026-12-06T00:00:00.000Z" });

    expect(merged!.encounters![1][0].tracks[0].providerId).toBe("a");
    expect(merged!.songs[1]).toEqual(localSong);
    expect(merged!.encounters_conflicts!["1"][0].encounters[0].tracks[0].providerId).toBe("b");
  });

  it("removes the mirror song when the winning stage is an explicit clear", () => {
    const remoteSong = song({ provider: "itunes", providerId: "b", title: "Remote" });
    const local = {
      current: 1,
      answers: { 1: "local" },
      songs: {},
      encounters: { 1: [] as MusicEncounter[] },
      encounters_meta: { 1: { updatedAt: "2026-01-02T00:00:00.000Z" } },
    };
    const remote = {
      current: 1,
      answers: { 1: "remote" },
      songs: { 1: remoteSong },
      encounters: {
        1: [encounter({ tracks: [track({ providerId: "b", title: "Remote" })] })],
      },
      encounters_meta: { 1: { updatedAt: "2026-01-01T00:00:00.000Z" } },
    };

    const merged = mergeJourneys(local, remote, { now: "2026-12-06T00:00:00.000Z" });

    expect(merged!.encounters![1]).toEqual([]);
    expect(merged!.songs[1]).toBeUndefined();
    expect(merged!.encounters_conflicts!["1"][0].loser).toBe("remote");
  });
});

describe("journey-storage listener period persistence", () => {
  beforeEach(() => {
    localStorage.clear();
  });
  afterEach(() => {
    localStorage.clear();
  });

  it("round-trips a chosen period through localStorage", () => {
    const withPeriod = song({ period: "teen" });
    saveJourney({ current: 1, answers: { 1: withPeriod.title }, songs: { 1: withPeriod } });
    expect(loadJourney()?.songs[1].period).toBe("teen");
  });

  it("omits the period field when none was chosen (byte-identical round-trip)", () => {
    const plain = song();
    saveJourney({ current: 1, answers: { 1: plain.title }, songs: { 1: plain } });
    const loaded = loadJourney();
    expect(loaded?.songs[1]).toEqual(plain);
    expect("period" in (loaded?.songs[1] ?? {})).toBe(false);
  });

  it("drops a garbage period value to absent", () => {
    localStorage.setItem(
      JOURNEY_STORAGE_KEY,
      JSON.stringify({
        current: 1,
        answers: { 1: "x" },
        songs: { 1: { ...song(), period: "child" } },
      }),
    );
    const loaded = loadJourney();
    expect(loaded?.songs[1]).toEqual(song());
    expect("period" in (loaded?.songs[1] ?? {})).toBe(false);
  });

  it("coerces a null period to absent", () => {
    localStorage.setItem(
      JOURNEY_STORAGE_KEY,
      JSON.stringify({
        current: 1,
        answers: { 1: "x" },
        songs: { 1: { ...song(), period: null } },
      }),
    );
    expect("period" in (loadJourney()?.songs[1] ?? {})).toBe(false);
  });
});

describe("journey-storage encounter persistence (7.3)", () => {
  beforeEach(() => {
    localStorage.clear();
  });
  afterEach(() => {
    localStorage.clear();
  });

  it("loads a valid encounter map from localStorage", () => {
    localStorage.setItem(
      JOURNEY_STORAGE_KEY,
      JSON.stringify({ current: 1, answers: {}, songs: {}, encounters: mapA() }),
    );
    expect(loadJourney()?.encounters).toEqual(mapA());
  });

  it("does not add an encounters field to a legacy payload", () => {
    localStorage.setItem(
      JOURNEY_STORAGE_KEY,
      JSON.stringify({ current: 1, answers: { 1: "x" }, songs: {} }),
    );
    const loaded = loadJourney();
    expect(loaded).toEqual({ current: 1, answers: { 1: "x" }, songs: {} });
    expect("encounters" in (loaded ?? {})).toBe(false);
  });

  it("never synthesizes legacy encounters into storage", () => {
    localStorage.setItem(
      JOURNEY_STORAGE_KEY,
      JSON.stringify({ current: 1, answers: { 1: song().title }, songs: { 1: song() } }),
    );
    expect(loadJourney()?.encounters).toBeUndefined();
  });

  it("preserves an explicit empty map as a clear", () => {
    localStorage.setItem(
      JOURNEY_STORAGE_KEY,
      JSON.stringify({ current: 1, answers: {}, songs: {}, encounters: {} }),
    );
    expect(loadJourney()?.encounters).toEqual({});
  });

  it("preserves a stage-level empty list", () => {
    localStorage.setItem(
      JOURNEY_STORAGE_KEY,
      JSON.stringify({ current: 1, answers: {}, songs: {}, encounters: { 1: [] } }),
    );
    expect(loadJourney()?.encounters).toEqual({ 1: [] });
  });

  it("ignores a corrupt scalar/array payload (legacy fallback)", () => {
    for (const encounters of ["not-a-map", []]) {
      localStorage.setItem(
        JOURNEY_STORAGE_KEY,
        JSON.stringify({ current: 1, answers: {}, songs: {}, encounters }),
      );
      expect(loadJourney()?.encounters).toBeUndefined();
    }
  });

  it("ignores an all-invalid stage (legacy fallback)", () => {
    localStorage.setItem(
      JOURNEY_STORAGE_KEY,
      JSON.stringify({ current: 1, answers: {}, songs: {}, encounters: { 1: "bad" } }),
    );
    expect(loadJourney()?.encounters).toBeUndefined();
  });

  it("keeps valid stages and drops invalid ones", () => {
    localStorage.setItem(
      JOURNEY_STORAGE_KEY,
      JSON.stringify({
        current: 1,
        answers: {},
        songs: {},
        encounters: { 1: [encounter()], 2: "bad" },
      }),
    );
    expect(loadJourney()?.encounters).toEqual({ 1: [encounter()] });
  });

  it("saveJourney preserves existing encounters when the caller omits them", () => {
    saveJourney({ current: 1, answers: {}, songs: {}, encounters: mapA() });
    saveJourney({ current: 2, answers: { 1: "x" }, songs: {} });
    expect(loadJourney()?.encounters).toEqual(mapA());
  });

  it("saveJourney treats null as absent and preserves existing encounters", () => {
    saveJourney({ current: 1, answers: {}, songs: {}, encounters: mapA() });
    saveJourney({
      current: 2,
      answers: { 1: "x" },
      songs: {},
      encounters: null as unknown as EncounterMap,
    });
    expect(loadJourney()?.encounters).toEqual(mapA());
  });

  it("saveJourney drops a null encounters key when nothing is stored", () => {
    saveJourney({
      current: 1,
      answers: {},
      songs: {},
      encounters: null as unknown as EncounterMap,
    });
    const loaded = loadJourney();
    expect(loaded).toEqual({ current: 1, answers: {}, songs: {} });
    expect("encounters" in (loaded ?? {})).toBe(false);
  });

  it("saveJourney writes an explicit {} as a clear", () => {
    saveJourney({ current: 1, answers: {}, songs: {}, encounters: mapA() });
    saveJourney({ current: 2, answers: {}, songs: {}, encounters: {} });
    expect(loadJourney()?.encounters).toEqual({});
  });

  it("clearJourney removes encounters as well", () => {
    saveJourney({ current: 1, answers: {}, songs: {}, encounters: mapA() });
    clearJourney();
    expect(loadJourney()).toBeNull();
  });
});

describe("journey-storage rich encounter preservation (7.4)", () => {
  beforeEach(() => {
    localStorage.clear();
  });
  afterEach(() => {
    localStorage.clear();
  });

  it("preserves multi-track encounters with age/story/emotion across save/load", () => {
    const rich: EncounterMap = {
      3: [
        {
          id: "rich-1",
          stageQuestionId: 3,
          age: { kind: "exact", value: 15 },
          story: "A memory",
          emotion: "joy",
          tracks: [track({ providerId: "a" }), track({ providerId: "b" })],
        },
      ],
    };
    saveJourney({ current: 3, answers: { 3: "x" }, songs: {}, encounters: rich });
    expect(loadJourney()?.encounters).toEqual(rich);
  });

  it("preserves an explicit {} clear", () => {
    saveJourney({ current: 1, answers: {}, songs: {}, encounters: mapA() });
    saveJourney({ current: 2, answers: {}, songs: {}, encounters: {} });
    expect(loadJourney()?.encounters).toEqual({});
  });

  it("preserves a stage-level [] clear", () => {
    saveJourney({ current: 1, answers: {}, songs: {}, encounters: { 3: [] } });
    expect(loadJourney()?.encounters).toEqual({ 3: [] });
  });

  it("a reset baseline never resurrects an old map", () => {
    saveJourney({ current: 2, answers: { 1: "x" }, songs: {}, encounters: mapA() });
    clearJourney();
    saveJourney({ current: 1, answers: {}, songs: {} });
    const loaded = loadJourney();
    expect(loaded).toEqual({ current: 1, answers: {}, songs: {} });
    expect("encounters" in (loaded ?? {})).toBe(false);
  });

  it("a reset write plan stays empty and persists no encounters", () => {
    saveJourney({ current: 2, answers: { 1: "x" }, songs: {}, encounters: mapA() });
    clearJourney();
    const plan = planEncountersWrite(undefined, {}, {});
    expect(plan.encounters).toBeUndefined();
    saveJourney({
      current: 1,
      answers: {},
      songs: {},
      ...(plan.encounters ? { encounters: plan.encounters } : {}),
    });
    const loaded = loadJourney();
    expect(loaded).toEqual({ current: 1, answers: {}, songs: {} });
    expect("encounters" in (loaded ?? {})).toBe(false);
  });
});

describe("journey-storage legacy mirror (7.5)", () => {
  beforeEach(() => {
    localStorage.clear();
  });
  afterEach(() => {
    localStorage.clear();
  });

  it("keeps a preserved stage's mirror song on a partial save", () => {
    const songA = song({ provider: "itunes", providerId: "14617433" });
    const songB = song({ provider: "itunes", providerId: "b", title: "B" });
    saveJourney({
      current: 1,
      answers: { 1: "A", 2: "B" },
      songs: { 1: songA, 2: songB },
      encounters: {
        1: mapA()[1],
        2: [encounter({ id: "e2", stageQuestionId: 2, tracks: [track({ providerId: "b" })] })],
      },
    });

    saveJourney({
      current: 1,
      answers: { 1: "A" },
      songs: { 1: songA },
      encounters: { 1: mapA()[1] },
    });

    const loaded = loadJourney();
    expect(loaded?.encounters?.[2]).toBeDefined();
    expect(loaded?.songs[2]).toEqual(songB);
  });

  it("does not synthesize encounters for a legacy songs-only save", () => {
    saveJourney({
      current: 1,
      answers: { 1: "A" },
      songs: { 1: song({ provider: "itunes", providerId: "a" }) },
    });
    const loaded = loadJourney();
    expect(loaded?.encounters).toBeUndefined();
    expect("encounters" in (loaded ?? {})).toBe(false);
  });

  it("appends the mirror identity without deleting other tracks", () => {
    const songs = { 1: song({ provider: "itunes", providerId: "c", title: "C" }) };
    const encounters = {
      1: [
        {
          ...encounter({ id: "e", stageQuestionId: 1 }),
          tracks: [track({ providerId: "a" }), track({ providerId: "b" })],
        },
      ],
    };
    saveJourney({ current: 1, answers: {}, songs, encounters });
    const loaded = loadJourney();
    expect(loaded?.encounters![1][0].tracks.map((item) => item.providerId)).toEqual([
      "a",
      "b",
      "c",
    ]);
    expect(loaded?.songs[1]).toEqual(songs[1]);
  });

  it("refreshes the mirror track metadata from the full Song", () => {
    const songs = {
      1: song({ provider: "itunes", providerId: "a", title: "New", album: "Album" }),
    };
    const encounters = {
      1: [
        {
          ...encounter({ id: "e", stageQuestionId: 1 }),
          tracks: [track({ providerId: "a", title: "Old" }), track({ providerId: "b" })],
        },
      ],
    };
    saveJourney({ current: 1, answers: {}, songs, encounters });
    const tracks = loadJourney()!.encounters![1][0].tracks;
    expect(tracks.map((item) => item.providerId)).toEqual(["a", "b"]);
    expect(tracks[0].title).toBe("New");
    expect(tracks[0].album).toBe("Album");
  });

  it("clears the songs mirror when encounters is an explicit {}", () => {
    saveJourney({
      current: 1,
      answers: {},
      songs: { 1: song({ provider: "itunes", providerId: "1" }) },
      encounters: {},
    });
    const loaded = loadJourney();
    expect(loaded?.songs).toEqual({});
    expect(loaded?.encounters).toEqual({});
  });

  it("removes only the cleared stage's mirror song", () => {
    const songs = {
      1: song({ provider: "itunes", providerId: "1" }),
      2: song({ provider: "itunes", providerId: "2" }),
    };
    saveJourney({ current: 1, answers: {}, songs, encounters: { 1: [] } });
    const loaded = loadJourney();
    expect(loaded?.encounters).toEqual({ 1: [] });
    expect(loaded?.songs).toEqual({ 2: songs[2] });
  });

  it("does not invent encounters for stages without a song", () => {
    const songs = {
      1: song({ provider: "itunes", providerId: "a" }),
      2: song({ provider: "itunes", providerId: "b" }),
    };
    const encounters = {
      1: [
        {
          ...encounter({ id: "e", stageQuestionId: 1 }),
          tracks: [track({ providerId: "a" })],
        },
      ],
    };
    saveJourney({ current: 1, answers: {}, songs, encounters });
    const loaded = loadJourney();
    expect(Object.keys(loaded?.encounters ?? {})).toEqual(["1"]);
  });

  it("is idempotent across repeated saves", () => {
    const songs = { 1: song({ provider: "itunes", providerId: "c" }) };
    const encounters = {
      1: [
        {
          ...encounter({ id: "e", stageQuestionId: 1 }),
          tracks: [track({ providerId: "a" }), track({ providerId: "b" })],
        },
      ],
    };
    saveJourney({ current: 1, answers: {}, songs, encounters });
    const first = loadJourney();
    saveJourney(first!);
    const second = loadJourney();
    expect(second).toEqual(first);
    expect(second?.encounters![1][0].tracks.map((item) => item.providerId)).toEqual([
      "a",
      "b",
      "c",
    ]);
  });

  it("preserves encounters and appends the new mirror identity when encounters are omitted", () => {
    saveJourney({ current: 1, answers: {}, songs: {}, encounters: mapA() });
    const newSong = song({ provider: "itunes", providerId: "new" });
    saveJourney({ current: 2, answers: { 1: "New" }, songs: { 1: newSong } });
    const loaded = loadJourney();
    expect(loaded?.songs[1]).toEqual(newSong);
    expect(loaded?.encounters![1][0].tracks.map((item) => item.providerId)).toEqual([
      "14617433",
      "new",
    ]);
  });

  it("preserves the full Song object instead of rebuilding it from TrackRef", () => {
    const full = song({
      provider: "itunes",
      providerId: "full",
      previewUrl: "https://preview",
      verified: true,
      period: "adulthood",
    });
    saveJourney({
      current: 1,
      answers: {},
      songs: { 1: full },
      encounters: { 1: [encounter()] },
    });
    const loaded = loadJourney();
    expect(loaded?.songs[1]).toEqual(full);
    expect(loaded?.songs[1].previewUrl).toBe("https://preview");
  });
});
