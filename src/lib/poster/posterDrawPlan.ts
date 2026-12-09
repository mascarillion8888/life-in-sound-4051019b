/**
 * Life Poster — deterministic DRAW PLAN (task P0-3, docs/architecture/CINEMATIC_LIFE_POSTER.md §8.3).
 *
 * Pure module: no canvas context, no DOM, no network, no LLM, no randomness,
 * no `Date`. It turns a `PosterLayout` (P0-2) + a `LifePosterModel` (P0-1) +
 * an injected backdrop asset resolver into an ordered `DrawCommand[]`. The
 * canvas layer (`posterCanvas.ts`) is the only place that touches a real
 * `CanvasRenderingContext2D`.
 *
 * Design rules honoured here:
 *   - TEXT IS DRAWN ONLY HERE. Backdrops are textless; every string on the
 *     poster (stage label, song, artist, year, lore, title/subtitle/footer)
 *     comes from code, never from an image.
 *   - Every text region is wrapped with the layout's `truncateToBudget` budget.
 *   - Legibility: a `gradientScrim` is emitted immediately under every text
 *     zone (scrim → text ordering).
 *   - MISSING DATA IS NEVER INVENTED: a null release year omits the year text,
 *     a null/blank lore line omits the lore text, a blank artist is omitted.
 *   - The user note is NEVER read: the input is the model or its provider-safe
 *     projection, and `userNote` is never touched. The plan JSON therefore
 *     cannot contain the note.
 *   - Colour tokens come from the EXISTING mood palettes (`resolveCardVars`,
 *     which reads `cardThemeV3`); no palette is invented here.
 *   - The backdrop image is chosen by the EXISTING decade-aware registry
 *     (`resolveBackdrop` + `backdropUrlByRef`), injected via `PosterAssets` so
 *     this module stays free of the `import.meta.glob` registry.
 */
import { resolveCardVars } from "@/lib/art/cardThemeV3";
import { hexToRgb } from "@/components/scene/scenePalettes";
import { RENDER_LABELS } from "@/lib/soundmap/masterPosterContent";
import type { LifePosterModel, PosterEntry, ProviderSafeLifePosterModel } from "./posterModel";
import {
  truncateToBudget,
  type LayoutBox,
  type PosterLayout,
  type PosterLayoutVariant,
  type PosterRegion,
} from "./posterLayout";
import {
  POSTER_FONT_TOKENS,
  POSTER_ORDINAL_FONT_PX,
  fontPxFor,
  type FontToken,
} from "./posterFonts";
import { textureSeed, type PosterTextureToken } from "./posterTexture";

export { POSTER_FONT_TOKENS };
export type { FontToken };

/** Draw-plan version. Bumping it invalidates any cached plan. */
export const POSTER_DRAW_PLAN_VERSION = "draw-v1";

/** A2 — frame vocabulary. */
export type PosterFrameStyle = "double-rule" | "arch" | "corner-marks";

/** Text alignment token. */
export type TextAlign = "left" | "center" | "right";

/** Scrim gradient direction (dark→transparent). */
export type ScrimDirection = "to-top" | "to-bottom";

/** One ordered draw instruction. */
export type DrawCommand =
  | { kind: "rect"; box: LayoutBox; fill: string }
  | {
      kind: "image";
      src: string;
      box: LayoutBox;
      fit: "cover";
      focal: { x: number; y: number };
    }
  | { kind: "gradientScrim"; box: LayoutBox; from: string; to: string; direction: ScrimDirection }
  | {
      kind: "text";
      lines: string[];
      box: LayoutBox;
      font: FontToken;
      align: TextAlign;
      colour: string;
      /** A3 — px override. Absent means "the token's default size". */
      size?: number;
    }
  | { kind: "line"; box: LayoutBox; colour: string; width: number }
  | {
      kind: "texture";
      box: LayoutBox;
      token: PosterTextureToken;
      seed: number;
      opacity: number;
    }
  | {
      kind: "frame";
      box: LayoutBox;
      style: PosterFrameStyle;
      colour: string;
      width: number;
      inset: number;
      radius: number;
    };

export type PosterDrawPlan = {
  version: string;
  layoutId: string;
  canvas: { width: number; height: number };
  commands: DrawCommand[];
};

/** A resolved backdrop asset: the key the canvas layer loads + an optional focal point. */
export type BackdropAsset = { src: string; focal?: { x: number; y: number } };

/** Injected backdrop resolver — keeps this module free of the asset glob registry. */
export type PosterAssets = {
  /** Backdrop asset for an entry, or null when none resolves (base fill stays). */
  backdropFor: (entry: PosterEntry) => BackdropAsset | null;
};

/** The frame text (title/subtitle/footer), resolved from existing labels only. */
export type PosterFrameText = { title: string; subtitle: string; footer: string };

function localeOf(language: string): "tr" | "en" {
  return language.toLowerCase().startsWith("tr") ? "tr" : "en";
}

/** Frame text from the EXISTING `RENDER_LABELS` (no invented copy). */
export function buildPosterFrameText(model: { generatedFromLanguage: string }): PosterFrameText {
  const labels = RENDER_LABELS[localeOf(model.generatedFromLanguage)];
  return { title: labels.sealSlogan, subtitle: labels.title, footer: labels.sealSub };
}

function rgba(hex: string, alpha: number): string {
  const [r, g, b] = hexToRgb(hex);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

function intersect(a: LayoutBox, b: LayoutBox): LayoutBox {
  const x = Math.max(a.x, b.x);
  const y = Math.max(a.y, b.y);
  const right = Math.min(a.x + a.w, b.x + b.w);
  const bottom = Math.min(a.y + a.h, b.y + b.h);
  return { x, y, w: Math.max(0, right - x), h: Math.max(0, bottom - y) };
}

/** Pad a box on every side, clamped to the canvas rect. */
function paddedInside(box: LayoutBox, pad: number, canvas: LayoutBox): LayoutBox {
  return intersect(
    { x: box.x - pad, y: box.y - pad, w: box.w + pad * 2, h: box.h + pad * 2 },
    canvas,
  );
}

/** Per-entry colour tokens, taken from the existing mood palette (cardThemeV3). */
function entryTokens(entry: PosterEntry) {
  const { vars, backdrop } = resolveCardVars(entry.genre, entry.mood);
  return {
    text: vars["--text"],
    sub: vars["--sub"],
    accent: vars["--accent"],
    base: backdrop || "#0b0b10",
  };
}

const SCRIM_PAD = 16;

/** A scrim + (non-empty) text command pair for one text region. */
function scrimAndText(
  region: PosterRegion,
  lines: string[],
  tokens: { base: string; text: string; sub: string; accent: string },
  font: FontToken,
  align: TextAlign,
  colour: string,
  canvas: LayoutBox,
  size?: number,
): DrawCommand[] {
  if (lines.length === 0) return [];
  const scrimBox = paddedInside(region.box, SCRIM_PAD, canvas);
  const text: DrawCommand = { kind: "text", lines, box: region.box, font, align, colour };
  if (size !== undefined) text.size = size;
  return [
    {
      kind: "gradientScrim",
      box: scrimBox,
      from: rgba(tokens.base, 0.86),
      to: rgba(tokens.base, 0),
      direction: "to-top",
    },
    text,
  ];
}

/** Optional measured-width line breaking (A3); absent → character budget. */
type BoundMeasure = (text: string) => number;

function textLines(
  region: PosterRegion,
  value: string | null | undefined,
  measure?: BoundMeasure,
): string[] {
  const budget = region.textBudget;
  if (!budget) return [];
  return truncateToBudget(typeof value === "string" ? value : "", budget, measure).lines;
}

/** Per-role font size + measurer, resolved once per plan build. */
type TextMetrics = {
  sizeFor: (font: FontToken) => number | undefined;
  measureFor: (font: FontToken) => BoundMeasure | undefined;
  /** A3 — ordinals and the 44 px song size belong to the portal grid only. */
  portal: boolean;
};

const ORDINALS = ["I", "II", "III", "IV", "V", "VI", "VII", "VIII"] as const;

function ordinalFor(cardIndex: number): string {
  return ORDINALS[cardIndex] ?? String(cardIndex + 1);
}

function entryCommands(
  regions: PosterRegion[],
  entry: PosterEntry,
  tokens: { base: string; text: string; sub: string; accent: string },
  asset: BackdropAsset | null,
  canvas: LayoutBox,
  metrics: TextMetrics,
): DrawCommand[] {
  const backdrop = regions.find((r) => r.role === "entry-backdrop");
  const commands: DrawCommand[] = [];

  // Solid base first — if the image fails to load the poster is still painted.
  if (backdrop) commands.push({ kind: "rect", box: backdrop.box, fill: tokens.base });
  // A3 — a stage without a song has no era/genre claim, so it gets no artwork at
  // all (the resolver's default fallback would paint the same stock image eight
  // times and imply data the listener never gave).
  const hasArtwork = asset !== null && entry.track !== null;
  // A3 — a portal without artwork keeps a hairline frame so the grid stays legible.
  if (backdrop && metrics.portal && !hasArtwork) {
    commands.push(...slotEdges(backdrop.box, tokens));
  }
  if (backdrop && hasArtwork) {
    commands.push({
      kind: "image",
      src: asset.src,
      box: backdrop.box,
      fit: "cover",
      focal: asset.focal ?? { x: 0.5, y: 0.5 },
    });
  }

  // A3 — the stage title is REAL card data, so it is drawn even without a song.
  const stage = regions.find((r) => r.role === "entry-stage");
  if (stage) {
    commands.push(
      ...scrimAndText(
        stage,
        textLines(stage, entry.stageTitle, metrics.measureFor("label")),
        tokens,
        "label",
        "left",
        tokens.accent,
        canvas,
        metrics.sizeFor("label"),
      ),
    );
  }

  // A3 — portal ordinal (I..VIII), derived from the card position.
  if (backdrop && metrics.portal) {
    const chip: LayoutBox = {
      x: backdrop.box.x + 12,
      y: backdrop.box.y + 12,
      w: 62,
      h: 40,
    };
    commands.push({ kind: "rect", box: chip, fill: rgba(tokens.base, 0.62) });
    commands.push({
      kind: "text",
      lines: [ordinalFor(entry.cardIndex)],
      box: { ...chip, x: chip.x + 10, w: chip.w - 10 },
      font: "label",
      align: "left",
      colour: tokens.accent,
      size: POSTER_ORDINAL_FONT_PX,
    });
  }

  // A3 — song / artist / year exist ONLY when the model carries real data.
  const song = regions.find((r) => r.role === "entry-song");
  if (song && entry.track) {
    commands.push(
      ...scrimAndText(
        song,
        textLines(song, entry.track.title, metrics.measureFor("title")),
        tokens,
        "title",
        "left",
        tokens.text,
        canvas,
        metrics.sizeFor("title"),
      ),
    );
  }

  const artist = regions.find((r) => r.role === "entry-artist");
  if (artist && entry.track) {
    commands.push(
      ...scrimAndText(
        artist,
        textLines(artist, entry.track.artist, metrics.measureFor("body")),
        tokens,
        "body",
        "left",
        tokens.sub,
        canvas,
        metrics.sizeFor("body"),
      ),
    );
  }

  const year = regions.find((r) => r.role === "entry-year");
  if (year && entry.releaseYear !== null) {
    commands.push(
      ...scrimAndText(
        year,
        textLines(year, String(entry.releaseYear), metrics.measureFor("label")),
        tokens,
        "label",
        "left",
        tokens.sub,
        canvas,
        metrics.sizeFor("label"),
      ),
    );
  }

  const lore = regions.find((r) => r.role === "entry-lore");
  if (lore) {
    commands.push(
      ...scrimAndText(
        lore,
        textLines(lore, entry.loreLine, metrics.measureFor("lore")),
        tokens,
        "lore",
        "left",
        tokens.sub,
        canvas,
        metrics.sizeFor("lore"),
      ),
    );
  }

  // A deterministic separator under each entry (uses the entry accent).
  // Portal mode omits it: the text band starts exactly at the image bottom, so a
  // rule there would sit on the stage label. The portal frame carries the accent.
  if (backdrop && !metrics.portal) {
    commands.push({
      kind: "line",
      box: { x: backdrop.box.x, y: backdrop.box.y + backdrop.box.h + 6, w: backdrop.box.w, h: 2 },
      colour: tokens.accent,
      width: 2,
    });
  }
  return commands;
}

function frameCommands(
  regions: PosterRegion[],
  frame: PosterFrameText,
  tokens: { base: string; text: string; sub: string; accent: string },
  canvas: LayoutBox,
): DrawCommand[] {
  const commands: DrawCommand[] = [];
  const title = regions.find((r) => r.role === "title");
  if (title) {
    commands.push(
      ...scrimAndText(
        title,
        textLines(title, frame.title),
        tokens,
        "display",
        "center",
        tokens.text,
        canvas,
      ),
    );
  }
  const subtitle = regions.find((r) => r.role === "subtitle");
  if (subtitle) {
    commands.push(
      ...scrimAndText(
        subtitle,
        textLines(subtitle, frame.subtitle),
        tokens,
        "body",
        "center",
        tokens.sub,
        canvas,
      ),
    );
  }
  const footer = regions.find((r) => r.role === "footer");
  if (footer) {
    commands.push({
      kind: "line",
      box: { x: footer.box.x, y: footer.box.y - 12, w: footer.box.w, h: 2 },
      colour: tokens.accent,
      width: 2,
    });
    commands.push(
      ...scrimAndText(
        footer,
        textLines(footer, frame.footer),
        tokens,
        "label",
        "center",
        tokens.sub,
        canvas,
      ),
    );
  }
  return commands;
}

/** Global frame tokens: from the first entry's palette, else a neutral mood. */
function frameTokens(entries: PosterEntry[]) {
  // A3 — a stage without a song must not strip the poster of its accent, so the
  // global palette comes from the first entry that actually has a track.
  const withTrack = entries.find((e) => e.track !== null);
  return entryTokens(withTrack ?? entries[0] ?? emptyNeutralEntry());
}

function emptyNeutralEntry(): PosterEntry {
  return {
    cardIndex: 0,
    stageTitle: "",
    track: { provider: "manual", providerId: "", title: "", artist: "" },
    releaseYear: null,
    period: null,
    mood: null,
    genre: null,
    decade: null,
    loreLine: null,
    userNote: null,
    noteForProvider: false,
  };
}

export type PosterDrawOptions = {
  /**
   * A1 — opt-in texture layers (paper under the art, vignette over it).
   * Off by default so the pre-A1 command stream stays byte-identical.
   */
  textures?: boolean;
  /**
   * A2 — opt-in frame. Off by default for the same reason as textures: the
   * pre-A1 baseline stays byte-identical until the surface is approved.
   */
  frame?: boolean;
  /**
   * A3 — real font metrics. When provided, text is wrapped by measured width
   * (word boundaries, grapheme-safe ellipsis) instead of the character budget.
   * Absent (the default) keeps the pre-A3 character-budget behaviour, so the
   * A0 golden plan stays byte-identical.
   */
  measureText?: MeasureText;
};

/** Injected measurer: returns the rendered width of `text` in `font` at `sizePx`. */
export type MeasureText = (text: string, font: FontToken, sizePx: number) => number;

/** Texture strengths. Kept in the plan (not the canvas) so it is the single source. */
export const POSTER_TEXTURE_OPACITY = { paper: 0.05, vignette: 0.32 } as const;

/** Frame geometry tokens (canvas px at 2048×3072). */
export const POSTER_FRAME_INSET = 14;
export const POSTER_FRAME_WIDTH = 3;
/** The frame sits OUTSIDE the safe area, in the margin band, so it never
 *  crosses text. `MARGIN` in the layout is 120, so 60 keeps a 60px gap. */
export const POSTER_FRAME_OFFSET = 60;

/** Frame box: the safe area expanded into the margin. */
export function frameBoxFor(safeArea: LayoutBox): LayoutBox {
  return {
    x: safeArea.x - POSTER_FRAME_OFFSET,
    y: safeArea.y - POSTER_FRAME_OFFSET,
    w: safeArea.w + POSTER_FRAME_OFFSET * 2,
    h: safeArea.h + POSTER_FRAME_OFFSET * 2,
  };
}

/** Arch radius is capped by the margin band, so the curve never reaches the title. */
export function frameRadiusFor(box: LayoutBox): number {
  return Math.min(box.w / 2, POSTER_FRAME_OFFSET * 0.9);
}

/**
 * Deterministic frame per layout variant: an arch for the sparse/empty states,
 * a double rule for the editorial two-column, corner marks for the dense grid.
 */
export function frameStyleFor(variant: PosterLayoutVariant): PosterFrameStyle {
  if (variant === "compact-grid") return "corner-marks";
  if (variant === "empty-state" || variant === "large-stacked") return "arch";
  return "double-rule";
}

/** A3 — hairline edges that read as "reserved slot" rather than a filled card. */
function slotEdges(
  box: LayoutBox,
  tokens: { base: string; text: string; sub: string; accent: string },
): DrawCommand[] {
  const edge = rgba(tokens.accent, 0.3);
  const t = 2;
  return [
    { kind: "line", box: { x: box.x, y: box.y, w: box.w, h: t }, colour: edge, width: t },
    {
      kind: "line",
      box: { x: box.x, y: box.y + box.h - t, w: box.w, h: t },
      colour: edge,
      width: t,
    },
    { kind: "line", box: { x: box.x, y: box.y, w: t, h: box.h }, colour: edge, width: t },
    {
      kind: "line",
      box: { x: box.x + box.w - t, y: box.y, w: t, h: box.h },
      colour: edge,
      width: t,
    },
  ];
}

/** A3 — quiet chrome for a stage slot with no LifeCard entry (never any text). */
function emptySlotChrome(
  box: LayoutBox,
  tokens: { base: string; text: string; sub: string; accent: string },
): DrawCommand[] {
  return [{ kind: "rect", box, fill: rgba(tokens.base, 0.35) }, ...slotEdges(box, tokens)];
}

/**
 * Build the deterministic draw plan. Geometry comes from `layout`; text from the
 * model; backdrops from the injected `assets`. Never reads `userNote`.
 */
export function buildPosterDrawPlan(
  layout: PosterLayout,
  model: LifePosterModel | ProviderSafeLifePosterModel,
  assets: PosterAssets,
  options: PosterDrawOptions = {},
): PosterDrawPlan {
  const canvas: LayoutBox = { x: 0, y: 0, w: layout.canvas.width, h: layout.canvas.height };
  const entries = model.entries as PosterEntry[];
  const globalTokens = frameTokens(entries);
  const frame = buildPosterFrameText(model);
  const portal = layout.variant === "portal-grid";
  const metrics: TextMetrics = {
    portal,
    sizeFor: (font) => {
      if (!portal) return undefined;
      const portalSize = fontPxFor(font, "portal");
      return portalSize === fontPxFor(font) ? undefined : portalSize;
    },
    measureFor: (font) => {
      const measure = options.measureText;
      if (!measure) return undefined;
      const size = fontPxFor(font, portal ? "portal" : "default");
      return (text: string) => measure(text, font, size);
    },
  };

  const commands: DrawCommand[] = [
    // Full-canvas base fill: the poster is never blank, even with zero entries.
    { kind: "rect", box: canvas, fill: globalTokens.base },
  ];

  // A1 — paper tooth sits on the base wash, under every image and scrim.
  if (options.textures) {
    commands.push({
      kind: "texture",
      box: canvas,
      token: "paper",
      seed: textureSeed(model.id, "paper"),
      opacity: POSTER_TEXTURE_OPACITY.paper,
    });
  }

  // A3 — empty stage slots get quiet chrome so the grid reads as eight periods
  // even when nothing was answered. No text: there is no card to describe.
  const filled = new Set(entries.map((e) => e.cardIndex));
  for (const slot of layout.regions) {
    if (slot.role !== "portal-slot" || slot.slotIndex === undefined) continue;
    if (filled.has(slot.slotIndex)) continue;
    commands.push(...emptySlotChrome(slot.box, globalTokens));
  }

  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    const regions = layout.regions.filter((r) => r.entryIndex === i);
    commands.push(
      ...entryCommands(
        regions,
        entry,
        entryTokens(entry),
        assets.backdropFor(entry),
        canvas,
        metrics,
      ),
    );
  }

  // A1 — vignette darkens the edges above the art but under the frame text.
  if (options.textures) {
    commands.push({
      kind: "texture",
      box: canvas,
      token: "vignette",
      seed: textureSeed(model.id, "vignette"),
      opacity: POSTER_TEXTURE_OPACITY.vignette,
    });
  }

  // A2 — frame hugs the margin band, under the frame text.
  if (options.frame) {
    const box = frameBoxFor(layout.safeArea);
    commands.push({
      kind: "frame",
      box,
      style: frameStyleFor(layout.variant),
      colour: globalTokens.accent,
      width: POSTER_FRAME_WIDTH,
      inset: POSTER_FRAME_INSET,
      radius: frameRadiusFor(box),
    });
  }

  commands.push(...frameCommands(layout.regions, frame, globalTokens, canvas));

  return {
    version: POSTER_DRAW_PLAN_VERSION,
    layoutId: layout.layoutId,
    canvas: { width: layout.canvas.width, height: layout.canvas.height },
    commands,
  };
}
