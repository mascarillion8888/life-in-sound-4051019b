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
import {
  isPosterModelV3,
  type LifePosterModel,
  type LifePosterModelV3,
  type PosterEntry,
  type PosterStageV3,
  type PosterTrackV3,
  type ProviderSafeLifePosterModel,
} from "./posterModel";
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
/** V3 multi-encounter draw plan. */
export const POSTER_DRAW_PLAN_VERSION_V3 = "draw-v3";
/** P5 integrated cinematic draw plan. */
export const POSTER_DRAW_PLAN_VERSION_P5 = "draw-p5";

/** P5 structural palette: deep ink, gold/bronze rules, warm editorial text. */
export const P5_COLORS = {
  ink: "#06050a",
  deep: "#17100b",
  gold: "#c9a45c",
  bronze: "#8a6a35",
  cream: "#f4e8d2",
  muted: "#b9a98d",
} as const;

/** A2 — frame vocabulary. */
export type PosterFrameStyle = "double-rule" | "arch" | "corner-marks";

/** Text alignment token. */
export type TextAlign = "left" | "center" | "right";

/** Scrim gradient direction (dark→transparent). */
export type ScrimDirection = "to-top" | "to-bottom";

/** One segment of a stroked/filled vector path. */
export type PathSegment =
  | { kind: "move"; x: number; y: number }
  | { kind: "line"; x: number; y: number }
  | { kind: "quadratic"; cx: number; cy: number; x: number; y: number }
  | { kind: "bezier"; c1x: number; c1y: number; c2x: number; c2y: number; x: number; y: number };

/** One ordered draw instruction. */
export type DrawCommand =
  | { kind: "rect"; box: LayoutBox; fill: string }
  | {
      kind: "linearGradient";
      box: LayoutBox;
      from: string;
      to: string;
      direction: ScrimDirection;
    }
  | {
      kind: "radialGradient";
      box: LayoutBox;
      center: { x: number; y: number };
      radius: number;
      from: string;
      to: string;
    }
  | {
      kind: "path";
      segments: PathSegment[];
      stroke?: string;
      fill?: string;
      width: number;
      opacity?: number;
    }
  | {
      kind: "circle";
      cx: number;
      cy: number;
      r: number;
      stroke?: string;
      fill?: string;
      width: number;
      opacity?: number;
    }
  | {
      kind: "image";
      src: string;
      box: LayoutBox;
      fit: "cover";
      focal: { x: number; y: number };
      /** P5 medallions clip the image; absent keeps the legacy rectangle. */
      shape?: "rect" | "circle";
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
  /** V3 — backdrop for a whole stage, resolved from its first track with a known year. */
  backdropForStage?: (stage: PosterStageV3) => BackdropAsset | null;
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
  if (variant === "compact-grid" || variant === "stage-grid") return "corner-marks";
  if (variant === "p5-main") return "double-rule";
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

function v3TrackTokens(track: PosterTrackV3 | null) {
  return entryTokens({
    ...emptyNeutralEntry(),
    genre: track?.genre ?? null,
    mood: track?.mood ?? null,
  });
}

function v3StageTracks(stage: PosterStageV3): PosterTrackV3[] {
  return stage.encounters.flatMap((encounter) => encounter.tracks);
}

function v3StageHasKnownYear(stage: PosterStageV3): boolean {
  return v3StageTracks(stage).some((track) => track.releaseYear !== null);
}

function v3AgeLabel(age: PosterStageV3["encounters"][number]["age"]): string | null {
  if (age.kind === "exact") return `Age ${age.value}`;
  if (age.kind === "range") return `Ages ${age.from}–${age.to}`;
  return null;
}

/** V3 draw plan: every stage, every encounter and every track gets a command. */
export function buildPosterDrawPlanV3(
  layout: PosterLayout,
  model: LifePosterModelV3,
  assets: PosterAssets,
  options: PosterDrawOptions = {},
): PosterDrawPlan {
  const canvas: LayoutBox = { x: 0, y: 0, w: layout.canvas.width, h: layout.canvas.height };
  const firstTrack = model.stages.flatMap(v3StageTracks)[0] ?? null;
  const globalTokens = v3TrackTokens(firstTrack);
  const frame = buildPosterFrameText(model);
  const measureFor = (font: FontToken): BoundMeasure | undefined => {
    const measure = options.measureText;
    if (!measure) return undefined;
    return (text: string) => measure(text, font, fontPxFor(font));
  };

  const commands: DrawCommand[] = [{ kind: "rect", box: canvas, fill: globalTokens.base }];
  if (options.textures) {
    commands.push({
      kind: "texture",
      box: canvas,
      token: "paper",
      seed: textureSeed(model.id, "paper"),
      opacity: POSTER_TEXTURE_OPACITY.paper,
    });
  }

  for (let stageIndex = 0; stageIndex < model.stages.length; stageIndex++) {
    const stage = model.stages[stageIndex];
    const regions = layout.regions.filter((region) => region.stageIndex === stageIndex);
    const tokens = v3TrackTokens(v3StageTracks(stage)[0] ?? null);
    const panel = regions.find((region) => region.role === "stage-panel");
    if (panel) {
      commands.push({ kind: "rect", box: panel.box, fill: tokens.base });
      const asset =
        v3StageHasKnownYear(stage) && assets.backdropForStage
          ? assets.backdropForStage(stage)
          : null;
      if (asset) {
        commands.push({
          kind: "image",
          src: asset.src,
          box: panel.box,
          fit: "cover",
          focal: asset.focal ?? { x: 0.5, y: 0.5 },
        });
      }
    }

    for (const region of regions) {
      if (region.role === "stage-panel") continue;
      if (region.role === "stage-title") {
        commands.push(
          ...scrimAndText(
            region,
            textLines(region, stage.stageTitle, measureFor("label")),
            tokens,
            "label",
            "left",
            tokens.accent,
            canvas,
          ),
        );
        continue;
      }
      if (region.role === "stage-lore") {
        if (stage.loreLine) {
          commands.push(
            ...scrimAndText(
              region,
              textLines(region, stage.loreLine, measureFor("lore")),
              tokens,
              "lore",
              "left",
              tokens.sub,
              canvas,
            ),
          );
        }
        continue;
      }

      const encounter =
        region.encounterIndex === undefined ? undefined : stage.encounters[region.encounterIndex];
      if (!encounter) continue;
      if (region.role === "encounter-age") {
        const label = v3AgeLabel(encounter.age);
        if (label) {
          commands.push(
            ...scrimAndText(
              region,
              textLines(region, label, measureFor("label")),
              tokens,
              "label",
              "left",
              tokens.accent,
              canvas,
            ),
          );
        }
        continue;
      }
      if (region.role === "encounter-story") {
        if (encounter.story) {
          commands.push(
            ...scrimAndText(
              region,
              textLines(region, encounter.story, measureFor("lore")),
              tokens,
              "lore",
              "left",
              tokens.text,
              canvas,
            ),
          );
        }
        continue;
      }
      if (region.role === "encounter-emotion") {
        if (encounter.emotion) {
          commands.push(
            ...scrimAndText(
              region,
              textLines(region, encounter.emotion, measureFor("lore")),
              tokens,
              "lore",
              "left",
              tokens.sub,
              canvas,
            ),
          );
        }
        continue;
      }

      const track =
        region.trackIndex === undefined ? undefined : encounter.tracks[region.trackIndex];
      if (!track) continue;
      if (region.role === "track-artwork") {
        if (track.artworkUrl) {
          commands.push({
            kind: "image",
            src: track.artworkUrl,
            box: region.box,
            fit: "cover",
            focal: { x: 0.5, y: 0.5 },
          });
        }
        continue;
      }
      if (region.role === "track-title") {
        if (track.title) {
          commands.push(
            ...scrimAndText(
              region,
              textLines(region, track.title, measureFor("title")),
              tokens,
              "title",
              "left",
              tokens.text,
              canvas,
            ),
          );
        }
        continue;
      }
      if (region.role === "track-artist") {
        if (track.artist) {
          commands.push(
            ...scrimAndText(
              region,
              textLines(region, track.artist, measureFor("body")),
              tokens,
              "body",
              "left",
              tokens.sub,
              canvas,
            ),
          );
        }
        continue;
      }
      if (region.role === "track-year") {
        if (track.releaseYear !== null) {
          commands.push(
            ...scrimAndText(
              region,
              textLines(region, String(track.releaseYear), measureFor("label")),
              tokens,
              "label",
              "left",
              tokens.sub,
              canvas,
            ),
          );
        }
        continue;
      }
      if (region.role === "track-period") {
        if (track.period) {
          commands.push(
            ...scrimAndText(
              region,
              textLines(region, track.period, measureFor("label")),
              tokens,
              "label",
              "left",
              tokens.sub,
              canvas,
            ),
          );
        }
      }
    }
  }

  if (options.textures) {
    commands.push({
      kind: "texture",
      box: canvas,
      token: "vignette",
      seed: textureSeed(model.id, "vignette"),
      opacity: POSTER_TEXTURE_OPACITY.vignette,
    });
  }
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
    version: POSTER_DRAW_PLAN_VERSION_V3,
    layoutId: layout.layoutId,
    canvas: { width: layout.canvas.width, height: layout.canvas.height },
    commands,
  };
}

function p5Text(
  region: PosterRegion,
  value: string | null | undefined,
  tokens: { base: string; text: string; sub: string; accent: string },
  font: FontToken,
  colour: string,
  size: number,
  measure?: BoundMeasure,
): DrawCommand[] {
  return scrimAndText(
    region,
    textLines(region, value, measure),
    tokens,
    font,
    "left",
    colour,
    { x: 0, y: 0, w: 2048, h: 3072 },
    size,
  );
}

function p5StageTrack(stage: PosterStageV3, region: PosterRegion): PosterTrackV3 | undefined {
  const encounter =
    region.encounterIndex === undefined ? undefined : stage.encounters[region.encounterIndex];
  return region.trackIndex === undefined ? undefined : encounter?.tracks[region.trackIndex];
}

/** P5 draw plan: one cinematic life-tree composition. */
export function buildPosterDrawPlanP5(
  layout: PosterLayout,
  model: LifePosterModelV3,
  assets: PosterAssets,
  options: PosterDrawOptions = {},
): PosterDrawPlan {
  const canvas: LayoutBox = { x: 0, y: 0, w: layout.canvas.width, h: layout.canvas.height };
  const width = layout.canvas.width;
  const height = layout.canvas.height;
  const footer = layout.regions.find((region) => region.role === "footer");
  const footerY = footer?.box.y ?? height - 270;
  const allTracks = model.stages.flatMap(v3StageTracks);
  const globalTokens = v3TrackTokens(allTracks[0] ?? null);
  const frameTokens = {
    base: P5_COLORS.ink,
    text: P5_COLORS.cream,
    sub: P5_COLORS.muted,
    accent: P5_COLORS.gold,
  };
  const measureAt = (font: FontToken, size: number): BoundMeasure | undefined => {
    const measure = options.measureText;
    if (!measure) return undefined;
    return (text: string) => measure(text, font, size);
  };
  const commands: DrawCommand[] = [
    {
      kind: "linearGradient",
      box: canvas,
      from: P5_COLORS.ink,
      to: P5_COLORS.deep,
      direction: "to-bottom",
    },
  ];

  // A real backdrop is used only when the stage has a known release year.
  const heroStage = model.stages.find(v3StageHasKnownYear);
  const heroAsset =
    heroStage && assets.backdropForStage ? assets.backdropForStage(heroStage) : null;
  if (heroAsset) {
    commands.push({
      kind: "image",
      src: heroAsset.src,
      box: { x: 0, y: 0, w: width, h: Math.floor(height * 0.58) },
      fit: "cover",
      focal: heroAsset.focal ?? { x: 0.5, y: 0.5 },
    });
  }
  commands.push({
    kind: "linearGradient",
    box: canvas,
    from: "rgba(6,5,10,0.10)",
    to: "rgba(6,5,10,0.98)",
    direction: "to-bottom",
  });
  commands.push({
    kind: "radialGradient",
    box: canvas,
    center: { x: width / 2, y: 680 },
    radius: 760,
    from: "rgba(201,164,92,0.18)",
    to: "rgba(201,164,92,0)",
  });

  if (options.textures) {
    commands.push({
      kind: "texture",
      box: canvas,
      token: "paper",
      seed: textureSeed(model.id, "paper"),
      opacity: POSTER_TEXTURE_OPACITY.paper,
    });
  }

  const core = layout.regions.find((region) => region.role === "p5-core");
  const trunk = layout.regions.find((region) => region.role === "p5-trunk");
  const spineX = trunk ? trunk.box.x + trunk.box.w / 2 : 200;
  const spineTop = trunk ? trunk.box.y : 860;
  const spineBottom = trunk ? trunk.box.y + trunk.box.h : footerY - 52;

  // Trunk and roots — the "life tree" spine.
  commands.push({
    kind: "path",
    segments: [
      { kind: "move", x: spineX, y: spineBottom },
      {
        kind: "bezier",
        c1x: spineX - 18,
        c1y: spineBottom - 180,
        c2x: spineX + 14,
        c2y: spineTop + 180,
        x: spineX,
        y: spineTop,
      },
    ],
    stroke: P5_COLORS.gold,
    width: 3,
    opacity: 0.68,
  });
  for (const dx of [-420, -260, -130, 130, 260, 420]) {
    commands.push({
      kind: "path",
      segments: [
        { kind: "move", x: spineX, y: spineBottom },
        {
          kind: "bezier",
          c1x: spineX + dx * 0.25,
          c1y: spineBottom + 40,
          c2x: spineX + dx * 0.72,
          c2y: footerY + 64,
          x: spineX + dx,
          y: footerY + 92,
        },
      ],
      stroke: P5_COLORS.bronze,
      width: 2,
      opacity: 0.34,
    });
  }

  // The central medallion feeds the left-edge trunk.
  if (core) {
    commands.push({
      kind: "path",
      segments: [
        { kind: "move", x: core.box.x, y: core.box.y + core.box.h / 2 },
        {
          kind: "bezier",
          c1x: core.box.x - 220,
          c1y: core.box.y + core.box.h / 2,
          c2x: spineX + 160,
          c2y: spineTop + 40,
          x: spineX,
          y: spineTop,
        },
      ],
      stroke: P5_COLORS.gold,
      width: 2,
      opacity: 0.55,
    });
  }

  // Branches to every stage band.
  for (let stageIndex = 0; stageIndex < model.stages.length; stageIndex++) {
    const node = layout.regions.find(
      (region) => region.role === "p5-node" && region.stageIndex === stageIndex,
    );
    if (!node) continue;
    const endX = node.box.x;
    const endY = node.box.y + Math.min(node.box.h / 2, 70);
    commands.push({
      kind: "path",
      segments: [
        { kind: "move", x: spineX, y: endY },
        {
          kind: "quadratic",
          cx: spineX + (endX - spineX) * 0.5,
          cy: endY - 18,
          x: endX,
          y: endY,
        },
      ],
      stroke: P5_COLORS.gold,
      width: 2,
      opacity: 0.52,
    });
    commands.push({
      kind: "circle",
      cx: endX,
      cy: endY,
      r: 4,
      fill: P5_COLORS.gold,
      width: 0,
      opacity: 0.9,
    });
  }

  // Central medallion — real artwork when available, otherwise a gold tree glyph.
  if (core) {
    const cx = core.box.x + core.box.w / 2;
    const cy = core.box.y + core.box.h / 2;
    const r = core.box.w / 2;
    commands.push({
      kind: "circle",
      cx,
      cy,
      r: r + 8,
      fill: "rgba(6,5,10,0.72)",
      stroke: P5_COLORS.gold,
      width: 3,
      opacity: 0.95,
    });
    commands.push({
      kind: "circle",
      cx,
      cy,
      r: r - 4,
      stroke: globalTokens.accent,
      width: 1,
      opacity: 0.7,
    });
    const coreTrack = allTracks.find((track) => Boolean(track.artworkUrl));
    if (coreTrack?.artworkUrl) {
      commands.push({
        kind: "image",
        src: coreTrack.artworkUrl,
        box: {
          x: core.box.x + 18,
          y: core.box.y + 18,
          w: core.box.w - 36,
          h: core.box.h - 36,
        },
        fit: "cover",
        focal: { x: 0.5, y: 0.5 },
        shape: "circle",
      });
    } else {
      commands.push({
        kind: "path",
        segments: [
          { kind: "move", x: cx, y: cy + 92 },
          { kind: "line", x: cx, y: cy - 58 },
          { kind: "move", x: cx, y: cy - 12 },
          { kind: "quadratic", cx: cx - 46, cy: cy - 46, x: cx - 84, y: cy - 82 },
          { kind: "move", x: cx, y: cy + 12 },
          { kind: "quadratic", cx: cx + 48, cy: cy - 22, x: cx + 88, y: cy - 62 },
        ],
        stroke: P5_COLORS.gold,
        width: 3,
        opacity: 0.82,
      });
      commands.push({
        kind: "circle",
        cx,
        cy: cy - 58,
        r: 5,
        fill: P5_COLORS.gold,
        width: 0,
      });
    }
  }

  // Editorial stage blocks.
  for (let stageIndex = 0; stageIndex < model.stages.length; stageIndex++) {
    const stage = model.stages[stageIndex];
    const regions = layout.regions.filter((region) => region.stageIndex === stageIndex);
    const tokens = v3TrackTokens(v3StageTracks(stage)[0] ?? null);
    const node = regions.find((region) => region.role === "p5-node");
    const title = regions.find((region) => region.role === "p5-stage-title");
    if (node) {
      commands.push({
        kind: "line",
        box: { x: node.box.x, y: node.box.y + 1, w: node.box.w, h: 2 },
        colour: P5_COLORS.bronze,
        width: 2,
      });
      commands.push({
        kind: "line",
        box: { x: node.box.x, y: node.box.y + 3, w: Math.min(96, node.box.w), h: 3 },
        colour: tokens.accent,
        width: 3,
      });
    }
    if (title) {
      commands.push(
        ...p5Text(
          title,
          stage.stageTitle,
          tokens,
          "label",
          P5_COLORS.gold,
          28,
          measureAt("label", 28),
        ),
      );
    }

    for (const region of regions) {
      if (region.role === "p5-node" || region.role === "p5-stage-title") continue;
      if (region.role === "p5-artwork") {
        const track = p5StageTrack(stage, region);
        if (!track) continue;
        const cx = region.box.x + region.box.w / 2;
        const cy = region.box.y + region.box.h / 2;
        const r = Math.min(region.box.w, region.box.h) / 2;
        commands.push({
          kind: "circle",
          cx,
          cy,
          r,
          fill: "rgba(6,5,10,0.75)",
          stroke: P5_COLORS.gold,
          width: 2,
        });
        commands.push({
          kind: "circle",
          cx,
          cy,
          r: r + 3,
          stroke: tokens.accent,
          width: 1,
          opacity: 0.62,
        });
        if (track.artworkUrl) {
          commands.push({
            kind: "image",
            src: track.artworkUrl,
            box: {
              x: region.box.x + 3,
              y: region.box.y + 3,
              w: Math.max(1, region.box.w - 6),
              h: Math.max(1, region.box.h - 6),
            },
            fit: "cover",
            focal: { x: 0.5, y: 0.5 },
            shape: "circle",
          });
        }
        continue;
      }
      if (region.role === "p5-lore-label") {
        commands.push(
          ...p5Text(
            region,
            "AI LORE",
            tokens,
            "label",
            P5_COLORS.bronze,
            14,
            measureAt("label", 14),
          ),
        );
        continue;
      }
      if (region.role === "p5-lore") {
        if (stage.loreLine) {
          commands.push(
            ...p5Text(
              region,
              stage.loreLine,
              tokens,
              "lore",
              P5_COLORS.muted,
              16,
              measureAt("lore", 16),
            ),
          );
        }
        continue;
      }

      const encounter =
        region.encounterIndex === undefined ? undefined : stage.encounters[region.encounterIndex];
      if (!encounter) continue;
      if (region.role === "p5-age") {
        const label = v3AgeLabel(encounter.age);
        if (label) {
          commands.push(
            ...p5Text(region, label, tokens, "label", P5_COLORS.bronze, 17, measureAt("label", 17)),
          );
        }
        continue;
      }
      if (region.role === "p5-story") {
        if (encounter.story) {
          commands.push(
            ...p5Text(
              region,
              encounter.story,
              tokens,
              "lore",
              P5_COLORS.cream,
              18,
              measureAt("lore", 18),
            ),
          );
        }
        continue;
      }
      if (region.role === "p5-emotion") {
        if (encounter.emotion) {
          commands.push(
            ...p5Text(
              region,
              encounter.emotion,
              tokens,
              "lore",
              P5_COLORS.muted,
              16,
              measureAt("lore", 16),
            ),
          );
        }
        continue;
      }

      const track = p5StageTrack(stage, region);
      if (!track) continue;
      if (region.role === "p5-track-title") {
        if (track.title) {
          commands.push(
            ...p5Text(
              region,
              track.title,
              tokens,
              "title",
              P5_COLORS.cream,
              22,
              measureAt("title", 22),
            ),
          );
        }
        continue;
      }
      if (region.role === "p5-track-artist") {
        if (track.artist) {
          commands.push(
            ...p5Text(
              region,
              track.artist,
              tokens,
              "body",
              P5_COLORS.muted,
              16,
              measureAt("body", 16),
            ),
          );
        }
        continue;
      }
      if (region.role === "p5-track-year") {
        if (track.releaseYear !== null) {
          commands.push(
            ...p5Text(
              region,
              String(track.releaseYear),
              tokens,
              "label",
              P5_COLORS.bronze,
              14,
              measureAt("label", 14),
            ),
          );
        }
        continue;
      }
      if (region.role === "p5-track-period") {
        if (track.period) {
          commands.push(
            ...p5Text(
              region,
              track.period,
              tokens,
              "label",
              P5_COLORS.muted,
              14,
              measureAt("label", 14),
            ),
          );
          commands.push({
            kind: "line",
            box: {
              x: region.box.x,
              y: region.box.y + region.box.h - 2,
              w: Math.min(72, region.box.w),
              h: 2,
            },
            colour: tokens.accent,
            width: 2,
          });
        }
      }
    }
  }

  if (options.textures) {
    commands.push({
      kind: "texture",
      box: canvas,
      token: "vignette",
      seed: textureSeed(model.id, "vignette"),
      opacity: POSTER_TEXTURE_OPACITY.vignette,
    });
  }
  if (options.frame) {
    const box = frameBoxFor(layout.safeArea);
    commands.push({
      kind: "frame",
      box,
      style: frameStyleFor(layout.variant),
      colour: P5_COLORS.gold,
      width: POSTER_FRAME_WIDTH,
      inset: POSTER_FRAME_INSET,
      radius: frameRadiusFor(box),
    });
  }
  commands.push(...frameCommands(layout.regions, buildPosterFrameText(model), frameTokens, canvas));

  return {
    version: POSTER_DRAW_PLAN_VERSION_P5,
    layoutId: layout.layoutId,
    canvas: { width: layout.canvas.width, height: layout.canvas.height },
    commands,
  };
}

/**
 * Build the deterministic draw plan. Geometry comes from `layout`; text from the
 * model; backdrops from the injected `assets`. Never reads `userNote`.
 */
export function buildPosterDrawPlan(
  layout: PosterLayout,
  model: LifePosterModel | ProviderSafeLifePosterModel | LifePosterModelV3,
  assets: PosterAssets,
  options: PosterDrawOptions = {},
): PosterDrawPlan {
  if (isPosterModelV3(model)) {
    if (layout.variant === "p5-main") return buildPosterDrawPlanP5(layout, model, assets, options);
    return buildPosterDrawPlanV3(layout, model, assets, options);
  }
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
