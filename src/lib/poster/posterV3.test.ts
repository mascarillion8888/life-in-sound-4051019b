import { describe, expect, it } from "vitest";

import type { MusicEncounter, TrackRef } from "../encounters";
import type { JourneyProgress } from "../journey-storage";
import { composeJourneyContract } from "../journeyContract";
import type { Song } from "../song/types";
import { composePosterModelV3, type LifePosterModelV3, type PosterTrackV3 } from "./posterModel";
import { POSTER_LAYOUT_VERSION_V3, composePosterLayout, type LayoutBox } from "./posterLayout";
import {
  POSTER_DRAW_PLAN_VERSION_V3,
  buildPosterDrawPlan,
  type DrawCommand,
  type PosterAssets,
} from "./posterDrawPlan";

const W = 2048;
const H = 3072;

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

function modelFor(encounters: Record<number, MusicEncounter[]>, songs: Record<number, Song> = {}) {
  const progress: JourneyProgress = { current: 1, answers: {}, songs, encounters };
  const contract = composeJourneyContract({
    songs: progress.songs,
    encounters: progress.encounters,
  });
  return composePosterModelV3({ contract });
}

const noAssets: PosterAssets = { backdropFor: () => null };

function allText(commands: DrawCommand[]): string[] {
  return commands.flatMap((command) => (command.kind === "text" ? command.lines : []));
}

function boxes(command: DrawCommand): LayoutBox | null {
  return "box" in command ? command.box : null;
}

function insideCanvas(box: LayoutBox): boolean {
  return box.x >= 0 && box.y >= 0 && box.x + box.w <= W && box.y + box.h <= H;
}

describe("composePosterLayoutV3 — hierarchy and geometry", () => {
  it("keeps eight stage panels and stage titles", () => {
    const model = modelFor({});
    const layout = composePosterLayout(model);
    expect(layout.version).toBe(POSTER_LAYOUT_VERSION_V3);
    expect(layout.variant).toBe("stage-grid");
    expect(layout.regions.filter((region) => region.role === "stage-panel")).toHaveLength(8);
    expect(layout.regions.filter((region) => region.role === "stage-title")).toHaveLength(8);
  });

  it("emits no encounter regions for an empty stage", () => {
    const model = modelFor({ 1: [encounter()] });
    const layout = composePosterLayout(model);
    const stageTwo = layout.regions.filter((region) => region.stageIndex === 1);
    expect(stageTwo.some((region) => region.role === "encounter-age")).toBe(false);
  });

  it("emits a region for every encounter and every track", () => {
    const model = modelFor({
      1: [
        encounter({
          id: "one",
          tracks: [track({ title: "A" }), track({ providerId: "b", title: "B" })],
        }),
        encounter({
          id: "two",
          age: { kind: "exact", value: 15 },
          tracks: [track({ providerId: "c", title: "C" })],
        }),
      ],
    });
    const layout = composePosterLayout(model);
    const stageOne = layout.regions.filter((region) => region.stageIndex === 0);
    expect(stageOne.filter((region) => region.role === "encounter-age")).toHaveLength(2);
    expect(stageOne.filter((region) => region.role === "track-title")).toHaveLength(3);
    expect(stageOne.filter((region) => region.role === "track-artist")).toHaveLength(3);
  });

  it("orders encounters inside a stage by the contract timeline rank", () => {
    const model = modelFor({
      1: [
        encounter({ id: "late", age: { kind: "exact", value: 30 } }),
        encounter({ id: "early", age: { kind: "exact", value: 10 } }),
      ],
    });
    const layout = composePosterLayout(model);
    const ages = layout.regions
      .filter((region) => region.stageIndex === 0 && region.role === "encounter-age")
      .map((region) => region.encounterIndex);
    expect(ages).toEqual([1, 0]);
  });

  it("keeps every region inside the canvas and deterministic", () => {
    const model = modelFor({
      1: [encounter({ tracks: [track({ title: "A" }), track({ providerId: "b", title: "B" })] })],
    });
    const a = composePosterLayout(model);
    const b = composePosterLayout(model);
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
    for (const region of a.regions) {
      expect(insideCanvas(region.box)).toBe(true);
      expect(region.box.w).toBeGreaterThan(0);
      expect(region.box.h).toBeGreaterThan(0);
    }
  });
});

describe("buildPosterDrawPlanV3 — renderer content", () => {
  it("draws multiple encounters, stories, emotions and tracks", () => {
    const model = modelFor({
      1: [
        encounter({
          id: "one",
          age: { kind: "exact", value: 12 },
          story: "first memory",
          emotion: "wonder",
          tracks: [track({ title: "First Track", artist: "First Artist" })],
        }),
        encounter({
          id: "two",
          age: { kind: "range", from: 13, to: 16 },
          story: "second memory",
          emotion: "longing",
          tracks: [
            track({ providerId: "b", title: "Second Track", artist: "Second Artist" }),
            track({ providerId: "c", title: "Third Track", artist: "Third Artist" }),
          ],
        }),
      ],
    });
    const plan = buildPosterDrawPlan(composePosterLayout(model), model, noAssets);
    const text = allText(plan.commands);
    expect(text).toContain("Age 12");
    expect(text).toContain("Ages 13–16");
    expect(text).toContain("first memory");
    expect(text).toContain("second memory");
    expect(text).toContain("wonder");
    expect(text).toContain("longing");
    expect(text).toContain("First Track");
    expect(text).toContain("Second Track");
    expect(text).toContain("Third Track");
    expect(text).toContain("Third Artist");
    expect(plan.version).toBe(POSTER_DRAW_PLAN_VERSION_V3);
  });

  it("draws track artwork when present", () => {
    const model = modelFor({
      1: [encounter({ tracks: [track({ artworkUrl: "https://img.example/cover.jpg" })] })],
    });
    const plan = buildPosterDrawPlan(composePosterLayout(model), model, noAssets);
    const images = plan.commands.filter((command) => command.kind === "image");
    expect(
      images.some((command) => command.kind === "image" && command.src.includes("cover.jpg")),
    ).toBe(true);
  });

  it("omits unknown age instead of inventing one", () => {
    const model = modelFor({ 1: [encounter({ age: { kind: "unknown" } })] });
    const plan = buildPosterDrawPlan(composePosterLayout(model), model, noAssets);
    expect(allText(plan.commands).some((line) => line.startsWith("Age"))).toBe(false);
  });

  it("omits a null release year and never asks for a backdrop without a known year", () => {
    let asked = 0;
    const assets: PosterAssets = {
      backdropFor: () => null,
      backdropForStage: () => {
        asked += 1;
        return { src: "asset://must-not-appear" };
      },
    };
    const model = modelFor({ 1: [encounter({ tracks: [track({ releaseYear: null })] })] });
    const plan = buildPosterDrawPlan(composePosterLayout(model), model, assets);
    expect(asked).toBe(0);
    expect(plan.commands.some((command) => command.kind === "image")).toBe(false);
    expect(allText(plan.commands)).not.toContain("1980");
  });

  it("uses a stage backdrop only when a release year is known", () => {
    const assets: PosterAssets = {
      backdropFor: () => null,
      backdropForStage: () => ({ src: "asset://known-year" }),
    };
    const model = modelFor({ 1: [encounter({ tracks: [track({ releaseYear: 1994 })] })] });
    const plan = buildPosterDrawPlan(composePosterLayout(model), model, assets);
    expect(
      plan.commands.some(
        (command) => command.kind === "image" && command.src === "asset://known-year",
      ),
    ).toBe(true);
  });

  it("never writes an Untitled track placeholder or an empty text command", () => {
    const model = modelFor({ 1: [encounter()] });
    const emptyTitleModel: LifePosterModelV3 = {
      ...model,
      stages: model.stages.map((stage, index) =>
        index === 0
          ? {
              ...stage,
              encounters: stage.encounters.map((encounter) => ({
                ...encounter,
                tracks: encounter.tracks.map((track) => ({ ...track, title: "", artist: "" })),
              })),
            }
          : stage,
      ),
    };
    const plan = buildPosterDrawPlan(
      composePosterLayout(emptyTitleModel),
      emptyTitleModel,
      noAssets,
    );
    expect(allText(plan.commands).some((line) => line.includes("Untitled"))).toBe(false);
    expect(allText(plan.commands).some((line) => line.length === 0)).toBe(false);
  });

  it("keeps long titles inside the canvas and deterministic", () => {
    const long = "A".repeat(300);
    const model = modelFor({
      1: [encounter({ tracks: [track({ title: long, artist: long })] })],
    });
    const a = buildPosterDrawPlan(composePosterLayout(model), model, noAssets);
    const b = buildPosterDrawPlan(composePosterLayout(model), model, noAssets);
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
    for (const command of a.commands) {
      const box = boxes(command);
      if (box) expect(insideCanvas(box)).toBe(true);
    }
    for (const line of allText(a.commands)) {
      expect(line.length).toBeLessThanOrEqual(300);
    }
  });

  it("draws AI lore separately from user story", () => {
    const progress: JourneyProgress = {
      current: 1,
      answers: {},
      songs: {},
      encounters: { 1: [encounter({ story: "user memory" })] },
    };
    const contract = composeJourneyContract({
      songs: progress.songs,
      encounters: progress.encounters,
    });
    const model = composePosterModelV3({ contract, loreLines: { 0: "AI lore line" } });
    const plan = buildPosterDrawPlan(composePosterLayout(model), model, noAssets);
    const text = allText(plan.commands);
    expect(text).toContain("AI lore line");
    expect(text).toContain("user memory");
    expect(model.stages[0].loreProvenance).toBe("ai");
  });

  it("preserves year and period with their own meanings", () => {
    const model = modelFor({
      1: [
        encounter({
          tracks: [
            track({
              releaseYear: 1994,
              period: "teen",
              title: "Year Track",
              artist: "Year Artist",
            } as Partial<TrackRef>),
          ],
        }),
      ],
    });
    const plan = buildPosterDrawPlan(composePosterLayout(model), model, noAssets);
    const text = allText(plan.commands);
    expect(text).toContain("1994");
    expect(text).toContain("teen");
  });
});
