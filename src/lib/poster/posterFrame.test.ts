import { describe, expect, it } from "vitest";

import type { LifePosterModel, PosterEntry } from "./posterModel";
import { composePosterLayout, type PosterLayoutVariant } from "./posterLayout";
import {
  POSTER_FRAME_INSET,
  POSTER_FRAME_WIDTH,
  buildPosterDrawPlan,
  frameBoxFor,
  frameRadiusFor,
  frameStyleFor,
  type DrawCommand,
  type PosterAssets,
} from "./posterDrawPlan";
import { renderDrawPlan } from "./posterCanvas";

const W = 2048;
const H = 3072;
const COUNTS = [0, 1, 3, 8, 12] as const;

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
    userNote: null,
    noteForProvider: false,
  };
}

function model(count: number): LifePosterModel {
  return {
    id: `frame-model-${count}`,
    version: "poster-v1",
    outputSize: { width: W, height: H },
    entries: Array.from({ length: count }, (_, i) => entry(i)),
    generatedFromLanguage: "en",
    birthYear: null,
  };
}

const assets: PosterAssets = { backdropFor: (e) => ({ src: `asset://${e.cardIndex}` }) };

function planFor(count: number, options: { textures?: boolean; frame?: boolean } = {}) {
  const m = model(count);
  return buildPosterDrawPlan(composePosterLayout(m), m, assets, options);
}

function frames(plan: { commands: DrawCommand[] }) {
  return plan.commands.filter(
    (c): c is Extract<DrawCommand, { kind: "frame" }> => c.kind === "frame",
  );
}

describe("A2 — frame across every variant", () => {
  it("emits exactly one frame per variant, in the margin band", () => {
    for (const count of COUNTS) {
      const m = model(count);
      const layout = composePosterLayout(m);
      const plan = buildPosterDrawPlan(layout, m, assets, { frame: true });
      const [frame, ...rest] = frames(plan);
      expect(rest).toHaveLength(0);
      expect(frame.box).toEqual(frameBoxFor(layout.safeArea));
      // Outside the safe area on all four sides → never crosses text.
      expect(frame.box.x).toBeLessThan(layout.safeArea.x);
      expect(frame.box.y).toBeLessThan(layout.safeArea.y);
      expect(frame.box.x + frame.box.w).toBeGreaterThan(layout.safeArea.x + layout.safeArea.w);
      expect(frame.box.y + frame.box.h).toBeGreaterThan(layout.safeArea.y + layout.safeArea.h);
      expect(frame.style).toBe(frameStyleFor(layout.variant));
      expect(frame.width).toBe(POSTER_FRAME_WIDTH);
      expect(frame.inset).toBe(POSTER_FRAME_INSET);
      expect(frame.radius).toBe(frameRadiusFor(frame.box));
    }
  });

  it("maps variants to the intended frame styles", () => {
    const expected: Record<PosterLayoutVariant, string> = {
      "empty-state": "arch",
      "large-stacked": "arch",
      "two-column": "double-rule",
      "compact-grid": "corner-marks",
      "portal-grid": "double-rule",
      "stage-grid": "corner-marks",
      "p5-main": "double-rule",
    };
    for (const count of COUNTS) {
      const layout = composePosterLayout(model(count));
      expect(frameStyleFor(layout.variant)).toBe(expected[layout.variant]);
    }
  });

  it("is opt-in: the default plan has no frame", () => {
    for (const count of COUNTS) {
      expect(frames(planFor(count))).toEqual([]);
    }
  });

  it("draws under the frame text and above the art", () => {
    const plan = planFor(8, { textures: true, frame: true });
    const kinds = plan.commands.map((c) => c.kind);
    const lastImage = kinds.lastIndexOf("image");
    const frameIndex = kinds.indexOf("frame");
    const lastText = kinds.lastIndexOf("text");
    expect(frameIndex).toBeGreaterThan(lastImage);
    expect(frameIndex).toBeLessThan(lastText);
  });

  it("is deterministic and stays user-note free", () => {
    const a = planFor(8, { textures: true, frame: true });
    const b = planFor(8, { textures: true, frame: true });
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
    expect(JSON.stringify(a)).not.toContain("userNote");
  });
});

function recordingCtx() {
  const calls: string[] = [];
  const gradient = { addColorStop: () => calls.push("addColorStop") };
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
    strokeRect: () => calls.push("strokeRect"),
    beginPath: () => calls.push("beginPath"),
    closePath: () => calls.push("closePath"),
    moveTo: () => calls.push("moveTo"),
    lineTo: () => calls.push("lineTo"),
    quadraticCurveTo: () => calls.push("quadraticCurveTo"),
    arc: () => calls.push("arc"),
    stroke: () => calls.push("stroke"),
    fill: () => calls.push("fill"),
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

describe("A2 — canvas frame execution", () => {
  const frameOnly = (style: "double-rule" | "arch" | "corner-marks") => ({
    version: "draw-v1",
    layoutId: "frame-only",
    canvas: { width: W, height: H },
    commands: [
      {
        kind: "frame" as const,
        box: { x: 96, y: 96, w: W - 192, h: H - 192 },
        style,
        colour: "#c9a86a",
        width: POSTER_FRAME_WIDTH,
        inset: POSTER_FRAME_INSET,
        radius: 54,
      },
    ],
  });

  it("strokes a double rule", () => {
    const ctx = recordingCtx();
    renderDrawPlan(ctx, frameOnly("double-rule"));
    expect(ctx.calls.filter((c) => c === "strokeRect")).toHaveLength(2);
  });

  it("strokes an arch as two paths", () => {
    const ctx = recordingCtx();
    renderDrawPlan(ctx, frameOnly("arch"));
    expect(ctx.calls.filter((c) => c === "quadraticCurveTo")).toHaveLength(4);
    expect(ctx.calls.filter((c) => c === "stroke")).toHaveLength(2);
  });

  it("strokes four corner marks", () => {
    const ctx = recordingCtx();
    renderDrawPlan(ctx, frameOnly("corner-marks"));
    expect(ctx.calls.filter((c) => c === "stroke")).toHaveLength(4);
    expect(ctx.calls.filter((c) => c === "lineTo")).toHaveLength(8);
  });

  it("executes on every variant without throwing", () => {
    for (const count of COUNTS) {
      const ctx = recordingCtx();
      expect(() =>
        renderDrawPlan(ctx, planFor(count, { textures: true, frame: true })),
      ).not.toThrow();
    }
  });

  it("balances save/restore and tolerates a zero-size frame", () => {
    const ctx = recordingCtx();
    const plan = planFor(8, { frame: true });
    plan.commands.push({
      kind: "frame",
      box: { x: 0, y: 0, w: 0, h: 0 },
      style: "double-rule",
      colour: "#fff",
      width: 3,
      inset: 14,
      radius: 54,
    });
    expect(() => renderDrawPlan(ctx, plan)).not.toThrow();
    expect(ctx.calls.filter((c) => c === "save")).toHaveLength(
      ctx.calls.filter((c) => c === "restore").length,
    );
    expect(ctx.calls.filter((c) => c === "strokeRect")).toHaveLength(2);
  });
});
