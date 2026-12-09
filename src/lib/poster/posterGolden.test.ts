/**
 * A0 — Golden snapshot for the P0 draw plan (8 entries).
 *
 * Locks the CURRENT command stream before the A1/A2 visual enrichment so any
 * later change is provable: the default plan must stay byte-identical, and the
 * new layers must be opt-in.
 *
 * Regenerate intentionally (review the diff first):
 *   UPDATE_POSTER_GOLDEN=1 npx vitest run src/lib/poster/posterGolden.test.ts
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve as resolvePath } from "node:path";

import { describe, expect, it } from "vitest";

import { DEFAULT_LIFE_CARD_STRINGS } from "@/lib/soundmap/lifeCards";
import type { LifePosterModel, PosterEntry } from "./posterModel";
import { composePosterLayout } from "./posterLayout";
import { buildPosterDrawPlan, type PosterAssets } from "./posterDrawPlan";

const W = 2048;
const H = 3072;
const GOLDEN_PATH = resolvePath(
  process.cwd(),
  "src",
  "lib",
  "poster",
  "__fixtures__",
  "poster-plan-8.json",
);

type EntrySpec = {
  title: string;
  artist: string;
  genre: string;
  mood: string;
  year: number | null;
  lore: string | null;
};

/**
 * Eight entries covering the real edge cases: a missing release year, a
 * missing lore line, a blank artist, and a user note that must never reach the
 * plan.
 */
const SPECS: EntrySpec[] = [
  {
    title: "Aurora Field",
    artist: "Nova Lumen",
    genre: "jazz",
    mood: "Dreamy",
    year: 1962,
    lore: "A room that no longer exists.",
  },
  {
    title: "Paper Kites",
    artist: "Harbour Lights",
    genre: "soul",
    mood: "Romantic",
    year: 1971,
    lore: "The evening softened.",
  },
  {
    title: "Iron Meridian",
    artist: "Ash Cathedral",
    genre: "punk",
    mood: "Energetic",
    year: 1979,
    lore: "Volume louder than words.",
  },
  {
    title: "Neon Harbour",
    artist: "Cassette Sun",
    genre: "synth-pop",
    mood: "Euphoric",
    year: 1986,
    lore: "The city turned to colour.",
  },
  {
    title: "Slow Tide",
    artist: "Marla Quinn",
    genre: "metal",
    mood: "Dark",
    year: 1994,
    lore: "A door opened behind the drums.",
  },
  {
    title: "Glass Corridor",
    artist: "The Quiet Signal",
    genre: "post-rock",
    mood: "Melancholic",
    year: null,
    lore: "The quiet arrived early.",
  },
  {
    title: "Voltage Garden",
    artist: "Kid Static",
    genre: "folk",
    mood: "Nostalgic",
    year: 2003,
    lore: null,
  },
  {
    title: "River of Salt",
    artist: "",
    genre: "world",
    mood: "World",
    year: 2016,
    lore: "Across a border you cannot name.",
  },
];

function fixtureEntry(index: number, spec: EntrySpec): PosterEntry {
  return {
    cardIndex: index,
    stageTitle: DEFAULT_LIFE_CARD_STRINGS.eraTitles[index] ?? `STAGE ${index + 1}`,
    track: {
      provider: "manual",
      providerId: `golden-${index}`,
      title: spec.title,
      artist: spec.artist,
    },
    releaseYear: spec.year,
    period: index < 4 ? "childhood" : "adulthood",
    mood: spec.mood,
    genre: spec.genre,
    decade:
      spec.year === null ? null : (`${Math.floor(spec.year / 10) * 10}s` as PosterEntry["decade"]),
    loreLine: spec.lore,
    // Present in the model, but the draw plan must never carry it.
    userNote: index === 3 ? "PRIVATE-NOTE-MUST-NOT-LEAK" : null,
    noteForProvider: false,
  };
}

export function goldenModel(): LifePosterModel {
  return {
    id: "golden-8",
    version: "poster-v1",
    outputSize: { width: W, height: H },
    entries: SPECS.map((spec, index) => fixtureEntry(index, spec)),
    generatedFromLanguage: "en",
    birthYear: 1980,
  };
}

/** Deterministic stand-in for the manual library: even entries have a backdrop. */
const GOLDEN_ASSETS: PosterAssets = {
  backdropFor: (entry) =>
    entry.cardIndex % 2 === 0 ? { src: `asset://${entry.cardIndex}` } : null,
};

export function goldenPlanJson(): string {
  const model = goldenModel();
  const plan = buildPosterDrawPlan(composePosterLayout(model), model, GOLDEN_ASSETS);
  return `${JSON.stringify(plan, null, 2)}\n`;
}

describe("A0 — P0 draw-plan golden snapshot", () => {
  it("matches the committed golden file", () => {
    const json = goldenPlanJson();
    if (process.env.UPDATE_POSTER_GOLDEN === "1") {
      mkdirSync(dirname(GOLDEN_PATH), { recursive: true });
      writeFileSync(GOLDEN_PATH, json, "utf8");
    }
    // Semantic comparison: the fixture is prettier-formatted, the plan is
    // stringified by the test — formatting must not decide equality.
    const golden = JSON.parse(readFileSync(GOLDEN_PATH, "utf8"));
    expect(JSON.parse(json)).toEqual(golden);
  });

  it("is deterministic across calls", () => {
    expect(goldenPlanJson()).toBe(goldenPlanJson());
  });

  it("keeps the 2048×3072 canvas and a non-empty command stream", () => {
    const plan = JSON.parse(goldenPlanJson()) as {
      canvas: { width: number; height: number };
      commands: unknown[];
    };
    expect(plan.canvas).toEqual({ width: W, height: H });
    expect(plan.commands.length).toBeGreaterThan(0);
  });

  it("never carries the user note", () => {
    expect(goldenPlanJson()).not.toContain("PRIVATE-NOTE-MUST-NOT-LEAK");
  });

  it("omits year and lore text when the data is missing", () => {
    const plan = JSON.parse(goldenPlanJson()) as {
      commands: { kind: string; lines?: string[] }[];
    };
    const texts = plan.commands.filter((c) => c.kind === "text").flatMap((c) => c.lines ?? []);
    expect(texts).not.toContain("null");
    expect(texts).not.toContain("");
  });
});
