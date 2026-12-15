import { describe, expect, it } from "vitest";

import { isValidSong } from "./journey-storage";
import { PROVIDERS, type Song } from "./song/types";
import {
  isValidEncounterAge,
  isValidTrackRef,
  normalizeEncounterAge,
  normalizeEncounters,
  normalizeTrackRef,
  resolveEncounters,
  synthesizeEncountersFromSongs,
  trackRefFromSong,
  type MusicEncounter,
  type TrackRef,
} from "./encounters";

const song = (over: Partial<Song> = {}): Song => ({
  provider: "itunes",
  providerId: "1",
  title: "A Song",
  artist: "An Artist",
  album: null,
  artworkUrl: null,
  releaseYear: null,
  previewUrl: null,
  isrc: null,
  ...over,
});

const track = (over: Partial<TrackRef> = {}): TrackRef => ({
  provider: "itunes",
  providerId: "t-1",
  title: "A Song",
  artist: "An Artist",
  album: null,
  artworkUrl: null,
  releaseYear: null,
  isrc: null,
  ...over,
});

const encounter = (over: Partial<MusicEncounter> = {}): MusicEncounter => ({
  id: "e1",
  stageQuestionId: 1,
  age: { kind: "exact", value: 9 },
  tracks: [track()],
  ...over,
});

/** Raw (untrusted) shape, as it would arrive from JSONB / localStorage. */
const rawEncounter = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  id: "e1",
  stageQuestionId: 1,
  age: { kind: "exact", value: 9 },
  tracks: [track()],
  ...over,
});

describe("isValidTrackRef", () => {
  it("accepts a provider track", () => {
    expect(isValidTrackRef(track())).toBe(true);
  });

  it("accepts a manual track with an empty artist", () => {
    expect(isValidTrackRef(track({ provider: "manual", artist: "" }))).toBe(true);
  });

  it("rejects empty provider, providerId or title", () => {
    expect(isValidTrackRef(track({ provider: "" as unknown as TrackRef["provider"] }))).toBe(false);
    expect(isValidTrackRef(track({ providerId: "" }))).toBe(false);
    expect(isValidTrackRef(track({ title: "" }))).toBe(false);
  });

  it("rejects a non-string artist", () => {
    expect(isValidTrackRef({ ...track(), artist: 3 })).toBe(false);
  });

  it("rejects non-objects", () => {
    expect(isValidTrackRef(null)).toBe(false);
    expect(isValidTrackRef("track")).toBe(false);
  });

  it("accepts every known provider", () => {
    for (const provider of PROVIDERS) {
      expect(isValidTrackRef(track({ provider }))).toBe(true);
    }
  });

  it("rejects unknown or non-string providers", () => {
    expect(isValidTrackRef(track({ provider: "evil" as unknown as TrackRef["provider"] }))).toBe(
      false,
    );
    expect(isValidTrackRef(track({ provider: "" as unknown as TrackRef["provider"] }))).toBe(false);
    expect(isValidTrackRef({ ...track(), provider: 42 })).toBe(false);
    expect(isValidTrackRef({ ...track(), provider: null })).toBe(false);
  });

  it("agrees with isValidSong on the shared field rules", () => {
    const asTrack = (s: Partial<Song>) => ({
      provider: s.provider,
      providerId: s.providerId,
      title: s.title,
      artist: s.artist,
      album: s.album ?? null,
      artworkUrl: s.artworkUrl ?? null,
      releaseYear: s.releaseYear ?? null,
      isrc: s.isrc ?? null,
    });
    const cases: Partial<Song>[] = [
      song(),
      song({ provider: "manual", providerId: "uuid", artist: "" }),
      song({ provider: "musicbrainz", providerId: "mbid" }),
      song({ title: "" }),
      song({ providerId: "" }),
      song({ provider: "" as unknown as Song["provider"] }),
      { ...song(), artist: undefined },
    ];
    for (const value of cases) {
      expect(isValidTrackRef(asTrack(value))).toBe(isValidSong(value));
    }
  });
});

describe("normalizeTrackRef", () => {
  it("always emits the nullable fields as null", () => {
    expect(normalizeTrackRef(track())).toEqual({
      provider: "itunes",
      providerId: "t-1",
      title: "A Song",
      artist: "An Artist",
      album: null,
      artworkUrl: null,
      releaseYear: null,
      isrc: null,
      genre: null,
      mood: null,
    });
  });

  it("turns empty nullable strings into null, like normalizeSong", () => {
    const normalized = normalizeTrackRef(
      track({ album: "", artworkUrl: "", isrc: "", genre: "", mood: "" }),
    );
    expect(normalized).toMatchObject({
      album: null,
      artworkUrl: null,
      isrc: null,
      genre: null,
      mood: null,
    });
  });

  it("keeps verified only when true", () => {
    expect(normalizeTrackRef(track({ verified: true })).verified).toBe(true);
    expect("verified" in normalizeTrackRef(track())).toBe(false);
    expect("verified" in normalizeTrackRef(track({ verified: false as unknown as true }))).toBe(
      false,
    );
  });

  it("keeps period only when it is a known period", () => {
    expect(normalizeTrackRef(track({ period: "teen" })).period).toBe("teen");
    expect("period" in normalizeTrackRef(track())).toBe(false);
    expect(
      "period" in normalizeTrackRef(track({ period: "someday" as unknown as TrackRef["period"] })),
    ).toBe(false);
  });

  it("drops non-finite release years and non-string genre/mood", () => {
    const normalized = normalizeTrackRef({
      ...track(),
      releaseYear: Number.NaN as unknown as number,
      genre: 7 as unknown as string,
      mood: undefined,
    });
    expect(normalized.releaseYear).toBeNull();
    expect(normalized.genre).toBeNull();
    expect(normalized.mood).toBeNull();
  });
});

describe("trackRefFromSong", () => {
  it("narrows a Song and keeps its identity and period", () => {
    const ref = trackRefFromSong(
      song({ provider: "spotify", providerId: "sp-9", period: "youth", verified: true }),
    );
    expect(ref).toMatchObject({
      provider: "spotify",
      providerId: "sp-9",
      title: "A Song",
      artist: "An Artist",
      period: "youth",
      verified: true,
    });
  });

  it("returns null for an invalid song", () => {
    expect(trackRefFromSong(song({ title: "" }))).toBeNull();
    expect(trackRefFromSong(null)).toBeNull();
  });

  it("does not carry previewUrl", () => {
    const ref = trackRefFromSong(song({ previewUrl: "https://example.test/a.m4a" }));
    expect(ref).not.toBeNull();
    expect(Object.keys(ref as TrackRef)).not.toContain("previewUrl");
  });

  it("returns null for an unknown provider", () => {
    expect(trackRefFromSong(song({ provider: "evil" as unknown as Song["provider"] }))).toBeNull();
  });
});

describe("normalizeEncounterAge", () => {
  it("keeps an exact age", () => {
    expect(normalizeEncounterAge({ kind: "exact", value: 9 })).toEqual({ kind: "exact", value: 9 });
  });

  it("keeps a valid range", () => {
    expect(normalizeEncounterAge({ kind: "range", from: 11, to: 12 })).toEqual({
      kind: "range",
      from: 11,
      to: 12,
    });
  });

  it("turns a negative exact age into unknown", () => {
    expect(normalizeEncounterAge({ kind: "exact", value: -1 })).toEqual({ kind: "unknown" });
  });

  it("turns a negative range start into unknown", () => {
    expect(normalizeEncounterAge({ kind: "range", from: -1, to: 12 })).toEqual({
      kind: "unknown",
    });
  });

  it("turns an inverted range into unknown", () => {
    expect(normalizeEncounterAge({ kind: "range", from: 12, to: 11 })).toEqual({
      kind: "unknown",
    });
  });

  it("turns non-finite values into unknown", () => {
    expect(normalizeEncounterAge({ kind: "exact", value: Number.NaN })).toEqual({
      kind: "unknown",
    });
    expect(normalizeEncounterAge({ kind: "exact", value: Number.POSITIVE_INFINITY })).toEqual({
      kind: "unknown",
    });
  });

  it("turns missing or malformed ages into unknown", () => {
    expect(normalizeEncounterAge(undefined)).toEqual({ kind: "unknown" });
    expect(normalizeEncounterAge(null)).toEqual({ kind: "unknown" });
    expect(normalizeEncounterAge({ kind: "exact" })).toEqual({ kind: "unknown" });
    expect(normalizeEncounterAge({ kind: "sometimes" })).toEqual({ kind: "unknown" });
  });

  it("accepts a zero age", () => {
    expect(normalizeEncounterAge({ kind: "exact", value: 0 })).toEqual({ kind: "exact", value: 0 });
    expect(isValidEncounterAge({ kind: "exact", value: 0 })).toBe(true);
  });

  it("accepts the upper bound 100", () => {
    expect(normalizeEncounterAge({ kind: "exact", value: 100 })).toEqual({
      kind: "exact",
      value: 100,
    });
    expect(normalizeEncounterAge({ kind: "range", from: 0, to: 100 })).toEqual({
      kind: "range",
      from: 0,
      to: 100,
    });
  });

  it("turns decimals and out-of-range ages into unknown", () => {
    expect(normalizeEncounterAge({ kind: "exact", value: 9.5 })).toEqual({ kind: "unknown" });
    expect(normalizeEncounterAge({ kind: "exact", value: 101 })).toEqual({ kind: "unknown" });
    expect(normalizeEncounterAge({ kind: "range", from: 0, to: 101 })).toEqual({
      kind: "unknown",
    });
    expect(normalizeEncounterAge({ kind: "range", from: 9.5, to: 12 })).toEqual({
      kind: "unknown",
    });
  });
});

describe("normalizeEncounters", () => {
  it("derives stageQuestionId from the record key and reports a mismatch", () => {
    const result = normalizeEncounters({ 2: [rawEncounter({ stageQuestionId: 5 })] });
    expect(result.encounters[2][0].stageQuestionId).toBe(2);
    expect(result.diagnostics).toContainEqual(
      expect.objectContaining({ code: "stage-mismatch", stageQuestionId: 2 }),
    );
  });

  it("drops invalid tracks but keeps valid ones", () => {
    const result = normalizeEncounters({
      1: [rawEncounter({ tracks: [{ ...track(), title: "" }, track({ providerId: "ok" })] })],
    });
    expect(result.encounters[1][0].tracks).toHaveLength(1);
    expect(result.encounters[1][0].tracks[0].providerId).toBe("ok");
    expect(result.diagnostics).toContainEqual(
      expect.objectContaining({ code: "invalid-track", stageQuestionId: 1 }),
    );
  });

  it("does not treat an all-invalid stage as an explicit clear", () => {
    const result = normalizeEncounters({ 1: [rawEncounter({ tracks: [] })] });
    // Corruption is not a clear: the stage key is omitted so the legacy song
    // can still be used (ADR-05).
    expect(result.encounters[1]).toBeUndefined();
    expect(result.diagnostics).toContainEqual(
      expect.objectContaining({ code: "empty-encounter", stageQuestionId: 1 }),
    );
  });

  it("keeps multiple encounters and multiple tracks", () => {
    const result = normalizeEncounters({
      1: [
        rawEncounter({ id: "a", age: { kind: "exact", value: 9 } }),
        rawEncounter({
          id: "b",
          age: { kind: "range", from: 11, to: 12 },
          tracks: [track({ providerId: "x" }), track({ providerId: "y" })],
        }),
      ],
    });
    expect(result.encounters[1].map((e) => e.id)).toEqual(["a", "b"]);
    expect(result.encounters[1][1].tracks).toHaveLength(2);
  });

  it("reports invalid stage keys and non-array stage values", () => {
    const result = normalizeEncounters({ nope: [], 3: "not-an-array" });
    expect(result.encounters).toEqual({});
    expect(result.diagnostics).toContainEqual(
      expect.objectContaining({ code: "invalid-stage-key", detail: "nope" }),
    );
    expect(result.diagnostics).toContainEqual(
      expect.objectContaining({ code: "invalid-stage-value", stageQuestionId: 3 }),
    );
  });

  it("rejects a zero or negative stage key", () => {
    const result = normalizeEncounters({ 0: [rawEncounter()], "-1": [rawEncounter()] });
    expect(result.encounters).toEqual({});
    expect(result.diagnostics.filter((d) => d.code === "invalid-stage-key")).toHaveLength(2);
  });

  it("rejects non-canonical stage keys without coercing them", () => {
    for (const key of ["01", " 1", "1 ", "1e2", "+1", "0x1", "9"]) {
      const result = normalizeEncounters({ [key]: [rawEncounter()] });
      expect(result.encounters).toEqual({});
      expect(result.diagnostics).toContainEqual(
        expect.objectContaining({ code: "invalid-stage-key", detail: key }),
      );
    }
  });

  it("keeps the canonical stage when an alias collides with it", () => {
    const result = normalizeEncounters({
      1: [rawEncounter({ id: "canonical" })],
      "01": [rawEncounter({ id: "alias" })],
    });
    expect(result.encounters[1].map((e) => e.id)).toEqual(["canonical"]);
    expect(result.diagnostics).toContainEqual(
      expect.objectContaining({ code: "invalid-stage-key", detail: "01" }),
    );
  });

  it("generates a deterministic id when one is missing", () => {
    const result = normalizeEncounters({ 2: [{ age: { kind: "unknown" }, tracks: [track()] }] });
    expect(result.encounters[2][0].id).toBe("stage-2-0");
  });

  it("never gives a generated id to an explicit id's owner", () => {
    const result = normalizeEncounters({
      1: [{ age: { kind: "unknown" }, tracks: [track()] }, rawEncounter({ id: "stage-1-0" })],
    });
    const ids = result.encounters[1].map((e) => e.id);
    expect(new Set(ids).size).toBe(2);
    expect(ids[1]).toBe("stage-1-0");
    expect(ids[0]).not.toBe("stage-1-0");
    expect(result.diagnostics).toContainEqual(
      expect.objectContaining({ code: "duplicate-id", stageQuestionId: 1 }),
    );
  });

  it("suffixes a repeated explicit id without losing either encounter", () => {
    const result = normalizeEncounters({
      1: [rawEncounter({ id: "same" }), rawEncounter({ id: "same", story: "second" })],
    });
    const list = result.encounters[1];
    expect(list).toHaveLength(2);
    expect(list[0].id).toBe("same");
    expect(list[1].id).toBe("same-2");
    expect(list[1].story).toBe("second");
    expect(result.diagnostics).toContainEqual(
      expect.objectContaining({ code: "duplicate-id", stageQuestionId: 1 }),
    );
  });

  it("keeps id collision handling deterministic", () => {
    const input = {
      1: [rawEncounter({ id: "same" }), rawEncounter({ id: "same" }), { tracks: [track()] }],
    };
    expect(normalizeEncounters(input)).toEqual(normalizeEncounters(input));
    expect(normalizeEncounters(input).encounters[1].map((e) => e.id)).toEqual([
      "same",
      "same-2",
      "stage-1-2",
    ]);
  });

  it("reports non-string story/emotion instead of dropping them silently", () => {
    const result = normalizeEncounters({
      1: [rawEncounter({ story: 42, emotion: { text: "x" } })],
    });
    expect(result.diagnostics).toContainEqual(
      expect.objectContaining({ code: "invalid-story", stageQuestionId: 1 }),
    );
    expect(result.diagnostics).toContainEqual(
      expect.objectContaining({ code: "invalid-emotion", stageQuestionId: 1 }),
    );
    expect(result.encounters[1][0].story).toBeUndefined();
    expect(result.encounters[1][0].emotion).toBeUndefined();
  });

  it("treats a null story/emotion as explicitly none", () => {
    const result = normalizeEncounters({ 1: [rawEncounter({ story: null, emotion: null })] });
    expect(
      result.diagnostics.filter((d) => d.code === "invalid-story" || d.code === "invalid-emotion"),
    ).toHaveLength(0);
    expect(result.encounters[1][0].story).toBeUndefined();
  });

  it("trims story/emotion and drops empty ones", () => {
    const result = normalizeEncounters({
      1: [
        rawEncounter({ story: "  a rainy afternoon  ", emotion: "  grief  " }),
        rawEncounter({ id: "b", story: "   ", emotion: "" }),
      ],
    });
    expect(result.encounters[1][0].story).toBe("a rainy afternoon");
    expect(result.encounters[1][0].emotion).toBe("grief");
    expect(result.encounters[1][1].story).toBeUndefined();
    expect(result.encounters[1][1].emotion).toBeUndefined();
  });

  it("is deterministic across calls", () => {
    const input = { 1: [rawEncounter({ age: { kind: "exact", value: -4 } })] };
    expect(normalizeEncounters(input)).toEqual(normalizeEncounters(input));
  });

  it("reports non-object payloads as corrupt, not as clears", () => {
    expect(normalizeEncounters(null)).toEqual({
      encounters: {},
      diagnostics: [],
      present: false,
      clearAll: false,
    });
    expect(normalizeEncounters(undefined)).toEqual({
      encounters: {},
      diagnostics: [],
      present: false,
      clearAll: false,
    });
    const arrayResult = normalizeEncounters([]);
    expect(arrayResult.encounters).toEqual({});
    expect(arrayResult.present).toBe(true);
    expect(arrayResult.clearAll).toBe(false);
    expect(arrayResult.diagnostics).toContainEqual(
      expect.objectContaining({ code: "invalid-payload", detail: "array" }),
    );
    const scalarResult = normalizeEncounters("x");
    expect(scalarResult.encounters).toEqual({});
    expect(scalarResult.diagnostics).toContainEqual(
      expect.objectContaining({ code: "invalid-payload", detail: "string" }),
    );
  });

  it("reports whether the encounters field was present at all", () => {
    expect(normalizeEncounters(undefined).present).toBe(false);
    expect(normalizeEncounters(null).present).toBe(false);
    expect(normalizeEncounters({}).present).toBe(true);
    expect(normalizeEncounters({ 1: [] }).present).toBe(true);
  });

  it("marks only an empty object as an explicit clear of every stage", () => {
    expect(normalizeEncounters({}).clearAll).toBe(true);
    expect(normalizeEncounters({ 1: [] }).clearAll).toBe(false);
    expect(normalizeEncounters({ 1: [rawEncounter()] }).clearAll).toBe(false);
    expect(normalizeEncounters({ nope: [] }).clearAll).toBe(false);
    expect(normalizeEncounters([]).clearAll).toBe(false);
  });
});

describe("synthesizeEncountersFromSongs", () => {
  it("creates one unknown-age encounter per song", () => {
    const result = synthesizeEncountersFromSongs({
      1: song({ providerId: "a" }),
      2: song({ providerId: "b" }),
    });
    expect(Object.keys(result).map(Number)).toEqual([1, 2]);
    expect(result[1][0]).toMatchObject({
      id: "legacy-1",
      stageQuestionId: 1,
      age: { kind: "unknown" },
    });
    expect(result[1][0].story).toBeUndefined();
    expect(result[1][0].emotion).toBeUndefined();
  });

  it("preserves provider fields, period and verified", () => {
    const result = synthesizeEncountersFromSongs({
      3: song({
        provider: "itunes",
        providerId: "42",
        album: "Album",
        releaseYear: 1973,
        period: "teen",
        verified: true,
        genre: "rock",
        mood: "Nostalgic",
      }),
    });
    expect(result[3][0].tracks[0]).toMatchObject({
      providerId: "42",
      album: "Album",
      releaseYear: 1973,
      period: "teen",
      verified: true,
      genre: "rock",
      mood: "Nostalgic",
    });
  });

  it("keeps manual entries", () => {
    const result = synthesizeEncountersFromSongs({
      1: song({ provider: "manual", providerId: "uuid-1", artist: "" }),
    });
    expect(result[1][0].tracks[0]).toMatchObject({ provider: "manual", artist: "" });
  });

  it("skips invalid songs and handles empty input", () => {
    expect(synthesizeEncountersFromSongs({ 1: song({ title: "" }) })).toEqual({});
    expect(synthesizeEncountersFromSongs(null)).toEqual({});
    expect(synthesizeEncountersFromSongs(undefined)).toEqual({});
  });

  it("only synthesizes canonical stages 1-8", () => {
    const result = synthesizeEncountersFromSongs({
      1: song({ providerId: "one" }),
      9: song({ providerId: "nine" }),
    });
    expect(Object.keys(result)).toEqual(["1"]);
  });

  it("ignores non-canonical keys in the legacy map", () => {
    const songs = { "01": song({ providerId: "alias" }) } as unknown as Record<number, Song>;
    expect(synthesizeEncountersFromSongs(songs)).toEqual({});
  });
});

describe("resolveEncounters", () => {
  it("prefers stored encounters over legacy songs for the same stage", () => {
    const result = resolveEncounters({
      songs: { 1: song({ providerId: "legacy" }) },
      encounters: { 1: [encounter({ id: "new", tracks: [track({ providerId: "new-track" })] })] },
    });
    expect(result.encounters[1][0].id).toBe("new");
    expect(result.encounters[1][0].tracks[0].providerId).toBe("new-track");
  });

  it("falls back to songs for stages without encounters", () => {
    const result = resolveEncounters({
      songs: { 1: song({ providerId: "a" }), 2: song({ providerId: "b" }) },
      encounters: { 1: [encounter({ id: "new" })] },
    });
    expect(result.encounters[1][0].id).toBe("new");
    expect(result.encounters[2][0].id).toBe("legacy-2");
  });

  it("does not fall back when a stage was explicitly emptied", () => {
    const result = resolveEncounters({
      songs: { 1: song() },
      encounters: { 1: [] },
    });
    expect(result.encounters[1]).toEqual([]);
  });

  it("falls back for every stage when the encounters field is absent", () => {
    const result = resolveEncounters({ songs: { 1: song() } });
    expect(result.encounters[1][0].id).toBe("legacy-1");
  });

  it("treats an empty encounters map as an explicit clear", () => {
    const result = resolveEncounters({ songs: { 1: song() }, encounters: {} });
    expect(result.encounters).toEqual({});
  });

  it("treats a top-level array as corrupt, not as a clear", () => {
    const result = resolveEncounters({ songs: { 1: song() }, encounters: [] });
    expect(result.encounters[1][0].id).toBe("legacy-1");
    expect(result.diagnostics).toContainEqual(expect.objectContaining({ code: "invalid-payload" }));
  });

  it("keeps the legacy fallback for a corrupt stage value", () => {
    const result = resolveEncounters({
      songs: { 1: song({ providerId: "legacy" }) },
      encounters: { 1: "garbage" },
    });
    expect(result.encounters[1][0].id).toBe("legacy-1");
    expect(result.diagnostics).toContainEqual(
      expect.objectContaining({ code: "invalid-stage-value", stageQuestionId: 1 }),
    );
  });

  it("keeps the legacy fallback when every encounter in a stage is invalid", () => {
    const result = resolveEncounters({
      songs: { 1: song({ providerId: "legacy" }) },
      encounters: { 1: [{ tracks: [] }] },
    });
    expect(result.encounters[1][0].id).toBe("legacy-1");
  });

  it("keeps valid stages and falls back for corrupt ones in the same payload", () => {
    const result = resolveEncounters({
      songs: { 1: song({ providerId: "legacy-1" }), 2: song({ providerId: "legacy-2" }) },
      encounters: { 1: [encounter({ id: "new" })], 2: "garbage" },
    });
    expect(result.encounters[1][0].id).toBe("new");
    expect(result.encounters[2][0].id).toBe("legacy-2");
  });

  it("treats non-canonical stage keys as corrupt and falls back", () => {
    for (const key of ["9", "01"]) {
      const result = resolveEncounters({
        songs: { 1: song() },
        encounters: { [key]: [] },
      });
      expect(result.encounters[1][0].id).toBe("legacy-1");
    }
  });

  it("returns empty output for a null source", () => {
    expect(resolveEncounters(null)).toEqual({
      encounters: {},
      diagnostics: [],
      present: false,
      clearAll: false,
    });
  });
});
