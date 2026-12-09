import { describe, expect, it } from "vitest";

import type { LifePosterModel, PosterEntry } from "./posterModel";
import { providerSafePosterModel } from "./posterModel";
import { composePosterLayout } from "./posterLayout";
import {
  POSTER_TEXTURE_OPACITY,
  buildPosterDrawPlan,
  type DrawCommand,
  type PosterAssets,
} from "./posterDrawPlan";
import { renderDrawPlan } from "./posterCanvas";
import {
  TEXTURE_OP_LIMITS,
  seededRandom,
  textureOpCount,
  textureSeed,
  type PosterTextureToken,
} from "./posterTexture";

const W = 2048;
const H = 3072;

function entry(i: number): PosterEntry {
  return {
    cardIndex: i,
    stageTitle: `STAGE ${i}`,
    track: { provider: "manual", providerId: `t-${i}`, title: `Song ${i}`, artist: `Artist ${i}` },
    releaseYear: 1980 + i,
    period: null,
    mood: "Dreamy",
    genre: "dream pop",
    decade: "1980s",
    loreLine: `Lore ${i}`,
    userNote: i === 2 ? "PRIVATE-NOTE-MUST-NOT-LEAK" : null,
    noteForProvider: false,
  };
}

function model(count: number, id = "texture-model"): LifePosterModel {
  return {
    id,
    version: "poster-v1",
    outputSize: { width: W, height: H },
    entries: Array.from({ length: count }, (_, i) => entry(i)),
    generatedFromLanguage: "en",
    birthYear: null,
  };
}

const assets: PosterAssets = { backdropFor: (e) => ({ src: `asset://${e.cardIndex}` }) };

function planFor(count: number, textures: boolean, id = "texture-model") {
  const m = model(count, id);
  return buildPosterDrawPlan(composePosterLayout(m), m, assets, { textures });
}

function textureCommands(plan: { commands: DrawCommand[] }) {
  return plan.commands.filter(
    (c): c is Extract<DrawCommand, { kind: "texture" }> => c.kind === "texture",
  );
}

/* ------------------------------------------------------------------ */
/* Pure primitives                                                     */
/* ------------------------------------------------------------------ */

describe("A1 — texture primitives", () => {
  it("textureSeed is stable and input-sensitive", () => {
    expect(textureSeed("m1", "paper")).toBe(textureSeed("m1", "paper"));
    expect(textureSeed("m1", "paper")).not.toBe(textureSeed("m1", "vignette"));
    expect(textureSeed("m1", "paper")).not.toBe(textureSeed("m2", "paper"));
    expect(Number.isInteger(textureSeed("m1", "paper"))).toBe(true);
  });

  it("seededRandom is deterministic and stays in [0, 1)", () => {
    const a = seededRandom(12345);
    const b = seededRandom(12345);
    const first = Array.from({ length: 50 }, () => a());
    const second = Array.from({ length: 50 }, () => b());
    expect(first).toEqual(second);
    for (const value of first) {
      expect(value).toBeGreaterThanOrEqual(0);
      expect(value).toBeLessThan(1);
    }
  });

  it("op counts are capped per token", () => {
    for (const token of ["grain", "paper", "vignette", "hatch"] as PosterTextureToken[]) {
      const count = textureOpCount(token, W, H);
      expect(count).toBeGreaterThan(0);
      expect(count).toBeLessThanOrEqual(TEXTURE_OP_LIMITS[token]);
    }
    expect(textureOpCount("vignette", W, H)).toBe(1);
  });
});

/* ------------------------------------------------------------------ */
/* Draw plan opt-in                                                    */
/* ------------------------------------------------------------------ */

describe("A1 — draw plan textures are opt-in", () => {
  it("default plan has zero texture commands (pre-A1 output preserved)", () => {
    expect(textureCommands(planFor(8, false))).toEqual([]);
    expect(textureCommands(planFor(0, false))).toEqual([]);
  });

  it("enabled plan adds exactly paper (under art) + vignette (over art)", () => {
    const plan = planFor(8, true);
    const textures = textureCommands(plan);
    expect(textures.map((t) => t.token)).toEqual(["paper", "vignette"]);
    expect(textures[0].opacity).toBe(POSTER_TEXTURE_OPACITY.paper);
    expect(textures[1].opacity).toBe(POSTER_TEXTURE_OPACITY.vignette);

    const firstRect = plan.commands.findIndex((c) => c.kind === "rect");
    const paper = plan.commands.findIndex((c) => c.kind === "texture");
    const firstImage = plan.commands.findIndex((c) => c.kind === "image");
    const vignette = plan.commands.findIndex((c) => c.kind === "texture" && c.token === "vignette");
    expect(paper).toBeGreaterThan(firstRect);
    expect(paper).toBeLessThan(firstImage);
    expect(vignette).toBeGreaterThan(firstImage);
  });

  it("is deterministic and carries no user note", () => {
    const a = planFor(8, true);
    const b = planFor(8, true);
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
    expect(JSON.stringify(a)).not.toContain("PRIVATE-NOTE-MUST-NOT-LEAK");
  });

  it("provider-safe model yields the same textured plan", () => {
    const m = model(8);
    const plain = buildPosterDrawPlan(composePosterLayout(m), m, assets, { textures: true });
    const safe = buildPosterDrawPlan(composePosterLayout(m), providerSafePosterModel(m), assets, {
      textures: true,
    });
    expect(JSON.stringify(safe)).toBe(JSON.stringify(plain));
  });

  it("empty poster still gets the texture layers", () => {
    const plan = planFor(0, true);
    expect(textureCommands(plan).map((t) => t.token)).toEqual(["paper", "vignette"]);
  });
});

/* ------------------------------------------------------------------ */
/* Canvas execution (recording stub — jsdom has no 2D context)         */
/* ------------------------------------------------------------------ */

function recordingCtx() {
  const calls: string[] = [];
  const gradient = { addColorStop: () => calls.push("addColorStop") };
  const ctx = {
    calls,
    fillStyle: "" as unknown,
    strokeStyle: "",
    lineWidth: 0,
    globalAlpha: 1,
    font: "",
    textAlign: "",
    textBaseline: "",
    save: () => calls.push("save"),
    restore: () => calls.push("restore"),
    fillRect: (x: number, y: number, w: number, h: number) =>
      calls.push(`fillRect:${Math.round(x)},${Math.round(y)},${w},${h}`),
    beginPath: () => calls.push("beginPath"),
    moveTo: () => calls.push("moveTo"),
    lineTo: () => calls.push("lineTo"),
    stroke: () => calls.push("stroke"),
    fillText: () => calls.push("fillText"),
    drawImage: () => calls.push("drawImage"),
    createRadialGradient: () => {
      calls.push("createRadialGradient");
      return gradient;
    },
    createLinearGradient: () => {
      calls.push("createLinearGradient");
      return gradient;
    },
  };
  return ctx as unknown as CanvasRenderingContext2D & { calls: string[] };
}

describe("A1 — canvas executes textures deterministically", () => {
  it("draws the paper specks and the vignette gradient", () => {
    const ctx = recordingCtx();
    renderDrawPlan(ctx, planFor(8, true));
    const calls = ctx.calls;
    expect(calls).toContain("createRadialGradient");
    expect(calls.filter((c) => c.startsWith("fillRect")).length).toBeGreaterThan(100);
  });

  it("produces an identical call stream on every run", () => {
    const a = recordingCtx();
    const b = recordingCtx();
    renderDrawPlan(a, planFor(8, true));
    renderDrawPlan(b, planFor(8, true));
    expect(a.calls).toEqual(b.calls);
  });

  it("balances save/restore", () => {
    const ctx = recordingCtx();
    renderDrawPlan(ctx, planFor(8, true));
    const saves = ctx.calls.filter((c) => c === "save").length;
    const restores = ctx.calls.filter((c) => c === "restore").length;
    expect(saves).toBe(restores);
  });

  it("skips zero-size texture boxes without throwing", () => {
    const plan = planFor(8, false);
    plan.commands.push({
      kind: "texture",
      box: { x: 0, y: 0, w: 0, h: 0 },
      token: "grain",
      seed: 1,
      opacity: 0.5,
    });
    const ctx = recordingCtx();
    expect(() => renderDrawPlan(ctx, plan)).not.toThrow();
    expect(ctx.calls.filter((c) => c.startsWith("fillRect")).length).toBeLessThan(100);
  });
});
