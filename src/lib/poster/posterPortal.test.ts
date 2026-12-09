/**
 * A3 — portal grid: eight fixed life stages, four columns × two rows.
 *
 * These tests lock the two invariants the design rests on:
 *   1. Geometry never depends on how many songs were answered (0/1/3/5/7/8).
 *   2. A stage without a song keeps its REAL title but never gains fake text.
 *
 * Regenerate the portal golden intentionally (review the diff first):
 *   UPDATE_POSTER_PORTAL_GOLDEN=1 npx vitest run src/lib/poster/posterPortal.test.ts
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve as resolvePath } from "node:path";

import { describe, expect, it } from "vitest";

import {
  buildLifeCards,
  DEFAULT_LIFE_CARD_STRINGS,
  TR_LIFE_CARD_STRINGS,
} from "@/lib/soundmap/lifeCards";
import type { JourneyProgress } from "@/lib/journey-storage";
import type { Song } from "@/lib/song/types";
import { composePosterModel, type LifePosterModel, type PosterEntry } from "./posterModel";
import {
  composePosterLayout,
  PORTAL_STAGE_COUNT,
  truncateToBudget,
  type PosterRegion,
} from "./posterLayout";
import {
  buildPosterDrawPlan,
  type DrawCommand,
  type MeasureText,
  type PosterAssets,
} from "./posterDrawPlan";

type TextCommand = Extract<DrawCommand, { kind: "text" }>;

function textCommands(plan: { commands: DrawCommand[] }): TextCommand[] {
  return plan.commands.filter((c): c is TextCommand => c.kind === "text");
}
import { backdropAllowed } from "./posterBackdrop";

const W = 2048;
const H = 3072;
const PORTAL_GOLDEN_PATH = resolvePath(
  process.cwd(),
  "src",
  "lib",
  "poster",
  "__fixtures__",
  "poster-plan-portal-8.json",
);

function song(index: number, overrides: Partial<Song> = {}): Song {
  return {
    provider: "manual",
    providerId: `portal-${index}`,
    title: `Song ${index}`,
    artist: `Artist ${index}`,
    album: null,
    artworkUrl: null,
    isrc: null,
    genre: "synth-pop",
    mood: "Euphoric",
    releaseYear: 1986,
    ...overrides,
  };
}

function progressFor(count: number, songs: Record<number, Song> = {}): JourneyProgress {
  for (let i = 0; i < count; i++) songs[i + 1] = song(i);
  return { current: count + 1, answers: {}, songs };
}

function modelFor(answered: number, includeEmptyStages = true): LifePosterModel {
  return composePosterModel({
    progress: progressFor(answered),
    cards: buildLifeCards({ locale: "en" }),
    includeEmptyStages,
    birthYear: 1980,
  });
}

const ASSETS: PosterAssets = {
  backdropFor: (entry) => (entry.track ? { src: `asset://${entry.cardIndex}` } : null),
};

/** Deterministic stand-in for real metrics: 0.5em per character. */
const stubMeasure: MeasureText = (text, _font, sizePx) => text.length * sizePx * 0.5;

function slots(regions: PosterRegion[]): PosterRegion[] {
  return regions.filter((r) => r.role === "portal-slot");
}

function portalBoxes(answered: number): string[] {
  return slots(composePosterLayout(modelFor(answered), { layout: "portal-grid" }).regions).map(
    (r) => `${r.box.x},${r.box.y},${r.box.w},${r.box.h}`,
  );
}

function texts(model: LifePosterModel, options = {}): string[] {
  const layout = composePosterLayout(model, { layout: "portal-grid" });
  const plan = buildPosterDrawPlan(layout, model, ASSETS, options);
  return textCommands(plan).flatMap((c) => c.lines);
}

describe("A3 — model: eight fixed stages", () => {
  it("keeps one entry per life card and a null track for unanswered stages", () => {
    const model = modelFor(3);
    expect(model.entries).toHaveLength(PORTAL_STAGE_COUNT);
    expect(model.entries.map((e) => e.cardIndex)).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
    expect(model.entries.map((e) => e.track !== null)).toEqual([
      true,
      true,
      true,
      false,
      false,
      false,
      false,
      false,
    ]);
    expect(model.version).toBe("poster-v2");
  });

  it("keeps the REAL stage title on unanswered stages", () => {
    const model = modelFor(3);
    expect(model.entries.map((e) => e.stageTitle)).toEqual([
      ...DEFAULT_LIFE_CARD_STRINGS.eraTitles,
    ]);
  });

  it("invents nothing on an unanswered stage", () => {
    const empty = modelFor(0).entries[0];
    expect(empty.track).toBeNull();
    expect(empty.releaseYear).toBeNull();
    expect(empty.mood).toBeNull();
    expect(empty.genre).toBeNull();
    expect(empty.decade).toBeNull();
    expect(empty.period).toBeNull();
  });

  it("keeps the pre-A3 behaviour when the flag is off", () => {
    const model = modelFor(3, false);
    expect(model.entries).toHaveLength(3);
    expect(model.version).toBe("poster-v1");
  });

  it("carries Turkish stage titles verbatim", () => {
    const model = composePosterModel({
      progress: progressFor(0),
      cards: buildLifeCards({ locale: "tr" }),
      includeEmptyStages: true,
    });
    expect(model.entries.map((e) => e.stageTitle)).toEqual([...TR_LIFE_CARD_STRINGS.eraTitles]);
  });
});

describe("A3 — layout: stable portal geometry", () => {
  it("emits eight portal slots", () => {
    expect(slots(composePosterLayout(modelFor(8), { layout: "portal-grid" }).regions)).toHaveLength(
      PORTAL_STAGE_COUNT,
    );
  });

  it("uses identical portal boxes for 0, 1, 3, 5, 7 and 8 answered stages", () => {
    const reference = portalBoxes(8);
    for (const answered of [0, 1, 3, 5, 7]) {
      expect(portalBoxes(answered)).toEqual(reference);
    }
  });

  it("matches the approved geometry", () => {
    expect(portalBoxes(8)).toEqual([
      "136,528,396,596",
      "596,528,396,596",
      "1056,528,396,596",
      "1516,528,396,596",
      "136,1673,396,596",
      "596,1673,396,596",
      "1056,1673,396,596",
      "1516,1673,396,596",
    ]);
  });

  it("places entry regions in the cell of their cardIndex", () => {
    const model = composePosterModel({
      progress: progressFor(0, { 2: song(1), 5: song(4) }),
      cards: buildLifeCards({ locale: "en" }),
      includeEmptyStages: true,
    });
    const layout = composePosterLayout(model, { layout: "portal-grid" });
    const answered = layout.regions.filter(
      (r) => r.role === "entry-backdrop" && model.entries[r.entryIndex ?? 0].track !== null,
    );
    expect(answered.map((r) => r.entryIndex)).toEqual([1, 4]);
    expect(answered.map((r) => r.box.y)).toEqual([528, 1673]);
    // cardIndex 1 → row 0 / col 1; cardIndex 4 → row 1 / col 0.
    expect(answered[0].box.x).toBe(596);
    expect(answered[1].box.x).toBe(136);
  });

  it("keeps the portal layout out of the default path", () => {
    const model = modelFor(8);
    const auto = composePosterLayout(model);
    const portal = composePosterLayout(model, { layout: "portal-grid" });
    expect(auto.variant).toBe("two-column");
    expect(auto.version).toBe("layout-v1");
    expect(portal.variant).toBe("portal-grid");
    expect(portal.version).toBe("layout-v2");
    expect(portal.layoutId).not.toBe(auto.layoutId);
    expect(auto.regions.some((r) => r.role === "portal-slot")).toBe(false);
  });

  it("keeps every region inside the safe area with no slot overlaps", () => {
    const layout = composePosterLayout(modelFor(8), { layout: "portal-grid" });
    const safe = layout.safeArea;
    for (const region of layout.regions) {
      expect(region.box.x).toBeGreaterThanOrEqual(safe.x);
      expect(region.box.y).toBeGreaterThanOrEqual(safe.y);
      expect(region.box.x + region.box.w).toBeLessThanOrEqual(safe.x + safe.w);
      expect(region.box.y + region.box.h).toBeLessThanOrEqual(safe.y + safe.h);
    }
    const boxes = slots(layout.regions).map((r) => r.box);
    for (let i = 0; i < boxes.length; i++) {
      for (let j = i + 1; j < boxes.length; j++) {
        const a = boxes[i];
        const b = boxes[j];
        const overlaps = a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
        expect(overlaps).toBe(false);
      }
    }
  });

  it("gives the song slot room for two lines at 44 px", () => {
    const layout = composePosterLayout(modelFor(8), { layout: "portal-grid" });
    const song = layout.regions.find((r) => r.role === "entry-song");
    expect(song?.box.h).toBe(130);
    expect(song?.textBudget).toMatchObject({ maxLines: 2, maxWidthPx: 396 });
    expect(Math.round(44 * 1.18) * 2).toBeLessThanOrEqual(130);
  });

  it("gives the artist slot two lines and the stage slot one", () => {
    const layout = composePosterLayout(modelFor(8), { layout: "portal-grid" });
    expect(layout.regions.find((r) => r.role === "entry-artist")?.textBudget).toMatchObject({
      maxLines: 2,
    });
    expect(layout.regions.find((r) => r.role === "entry-stage")?.textBudget).toMatchObject({
      maxLines: 1,
    });
  });
});

describe("A3 — draw plan: honest empty stages", () => {
  it("draws the stage title and ordinal but no song data for a null track", () => {
    const model = modelFor(0);
    const layout = composePosterLayout(model, { layout: "portal-grid" });
    const plan = buildPosterDrawPlan(layout, model, ASSETS, { measureText: stubMeasure });
    const stageTexts = textCommands(plan)
      .filter((c) => c.font === "label")
      .flatMap((c) => c.lines);
    for (const title of DEFAULT_LIFE_CARD_STRINGS.eraTitles) {
      expect(stageTexts).toContain(title);
    }
    const all = textCommands(plan).flatMap((c) => c.lines);
    expect(all).toContain("I");
    expect(all).toContain("VIII");
    expect(all.some((line) => line.startsWith("Song "))).toBe(false);
    expect(all.some((line) => line.startsWith("Artist "))).toBe(false);
    expect(all).not.toContain("null");
    expect(all).not.toContain("");
  });

  it("never invents placeholder text", () => {
    const all = texts(modelFor(0));
    for (const banned of ["Unknown", "TBD", "N/A", "?", "—"]) {
      expect(all).not.toContain(banned);
    }
  });

  it("draws song/artist/year only for answered stages", () => {
    const model = modelFor(5);
    const all = texts(model);
    expect(all.filter((line) => line.startsWith("Song "))).toHaveLength(5);
    expect(all.filter((line) => line.startsWith("Artist "))).toHaveLength(5);
    expect(all.filter((line) => line === "1986")).toHaveLength(5);
  });

  it("stays deterministic", () => {
    const model = modelFor(5);
    const layout = composePosterLayout(model, { layout: "portal-grid" });
    const a = buildPosterDrawPlan(layout, model, ASSETS, { measureText: stubMeasure });
    const b = buildPosterDrawPlan(layout, model, ASSETS, { measureText: stubMeasure });
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
  });

  it("draws empty-slot chrome only for stages without a card entry", () => {
    // Without `includeEmptyStages` the model only has the answered cards, so the
    // remaining stage slots must stay visible but silent.
    const model = modelFor(2, false);
    const layout = composePosterLayout(model, { layout: "portal-grid" });
    const plan = buildPosterDrawPlan(layout, model, ASSETS);
    const slotLines = plan.commands.filter((c) => c.kind === "line" && c.width === 2);
    // 6 empty slots × 4 edges + 1 footer rule (portal mode has no entry rule).
    expect(slotLines).toHaveLength(6 * 4 + 1);
    const all = textCommands(plan).flatMap((c) => c.lines);
    expect(all.filter((line) => DEFAULT_LIFE_CARD_STRINGS.eraTitles.includes(line))).toHaveLength(
      2,
    );
  });

  it("frames every quiet stage so the grid stays legible", () => {
    const model = modelFor(0);
    const layout = composePosterLayout(model, { layout: "portal-grid" });
    const plan = buildPosterDrawPlan(layout, model, ASSETS);
    const edges = plan.commands.filter((c) => c.kind === "line" && c.width === 2);
    // 8 quiet portals × 4 edges + the footer rule.
    expect(edges).toHaveLength(8 * 4 + 1);
  });

  it("keeps the poster accent from the first answered stage", () => {
    const onlySecond = composePosterModel({
      progress: progressFor(0, { 2: song(1) }),
      cards: buildLifeCards({ locale: "en" }),
      includeEmptyStages: true,
    });
    const withLater = composePosterModel({
      progress: progressFor(0, { 2: song(1), 5: song(4) }),
      cards: buildLifeCards({ locale: "en" }),
      includeEmptyStages: true,
    });
    const a = buildPosterDrawPlan(
      composePosterLayout(onlySecond, { layout: "portal-grid" }),
      onlySecond,
      ASSETS,
    );
    const b = buildPosterDrawPlan(
      composePosterLayout(withLater, { layout: "portal-grid" }),
      withLater,
      ASSETS,
    );
    expect(onlySecond.entries[0].track).toBeNull();
    expect(a.commands[0]).toEqual(b.commands[0]);
  });
});

describe("A3 — measured text", () => {
  const budget = { maxLines: 2, maxCharsPerLine: 15, maxWidthPx: 396 };

  it("wraps on word boundaries within the measured width", () => {
    const measure = (value: string) => value.length * 10;
    const narrow = { maxLines: 2, maxCharsPerLine: 15, maxWidthPx: 150 };
    const result = truncateToBudget("I Will Always Love You", narrow, measure);
    expect(result.lines).toEqual(["I Will Always", "Love You"]);
    expect(result.truncated).toBe(false);
    for (const line of result.lines) expect(measure(line)).toBeLessThanOrEqual(150);
  });

  it("ellipsizes grapheme-safely when two lines are not enough", () => {
    const measure = (value: string) => [...value].length * 10;
    const result = truncateToBudget(
      "Nothing Compares 2 U And Then Some More Words That Keep Going Forever And Ever And Ever And Ever",
      budget,
      measure,
    );
    expect(result.lines).toHaveLength(2);
    expect(result.truncated).toBe(true);
    expect(result.lines[1].endsWith("…")).toBe(true);
    expect(result.lines.join("")).not.toContain("undefined");
  });

  it("hard-breaks a single over-long word by graphemes", () => {
    const measure = (value: string) => [...value].length * 10;
    const narrow = { maxLines: 2, maxCharsPerLine: 10, maxWidthPx: 100 };
    const result = truncateToBudget("Supercalifragilistic", narrow, measure);
    expect(result.lines).toEqual(["Supercalif", "ragilistic"]);
    for (const line of result.lines) expect(measure(line)).toBeLessThanOrEqual(100);
  });

  it("keeps the character-budget behaviour when no measurer is passed", () => {
    const result = truncateToBudget("one two three four five six seven eight", budget);
    expect(result.lines).toEqual(["one two three", "four five six…"]);
  });

  it("fits every rendered song line inside the portal width", () => {
    const model = composePosterModel({
      progress: progressFor(0, {
        1: song(1, { title: "I Will Always Love You Forever And Ever" }),
      }),
      cards: buildLifeCards({ locale: "en" }),
      includeEmptyStages: true,
    });
    const layout = composePosterLayout(model, { layout: "portal-grid" });
    const plan = buildPosterDrawPlan(layout, model, ASSETS, { measureText: stubMeasure });
    const songCmd = plan.commands.find(
      (c) => c.kind === "text" && c.font === "title" && c.lines.length > 0,
    );
    expect(songCmd && songCmd.kind === "text" ? songCmd.size : undefined).toBe(44);
    for (const line of songCmd && songCmd.kind === "text" ? songCmd.lines : []) {
      expect(stubMeasure(line, "title", 44)).toBeLessThanOrEqual(396);
    }
  });

  it("leaves the auto layout byte-identical when a measurer is supplied", () => {
    const model = modelFor(8);
    const layout = composePosterLayout(model);
    const measured = buildPosterDrawPlan(layout, model, ASSETS, { measureText: stubMeasure });
    const plain = buildPosterDrawPlan(layout, model, ASSETS);
    // The auto path has no width budgets, so measurement cannot change it.
    expect(JSON.stringify(measured)).toBe(JSON.stringify(plain));
    expect(measured.commands.filter((c) => c.kind === "text").some((c) => c.size === 44)).toBe(
      false,
    );
  });
});

describe("A3 — strict era", () => {
  it("drops a wrong-decade image only when the era is known", () => {
    expect(backdropAllowed({ decade: "1970s" }, { exact: false }, true)).toBe(false);
    expect(backdropAllowed({ decade: "1970s" }, { exact: true }, true)).toBe(true);
    expect(backdropAllowed({ decade: null }, { exact: false }, true)).toBe(true);
    expect(backdropAllowed({ decade: "1970s" }, { exact: false }, false)).toBe(true);
  });
});

function portalGoldenJson(): string {
  const model = composePosterModel({
    progress: progressFor(0, {
      1: song(1, { title: "Aurora Field", artist: "Nova Lumen", releaseYear: 1988 }),
      2: song(2, { title: "Paper Kites", artist: "Harbour Lights", releaseYear: 1974 }),
      3: song(3, { title: "Iron Meridian", artist: "Ash Cathedral", releaseYear: 1996 }),
      4: song(4, { title: "Neon Harbour", artist: "Cassette Sun", releaseYear: 1984 }),
      5: song(5, { title: "Slow Tide", artist: "Marla Quinn", releaseYear: 1971 }),
    }),
    cards: buildLifeCards({ locale: "en" }),
    includeEmptyStages: true,
    birthYear: 1980,
  });
  const layout = composePosterLayout(model, { layout: "portal-grid" });
  const plan = buildPosterDrawPlan(layout, model, ASSETS, {
    textures: true,
    frame: true,
    measureText: stubMeasure,
  });
  return `${JSON.stringify(plan, null, 2)}\n`;
}

describe("A3 — portal golden snapshot", () => {
  it("matches the committed portal fixture", () => {
    const json = portalGoldenJson();
    if (process.env.UPDATE_POSTER_PORTAL_GOLDEN === "1") {
      mkdirSync(dirname(PORTAL_GOLDEN_PATH), { recursive: true });
      writeFileSync(PORTAL_GOLDEN_PATH, json, "utf8");
    }
    const golden = JSON.parse(readFileSync(PORTAL_GOLDEN_PATH, "utf8"));
    expect(JSON.parse(json)).toEqual(golden);
  });

  it("keeps eight portals and eight ordinals", () => {
    const plan = JSON.parse(portalGoldenJson()) as {
      commands: { kind: string; lines?: string[]; font?: string }[];
    };
    const ordinals = plan.commands
      .filter((c) => c.kind === "text" && c.font === "label")
      .flatMap((c) => c.lines ?? [])
      .filter((line) => /^(I|II|III|IV|V|VI|VII|VIII)$/.test(line));
    expect(ordinals).toEqual(["I", "II", "III", "IV", "V", "VI", "VII", "VIII"]);
  });
});
