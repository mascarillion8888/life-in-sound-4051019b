/**
 * Life Poster — thin CANVAS layer (task P0-3, docs/architecture/CINEMATIC_LIFE_POSTER.md §8.3).
 *
 * The ONLY module that touches a real `CanvasRenderingContext2D`. It executes a
 * `PosterDrawPlan` (P0-3, `posterDrawPlan.ts`) and exports a PNG. Image loading
 * is INJECTED (`loadImage`) so tests never hit the network and the pure plan
 * layer stays testable without a canvas.
 *
 * Failure policy: a backdrop that fails to load degrades to the solid fill the
 * plan already emitted for that region — never throws, never yields a blank
 * poster. `renderDrawPlan` is synchronous and side-effect free apart from the
 * context it is given.
 */
import {
  type DrawCommand,
  type PosterDrawPlan,
  type ScrimDirection,
  type TextAlign,
} from "./posterDrawPlan";
import { fontPxFor, fontStringFor, type FontToken } from "./posterFonts";
import { seededRandom, textureOpCount, type PosterTextureToken } from "./posterTexture";

/** Injected image loader: resolves to a drawable source, or null on failure. */
export type LoadPosterImage = (src: string) => Promise<CanvasImageSource | null>;

/** Minimal canvas surface this layer needs (satisfied by HTMLCanvasElement). */
type CanvasLike = {
  width: number;
  height: number;
  getContext: (id: "2d") => CanvasRenderingContext2D | null;
};

function textX(box: { x: number; w: number }, align: TextAlign): number {
  if (align === "left") return box.x;
  if (align === "right") return box.x + box.w;
  return box.x + box.w / 2;
}

function gradientEnd(
  box: { x: number; y: number; w: number; h: number },
  direction: ScrimDirection,
): { x: number; y: number } {
  return direction === "to-top" ? { x: box.x, y: box.y } : { x: box.x, y: box.y + box.h };
}

/** Draw a source into `box` with `cover` fit (crops, keeps aspect, focal point). */
function drawCover(
  ctx: CanvasRenderingContext2D,
  image: CanvasImageSource,
  box: { x: number; y: number; w: number; h: number },
  focal: { x: number; y: number },
): void {
  const iw = Number((image as { width?: number }).width) || box.w;
  const ih = Number((image as { height?: number }).height) || box.h;
  if (iw <= 0 || ih <= 0) return;
  const scale = Math.max(box.w / iw, box.h / ih);
  const sw = box.w / scale;
  const sh = box.h / scale;
  const sx = Math.min(Math.max(iw * focal.x - sw / 2, 0), Math.max(iw - sw, 0));
  const sy = Math.min(Math.max(ih * focal.y - sh / 2, 0), Math.max(ih - sh, 0));
  ctx.drawImage(image, sx, sy, sw, sh, box.x, box.y, box.w, box.h);
}

type TextureCommand = Extract<DrawCommand, { kind: "texture" }>;

/**
 * A1 — deterministic texture painting. The plan only carries a token + seed;
 * this is the only place the noise becomes pixels. Op counts are capped by
 * `textureOpCount`, so a 2048×3072 canvas cannot explode.
 */
function drawTexture(ctx: CanvasRenderingContext2D, cmd: TextureCommand): void {
  const { box, token, seed, opacity } = cmd;
  if (box.w <= 0 || box.h <= 0 || opacity <= 0) return;

  ctx.save();

  if (token === "vignette") {
    const cx = box.x + box.w / 2;
    const cy = box.y + box.h / 2;
    const inner = Math.min(box.w, box.h) * 0.22;
    const outer = Math.max(box.w, box.h) * 0.72;
    const gradient = ctx.createRadialGradient(cx, cy, inner, cx, cy, outer);
    gradient.addColorStop(0, "rgba(0,0,0,0)");
    gradient.addColorStop(1, `rgba(0,0,0,${opacity})`);
    ctx.fillStyle = gradient;
    ctx.fillRect(box.x, box.y, box.w, box.h);
    ctx.restore();
    return;
  }

  const rng = seededRandom(seed);
  const count = textureOpCount(token, box.w, box.h);

  if (token === "paper") {
    ctx.fillStyle = `rgba(255,255,255,${(opacity * 0.6).toFixed(3)})`;
    for (let i = 0; i < count; i += 1) {
      ctx.fillRect(box.x + rng() * box.w, box.y + rng() * box.h, 2, 1);
    }
    const specks = Math.max(1, Math.floor(count / 3));
    ctx.fillStyle = `rgba(0,0,0,${(opacity * 0.9).toFixed(3)})`;
    for (let i = 0; i < specks; i += 1) {
      ctx.fillRect(box.x + rng() * box.w, box.y + rng() * box.h, 1, 1);
    }
    ctx.restore();
    return;
  }

  if (token === "grain") {
    ctx.fillStyle = `rgba(255,255,255,${(opacity * 0.5).toFixed(3)})`;
    for (let i = 0; i < count; i += 1) {
      ctx.fillRect(box.x + rng() * box.w, box.y + rng() * box.h, 1, 1);
    }
    ctx.restore();
    return;
  }

  ctx.strokeStyle = `rgba(255,255,255,${(opacity * 0.4).toFixed(3)})`;
  ctx.lineWidth = 1;
  const step = box.h / Math.max(count, 1);
  for (let i = 0; i < count; i += 1) {
    const y = box.y + i * step + rng() * step * 0.5;
    ctx.beginPath();
    ctx.moveTo(box.x, y);
    ctx.lineTo(box.x + box.w, y - box.w * 0.18);
    ctx.stroke();
  }
  ctx.restore();
}

type FrameCommand = Extract<DrawCommand, { kind: "frame" }>;

/**
 * A2 — decorative frame. Pure geometry (no randomness); the plan decides the
 * style per layout variant, the canvas only strokes it.
 */
function drawFrame(ctx: CanvasRenderingContext2D, cmd: FrameCommand): void {
  const { box, style, colour, width, inset, radius } = cmd;
  if (box.w <= 0 || box.h <= 0) return;

  const hairline = Math.max(1, width - 2);
  const i = Math.min(inset, Math.min(box.w, box.h) / 4);

  ctx.save();
  ctx.strokeStyle = colour;

  if (style === "double-rule") {
    ctx.lineWidth = width;
    ctx.strokeRect(box.x, box.y, box.w, box.h);
    ctx.lineWidth = hairline;
    ctx.strokeRect(box.x + i, box.y + i, box.w - i * 2, box.h - i * 2);
    ctx.restore();
    return;
  }

  if (style === "arch") {
    const r = Math.min(radius, Math.min(box.w / 2, box.h / 2));

    ctx.lineWidth = width;
    ctx.beginPath();
    ctx.moveTo(box.x, box.y + box.h);
    ctx.lineTo(box.x, box.y + r);
    ctx.quadraticCurveTo(box.x, box.y, box.x + r, box.y);
    ctx.lineTo(box.x + box.w - r, box.y);
    ctx.quadraticCurveTo(box.x + box.w, box.y, box.x + box.w, box.y + r);
    ctx.lineTo(box.x + box.w, box.y + box.h);
    ctx.stroke();

    ctx.lineWidth = hairline;
    ctx.beginPath();
    ctx.moveTo(box.x + i, box.y + box.h - i);
    ctx.lineTo(box.x + i, box.y + r);
    ctx.quadraticCurveTo(box.x + i, box.y + i, box.x + r, box.y + i);
    ctx.lineTo(box.x + box.w - r, box.y + i);
    ctx.quadraticCurveTo(box.x + box.w - i, box.y + i, box.x + box.w - i, box.y + r);
    ctx.lineTo(box.x + box.w - i, box.y + box.h - i);
    ctx.stroke();
    ctx.restore();
    return;
  }

  const arm = Math.min(box.w, box.h) * 0.06;
  const corners: Array<[number, number, number, number]> = [
    [box.x, box.y, 1, 1],
    [box.x + box.w, box.y, -1, 1],
    [box.x, box.y + box.h, 1, -1],
    [box.x + box.w, box.y + box.h, -1, -1],
  ];
  ctx.lineWidth = width;
  for (const [x, y, dx, dy] of corners) {
    ctx.beginPath();
    ctx.moveTo(x, y + dy * arm);
    ctx.lineTo(x, y);
    ctx.lineTo(x + dx * arm, y);
    ctx.stroke();
  }
  ctx.restore();
}

/** Execute one command on the context. Unknown commands are ignored, never throw. */
function execute(ctx: CanvasRenderingContext2D, cmd: DrawCommand): void {
  switch (cmd.kind) {
    case "rect":
      ctx.save();
      ctx.fillStyle = cmd.fill;
      ctx.fillRect(cmd.box.x, cmd.box.y, cmd.box.w, cmd.box.h);
      ctx.restore();
      return;
    case "line":
      ctx.save();
      ctx.strokeStyle = cmd.colour;
      ctx.lineWidth = cmd.width;
      ctx.beginPath();
      ctx.moveTo(cmd.box.x, cmd.box.y);
      ctx.lineTo(cmd.box.x + cmd.box.w, cmd.box.y);
      ctx.stroke();
      ctx.restore();
      return;
    case "gradientScrim": {
      const end = gradientEnd(cmd.box, cmd.direction);
      const gradient = ctx.createLinearGradient(cmd.box.x, cmd.box.y + cmd.box.h, end.x, end.y);
      gradient.addColorStop(0, cmd.from);
      gradient.addColorStop(1, cmd.to);
      ctx.save();
      ctx.fillStyle = gradient;
      ctx.fillRect(cmd.box.x, cmd.box.y, cmd.box.w, cmd.box.h);
      ctx.restore();
      return;
    }
    case "linearGradient": {
      const start =
        cmd.direction === "to-bottom"
          ? { x: cmd.box.x, y: cmd.box.y }
          : { x: cmd.box.x, y: cmd.box.y + cmd.box.h };
      const end =
        cmd.direction === "to-bottom"
          ? { x: cmd.box.x, y: cmd.box.y + cmd.box.h }
          : { x: cmd.box.x, y: cmd.box.y };
      const gradient = ctx.createLinearGradient(start.x, start.y, end.x, end.y);
      gradient.addColorStop(0, cmd.from);
      gradient.addColorStop(1, cmd.to);
      ctx.save();
      ctx.fillStyle = gradient;
      ctx.fillRect(cmd.box.x, cmd.box.y, cmd.box.w, cmd.box.h);
      ctx.restore();
      return;
    }
    case "radialGradient": {
      const gradient = ctx.createRadialGradient(
        cmd.center.x,
        cmd.center.y,
        0,
        cmd.center.x,
        cmd.center.y,
        Math.max(1, cmd.radius),
      );
      gradient.addColorStop(0, cmd.from);
      gradient.addColorStop(1, cmd.to);
      ctx.save();
      ctx.fillStyle = gradient;
      ctx.fillRect(cmd.box.x, cmd.box.y, cmd.box.w, cmd.box.h);
      ctx.restore();
      return;
    }
    case "path": {
      if (cmd.segments.length === 0) return;
      ctx.save();
      if (cmd.opacity !== undefined) ctx.globalAlpha = cmd.opacity;
      ctx.beginPath();
      for (const segment of cmd.segments) {
        if (segment.kind === "move") ctx.moveTo(segment.x, segment.y);
        else if (segment.kind === "line") ctx.lineTo(segment.x, segment.y);
        else if (segment.kind === "quadratic") {
          ctx.quadraticCurveTo(segment.cx, segment.cy, segment.x, segment.y);
        } else {
          ctx.bezierCurveTo(
            segment.c1x,
            segment.c1y,
            segment.c2x,
            segment.c2y,
            segment.x,
            segment.y,
          );
        }
      }
      if (cmd.fill) {
        ctx.fillStyle = cmd.fill;
        ctx.fill();
      }
      if (cmd.stroke) {
        ctx.strokeStyle = cmd.stroke;
        ctx.lineWidth = cmd.width;
        ctx.stroke();
      }
      ctx.restore();
      return;
    }
    case "circle": {
      ctx.save();
      if (cmd.opacity !== undefined) ctx.globalAlpha = cmd.opacity;
      ctx.beginPath();
      ctx.arc(cmd.cx, cmd.cy, Math.max(0, cmd.r), 0, Math.PI * 2);
      if (cmd.fill) {
        ctx.fillStyle = cmd.fill;
        ctx.fill();
      }
      if (cmd.stroke) {
        ctx.strokeStyle = cmd.stroke;
        ctx.lineWidth = cmd.width;
        ctx.stroke();
      }
      ctx.restore();
      return;
    }
    case "image": {
      const image = resolvedImages.get(cmd.src);
      if (!image) return;
      if (cmd.shape === "circle") {
        ctx.save();
        ctx.beginPath();
        ctx.arc(
          cmd.box.x + cmd.box.w / 2,
          cmd.box.y + cmd.box.h / 2,
          Math.min(cmd.box.w, cmd.box.h) / 2,
          0,
          Math.PI * 2,
        );
        ctx.clip();
        drawCover(ctx, image, cmd.box, cmd.focal);
        ctx.restore();
        return;
      }
      drawCover(ctx, image, cmd.box, cmd.focal);
      return;
    }
    case "text": {
      if (cmd.lines.length === 0) return;
      const size = cmd.size ?? fontPxFor(cmd.font as FontToken);
      const lineHeight = Math.round(size * 1.18);
      ctx.save();
      ctx.font = fontStringFor(cmd.font as FontToken, size);
      ctx.textAlign = cmd.align === "center" ? "center" : cmd.align === "right" ? "right" : "left";
      ctx.textBaseline = "top";
      ctx.fillStyle = cmd.colour;
      const x = textX(cmd.box, cmd.align);
      cmd.lines.forEach((line, i) => {
        ctx.fillText(line, x, cmd.box.y + i * lineHeight);
      });
      ctx.restore();
      return;
    }
    case "texture":
      drawTexture(ctx, cmd);
      return;
    case "frame":
      drawFrame(ctx, cmd);
      return;
  }
}

// Per-render image lookup. Kept module-local (single-threaded render) so the
// `execute` signature stays the plain canvas-command shape.
const resolvedImages = new Map<string, CanvasImageSource>();

/**
 * Execute a draw plan on a context. Image commands whose `src` is missing from
 * `loadedImages` are skipped (the plan's solid base fill remains) — a failed
 * backdrop never throws.
 */
export function renderDrawPlan(
  ctx: CanvasRenderingContext2D,
  plan: PosterDrawPlan,
  loadedImages: Record<string, CanvasImageSource | null> = {},
): void {
  resolvedImages.clear();
  for (const [src, image] of Object.entries(loadedImages)) {
    if (image) resolvedImages.set(src, image);
  }
  for (const cmd of plan.commands) execute(ctx, cmd);
}

function createCanvas(width: number, height: number): CanvasLike {
  if (typeof OffscreenCanvas !== "undefined") {
    return new OffscreenCanvas(width, height) as unknown as CanvasLike;
  }
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  return canvas;
}

function canvasToBlob(canvas: CanvasLike): Promise<Blob> {
  if (typeof OffscreenCanvas !== "undefined" && canvas instanceof OffscreenCanvas) {
    return canvas.convertToBlob({ type: "image/png" });
  }
  const htmlCanvas = canvas as unknown as HTMLCanvasElement;
  return new Promise((resolve, reject) => {
    htmlCanvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error("canvas.toBlob returned null"));
    }, "image/png");
  });
}

/**
 * Render a plan to a 2048×3072 PNG. Preloads every image command through the
 * injected `loadImage` (a rejection or null is treated as "no image"); a failed
 * backdrop degrades to the plan's solid fill. Throws only when no 2D context is
 * available at all.
 */
export async function exportPosterPng(
  plan: PosterDrawPlan,
  loadImage: LoadPosterImage,
): Promise<Blob> {
  const canvas = createCanvas(plan.canvas.width, plan.canvas.height);
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("2D canvas context unavailable");

  const srcs = [...new Set(plan.commands.filter((c) => c.kind === "image").map((c) => c.src))];
  const loadedImages: Record<string, CanvasImageSource | null> = {};
  await Promise.all(
    srcs.map(async (src) => {
      try {
        loadedImages[src] = await loadImage(src);
      } catch {
        loadedImages[src] = null;
      }
    }),
  );

  renderDrawPlan(ctx, plan, loadedImages);
  return canvasToBlob(canvas);
}
