/**
 * Life Poster — deterministic LAYOUT CORE (task P0-2, docs/architecture/CINEMATIC_LIFE_POSTER.md §8.3).
 *
 * Pure functions only: no React, no canvas, no network, no LLM, no randomness,
 * no `Date`. The same `LifePosterModel` always produces byte-identical JSON
 * (stable key order) and the same `layoutId`. Geometry depends ONLY on the entry
 * count — never on text length, so a longer lore line can never move a box.
 *
 * COORDINATE CONVENTION (aligned with the existing renderers, not modified here):
 *   - `poeticPoster.ts` (2400×3600) and `MasterPosterCanvas` (1024×1536 logical,
 *     exported 2048×3072) both use a top-left origin, +x right, +y down.
 *   - We emit INTEGER canvas pixels on the 2048×3072 master (the approved size).
 *   - A uniform safe-area margin frames every region; nothing crosses it.
 *
 * The renderer (P0-3) owns fonts, colours and images — the layout only hands it
 * boxes plus, for text regions, a deterministic `textBudget` to truncate with.
 *
 * VARIANTS (chosen ONLY by entry count; region counts are asserted in the tests):
 *
 *   | entries | variant         | entry roles per entry                                   |
 *   | ------- | --------------- | ------------------------------------------------------- |
 *   | 0       | empty-state     | (none — title + footer only)                            |
 *   | 1–3     | large-stacked   | backdrop, stage, song, artist, year, [lore if any]      |
 *   | 4–8     | two-column      | backdrop, stage, song, artist, year, [lore if any]      |
 *   | 9+      | compact-grid    | backdrop, stage, song, artist, year, [lore if any]      |
 *
 *   Always present: exactly one `title`, one `subtitle`, one `footer`.
 *   `entry-backdrop` carries the mood/genre/decade of its entry (resolved by the
 *   renderer from the model); `entry-stage`/`entry-song`/`entry-artist`/`entry-year`
 *   are text; `entry-lore` appears ONLY when the entry HAS a lore line.
 *
 * LORE POLICY (documented, one rule): a missing/blank lore line OMITS the
 * `entry-lore` region entirely (consistent: it is never emitted). When a lore
 * region IS emitted its `textBudget.maxLines` reflects the variant's room.
 */
import { stableHash } from "../ai/personalityScoring";
import {
  isPosterModelV3,
  type LifePosterModel,
  type LifePosterModelV3,
  type PosterEntry,
  type PosterStageV3,
  type ProviderSafeLifePosterModel,
} from "./posterModel";

/** Layout version. Bumping it invalidates every layout cache entry. */
export const POSTER_LAYOUT_VERSION = "layout-v1";

/** Box in canvas pixels — integers, top-left origin (+x right, +y down). */
export type LayoutBox = { x: number; y: number; w: number; h: number };

/** A rectangle of the canvas the composition must stay inside. */
export type LayoutSafeArea = { x: number; y: number; w: number; h: number };

/** Region roles. The renderer decides fonts/colours/images for each. */
export type PosterRegionRole =
  | "title"
  | "subtitle"
  | "portal-slot"
  | "entry-backdrop"
  | "entry-stage"
  | "entry-song"
  | "entry-artist"
  | "entry-year"
  | "entry-lore"
  | "stage-panel"
  | "stage-title"
  | "stage-lore"
  | "encounter-age"
  | "encounter-story"
  | "encounter-emotion"
  | "track-artwork"
  | "track-title"
  | "track-artist"
  | "track-year"
  | "track-period"
  | "p5-core"
  | "p5-trunk"
  | "p5-node"
  | "p5-stage-title"
  | "p5-age"
  | "p5-story"
  | "p5-emotion"
  | "p5-track-title"
  | "p5-track-artist"
  | "p5-track-year"
  | "p5-track-period"
  | "p5-artwork"
  | "p5-lore-label"
  | "p5-lore"
  | "footer";

/** Deterministic truncation budget handed to the renderer for text regions. */
export type TextBudget = {
  maxLines: number;
  maxCharsPerLine: number;
  /** A3 — measured width cap (px). Used only when a measurer is supplied. */
  maxWidthPx?: number;
};

export type PosterRegion = {
  role: PosterRegionRole;
  box: LayoutBox;
  /** Index into `LifePosterModel.entries`, or null for title/subtitle/footer. */
  entryIndex: number | null;
  /** Present on text regions; absent on `entry-backdrop`. */
  textBudget?: TextBudget;
  /** A3 — stage position (0..7) for `portal-slot` regions only. */
  slotIndex?: number;
  /** V3 — stage position (0..7), encounter position, track position. */
  stageIndex?: number;
  encounterIndex?: number;
  trackIndex?: number;
  /** V3 — canonical encounter identity carried by the region. */
  encounterId?: string;
  /** V3 — canonical track identity (`provider:providerId`). */
  trackKey?: string;
};

export type PosterLayoutVariant =
  | "empty-state"
  | "large-stacked"
  | "two-column"
  | "compact-grid"
  | "portal-grid"
  | "stage-grid"
  | "p5-main";

export type PosterLayout = {
  version: string;
  layoutId: string;
  variant: PosterLayoutVariant;
  canvas: { width: number; height: number };
  safeArea: LayoutSafeArea;
  regions: PosterRegion[];
};

/** Margin framing the safe area on the master canvas. */
const MARGIN = 120;
/** Height of the top title block (title + subtitle). */
const HEADER_H = 360;
/** Height of the bottom footer strip. */
const FOOTER_H = 150;
/** Vertical gap between stacked regions. */
const GAP = 32;
/** Inset of a backdrop box relative to its chapter cell. */
const BACKDROP_INSET = 16;
/** Fraction of a chapter cell height given to the backdrop (text fills the rest). */
const BACKDROP_RATIO = 0.55;
/** Gap between the stacked text slots inside a chapter cell. */
const TEXT_GAP = 10;
/** Typical glyph width as a fraction of font size (for char budgeting only). */
const AVG_GLYPH_RATIO = 0.6;
/** Estimated font sizes (px) used ONLY to derive text budgets, never emitted. */
const FONT_ESTIMATE = {
  title: 140,
  subtitle: 56,
  stage: 44,
  song: 52,
  artist: 40,
  year: 38,
  lore: 34,
  footer: 30,
};

/** A3 — portal grid: 4 columns × 2 rows, eight fixed life stages. */
export const PORTAL_COLUMNS = 4;
export const PORTAL_ROWS = 2;
export const PORTAL_STAGE_COUNT = PORTAL_COLUMNS * PORTAL_ROWS;
/** Layout version for the portal variant (the default variant stays layout-v1). */
export const POSTER_LAYOUT_VERSION_PORTAL = "layout-v2";
/** V3 multi-encounter stage grid. */
export const POSTER_LAYOUT_VERSION_V3 = "layout-v3";
/** P5 integrated cinematic life-tree composition. */
export const POSTER_LAYOUT_VERSION_P5 = "layout-p5";
/** Slot weights: stage, song, artist, year, lore. The song gets room for 2 lines. */
const PORTAL_SLOT_WEIGHTS = [1, 2, 2, 1, 1] as const;
/** Portal budgets use the size the canvas actually draws (song 44, artist 38). */
const PORTAL_FONT_ESTIMATE = { ...FONT_ESTIMATE, song: 44, artist: 38 };

/** A3 — opt-in layout selection. Default "auto" keeps the pre-A3 behaviour. */
export type PosterLayoutOptions = {
  layout?: "auto" | "portal-grid" | "p5-main";
};

/** Layout input: the full model, its provider-safe projection, or the V3 model. */
export type PosterLayoutInput = LifePosterModel | ProviderSafeLifePosterModel | LifePosterModelV3;

/** Truncation result: the lines to draw plus whether anything was dropped. */
export type TruncatedText = { lines: string[]; truncated: boolean };

/** Grapheme-safe split (never splits an emoji or a combining mark). */
function splitGraphemes(value: string): string[] {
  if (typeof Intl !== "undefined" && typeof Intl.Segmenter === "function") {
    const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });
    return Array.from(segmenter.segment(value), (s) => s.segment);
  }
  return Array.from(value);
}

/** Split into words while keeping their trailing whitespace (lossless for trim tests). */
function splitWords(value: string): string[] {
  return value.split(/(\s+)/).filter((part) => part.length > 0);
}

/** Split a single over-long word into grapheme chunks of at most `limit`. */
function chunkWord(word: string, limit: number): string[] {
  const graphemes = splitGraphemes(word);
  const chunks: string[] = [];
  for (let i = 0; i < graphemes.length; i += limit) {
    chunks.push(graphemes.slice(i, i + limit).join(""));
  }
  return chunks;
}

/** Split an over-long word by measured width (grapheme safe). */
function chunkWordByMeasure(
  word: string,
  measure: (value: string) => number,
  maxWidth: number,
): string[] {
  const graphemes = splitGraphemes(word);
  const chunks: string[] = [];
  let current = "";
  for (const grapheme of graphemes) {
    const candidate = `${current}${grapheme}`;
    if (current.length > 0 && measure(candidate) > maxWidth) {
      chunks.push(current);
      current = grapheme;
    } else {
      current = candidate;
    }
  }
  if (current.length > 0) chunks.push(current);
  return chunks.length > 0 ? chunks : [word];
}

/** Trim graphemes from the end until `line…` fits the measured width. */
function ellipsizeToWidth(
  line: string,
  measure: (value: string) => number,
  maxWidth: number,
): string {
  const graphemes = splitGraphemes(line);
  let candidate = `${line}…`;
  while (graphemes.length > 0 && measure(candidate) > maxWidth) {
    graphemes.pop();
    candidate = `${graphemes.join("")}…`;
  }
  return candidate;
}

/**
 * Greedy word-boundary wrap to `budget.maxCharsPerLine`, capped at
 * `budget.maxLines`. Unicode-safe (grapheme aware); a word longer than the line
 * is hard-split; the ellipsis is appended only to the last line when content was
 * dropped. Never throws — empty/whitespace input yields `{ lines: [], truncated: false }`.
 *
 * A3: when `measure` is supplied AND `budget.maxWidthPx` is set, line breaking
 * uses real font metrics instead of character counts. Omitting `measure` keeps
 * the original character-budget behaviour byte-identical.
 */
export function truncateToBudget(
  text: string,
  budget: TextBudget,
  measure?: (value: string) => number,
): TruncatedText {
  const maxLines = Math.max(0, Math.floor(budget.maxLines));
  const maxChars = Math.max(1, Math.floor(budget.maxCharsPerLine));
  const maxWidth =
    typeof budget.maxWidthPx === "number" && budget.maxWidthPx > 0 ? budget.maxWidthPx : null;
  const useMeasure = typeof measure === "function" && maxWidth !== null;
  const fits = (value: string): boolean =>
    useMeasure ? measure(value) <= maxWidth : value.length <= maxChars;

  const normalized = typeof text === "string" ? text.trim() : "";
  if (normalized.length === 0 || maxLines === 0) {
    return { lines: [], truncated: normalized.length > 0 };
  }

  const words = splitWords(normalized);
  const lines: string[] = [];
  let current = "";
  let dropped = false;

  for (const token of words) {
    const word = token.trim();
    if (word.length === 0) continue;
    const candidate = current.length === 0 ? word : `${current} ${word}`;
    if (fits(candidate)) {
      current = candidate;
      continue;
    }
    if (current.length > 0) {
      lines.push(current);
      current = "";
      if (lines.length >= maxLines) {
        dropped = true;
        break;
      }
    }
    if (fits(word)) {
      current = word;
    } else {
      const chunks = useMeasure
        ? chunkWordByMeasure(word, measure, maxWidth)
        : chunkWord(word, maxChars);
      for (let i = 0; i < chunks.length; i++) {
        if (lines.length >= maxLines) {
          dropped = true;
          break;
        }
        if (i === chunks.length - 1) {
          current = chunks[i];
        } else {
          lines.push(chunks[i]);
        }
      }
      if (dropped) break;
    }
  }
  if (!dropped && current.length > 0) {
    if (lines.length < maxLines) lines.push(current);
    else dropped = true;
  }
  if (dropped && lines.length > 0) {
    const last = lines[lines.length - 1];
    if (!last.endsWith("…")) {
      lines[lines.length - 1] = useMeasure ? ellipsizeToWidth(last, measure, maxWidth) : `${last}…`;
    }
  }
  return { lines, truncated: dropped };
}

function variantForCount(count: number): PosterLayoutVariant {
  if (count === 0) return "empty-state";
  if (count <= 3) return "large-stacked";
  if (count <= 8) return "two-column";
  return "compact-grid";
}

type Cell = { x: number; y: number; w: number; h: number };

/** Split `count` items into `columns` rows; earlier columns take the extra row. */
function rowsPerColumn(count: number, columns: number): number[] {
  const base = Math.floor(count / columns);
  const extra = count % columns;
  return Array.from({ length: columns }, (_, i) => base + (i < extra ? 1 : 0));
}

/** Evenly divide a band into `columns` full-height columns with `GAP` between. */
function columnsInBand(band: Cell, columns: number): Cell[] {
  const colW = Math.floor((band.w - GAP * (columns - 1)) / columns);
  return Array.from({ length: columns }, (_, i) => ({
    x: band.x + i * (colW + GAP),
    y: band.y,
    w: colW,
    h: band.h,
  }));
}

/** Stack `count` equal-height cells inside a column band with `GAP` between. */
function stackCells(column: Cell, count: number): Cell[] {
  const cellH = Math.floor((column.h - GAP * (count - 1)) / count);
  return Array.from({ length: count }, (_, i) => ({
    x: column.x,
    y: column.y + i * (cellH + GAP),
    w: column.w,
    h: cellH,
  }));
}

/** Compact grid: `ceil(count / 3)` rows × 3 columns over the band. */
function gridCells(band: Cell, count: number): Cell[] {
  const columns = 3;
  const rowCount = Math.ceil(count / columns);
  const rowH = Math.floor((band.h - GAP * (rowCount - 1)) / rowCount);
  const cells: Cell[] = [];
  for (let i = 0; i < count; i++) {
    const row = Math.floor(i / columns);
    const col = i % columns;
    const cellX = band.x + Math.floor((col * (band.w + GAP)) / columns);
    const cellW = Math.floor((band.w - GAP * (columns - 1)) / columns);
    cells.push({ x: cellX, y: band.y + row * (rowH + GAP), w: cellW, h: rowH });
  }
  return cells;
}

function hasLore(entry: { loreLine: string | null }): boolean {
  return typeof entry.loreLine === "string" && entry.loreLine.trim().length > 0;
}

/** Char budget from a box width and an estimated font size (floored, min 1). */
function charsFor(width: number, fontPx: number): number {
  return Math.max(1, Math.floor(width / (fontPx * AVG_GLYPH_RATIO)));
}

/** Title/subtitle/footer: fixed boxes derived only from the canvas + safe area. */
function frameRegions(safe: LayoutSafeArea, footerY: number): PosterRegion[] {
  const titleH = Math.floor(HEADER_H * 0.62);
  const subtitleH = HEADER_H - titleH - GAP;
  return [
    {
      role: "title",
      box: { x: safe.x, y: safe.y, w: safe.w, h: titleH },
      entryIndex: null,
      textBudget: { maxLines: 2, maxCharsPerLine: charsFor(safe.w, FONT_ESTIMATE.title) },
    },
    {
      role: "subtitle",
      box: { x: safe.x, y: safe.y + titleH + GAP, w: safe.w, h: subtitleH },
      entryIndex: null,
      textBudget: { maxLines: 2, maxCharsPerLine: charsFor(safe.w, FONT_ESTIMATE.subtitle) },
    },
    {
      role: "footer",
      box: { x: safe.x, y: footerY, w: safe.w, h: FOOTER_H },
      entryIndex: null,
      textBudget: { maxLines: 1, maxCharsPerLine: charsFor(safe.w, FONT_ESTIMATE.footer) },
    },
  ];
}

/** A3 — per-variant slot layout for one entry. */
type EntryRegionSpec = {
  /** Relative slot heights: stage, song, artist, year, lore. */
  weights: readonly number[];
  /** Font estimates used for the fallback character budgets. */
  fonts: typeof FONT_ESTIMATE;
  /** Max lines for the artist slot (1 for the legacy variants, 2 for portals). */
  artistLines: number;
  /** Horizontal inset of the text column inside the cell (0 = full cell width). */
  textInset: number;
  /** When true the budgets carry `maxWidthPx` (measured wrapping). */
  measured: boolean;
};

const AUTO_SPEC: EntryRegionSpec = {
  weights: [1, 1, 1, 1, 1],
  fonts: FONT_ESTIMATE,
  artistLines: 1,
  textInset: 0,
  measured: false,
};

const PORTAL_SPEC: EntryRegionSpec = {
  weights: PORTAL_SLOT_WEIGHTS,
  fonts: PORTAL_FONT_ESTIMATE,
  artistLines: 2,
  textInset: BACKDROP_INSET,
  measured: true,
};

/** Emit the per-entry regions for a chapter cell. Geometry is count-only; the
 * lore slot is ALWAYS present, but its budget collapses to 0 lines when the
 * entry has no lore line (the documented "keep the region, budget 0" rule). */
function entryRegions(
  cell: Cell,
  entryIndex: number,
  entry: { loreLine: string | null },
  loreLines: number,
  spec: EntryRegionSpec = AUTO_SPEC,
): PosterRegion[] {
  const backdropH = Math.max(1, Math.floor(cell.h * BACKDROP_RATIO));
  const bd: Cell = {
    x: cell.x + BACKDROP_INSET,
    y: cell.y + BACKDROP_INSET,
    w: cell.w - BACKDROP_INSET * 2,
    h: backdropH - BACKDROP_INSET,
  };
  const textTop = cell.y + backdropH;
  const band: Cell = {
    x: cell.x + spec.textInset,
    y: textTop,
    w: cell.w - spec.textInset * 2,
    h: cell.h - backdropH,
  };
  const totalUnits = spec.weights.reduce((sum, weight) => sum + weight, 0);
  const unit = Math.max(
    1,
    Math.floor((band.h - TEXT_GAP * (spec.weights.length - 1)) / totalUnits),
  );
  let cursor = band.y;
  const slots = spec.weights.map((weight) => {
    const slot: Cell = { x: band.x, y: cursor, w: band.w, h: Math.max(1, weight * unit) };
    cursor += slot.h + TEXT_GAP;
    return slot;
  });

  const budget = (maxLines: number, fontPx: number): TextBudget => {
    const value: TextBudget = { maxLines, maxCharsPerLine: charsFor(band.w, fontPx) };
    if (spec.measured) value.maxWidthPx = band.w;
    return value;
  };

  return [
    { role: "entry-backdrop", box: bd, entryIndex },
    {
      role: "entry-stage",
      box: slots[0],
      entryIndex,
      textBudget: budget(1, spec.fonts.stage),
    },
    {
      role: "entry-song",
      box: slots[1],
      entryIndex,
      textBudget: budget(2, spec.fonts.song),
    },
    {
      role: "entry-artist",
      box: slots[2],
      entryIndex,
      textBudget: budget(spec.artistLines, spec.fonts.artist),
    },
    {
      role: "entry-year",
      box: slots[3],
      entryIndex,
      textBudget: budget(1, spec.fonts.year),
    },
    {
      role: "entry-lore",
      box: slots[4],
      entryIndex,
      textBudget: budget(hasLore(entry) ? loreLines : 0, spec.fonts.lore),
    },
  ];
}

/** Deterministic id: stableHash over the model id + the layout version. */
export function posterLayoutId(modelId: string, version: string = POSTER_LAYOUT_VERSION): string {
  return `layout-${stableHash(`${modelId}|${version}`).toString(16)}`;
}

function buildVariantRegions(
  variant: PosterLayoutVariant,
  entries: readonly { loreLine: string | null }[],
  band: Cell,
): PosterRegion[] {
  if (variant === "empty-state") return [];

  if (variant === "large-stacked") {
    const cells = stackCells(band, entries.length);
    return entries.flatMap((entry, i) => entryRegions(cells[i], i, entry, 2));
  }

  if (variant === "two-column") {
    const columns = columnsInBand(band, 2);
    const counts = rowsPerColumn(entries.length, 2);
    const regions: PosterRegion[] = [];
    let index = 0;
    for (let c = 0; c < 2; c++) {
      const cells = stackCells(columns[c], counts[c]);
      for (let r = 0; r < counts[c]; r++) {
        regions.push(...entryRegions(cells[r], index, entries[index], 1));
        index++;
      }
    }
    return regions;
  }

  const cells = gridCells(band, entries.length);
  return entries.flatMap((entry, i) => entryRegions(cells[i], i, entry, 1));
}

/** A3 — portal grid cells: `PORTAL_COLUMNS` × `PORTAL_ROWS`, always eight. */
function portalCells(band: Cell): Cell[] {
  const colW = Math.floor((band.w - GAP * (PORTAL_COLUMNS - 1)) / PORTAL_COLUMNS);
  const rowH = Math.floor((band.h - GAP * (PORTAL_ROWS - 1)) / PORTAL_ROWS);
  const cells: Cell[] = [];
  for (let row = 0; row < PORTAL_ROWS; row++) {
    for (let col = 0; col < PORTAL_COLUMNS; col++) {
      cells.push({
        x: band.x + col * (colW + GAP),
        y: band.y + row * (rowH + GAP),
        w: colW,
        h: rowH,
      });
    }
  }
  return cells;
}

/** A3 — the image area of a portal cell (same inset the legacy variants use). */
function portalBox(cell: Cell): Cell {
  return {
    x: cell.x + BACKDROP_INSET,
    y: cell.y + BACKDROP_INSET,
    w: cell.w - BACKDROP_INSET * 2,
    h: Math.max(1, Math.floor(cell.h * BACKDROP_RATIO) - BACKDROP_INSET),
  };
}

/**
 * A3 — portal-grid regions: eight fixed stage slots plus the entry regions of
 * whichever stages were answered. Entries are matched by `cardIndex`, so a
 * missing song never shifts the other portals.
 */
function buildPortalRegions(
  entries: readonly { cardIndex: number; loreLine: string | null }[],
  band: Cell,
): PosterRegion[] {
  const cells = portalCells(band);
  const regions: PosterRegion[] = cells.map((cell, slotIndex) => ({
    role: "portal-slot",
    box: portalBox(cell),
    entryIndex: null,
    slotIndex,
  }));

  const byCard = new Map<number, number>();
  entries.forEach((entry, entryIndex) => {
    if (entry.cardIndex < 0 || entry.cardIndex >= PORTAL_STAGE_COUNT) return;
    if (byCard.has(entry.cardIndex)) return;
    byCard.set(entry.cardIndex, entryIndex);
  });

  for (const [cardIndex, entryIndex] of [...byCard.entries()].sort((a, b) => a[0] - b[0])) {
    regions.push(
      ...entryRegions(cells[cardIndex], entryIndex, entries[entryIndex], 1, PORTAL_SPEC),
    );
  }
  return regions;
}

type V3Row = {
  role: Extract<
    PosterRegionRole,
    | "encounter-age"
    | "encounter-story"
    | "encounter-emotion"
    | "track-title"
    | "track-artist"
    | "track-year"
    | "track-period"
  >;
  encounterIndex: number;
  trackIndex?: number;
  fontPx: number;
};

function v3RowHeight(content: Cell, rows: number): number {
  return Math.max(1, Math.floor(content.h / Math.max(1, rows)));
}

function v3RowsForStage(stage: PosterStageV3, timelineRank: Map<string, number>): V3Row[] {
  const rows: V3Row[] = [];
  const ordered = stage.encounters
    .map((encounter, encounterIndex) => ({ encounter, encounterIndex }))
    .sort(
      (a, b) =>
        (timelineRank.get(`${a.encounter.stageQuestionId}:${a.encounter.id}`) ??
          Number.MAX_SAFE_INTEGER) -
        (timelineRank.get(`${b.encounter.stageQuestionId}:${b.encounter.id}`) ??
          Number.MAX_SAFE_INTEGER),
    );
  ordered.forEach(({ encounter, encounterIndex }) => {
    rows.push({ role: "encounter-age", encounterIndex, fontPx: FONT_ESTIMATE.year });
    if (encounter.story) {
      rows.push({ role: "encounter-story", encounterIndex, fontPx: FONT_ESTIMATE.lore });
    }
    if (encounter.emotion) {
      rows.push({ role: "encounter-emotion", encounterIndex, fontPx: FONT_ESTIMATE.lore });
    }
    encounter.tracks.forEach((track, trackIndex) => {
      rows.push({ role: "track-title", encounterIndex, trackIndex, fontPx: FONT_ESTIMATE.song });
      rows.push({ role: "track-artist", encounterIndex, trackIndex, fontPx: FONT_ESTIMATE.artist });
      if (track.releaseYear !== null) {
        rows.push({ role: "track-year", encounterIndex, trackIndex, fontPx: FONT_ESTIMATE.year });
      }
      if (track.period !== null) {
        rows.push({ role: "track-period", encounterIndex, trackIndex, fontPx: FONT_ESTIMATE.year });
      }
    });
  });
  return rows;
}

function trackIdentity(
  track: { provider: string; providerId: string } | undefined,
): string | undefined {
  return track ? `${track.provider}:${track.providerId}` : undefined;
}

function v3StageRegions(
  stage: PosterStageV3,
  stageIndex: number,
  cell: Cell,
  timelineRank: Map<string, number>,
): PosterRegion[] {
  const inset = 16;
  const titleH = 40;
  const loreH = 32;
  const headerH = titleH + 10 + loreH + 10;
  const content: Cell = {
    x: cell.x + inset,
    y: cell.y + headerH,
    w: cell.w - inset * 2,
    h: Math.max(1, cell.h - headerH - inset),
  };
  const rows = v3RowsForStage(stage, timelineRank);
  const rowH = v3RowHeight(content, rows.length);
  const budget = (width: number, fontPx: number, maxLines = 1): TextBudget => ({
    maxLines,
    maxCharsPerLine: charsFor(width, fontPx),
    maxWidthPx: width,
  });

  const regions: PosterRegion[] = [
    { role: "stage-panel", box: cell, entryIndex: null, stageIndex },
    {
      role: "stage-title",
      box: { x: cell.x + inset, y: cell.y + 14, w: cell.w - inset * 2, h: titleH },
      entryIndex: null,
      stageIndex,
      textBudget: budget(cell.w - inset * 2, FONT_ESTIMATE.stage),
    },
    {
      role: "stage-lore",
      box: { x: cell.x + inset, y: cell.y + titleH + 14, w: cell.w - inset * 2, h: loreH },
      entryIndex: null,
      stageIndex,
      textBudget: budget(cell.w - inset * 2, FONT_ESTIMATE.lore, stage.loreLine ? 1 : 0),
    },
  ];

  rows.forEach((row, rowIndex) => {
    const rawY = content.y + rowIndex * rowH;
    const y = Math.min(rawY, content.y + content.h - 1);
    const h = Math.max(1, Math.min(rowH, content.y + content.h - y));
    const rowTrack =
      row.trackIndex !== undefined
        ? stage.encounters[row.encounterIndex]?.tracks[row.trackIndex]
        : undefined;
    const artwork = rowTrack?.artworkUrl ?? null;
    if (row.role === "track-title" && artwork) {
      regions.push({
        role: "track-artwork",
        box: { x: content.x, y, w: Math.max(1, Math.min(32, h)), h },
        entryIndex: null,
        stageIndex,
        encounterIndex: row.encounterIndex,
        trackIndex: row.trackIndex,
        encounterId: stage.encounters[row.encounterIndex]?.id,
        trackKey: trackIdentity(rowTrack),
      });
    }
    const textX = row.role === "track-title" && artwork ? content.x + 38 : content.x;
    const textW = row.role === "track-title" && artwork ? Math.max(1, content.w - 38) : content.w;
    regions.push({
      role: row.role,
      box: { x: textX, y, w: textW, h },
      entryIndex: null,
      stageIndex,
      encounterIndex: row.encounterIndex,
      ...(row.trackIndex !== undefined ? { trackIndex: row.trackIndex } : {}),
      encounterId: stage.encounters[row.encounterIndex]?.id,
      ...(row.trackIndex !== undefined
        ? {
            trackKey: trackIdentity(stage.encounters[row.encounterIndex]?.tracks[row.trackIndex]),
          }
        : {}),
      textBudget: budget(textW, row.fontPx),
    });
  });
  return regions;
}

const P5_BAND_X = 280;
const P5_BAND_W = 1540;
const P5_TITLE_W = 240;
const P5_ART_COL = 120;
const P5_NODE_GAP = 18;
const P5_CORE_SIZE = 340;
const P5_TRUNK_X = 200;
const P5_FONT = {
  stage: 28,
  age: 17,
  story: 18,
  emotion: 16,
  track: 22,
  artist: 16,
  year: 14,
  period: 14,
  lore: 16,
} as const;

type P5Row = {
  roles: Extract<
    PosterRegionRole,
    | "p5-age"
    | "p5-story"
    | "p5-emotion"
    | "p5-track-title"
    | "p5-track-artist"
    | "p5-track-year"
    | "p5-track-period"
  >[];
  encounterIndex: number;
  trackIndex?: number;
  fontPx: number;
};

function p5RowsForStage(stage: PosterStageV3, timelineRank: Map<string, number>): P5Row[] {
  const ordered = stage.encounters
    .map((encounter, encounterIndex) => ({ encounter, encounterIndex }))
    .sort(
      (a, b) =>
        (timelineRank.get(`${a.encounter.stageQuestionId}:${a.encounter.id}`) ??
          Number.MAX_SAFE_INTEGER) -
        (timelineRank.get(`${b.encounter.stageQuestionId}:${b.encounter.id}`) ??
          Number.MAX_SAFE_INTEGER),
    );
  const rows: P5Row[] = [];
  ordered.forEach(({ encounter, encounterIndex }) => {
    rows.push({
      roles: encounter.emotion ? ["p5-age", "p5-emotion"] : ["p5-age"],
      encounterIndex,
      fontPx: P5_FONT.age,
    });
    if (encounter.story) {
      rows.push({ roles: ["p5-story"], encounterIndex, fontPx: P5_FONT.story });
    }
    encounter.tracks.forEach((track, trackIndex) => {
      rows.push({
        roles: ["p5-track-title", "p5-track-artist"],
        encounterIndex,
        trackIndex,
        fontPx: P5_FONT.track,
      });
      if (track.releaseYear !== null || track.period !== null) {
        rows.push({
          roles: [
            ...(track.releaseYear !== null ? (["p5-track-year"] as const) : []),
            ...(track.period !== null ? (["p5-track-period"] as const) : []),
          ],
          encounterIndex,
          trackIndex,
          fontPx: P5_FONT.year,
        });
      }
    });
  });
  return rows;
}

function p5RoleWidths(roles: P5Row["roles"], width: number): number[] {
  if (roles.length === 1) return [width];
  if (roles[0] === "p5-age") return [120, width - 120];
  if (roles[0] === "p5-track-title")
    return [Math.floor(width * 0.62), width - Math.floor(width * 0.62)];
  return [Math.floor(width * 0.24), width - Math.floor(width * 0.24)];
}

function p5StageRegions(
  stage: PosterStageV3,
  stageIndex: number,
  node: Cell,
  timelineRank: Map<string, number>,
): PosterRegion[] {
  const rows = p5RowsForStage(stage, timelineRank);
  const artworkTracks = stage.encounters.flatMap((encounter, encounterIndex) =>
    encounter.tracks
      .map((track, trackIndex) => ({ track, encounterIndex, trackIndex }))
      .filter(({ track }) => Boolean(track.artworkUrl)),
  );
  const hasArtwork = artworkTracks.length > 0;
  const textX = node.x + P5_TITLE_W + 24;
  const textW = node.w - P5_TITLE_W - 24 - (hasArtwork ? P5_ART_COL : 0);
  const titleH = Math.max(30, Math.min(62, node.h - 16));
  const loreH = stage.loreLine ? 38 : 0;
  const contentTop = node.y + 8;
  const contentH = Math.max(1, node.h - 16 - loreH);
  const rowH = Math.max(1, Math.floor(contentH / Math.max(1, rows.length)));
  const budget = (width: number, fontPx: number, maxLines = 1): TextBudget => ({
    maxLines,
    maxCharsPerLine: charsFor(width, fontPx),
    maxWidthPx: width,
  });
  const regions: PosterRegion[] = [
    { role: "p5-node", box: node, entryIndex: null, stageIndex },
    {
      role: "p5-stage-title",
      box: { x: node.x, y: node.y + 4, w: P5_TITLE_W, h: titleH },
      entryIndex: null,
      stageIndex,
      textBudget: budget(P5_TITLE_W, P5_FONT.stage, 2),
    },
  ];

  const artX = node.x + node.w - P5_ART_COL + 20;
  const artSize = Math.max(
    16,
    Math.min(64, Math.floor(contentH / Math.max(1, artworkTracks.length)) - 4),
  );
  artworkTracks.forEach(({ track, encounterIndex, trackIndex }, index) => {
    const y = Math.min(
      contentTop + index * (artSize + 4),
      contentTop + Math.max(0, contentH - artSize),
    );
    regions.push({
      role: "p5-artwork",
      box: { x: artX, y, w: artSize, h: artSize },
      entryIndex: null,
      stageIndex,
      encounterIndex,
      trackIndex,
      encounterId: stage.encounters[encounterIndex]?.id,
      trackKey: trackIdentity(track),
    });
  });

  rows.forEach((row, rowIndex) => {
    const rawY = contentTop + rowIndex * rowH;
    const y = Math.min(rawY, contentTop + contentH - 1);
    const h = Math.max(1, Math.min(rowH, contentTop + contentH - y));
    const encounter = stage.encounters[row.encounterIndex];
    const track = row.trackIndex !== undefined ? encounter?.tracks[row.trackIndex] : undefined;
    const widths = p5RoleWidths(row.roles, textW);
    let x = textX;
    row.roles.forEach((role, roleIndex) => {
      const width = widths[roleIndex] ?? textW;
      const maxLines = role === "p5-story" || role === "p5-emotion" ? (rowH >= 38 ? 2 : 1) : 1;
      regions.push({
        role,
        box: { x, y, w: width, h },
        entryIndex: null,
        stageIndex,
        encounterIndex: row.encounterIndex,
        ...(row.trackIndex !== undefined ? { trackIndex: row.trackIndex } : {}),
        encounterId: encounter?.id,
        ...(track ? { trackKey: trackIdentity(track) } : {}),
        textBudget: budget(width, row.fontPx, maxLines),
      });
      x += width;
    });
  });

  if (stage.loreLine) {
    regions.push(
      {
        role: "p5-lore-label",
        box: { x: textX, y: node.y + node.h - loreH, w: textW, h: 16 },
        entryIndex: null,
        stageIndex,
        textBudget: budget(textW, 14),
      },
      {
        role: "p5-lore",
        box: { x: textX, y: node.y + node.h - 24, w: textW, h: 24 },
        entryIndex: null,
        stageIndex,
        textBudget: budget(textW, P5_FONT.lore),
      },
    );
  }
  return regions;
}

/**
 * P5 — one integrated cinematic composition. A central gold medallion feeds a
 * left-edge life trunk; eight staggered horizontal editorial bands branch from
 * it, each carrying all of its encounters and tracks. No equal-card grid.
 */
export function composePosterLayoutP5(model: LifePosterModelV3): PosterLayout {
  const width = model.outputSize.width;
  const height = model.outputSize.height;
  const safeArea: LayoutSafeArea = {
    x: MARGIN,
    y: MARGIN,
    w: width - MARGIN * 2,
    h: height - MARGIN * 2,
  };
  const contentY = safeArea.y + HEADER_H + GAP;
  const footerY = safeArea.y + safeArea.h - FOOTER_H;
  const core: Cell = {
    x: Math.floor((width - P5_CORE_SIZE) / 2),
    y: contentY,
    w: P5_CORE_SIZE,
    h: P5_CORE_SIZE,
  };
  const stageTop = core.y + core.h + 44;
  const stageBottom = footerY - 24;
  const timelineRank = new Map(
    model.timeline.map((entry, index) => [`${entry.stageQuestionId}:${entry.encounterId}`, index]),
  );
  const stages = model.stages.slice(0, 8);
  const rowsByStage = stages.map((stage) => p5RowsForStage(stage, timelineRank));
  const weights = rowsByStage.map((rows, index) =>
    Math.max(2, rows.length + 2 + (stages[index].loreLine ? 1 : 0)),
  );
  const available = stageBottom - stageTop - P5_NODE_GAP * 7;
  const totalWeight = weights.reduce((sum, weight) => sum + weight, 0);
  const heights = weights.map((weight) =>
    Math.max(92, Math.min(560, Math.floor((available * weight) / totalWeight))),
  );
  let used = heights.reduce((sum, height) => sum + height, 0);
  for (let index = 0; used < available && index < heights.length; index++) {
    const room = Math.max(0, 560 - heights[index]);
    const add = Math.min(room, available - used);
    heights[index] += add;
    used += add;
  }
  const stageRegions = stages.flatMap((stage, index) => {
    const stagger = index % 2 === 0 ? 0 : 26;
    const y =
      stageTop +
      heights.slice(0, index).reduce((sum, height) => sum + height, 0) +
      index * P5_NODE_GAP;
    const node: Cell = {
      x: P5_BAND_X + stagger,
      y,
      w: P5_BAND_W - stagger,
      h: heights[index],
    };
    return p5StageRegions(stage, index, node, timelineRank);
  });

  return {
    version: POSTER_LAYOUT_VERSION_P5,
    layoutId: posterLayoutId(model.id, POSTER_LAYOUT_VERSION_P5),
    variant: "p5-main",
    canvas: { width, height },
    safeArea,
    regions: [
      ...frameRegions(safeArea, footerY),
      { role: "p5-core", box: core, entryIndex: null },
      {
        role: "p5-trunk",
        box: { x: P5_TRUNK_X - 20, y: stageTop - 60, w: 40, h: stageBottom - stageTop + 60 },
        entryIndex: null,
      },
      ...stageRegions,
    ],
  };
}

/**
 * V3 — eight stage panels, each carrying every encounter and every track.
 * Encounters inside a stage follow the contract timeline rank; the stage order
 * itself stays the canonical eight-stage order.
 */
export function composePosterLayoutV3(model: LifePosterModelV3): PosterLayout {
  const width = model.outputSize.width;
  const height = model.outputSize.height;
  const safeArea: LayoutSafeArea = {
    x: MARGIN,
    y: MARGIN,
    w: width - MARGIN * 2,
    h: height - MARGIN * 2,
  };
  const contentY = safeArea.y + HEADER_H + GAP;
  const footerY = safeArea.y + safeArea.h - FOOTER_H;
  const band: Cell = {
    x: safeArea.x,
    y: contentY,
    w: safeArea.w,
    h: footerY - GAP - contentY,
  };
  const cells = portalCells(band);
  const timelineRank = new Map(
    model.timeline.map((entry, index) => [`${entry.stageQuestionId}:${entry.encounterId}`, index]),
  );
  const stageRegions = model.stages
    .slice(0, PORTAL_STAGE_COUNT)
    .flatMap((stage, index) => v3StageRegions(stage, index, cells[index], timelineRank));
  return {
    version: POSTER_LAYOUT_VERSION_V3,
    layoutId: posterLayoutId(model.id, POSTER_LAYOUT_VERSION_V3),
    variant: "stage-grid",
    canvas: { width, height },
    safeArea,
    regions: [...frameRegions(safeArea, footerY), ...stageRegions],
  };
}

/**
 * Compose the deterministic layout for a poster model (or its provider-safe
 * projection). Geometry depends only on the entry count; the layout never reads
 * `userNote`, so both input shapes yield identical geometry for the same model.
 *
 * A3: pass `{ layout: "portal-grid" }` for the eight-stage portal poster. The
 * default (`"auto"`) is byte-identical to the pre-A3 layout.
 */
export function composePosterLayout(
  input: PosterLayoutInput,
  options: PosterLayoutOptions = {},
): PosterLayout {
  if (isPosterModelV3(input)) {
    if (options.layout === "p5-main") return composePosterLayoutP5(input);
    return composePosterLayoutV3(input);
  }
  const width = input.outputSize.width;
  const height = input.outputSize.height;
  const safeArea: LayoutSafeArea = {
    x: MARGIN,
    y: MARGIN,
    w: width - MARGIN * 2,
    h: height - MARGIN * 2,
  };
  const entries = input.entries;

  const contentY = safeArea.y + HEADER_H + GAP;
  const footerY = safeArea.y + safeArea.h - FOOTER_H;
  const band: Cell = {
    x: safeArea.x,
    y: contentY,
    w: safeArea.w,
    h: footerY - GAP - contentY,
  };

  if (options.layout === "portal-grid") {
    return {
      version: POSTER_LAYOUT_VERSION_PORTAL,
      layoutId: posterLayoutId(input.id, POSTER_LAYOUT_VERSION_PORTAL),
      variant: "portal-grid",
      canvas: { width, height },
      safeArea,
      regions: [...frameRegions(safeArea, footerY), ...buildPortalRegions(entries, band)],
    };
  }

  const variant = variantForCount(entries.length);
  const regions: PosterRegion[] = [
    ...frameRegions(safeArea, footerY),
    ...buildVariantRegions(variant, entries, band),
  ];

  return {
    version: POSTER_LAYOUT_VERSION,
    layoutId: posterLayoutId(input.id, POSTER_LAYOUT_VERSION),
    variant,
    canvas: { width, height },
    safeArea,
    regions,
  };
}
