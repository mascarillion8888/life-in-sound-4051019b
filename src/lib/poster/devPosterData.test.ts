import { describe, expect, it } from "vitest";

import type { MusicEncounter, TrackRef } from "../encounters";
import type { JourneyProgress } from "../journey-storage";
import type { Song } from "../song/types";
import { buildDevPosterV3 } from "./devPosterData";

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

const sampleSongs: Record<number, Song> = {
  1: song({ providerId: "sample-1", title: "Sample One" }),
  2: song({ providerId: "sample-2", title: "Sample Two" }),
};

describe("buildDevPosterV3", () => {
  it("uses a saved journey and its canonical encounters", () => {
    const journey: JourneyProgress = {
      current: 2,
      answers: { 1: "Real One", 2: "Real Two" },
      songs: {
        1: song({ providerId: "real-1", title: "Real One" }),
        2: song({ providerId: "real-2", title: "Real Two" }),
      },
      encounters: {
        1: [
          encounter({
            id: "real-encounter",
            story: "real story",
            tracks: [track({ title: "Real Track" })],
          }),
        ],
      },
    };
    const model = buildDevPosterV3({
      journey,
      sampleSongs,
      locale: "en",
      sampleLoreLines: { 0: "sample lore" },
      sampleBirthYear: 1980,
    });

    expect(model.stages[0].encounters[0].id).toBe("real-encounter");
    expect(model.stages[0].encounters[0].story).toBe("real story");
    expect(model.stages[0].encounters[0].tracks[0].title).toBe("Real Track");
    expect(model.stages[0].loreLine).toBeNull();
    expect(model.birthYear).toBeNull();
  });

  it("uses sample songs only when no journey exists at all", () => {
    const model = buildDevPosterV3({
      journey: null,
      sampleSongs,
      locale: "en",
      sampleLoreLines: { 0: "sample lore" },
      sampleBirthYear: 1980,
    });

    expect(model.stages[0].encounters[0].tracks[0].title).toBe("Sample One");
    expect(model.stages[0].loreLine).toBe("sample lore");
    expect(model.birthYear).toBe(1980);
  });

  it("does not fill an empty saved journey with sample data", () => {
    const model = buildDevPosterV3({
      journey: { current: 1, answers: {}, songs: {} },
      sampleSongs,
      locale: "en",
      sampleLoreLines: { 0: "sample lore" },
      sampleBirthYear: 1980,
    });

    expect(model.stages.every((stage) => stage.encounters.length === 0)).toBe(true);
    expect(model.stages[0].loreLine).toBeNull();
  });

  it("does not fill a partial saved journey with sample stages", () => {
    const model = buildDevPosterV3({
      journey: {
        current: 2,
        answers: { 1: "Only One" },
        songs: { 1: song({ providerId: "only-1", title: "Only One" }) },
      },
      sampleSongs,
      locale: "en",
    });

    expect(model.stages[0].encounters).toHaveLength(1);
    expect(model.stages[1].encounters).toEqual([]);
    expect(model.stages.flatMap((stage) => stage.encounters)).toHaveLength(1);
  });

  it("respects an explicit empty encounter map", () => {
    const model = buildDevPosterV3({
      journey: {
        current: 1,
        answers: { 1: "Legacy" },
        songs: { 1: song({ providerId: "legacy", title: "Legacy" }) },
        encounters: {},
      },
      sampleSongs,
      locale: "en",
    });

    expect(model.stages.every((stage) => stage.encounters.length === 0)).toBe(true);
  });
});
