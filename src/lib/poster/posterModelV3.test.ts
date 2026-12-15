import { describe, expect, it } from "vitest";

import type { MusicEncounter, TrackRef } from "../encounters";
import type { JourneyProgress } from "../journey-storage";
import { composeJourneyContract } from "../journeyContract";
import type { Song } from "../song/types";
import {
  POSTER_MODEL_VERSION_V3,
  POSTER_OUTPUT_SIZE,
  composePosterModelV3,
  isPosterModelV3,
  type LifePosterModelV3,
} from "./posterModel";

function song(over: Partial<Song> = {}): Song {
  return {
    provider: "manual",
    providerId: "song-1",
    title: "Song 1",
    artist: "Artist 1",
    album: null,
    artworkUrl: null,
    isrc: null,
    ...over,
  };
}

function track(over: Partial<TrackRef> = {}): TrackRef {
  return {
    provider: "manual",
    providerId: "track-1",
    title: "Track 1",
    artist: "Artist 1",
    album: null,
    artworkUrl: null,
    releaseYear: null,
    isrc: null,
    ...over,
  };
}

function encounter(over: Partial<MusicEncounter> = {}): MusicEncounter {
  return {
    id: "enc-1",
    stageQuestionId: 1,
    age: { kind: "unknown" },
    tracks: [track()],
    ...over,
  };
}

function progress(over: Partial<JourneyProgress> = {}): JourneyProgress {
  return {
    current: 1,
    answers: {},
    songs: {
      1: song({ providerId: "song-1", title: "Song 1" }),
      2: song({ providerId: "song-2", title: "Song 2" }),
    },
    ...over,
  };
}

function contractFor(over: Partial<JourneyProgress> = {}) {
  const p = progress(over);
  return composeJourneyContract({ songs: p.songs, encounters: p.encounters });
}

function modelFor(over: Partial<JourneyProgress> = {}, loreLines?: Record<number, string>) {
  return composePosterModelV3({ contract: contractFor(over), loreLines });
}

function allTracks(model: LifePosterModelV3): TrackRef[] {
  return model.stages.flatMap((stage) =>
    stage.encounters.flatMap((encounter) => encounter.tracks),
  ) as TrackRef[];
}

describe("composePosterModelV3 — hierarchy", () => {
  it("carries all eight stages", () => {
    const model = modelFor();
    expect(model.version).toBe(POSTER_MODEL_VERSION_V3);
    expect(model.outputSize).toEqual(POSTER_OUTPUT_SIZE);
    expect(model.stages).toHaveLength(8);
    expect(model.stages.map((stage) => stage.questionId)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
  });

  it("keeps an empty stage empty (no invented encounter)", () => {
    const model = modelFor({ songs: { 1: song() }, encounters: { 1: [encounter()] } });
    expect(model.stages[1].encounters).toEqual([]);
  });

  it("preserves multiple encounters inside one stage", () => {
    const model = modelFor({
      encounters: {
        1: [
          encounter({ id: "e1", story: "first" }),
          encounter({ id: "e2", story: "second", age: { kind: "exact", value: 9 } }),
        ],
      },
    });
    expect(model.stages[0].encounters.map((e) => e.id)).toEqual(["e1", "e2"]);
    expect(model.stages[0].encounters[1].story).toBe("second");
  });

  it("preserves multiple tracks inside one encounter", () => {
    const model = modelFor({
      encounters: {
        1: [
          encounter({
            tracks: [
              track({ providerId: "a", title: "A" }),
              track({ providerId: "b", title: "B" }),
              track({ providerId: "c", title: "C" }),
            ],
          }),
        ],
      },
    });
    expect(model.stages[0].encounters[0].tracks.map((t) => t.title)).toEqual(["A", "B", "C"]);
  });

  it("preserves encounter ids and stage identity", () => {
    const model = modelFor({
      encounters: { 3: [encounter({ id: "stage-three", stageQuestionId: 3 })] },
    });
    expect(model.stages[2].encounters[0].id).toBe("stage-three");
    expect(model.stages[2].encounters[0].stageQuestionId).toBe(3);
  });

  it("keeps exact, range and unknown ages without guessing", () => {
    const model = modelFor({
      encounters: {
        1: [
          encounter({ id: "exact", age: { kind: "exact", value: 12 } }),
          encounter({ id: "range", age: { kind: "range", from: 8, to: 11 } }),
          encounter({ id: "unknown", age: { kind: "unknown" } }),
        ],
      },
    });
    expect(model.stages[0].encounters[0].age).toEqual({ kind: "exact", value: 12 });
    expect(model.stages[0].encounters[1].age).toEqual({ kind: "range", from: 8, to: 11 });
    expect(model.stages[0].encounters[2].age).toEqual({ kind: "unknown" });
  });

  it("copies JourneyContract.timeline order verbatim", () => {
    const p = progress({
      songs: {},
      encounters: {
        1: [encounter({ id: "late", age: { kind: "exact", value: 30 } })],
        2: [encounter({ id: "early", stageQuestionId: 2, age: { kind: "exact", value: 10 } })],
      },
    });
    const contract = composeJourneyContract({ songs: p.songs, encounters: p.encounters });
    const model = composePosterModelV3({ contract });
    expect(model.timeline.map((e) => e.encounterId)).toEqual(["early", "late"]);
    expect(model.timeline).toEqual(contract.timeline);
  });

  it("keeps the contract's deterministic order for equal ages", () => {
    const p = progress({
      songs: {},
      encounters: {
        1: [encounter({ id: "first", age: { kind: "exact", value: 10 } })],
        2: [encounter({ id: "second", stageQuestionId: 2, age: { kind: "exact", value: 10 } })],
      },
    });
    const model = composePosterModelV3({
      contract: composeJourneyContract({ songs: p.songs, encounters: p.encounters }),
    });
    expect(model.timeline.map((e) => e.encounterId)).toEqual(["first", "second"]);
  });

  it("keeps the same track in two encounters as two encounters", () => {
    const shared = track({ providerId: "shared", title: "Shared" });
    const model = modelFor({
      encounters: {
        1: [encounter({ id: "one", tracks: [shared] }), encounter({ id: "two", tracks: [shared] })],
      },
    });
    expect(model.stages[0].encounters).toHaveLength(2);
    expect(model.stages[0].encounters[0].tracks[0].providerId).toBe("shared");
    expect(model.stages[0].encounters[1].tracks[0].providerId).toBe("shared");
  });

  it("keeps period at track level and never converts it to age", () => {
    const model = modelFor({
      encounters: {
        1: [
          encounter({
            age: { kind: "unknown" },
            tracks: [track({ period: "childhood" })],
          }),
        ],
      },
    });
    expect(model.stages[0].encounters[0].age).toEqual({ kind: "unknown" });
    expect(model.stages[0].encounters[0].tracks[0].period).toBe("childhood");
  });

  it("preserves manual provider identity", () => {
    const model = modelFor({
      encounters: {
        1: [encounter({ tracks: [track({ provider: "manual", providerId: "manual-uuid" })] })],
      },
    });
    expect(model.stages[0].encounters[0].tracks[0]).toMatchObject({
      provider: "manual",
      providerId: "manual-uuid",
    });
  });

  it("preserves story and emotion as encounter-level user data", () => {
    const model = modelFor({
      encounters: {
        1: [encounter({ story: "my own memory", emotion: "wonder" })],
      },
    });
    expect(model.stages[0].encounters[0].story).toBe("my own memory");
    expect(model.stages[0].encounters[0].emotion).toBe("wonder");
  });

  it("keeps AI lore separate from encounter story with provenance", () => {
    const model = modelFor(
      { encounters: { 1: [encounter({ story: "user memory" })] } },
      { 0: "AI-generated lore" },
    );
    expect(model.stages[0].loreLine).toBe("AI-generated lore");
    expect(model.stages[0].loreProvenance).toBe("ai");
    expect(model.stages[0].encounters[0].story).toBe("user memory");
    expect(model.stages[0].encounters[0].story).not.toContain("AI-generated");
  });

  it("copies coverage and diagnostics", () => {
    const p = progress({
      encounters: { 1: [encounter({ age: { kind: "exact", value: 12 }, story: "s" })] },
    });
    const contract = composeJourneyContract({ songs: p.songs, encounters: p.encounters });
    const model = composePosterModelV3({ contract });
    expect(model.coverage).toEqual(contract.coverage);
    expect(model.diagnostics).toEqual(contract.diagnostics);
  });

  it("does not mutate the source contract", () => {
    const contract = contractFor({ encounters: { 1: [encounter({ story: "original" })] } });
    const originalStory = contract.stages[0].encounters[0].story;
    const originalTitle = contract.stages[0].encounters[0].tracks[0].title;
    const model = composePosterModelV3({ contract });
    model.stages[0].encounters[0].story = "mutated";
    model.stages[0].encounters[0].tracks[0].title = "mutated";
    expect(contract.stages[0].encounters[0].story).toBe(originalStory);
    expect(contract.stages[0].encounters[0].tracks[0].title).toBe(originalTitle);
  });

  it("is deterministic and identifies itself as V3", () => {
    const a = modelFor({ encounters: { 1: [encounter()] } });
    const b = modelFor({ encounters: { 1: [encounter()] } });
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
    expect(a.id).toBe(b.id);
    expect(isPosterModelV3(a)).toBe(true);
  });
});

describe("composePosterModelV3 — legacy / clear semantics", () => {
  it("keeps songs-only journeys on the legacy unknown-age fallback", () => {
    const model = modelFor({ songs: { 1: song() }, encounters: undefined });
    expect(model.stages[0].encounters).toHaveLength(1);
    expect(model.stages[0].encounters[0].age).toEqual({ kind: "unknown" });
  });

  it("does not backfill songs when encounters is an explicit {} clear", () => {
    const model = modelFor({ songs: { 1: song() }, encounters: {} });
    expect(model.stages.every((stage) => stage.encounters.length === 0)).toBe(true);
  });

  it("keeps an explicit stage [] clear", () => {
    const model = modelFor({
      songs: { 1: song({ title: "Legacy" }) },
      encounters: { 1: [] },
    });
    expect(model.stages[0].encounters).toEqual([]);
  });

  it("preserves partial canonical maps with legacy fallback for missing stages", () => {
    const model = modelFor({
      songs: { 1: song({ title: "Legacy" }), 2: song({ providerId: "song-2", title: "Two" }) },
      encounters: { 1: [encounter({ id: "canonical" })] },
    });
    expect(model.stages[0].encounters[0].id).toBe("canonical");
    expect(model.stages[1].encounters[0].age).toEqual({ kind: "unknown" });
  });

  it("never turns invalid tracks into poster data", () => {
    const model = modelFor({
      songs: {},
      encounters: {
        1: [
          {
            id: "bad",
            stageQuestionId: 1,
            age: { kind: "unknown" },
            tracks: [{} as TrackRef],
          },
        ],
      },
    });
    expect(allTracks(model).some((track) => track.title === "")).toBe(false);
    expect(model.stages[0].encounters).toEqual([]);
  });
});
