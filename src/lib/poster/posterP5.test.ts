import { describe, expect, it } from "vitest";

import type { MusicEncounter, TrackRef } from "../encounters";
import type { JourneyProgress } from "../journey-storage";
import { composeJourneyContract } from "../journeyContract";
import type { Song } from "../song/types";
import { composePosterModelV3, type LifePosterModelV3 } from "./posterModel";
import { POSTER_LAYOUT_VERSION_P5, composePosterLayout, type LayoutBox } from "./posterLayout";
import {
  P5_COLORS,
  POSTER_DRAW_PLAN_VERSION_P5,
  buildPosterDrawPlan,
  type DrawCommand,
  type PosterAssets,
} from "./posterDrawPlan";
import { renderDrawPlan } from "./posterCanvas";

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

function modelFor(
  encounters: Record<number, MusicEncounter[]>,
  loreLines?: Record<number, string>,
): LifePosterModelV3 {
  const progress: JourneyProgress = { current: 1, answers: {}, songs: {}, encounters };
  const contract = composeJourneyContract({
    songs: progress.songs,
    encounters: progress.encounters,
  });
  return composePosterModelV3({ contract, loreLines });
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

function planFor(model: LifePosterModelV3, assets: PosterAssets = noAssets) {
  const layout = composePosterLayout(model, { layout: "p5-main" });
  return { layout, plan: buildPosterDrawPlan(layout, model, assets) };
}

describe("P5 main composition — layout", () => {
  it("uses the integrated p5-main variant, not the eight-box grid", () => {
    const { layout } = planFor(modelFor({ 1: [encounter()] }));
    expect(layout.version).toBe(POSTER_LAYOUT_VERSION_P5);
    expect(layout.variant).toBe("p5-main");
    expect(layout.regions.some((region) => region.role === "p5-core")).toBe(true);
    expect(layout.regions.filter((region) => region.role === "p5-node")).toHaveLength(8);
    expect(layout.regions.filter((region) => region.role === "stage-panel")).toHaveLength(0);
  });

  it("keeps every stage title and every encounter/track region", () => {
    const model = modelFor({
      1: [
        encounter({
          id: "one",
          tracks: [track({ title: "A" }), track({ providerId: "b", title: "B" })],
        }),
        encounter({
          id: "two",
          age: { kind: "exact", value: 14 },
          tracks: [track({ providerId: "c", title: "C" })],
        }),
      ],
    });
    const { layout } = planFor(model);
    expect(layout.regions.filter((region) => region.role === "p5-stage-title")).toHaveLength(8);
    expect(layout.regions.filter((region) => region.role === "p5-age")).toHaveLength(2);
    expect(layout.regions.filter((region) => region.role === "p5-track-title")).toHaveLength(3);
    expect(layout.regions.filter((region) => region.role === "p5-track-artist")).toHaveLength(3);
  });

  it("varies band heights and never overlaps stage bands", () => {
    const model = modelFor({
      1: [
        encounter({
          id: "one",
          story: "A longer story that needs room.",
          tracks: [track({ title: "One" }), track({ providerId: "b", title: "Two" })],
        }),
      ],
      2: [encounter({ id: "two", stageQuestionId: 2 })],
    });
    const { layout } = planFor(model);
    const nodes = layout.regions
      .filter((region) => region.role === "p5-node")
      .sort((a, b) => a.box.y - b.box.y);
    expect(new Set(nodes.map((node) => node.box.h)).size).toBeGreaterThan(1);
    expect(new Set(nodes.map((node) => node.box.w)).size).toBeGreaterThan(1);
    for (let index = 1; index < nodes.length; index += 1) {
      expect(nodes[index].box.y).toBeGreaterThanOrEqual(
        nodes[index - 1].box.y + nodes[index - 1].box.h,
      );
    }
  });

  it("handles sparse, medium and dense stages without leaving the canvas", () => {
    const denseEncounters = Array.from({ length: 3 }, (_, i) =>
      encounter({
        id: `dense-${i}`,
        age: { kind: "exact", value: 10 + i },
        story: `story ${i}`,
        emotion: "wonder",
        tracks: Array.from({ length: 3 }, (_, j) =>
          track({ providerId: `dense-${i}-${j}`, title: `Track ${i}-${j}` }),
        ),
      }),
    );
    const models = [
      modelFor({ 1: [encounter()] }),
      modelFor({ 1: [encounter()], 2: [encounter({ id: "two", stageQuestionId: 2 })] }),
      modelFor({ 1: denseEncounters }),
    ];
    for (const model of models) {
      const { layout, plan } = planFor(model);
      for (const region of layout.regions) {
        expect(insideCanvas(region.box)).toBe(true);
      }
      for (const command of plan.commands) {
        const box = boxes(command);
        if (box) expect(insideCanvas(box)).toBe(true);
      }
    }
  });
});

describe("P5 main composition — draw plan", () => {
  it("draws the cinematic structure and all user content", () => {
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
          tracks: [track({ providerId: "b", title: "Second Track", artist: "Second Artist" })],
        }),
      ],
    });
    const { plan } = planFor(model);
    const text = allText(plan.commands);
    expect(plan.version).toBe(POSTER_DRAW_PLAN_VERSION_P5);
    expect(plan.commands.some((command) => command.kind === "path")).toBe(true);
    expect(plan.commands.some((command) => command.kind === "circle")).toBe(true);
    expect(text).toContain("Age 12");
    expect(text).toContain("Ages 13–16");
    expect(text).toContain("first memory");
    expect(text).toContain("second memory");
    expect(text).toContain("First Track");
    expect(text).toContain("Second Track");
    expect(text).toContain("Second Artist");
    expect(
      plan.commands.some(
        (command) =>
          (command.kind === "path" && command.stroke === P5_COLORS.gold) ||
          (command.kind === "circle" && command.stroke === P5_COLORS.gold) ||
          (command.kind === "text" && command.colour === P5_COLORS.gold),
      ),
    ).toBe(true);
  });

  it("keeps a measured story on one full line under the band width", () => {
    const story =
      "The first song I remember hearing from the back seat of my father's car, rain on the windows.";
    const model = modelFor({ 1: [encounter({ story })] });
    const layout = composePosterLayout(model, { layout: "p5-main" });
    const plan = buildPosterDrawPlan(layout, model, noAssets, {
      measureText: (text) => text.length * 8,
    });
    expect(allText(plan.commands)).toContain(story);
  });

  it("uses real artwork for the central medallion and track medallions", () => {
    const model = modelFor({
      1: [
        encounter({
          tracks: [
            track({ artworkUrl: "https://img.example/one.jpg", title: "Art One" }),
            track({ providerId: "b", artworkUrl: "https://img.example/two.jpg", title: "Art Two" }),
          ],
        }),
      ],
    });
    const { plan } = planFor(model);
    const images = plan.commands.filter((command) => command.kind === "image");
    expect(
      images.some((command) => command.kind === "image" && command.src.includes("one.jpg")),
    ).toBe(true);
    expect(
      images.some((command) => command.kind === "image" && command.src.includes("two.jpg")),
    ).toBe(true);
    expect(images.some((command) => command.kind === "image" && command.shape === "circle")).toBe(
      true,
    );
  });

  it("does not invent unknown age, release year or backdrop", () => {
    let backdropAsked = 0;
    const assets: PosterAssets = {
      backdropFor: () => null,
      backdropForStage: () => {
        backdropAsked += 1;
        return { src: "asset://must-not-appear" };
      },
    };
    const model = modelFor({
      1: [encounter({ age: { kind: "unknown" }, tracks: [track({ releaseYear: null })] })],
    });
    const { plan } = planFor(model, assets);
    const text = allText(plan.commands);
    expect(backdropAsked).toBe(0);
    expect(text.some((line) => line.startsWith("Age"))).toBe(false);
    expect(text).not.toContain("1980");
    expect(plan.commands.some((command) => command.kind === "image")).toBe(false);
  });

  it("labels AI lore separately from user story", () => {
    const model = modelFor(
      { 1: [encounter({ story: "user memory" })] },
      { 0: "AI generated line" },
    );
    const { plan } = planFor(model);
    const text = allText(plan.commands);
    expect(text).toContain("AI LORE");
    expect(text).toContain("AI generated line");
    expect(text).toContain("user memory");
    expect(model.stages[0].loreProvenance).toBe("ai");
  });

  it("is deterministic and never writes an Untitled placeholder", () => {
    const model = modelFor({ 1: [encounter()] });
    const a = planFor(model).plan;
    const b = planFor(model).plan;
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
    expect(allText(a.commands).some((line) => line.includes("Untitled"))).toBe(false);
  });
});

describe("P5 canvas execution", () => {
  it("executes gradients, paths, circles and circular images", () => {
    const calls: string[] = [];
    const ctx = {
      calls,
      fillStyle: "",
      strokeStyle: "",
      lineWidth: 0,
      globalAlpha: 1,
      font: "",
      textAlign: "",
      textBaseline: "",
      save: () => calls.push("save"),
      restore: () => calls.push("restore"),
      fillRect: () => calls.push("fillRect"),
      stroke: () => calls.push("stroke"),
      fill: () => calls.push("fill"),
      beginPath: () => calls.push("beginPath"),
      moveTo: () => calls.push("moveTo"),
      lineTo: () => calls.push("lineTo"),
      quadraticCurveTo: () => calls.push("quadraticCurveTo"),
      bezierCurveTo: () => calls.push("bezierCurveTo"),
      arc: () => calls.push("arc"),
      clip: () => calls.push("clip"),
      drawImage: () => calls.push("drawImage"),
      fillText: () => calls.push("fillText"),
      createLinearGradient: () => {
        calls.push("createLinearGradient");
        return { addColorStop: () => calls.push("addColorStop") };
      },
      createRadialGradient: () => {
        calls.push("createRadialGradient");
        return { addColorStop: () => calls.push("addColorStop") };
      },
    } as unknown as CanvasRenderingContext2D & { calls: string[] };
    const model = modelFor({
      1: [encounter({ tracks: [track({ artworkUrl: "asset://art" })] })],
    });
    const { plan } = planFor(model);
    renderDrawPlan(ctx, plan, { "asset://art": {} as CanvasImageSource });
    expect(calls).toContain("createLinearGradient");
    expect(calls).toContain("createRadialGradient");
    expect(calls).toContain("quadraticCurveTo");
    expect(calls).toContain("bezierCurveTo");
    expect(calls).toContain("arc");
    expect(calls).toContain("clip");
    expect(calls).toContain("drawImage");
    expect(calls).toContain("fillText");
  });
});
