import { describe, expect, it } from "vitest";

import { isValidSong } from "./journey-storage";
import { PROVIDERS, type Song } from "./song/types";
import {
  bootstrapEncountersFromSongs,
  isValidEncounterAge,
  isValidTrackRef,
  mergeEncounterState,
  normalizeEncounterAge,
  normalizeEncounters,
  normalizeTrackRef,
  planEncountersWrite,
  reconcileSongsMirror,
  reconcileStageTracks,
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

const stageSongs = (count = 8): Record<number, Song> => {
  const map: Record<number, Song> = {};
  for (let id = 1; id <= count; id++) {
    map[id] = song({ providerId: `stage-${id}`, title: `Song ${id}` });
  }
  return map;
};

const diagnosticCodes = (plan: { diagnostics: { code: string }[] }): string[] =>
  plan.diagnostics.map((diagnostic) => diagnostic.code);

const richStage = (): MusicEncounter[] => [
  {
    id: "rich-1",
    stageQuestionId: 3,
    age: { kind: "exact", value: 15 },
    story: "A memory",
    emotion: "joy",
    tracks: [track({ providerId: "old-a", title: "Old A" })],
  },
];

const multiTrackStage = (): MusicEncounter[] => [
  {
    ...encounter({ id: "multi", stageQuestionId: 3 }),
    tracks: [track({ providerId: "a", title: "A" }), track({ providerId: "b", title: "B" })],
  },
];

describe("bootstrapEncountersFromSongs (7.4)", () => {
  it("builds exactly eight canonical stages with one track each", () => {
    const result = bootstrapEncountersFromSongs(stageSongs(8));
    expect(result).toBeDefined();
    expect(Object.keys(result!)).toEqual(["1", "2", "3", "4", "5", "6", "7", "8"]);
    for (const id of [1, 2, 3, 4, 5, 6, 7, 8]) {
      const list = result![id];
      expect(list).toHaveLength(1);
      expect(list[0].id).toBe(`stage-${id}-0`);
      expect(list[0].stageQuestionId).toBe(id);
      expect(list[0].age).toEqual({ kind: "unknown" });
      expect(list[0].tracks).toHaveLength(1);
      expect(list[0].tracks[0].providerId).toBe(`stage-${id}`);
      expect(list[0].tracks[0].title).toBe(`Song ${id}`);
      expect(list[0].story).toBeUndefined();
      expect(list[0].emotion).toBeUndefined();
    }
  });

  it("rejects fewer than eight stages", () => {
    expect(bootstrapEncountersFromSongs(stageSongs(7))).toBeUndefined();
  });

  it("rejects eight keys when one key is not canonical", () => {
    const songs = stageSongs(7);
    songs[9] = song({ providerId: "stage-9" });
    expect(Object.keys(songs)).toHaveLength(8);
    expect(bootstrapEncountersFromSongs(songs)).toBeUndefined();
  });

  it("rejects a zero-padded non-canonical key", () => {
    const songs = stageSongs(7) as Record<string, Song>;
    songs["08"] = song({ providerId: "stage-08" });
    expect(Object.keys(songs)).toHaveLength(8);
    expect(bootstrapEncountersFromSongs(songs)).toBeUndefined();
  });

  it("rejects a missing canonical stage even with eight keys", () => {
    const songs = stageSongs(8);
    delete songs[4];
    songs[9] = song({ providerId: "stage-9" });
    expect(Object.keys(songs)).toHaveLength(8);
    expect(bootstrapEncountersFromSongs(songs)).toBeUndefined();
  });

  it("rejects an invalid song shape", () => {
    const songs = stageSongs(8);
    songs[3] = song({ title: "" });
    expect(bootstrapEncountersFromSongs(songs)).toBeUndefined();
  });

  it("rejects a song whose artist is not a string", () => {
    const songs = stageSongs(8);
    songs[3] = song({ artist: 7 as unknown as string });
    expect(bootstrapEncountersFromSongs(songs)).toBeUndefined();
    expect(isValidSong(songs[3])).toBe(false);
  });

  it("rejects a provider outside the allowlist", () => {
    const songs = stageSongs(8);
    songs[3] = song({ provider: "unknown" as Song["provider"] });
    expect(bootstrapEncountersFromSongs(songs)).toBeUndefined();
  });

  it("rejects null, undefined and empty maps", () => {
    expect(bootstrapEncountersFromSongs(null)).toBeUndefined();
    expect(bootstrapEncountersFromSongs(undefined)).toBeUndefined();
    expect(bootstrapEncountersFromSongs({})).toBeUndefined();
  });
});

describe("reconcileStageTracks (7.4)", () => {
  it("replaces the matching track and preserves rich fields", () => {
    const plan = reconcileStageTracks(
      richStage(),
      song({ providerId: "old-a" }),
      song({ providerId: "new-a", title: "New A" }),
      3,
    );
    expect(plan.diagnostics).toEqual([]);
    expect(plan.encounters).toHaveLength(1);
    expect(plan.encounters[0].id).toBe("rich-1");
    expect(plan.encounters[0].age).toEqual({ kind: "exact", value: 15 });
    expect(plan.encounters[0].story).toBe("A memory");
    expect(plan.encounters[0].emotion).toBe("joy");
    expect(plan.encounters[0].tracks.map((item) => item.providerId)).toEqual(["new-a"]);
  });

  it("replaces a single track when the previous song is unknown", () => {
    const plan = reconcileStageTracks(richStage(), undefined, song({ providerId: "new-a" }), 3);
    expect(plan.encounters[0].tracks[0].providerId).toBe("new-a");
    expect(plan.encounters[0].story).toBe("A memory");
    expect(diagnosticCodes(plan)).toContain("previous-song-missing");
  });

  it("appends when previousSong is missing and the new track is absent", () => {
    const plan = reconcileStageTracks(multiTrackStage(), undefined, song({ providerId: "c" }), 3);
    expect(plan.encounters[0].tracks.map((item) => item.providerId)).toEqual(["a", "b", "c"]);
    expect(diagnosticCodes(plan)).toEqual(
      expect.arrayContaining([
        "previous-song-missing",
        "mirror-track-appended",
        "mirror-representative-ambiguous",
      ]),
    );
  });

  it("does not duplicate an already-present track", () => {
    const plan = reconcileStageTracks(multiTrackStage(), undefined, song({ providerId: "a" }), 3);
    expect(plan.encounters[0].tracks.map((item) => item.providerId)).toEqual(["a", "b"]);
    expect(diagnosticCodes(plan)).not.toContain("mirror-track-appended");
    expect(diagnosticCodes(plan)).toContain("mirror-representative-ambiguous");
  });

  it("does not duplicate when the next track already exists and previous is known", () => {
    const plan = reconcileStageTracks(
      multiTrackStage(),
      song({ providerId: "a" }),
      song({ providerId: "b" }),
      3,
    );
    expect(plan.encounters[0].tracks.map((item) => item.providerId)).toEqual(["a", "b"]);
    expect(diagnosticCodes(plan)).toContain("mirror-representative-ambiguous");
    expect(diagnosticCodes(plan)).not.toContain("mirror-track-appended");
  });

  it("appends when the previous identity is not found", () => {
    const plan = reconcileStageTracks(
      multiTrackStage(),
      song({ providerId: "missing" }),
      song({ providerId: "c" }),
      3,
    );
    expect(plan.encounters[0].tracks.map((item) => item.providerId)).toEqual(["a", "b", "c"]);
    expect(diagnosticCodes(plan)).toEqual(
      expect.arrayContaining([
        "previous-track-not-found",
        "mirror-track-appended",
        "mirror-representative-ambiguous",
      ]),
    );
  });

  it("returns invalid-next-song and preserves data for an invalid song", () => {
    const plan = reconcileStageTracks(multiTrackStage(), undefined, song({ title: "" }), 3);
    expect(plan.encounters[0].tracks.map((item) => item.providerId)).toEqual(["a", "b"]);
    expect(diagnosticCodes(plan)).toEqual(["invalid-next-song"]);
  });

  it("never deletes another encounter", () => {
    const stage = [
      { ...encounter({ id: "e1", stageQuestionId: 3 }), tracks: [track({ providerId: "a" })] },
      { ...encounter({ id: "e2", stageQuestionId: 3 }), tracks: [track({ providerId: "b" })] },
    ];
    const plan = reconcileStageTracks(stage, undefined, song({ providerId: "c" }), 3);
    expect(plan.encounters).toHaveLength(2);
    expect(plan.encounters[0].tracks.map((item) => item.providerId)).toEqual(["a", "c"]);
    expect(plan.encounters[1].tracks.map((item) => item.providerId)).toEqual(["b"]);
  });
});

describe("planEncountersWrite (7.4)", () => {
  it("never bootstraps a partial new/legacy journey", () => {
    const plan = planEncountersWrite(undefined, {}, stageSongs(4));
    expect(plan.encounters).toBeUndefined();
    expect(diagnosticCodes(plan)).toEqual(["bootstrap-incomplete"]);
  });

  it("returns no diagnostics for an empty new journey", () => {
    expect(planEncountersWrite(undefined, {}, {})).toEqual({
      encounters: undefined,
      diagnostics: [],
    });
  });

  it("bootstraps at eight valid songs", () => {
    const plan = planEncountersWrite(undefined, {}, stageSongs(8));
    expect(plan.encounters).toBeDefined();
    expect(Object.keys(plan.encounters!)).toHaveLength(8);
  });

  it("preserves an existing map during a partial journey", () => {
    const existing = bootstrapEncountersFromSongs(stageSongs(8))!;
    const plan = planEncountersWrite(existing, stageSongs(8), stageSongs(8));
    expect(plan.encounters).toEqual(existing);
    expect(plan.diagnostics).toEqual([]);
  });

  it("fills a missing canonical stage from a valid song without deleting keys", () => {
    const existing = bootstrapEncountersFromSongs(stageSongs(8))!;
    const partial = { 1: existing[1] };
    const plan = planEncountersWrite(partial, {}, stageSongs(8));
    expect(Object.keys(plan.encounters!)).toHaveLength(8);
    expect(plan.encounters![1]).toEqual(existing[1]);
    expect(plan.encounters![2]).toBeDefined();
  });

  it("preserves {} when songs did not change", () => {
    const plan = planEncountersWrite({}, stageSongs(8), stageSongs(8));
    expect(plan.encounters).toEqual({});
  });

  it("reopens only the changed stage after {}", () => {
    const previous = stageSongs(8);
    const next = { ...previous, 3: song({ providerId: "new-3", title: "New 3" }) };
    const plan = planEncountersWrite({}, previous, next);
    expect(Object.keys(plan.encounters!)).toEqual(["3"]);
    expect(plan.encounters![3][0].tracks[0].providerId).toBe("new-3");
  });

  it("preserves a stage-level [] when unchanged and reopens it on change", () => {
    const previous = stageSongs(8);
    const unchanged = planEncountersWrite({ 3: [] }, previous, previous);
    expect(unchanged.encounters![3]).toEqual([]);
    expect(unchanged.encounters![1]).toBeDefined();

    const next = { ...previous, 3: song({ providerId: "new-3" }) };
    const changed = planEncountersWrite({ 3: [] }, previous, next);
    expect(changed.encounters![3][0].tracks[0].providerId).toBe("new-3");
  });

  it("preserves rich fields when the song did not change", () => {
    const existing = { 3: richStage() };
    const plan = planEncountersWrite(existing, stageSongs(8), stageSongs(8));
    expect(plan.encounters![3]).toEqual(richStage());
  });

  it("reconciles only the changed stage", () => {
    const existing = bootstrapEncountersFromSongs(stageSongs(8))!;
    const previous = stageSongs(8);
    const next = { ...previous, 3: song({ providerId: "new-3" }) };
    const plan = planEncountersWrite(existing, previous, next);
    expect(plan.encounters![3][0].tracks[0].providerId).toBe("new-3");
    for (const id of [1, 2, 4, 5, 6, 7, 8]) {
      expect(plan.encounters![id]).toEqual(existing[id]);
    }
  });

  it("does not delete stages missing from songs", () => {
    const existing = bootstrapEncountersFromSongs(stageSongs(8))!;
    const plan = planEncountersWrite(existing, {}, stageSongs(2));
    expect(Object.keys(plan.encounters!)).toHaveLength(8);
    expect(plan.encounters![3]).toEqual(existing[3]);
  });

  it("preserves an existing stage when the incoming song is invalid", () => {
    const existing = bootstrapEncountersFromSongs(stageSongs(8))!;
    const previous = stageSongs(8);
    const next = { ...previous, 3: song({ providerId: "bad-3", title: "" }) };
    const plan = planEncountersWrite(existing, previous, next);
    expect(plan.encounters![3]).toEqual(existing[3]);
    expect(diagnosticCodes(plan)).toContain("invalid-next-song");
  });

  it("appends a new song when previousSongs is missing for a multi-track stage", () => {
    const existing = { 3: multiTrackStage() };
    const plan = planEncountersWrite(existing, {}, { 3: song({ providerId: "c" }) });
    expect(plan.encounters![3][0].tracks.map((item) => item.providerId)).toEqual(["a", "b", "c"]);
    expect(diagnosticCodes(plan)).toEqual(
      expect.arrayContaining([
        "previous-song-missing",
        "mirror-track-appended",
        "mirror-representative-ambiguous",
      ]),
    );
  });

  it("does not append when previousSongs is missing but the stage already has the song", () => {
    const existing = { 3: multiTrackStage() };
    const plan = planEncountersWrite(existing, {}, { 3: song({ providerId: "a" }) });
    expect(plan.encounters![3][0].tracks.map((item) => item.providerId)).toEqual(["a", "b"]);
    expect(diagnosticCodes(plan)).not.toContain("mirror-track-appended");
  });

  it("is idempotent for the same state (StrictMode)", () => {
    const existing = bootstrapEncountersFromSongs(stageSongs(8))!;
    const first = planEncountersWrite(existing, stageSongs(8), stageSongs(8));
    const second = planEncountersWrite(first.encounters, stageSongs(8), stageSongs(8));
    expect(second.encounters).toEqual(first.encounters);
    expect(second.diagnostics).toEqual([]);
  });
});

describe("reconcileSongsMirror (7.5)", () => {
  it("backfills a legacy songs-only record for present stages only", () => {
    const songs = stageSongs(3);
    const plan = reconcileSongsMirror(songs, undefined, { backfillLegacy: true });
    expect(Object.keys(plan.encounters!).map(Number)).toEqual([1, 2, 3]);
    for (const id of [1, 2, 3]) {
      expect(plan.encounters![id][0].id).toBe(`legacy-${id}`);
      expect(plan.encounters![id][0].tracks[0].providerId).toBe(`stage-${id}`);
    }
    expect(plan.encounters![4]).toBeUndefined();
    expect(plan.songs).toBe(songs);
  });

  it("does not backfill without the legacy flag or without songs", () => {
    expect(reconcileSongsMirror(stageSongs(3), undefined).encounters).toBeUndefined();
    expect(
      reconcileSongsMirror({}, undefined, { backfillLegacy: true }).encounters,
    ).toBeUndefined();
  });

  it("is idempotent: a second backfill adds no encounter or track", () => {
    const first = reconcileSongsMirror(stageSongs(8), undefined, { backfillLegacy: true });
    const second = reconcileSongsMirror(first.songs, first.encounters, {
      backfillLegacy: true,
    });
    expect(second.encounters).toEqual(first.encounters);
    expect(second.diagnostics).toEqual([]);
    const tracks = Object.values(second.encounters!).flatMap((list) =>
      list.flatMap((encounter) => encounter.tracks),
    );
    expect(tracks).toHaveLength(8);
  });

  it("treats the songs[qid] identity as the mirror representative in a multi-track stage", () => {
    const songs = { 3: song({ providerId: "b" }) };
    const encounters = { 3: multiTrackStage() };
    const plan = reconcileSongsMirror(songs, encounters);
    expect(plan.encounters![3][0].tracks.map((track) => track.providerId)).toEqual(["a", "b"]);
    expect(plan.diagnostics).toEqual([]);
  });

  it("refreshes the mirror track from the full Song without deleting other tracks", () => {
    const songs = {
      3: song({ providerId: "a", title: "New A", album: "New Album", period: "teen" }),
    };
    const encounters = {
      3: [
        {
          ...encounter({
            id: "e",
            stageQuestionId: 3,
            age: { kind: "exact", value: 12 },
            story: "Story",
            emotion: "Joy",
          }),
          tracks: [track({ providerId: "a", title: "Old A" }), track({ providerId: "b" })],
        },
      ],
    };
    const plan = reconcileSongsMirror(songs, encounters);
    const tracks = plan.encounters![3][0].tracks;
    expect(tracks.map((item) => item.providerId)).toEqual(["a", "b"]);
    expect(tracks[0].title).toBe("New A");
    expect(tracks[0].album).toBe("New Album");
    expect(tracks[0].period).toBe("teen");
    expect(plan.encounters![3][0].age).toEqual({ kind: "exact", value: 12 });
    expect(plan.encounters![3][0].story).toBe("Story");
    expect(plan.encounters![3][0].emotion).toBe("Joy");
  });

  it("appends a missing mirror identity losslessly", () => {
    const songs = { 3: song({ providerId: "c", title: "New C" }) };
    const encounters = { 3: multiTrackStage() };
    const plan = reconcileSongsMirror(songs, encounters);
    expect(plan.encounters![3][0].tracks.map((item) => item.providerId)).toEqual(["a", "b", "c"]);
    expect(diagnosticCodes(plan)).toEqual(
      expect.arrayContaining(["mirror-track-appended", "mirror-representative-ambiguous"]),
    );
  });

  it("appends instead of replacing a single existing track", () => {
    const songs = { 3: song({ providerId: "c" }) };
    const encounters = {
      3: [
        {
          ...encounter({ id: "e", stageQuestionId: 3 }),
          tracks: [track({ providerId: "a" })],
        },
      ],
    };
    const plan = reconcileSongsMirror(songs, encounters);
    expect(plan.encounters![3][0].tracks.map((item) => item.providerId)).toEqual(["a", "c"]);
  });

  it("does not invent a mirror song when songs[qid] is absent", () => {
    const encounters = { 3: multiTrackStage() };
    const plan = reconcileSongsMirror({}, encounters);
    expect(plan.encounters![3][0].tracks.map((item) => item.providerId)).toEqual(["a", "b"]);
    expect(plan.songs).toEqual({});
  });

  it("does not invent encounters for missing stages", () => {
    const songs = { 1: song({ providerId: "one" }), 3: song({ providerId: "three" }) };
    const encounters = {
      1: [
        {
          ...encounter({ id: "e1", stageQuestionId: 1 }),
          tracks: [track({ providerId: "one" })],
        },
      ],
    };
    const plan = reconcileSongsMirror(songs, encounters);
    expect(Object.keys(plan.encounters!)).toEqual(["1"]);
    expect(plan.encounters![3]).toBeUndefined();
  });

  it("preserves {} as an explicit clear and empties the mirror", () => {
    const songs = { 1: song(), 2: song({ providerId: "2" }) };
    const plan = reconcileSongsMirror(songs, {}, { backfillLegacy: true });
    expect(plan.encounters).toEqual({});
    expect(plan.songs).toEqual({});
  });

  it("preserves {qid: []} and clears only that mirror song", () => {
    const songs = { 1: song(), 2: song({ providerId: "2" }) };
    const plan = reconcileSongsMirror(songs, { 1: [] });
    expect(plan.encounters).toEqual({ 1: [] });
    expect(plan.songs).toEqual({ 2: songs[2] });
    expect(plan.songs[1]).toBeUndefined();
  });

  it("keeps the full Song object and never reconstructs it from TrackRef", () => {
    const full = song({
      providerId: "full",
      previewUrl: "https://preview",
      verified: true,
      period: "adulthood",
      mood: "Nostalgic",
    });
    const plan = reconcileSongsMirror({ 1: full }, { 1: [encounter()] });
    expect(plan.songs[1]).toBe(full);
    expect(plan.songs[1].previewUrl).toBe("https://preview");
  });

  it("leaves a known previous stage to the 7.4 write planner", () => {
    const previous = { 3: song({ providerId: "a" }) };
    const songs = { 3: song({ providerId: "c" }) };
    const encounters = { 3: multiTrackStage() };
    const pre = reconcileSongsMirror(songs, encounters, { previousSongs: previous });
    expect(pre.encounters![3][0].tracks.map((item) => item.providerId)).toEqual(["a", "b"]);

    const plan = planEncountersWrite(pre.encounters, previous, songs);
    expect(plan.encounters![3][0].tracks.map((item) => item.providerId)).toEqual(["c", "b"]);
  });

  it("appends when the known previous identity is absent from the stage", () => {
    const previous = { 3: song({ providerId: "b" }) };
    const songs = { 3: song({ providerId: "c" }) };
    const encounters = {
      3: [
        {
          ...encounter({ id: "e", stageQuestionId: 3 }),
          tracks: [track({ providerId: "a" })],
        },
      ],
    };
    const pre = reconcileSongsMirror(songs, encounters, { previousSongs: previous });
    expect(pre.encounters![3][0].tracks.map((item) => item.providerId)).toEqual(["a", "c"]);

    const plan = planEncountersWrite(pre.encounters, previous, songs);
    expect(plan.encounters![3][0].tracks.map((item) => item.providerId)).toEqual(["a", "c"]);
  });

  it("appends before the planner when no previous identity is known", () => {
    const previous = {};
    const songs = { 3: song({ providerId: "c" }) };
    const encounters = {
      3: [
        {
          ...encounter({ id: "e", stageQuestionId: 3 }),
          tracks: [track({ providerId: "a" })],
        },
      ],
    };
    const pre = reconcileSongsMirror(songs, encounters, { previousSongs: previous });
    const plan = planEncountersWrite(pre.encounters, previous, songs);
    expect(plan.encounters![3][0].tracks.map((item) => item.providerId)).toEqual(["a", "c"]);
  });

  it("is idempotent for mirror updates and appends", () => {
    const first = reconcileSongsMirror({ 3: song({ providerId: "c" }) }, { 3: multiTrackStage() });
    const second = reconcileSongsMirror(first.songs, first.encounters);
    expect(second.encounters).toEqual(first.encounters);
    expect(second.diagnostics).toEqual([]);
  });
});

const stage = (id: number, providerId: string, over: Partial<MusicEncounter> = {}) => [
  encounter({
    id: `e-${id}`,
    stageQuestionId: id,
    tracks: [track({ providerId })],
    ...over,
  }),
];

const meta = (updatedAt: string, rev = 0, appliedAt = "1970-01-01T00:00:00.000Z") => ({
  updatedAt,
  rev,
  appliedAt,
});

describe("mergeEncounterState — 7.6 stage-level merge", () => {
  const now = "2026-12-06T00:00:00.000Z";

  it("keeps different stages changed on opposite sides", () => {
    const result = mergeEncounterState(
      { encounters: { 1: stage(1, "a") }, meta: { 1: meta("2026-01-01T00:00:00.000Z") } },
      { encounters: { 2: stage(2, "b") }, meta: { 2: meta("2026-01-02T00:00:00.000Z") } },
      { now },
    );
    expect(Object.keys(result.encounters!)).toEqual(["1", "2"]);
    expect(result.winners).toEqual({ 1: "local", 2: "remote" });
    expect(result.conflicts).toEqual({});
  });

  it("lets the newer local stage win and keeps the remote loser snapshot", () => {
    const localStage = stage(1, "local", { story: "local story" });
    const remoteStage = stage(1, "remote", { story: "remote story" });
    const result = mergeEncounterState(
      { encounters: { 1: localStage }, meta: { 1: meta("2026-01-02T00:00:00.000Z", 1) } },
      { encounters: { 1: remoteStage }, meta: { 1: meta("2026-01-01T00:00:00.000Z", 1) } },
      { now },
    );
    expect(result.encounters![1]).toEqual(localStage);
    expect(result.winners[1]).toBe("local");
    expect(result.conflicts["1"]).toHaveLength(1);
    expect(result.conflicts["1"][0]).toMatchObject({
      loser: "remote",
      winner: "local",
      reason: "updatedAt",
      encounters: remoteStage,
    });
  });

  it("lets the newer remote stage win", () => {
    const result = mergeEncounterState(
      { encounters: { 1: stage(1, "local") }, meta: { 1: meta("2026-01-01T00:00:00.000Z") } },
      { encounters: { 1: stage(1, "remote") }, meta: { 1: meta("2026-01-02T00:00:00.000Z") } },
      { now },
    );
    expect(result.encounters![1][0].tracks[0].providerId).toBe("remote");
    expect(result.winners[1]).toBe("remote");
    expect(result.conflicts["1"][0].loser).toBe("local");
  });

  it("uses the higher stage revision when timestamps are equal", () => {
    const result = mergeEncounterState(
      { encounters: { 1: stage(1, "local") }, meta: { 1: meta("2026-01-01T00:00:00.000Z", 2) } },
      { encounters: { 1: stage(1, "remote") }, meta: { 1: meta("2026-01-01T00:00:00.000Z", 3) } },
      { now },
    );
    expect(result.winners[1]).toBe("remote");
    expect(result.conflicts["1"][0].reason).toBe("revision");
  });

  it("uses canonical JSON as the deterministic final tie-break", () => {
    const result = mergeEncounterState(
      {
        encounters: { 1: stage(1, "a", { story: "A" }) },
        meta: { 1: meta("2026-01-01T00:00:00.000Z", 1) },
      },
      {
        encounters: { 1: stage(1, "z", { story: "Z" }) },
        meta: { 1: meta("2026-01-01T00:00:00.000Z", 1) },
      },
      { now },
    );
    expect(result.winners[1]).toBe("remote");
    expect(result.conflicts["1"][0].reason).toBe("canonical-json");
  });

  it("never uses appliedAt to decide the winner", () => {
    const result = mergeEncounterState(
      {
        encounters: { 1: stage(1, "a", { story: "A" }) },
        meta: { 1: meta("2026-01-01T00:00:00.000Z", 1, "2030-01-01T00:00:00.000Z") },
      },
      {
        encounters: { 1: stage(1, "z", { story: "Z" }) },
        meta: { 1: meta("2026-01-01T00:00:00.000Z", 1, "1970-01-01T00:00:00.000Z") },
      },
      { now },
    );
    expect(result.winners[1]).toBe("remote");
  });

  it("keeps a complete losing snapshot including all tracks and fields", () => {
    const loser = stage(1, "a", {
      age: { kind: "exact", value: 14 },
      story: "A full memory",
      emotion: "bittersweet",
      tracks: [track({ providerId: "a" }), track({ providerId: "b" })],
    });
    const winner = stage(1, "c");
    const result = mergeEncounterState(
      { encounters: { 1: loser }, meta: { 1: meta("2026-01-01T00:00:00.000Z") } },
      { encounters: { 1: winner }, meta: { 1: meta("2026-01-02T00:00:00.000Z") } },
      { now },
    );
    expect(result.encounters![1]).toEqual(winner);
    expect(result.conflicts["1"][0].encounters).toEqual(loser);
    expect(result.conflicts["1"][0].encounters[0].tracks).toHaveLength(2);
    expect(result.conflicts["1"][0].meta).toEqual(meta("2026-01-01T00:00:00.000Z"));
  });

  it("lets a newer [] clear an older filled stage", () => {
    const result = mergeEncounterState(
      { encounters: { 1: [] }, meta: { 1: meta("2026-01-02T00:00:00.000Z") } },
      { encounters: { 1: stage(1, "old") }, meta: { 1: meta("2026-01-01T00:00:00.000Z") } },
      { now },
    );
    expect(result.encounters![1]).toEqual([]);
    expect(result.winners[1]).toBe("local");
    expect(result.conflicts["1"][0]).toMatchObject({ loser: "remote", reason: "updatedAt" });
  });

  it("lets a newer filled stage beat an older []", () => {
    const restored = stage(1, "new");
    const result = mergeEncounterState(
      { encounters: { 1: restored }, meta: { 1: meta("2026-01-02T00:00:00.000Z") } },
      { encounters: { 1: [] }, meta: { 1: meta("2026-01-01T00:00:00.000Z") } },
      { now },
    );
    expect(result.encounters![1]).toEqual(restored);
    expect(result.winners[1]).toBe("local");
    expect(result.conflicts["1"][0]).toMatchObject({ loser: "remote", reason: "updatedAt" });
  });

  it("distinguishes a missing stage from an explicit []", () => {
    const missing = mergeEncounterState(
      { encounters: { 1: stage(1, "a") }, meta: {} },
      { encounters: {}, meta: {} },
      { now },
    );
    expect(missing.encounters).toEqual({});
    expect(missing.conflicts["1"][0].loser).toBe("local");

    const explicit = mergeEncounterState(
      { encounters: { 1: stage(1, "a") }, meta: {} },
      { encounters: { 1: [] }, meta: { 1: meta("2026-01-02T00:00:00.000Z") } },
      { now },
    );
    expect(explicit.encounters![1]).toEqual([]);
    expect(explicit.winners[1]).toBe("remote");
  });

  it("preserves {} as an explicit map clear and snapshots the losing map", () => {
    const local = mergeEncounterState(
      { encounters: {}, meta: {} },
      { encounters: { 1: stage(1, "remote") }, meta: { 1: meta("2026-01-02T00:00:00.000Z") } },
      { now },
    );
    expect(local.encounters).toEqual({});
    expect(local.conflicts["1"][0]).toMatchObject({
      loser: "remote",
      winner: "local",
      reason: "map-clear",
    });

    const remote = mergeEncounterState(
      { encounters: { 1: stage(1, "local") }, meta: { 1: meta("2026-01-02T00:00:00.000Z") } },
      { encounters: {}, meta: {} },
      { now },
    );
    expect(remote.encounters).toEqual({});
    expect(remote.conflicts["1"][0].loser).toBe("local");
  });

  it("does not treat undefined, null or corrupt encounters as a clear", () => {
    const filled = { 1: stage(1, "remote") };
    const corrupt = normalizeEncounters("not-a-map");
    expect(corrupt.clearAll).toBe(false);
    expect(corrupt.encounters).toEqual({});
    expect(mergeEncounterState({}, { encounters: filled }, { now }).encounters).toEqual(filled);
    expect(
      mergeEncounterState({ encounters: null }, { encounters: filled }, { now }).encounters,
    ).toEqual(filled);
    expect(
      mergeEncounterState({ encounters: undefined }, { encounters: filled }, { now }).encounters,
    ).toEqual(filled);
  });

  it("is idempotent for the same conflict", () => {
    const local = {
      encounters: { 1: stage(1, "local") },
      meta: { 1: meta("2026-01-02T00:00:00.000Z") },
    };
    const remote = {
      encounters: { 1: stage(1, "remote") },
      meta: { 1: meta("2026-01-01T00:00:00.000Z") },
    };
    const first = mergeEncounterState(local, remote, { now });
    const second = mergeEncounterState(local, remote, { now: "2027-01-01T00:00:00.000Z" });
    expect(second.conflicts["1"]).toHaveLength(first.conflicts["1"].length);
  });
});
