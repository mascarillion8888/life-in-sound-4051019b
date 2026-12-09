/**
 * F1 — Asset audit (read-only).
 *
 * Checks the manual backdrop library against the naming contract that
 * `backdropRegistry.parseBackdropFile` already enforces, in BOTH directions:
 * every file on disk should become a registry entry, and every registry entry
 * should point at a real file. Nothing here mutates assets, the registry or the
 * resolver — it only reports.
 *
 * Error policy (owner-approved, F1):
 *   - unparseable file        → warning (reported, never fatal)
 *   - duplicate (genre|mood|decade) key → error
 *   - dimension / aspect      → warning
 *   - orphan registry entry   → error
 *
 * A file that parses but is missing from the registry (e.g. an extension the
 * glob does not cover) is reported as "not discovered" — a warning, because the
 * app cannot serve it even though the name is valid.
 */
import { ALL_GENRES, REGISTRY_MOODS } from "./assetRegistry";
import { DECADES, parseBackdropFile, type BackdropEntry, type Decade } from "./backdropRegistry";

/** Extensions the audit walks on disk. Matches the registry glob set. */
export const ASSET_IMAGE_EXTENSIONS = ["jpg", "jpeg", "png", "webp"] as const;

/** Poster/backdrop contract: 832×1248 = 2:3 (docs/ASSETS.md §2). */
export const TARGET_ASPECT_RATIO = 2 / 3;
export const ASPECT_RATIO_TOLERANCE = 0.01;
export const MIN_BACKDROP_WIDTH = 832;

export type ImageFormat = "jpeg" | "png" | "webp";

export type ImageSize = { width: number; height: number; format: ImageFormat };

export type AssetAuditFinding = { assetRef: string; message: string };

export type AssetAuditOptions = {
  /** Image refs found on disk, relative to `src/assets` (e.g. "rock/mood-backdrop-dark.jpg"). */
  assetRefs: readonly string[];
  /** The derived registry the app actually uses. */
  registry: readonly BackdropEntry[];
  /** Parser under test. Defaults to the production `parseBackdropFile`. */
  parse?: (moduleKey: string) => BackdropEntry | null;
  /** Decoded dimensions keyed by assetRef. Missing keys are simply not checked. */
  dimensions?: Readonly<Record<string, ImageSize | null>>;
};

export type AssetCoverage = {
  genres: readonly string[];
  decades: readonly Decade[];
  moods: readonly string[];
  /** genre → decade → moods present (in REGISTRY_MOODS order). */
  matrix: Record<string, Record<string, string[]>>;
  totalCells: number;
  emptyCells: number;
  partialCells: number;
  fullCells: number;
  filesCovered: number;
};

export type AssetAuditReport = {
  files: {
    total: number;
    parsed: number;
    unparsed: AssetAuditFinding[];
    notDiscovered: AssetAuditFinding[];
  };
  registry: { total: number; orphans: AssetAuditFinding[] };
  duplicates: { key: string; assetRefs: string[] }[];
  dimensions: {
    checked: number;
    warnings: AssetAuditFinding[];
    unreadable: AssetAuditFinding[];
  };
  coverage: AssetCoverage;
  errors: string[];
  warnings: string[];
};

export function isAssetImageFile(filename: string): boolean {
  const dot = filename.lastIndexOf(".");
  if (dot < 0) return false;
  const ext = filename.slice(dot + 1).toLowerCase();
  return (ASSET_IMAGE_EXTENSIONS as readonly string[]).includes(ext);
}

function u16be(b: Uint8Array, i: number): number {
  return (b[i] << 8) | b[i + 1];
}

function u32be(b: Uint8Array, i: number): number {
  return ((b[i] << 24) | (b[i + 1] << 16) | (b[i + 2] << 8) | b[i + 3]) >>> 0;
}

function u16le(b: Uint8Array, i: number): number {
  return b[i] | (b[i + 1] << 8);
}

function u24le(b: Uint8Array, i: number): number {
  return b[i] | (b[i + 1] << 8) | (b[i + 2] << 16);
}

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/** JPEG SOF markers carry the frame size (C4/C8/CC are not SOF). */
function isJpegSofMarker(marker: number): boolean {
  if (marker < 0xc0 || marker > 0xcf) return false;
  return marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
}

function readPngSize(b: Uint8Array): ImageSize | null {
  if (b.length < 24) return null;
  for (let i = 0; i < PNG_SIGNATURE.length; i += 1) {
    if (b[i] !== PNG_SIGNATURE[i]) return null;
  }
  if (String.fromCharCode(b[12], b[13], b[14], b[15]) !== "IHDR") return null;
  const width = u32be(b, 16);
  const height = u32be(b, 20);
  return width > 0 && height > 0 ? { width, height, format: "png" } : null;
}

function readJpegSize(b: Uint8Array): ImageSize | null {
  if (b.length < 4 || b[0] !== 0xff || b[1] !== 0xd8) return null;
  let offset = 2;
  while (offset + 3 < b.length) {
    if (b[offset] !== 0xff) {
      offset += 1;
      continue;
    }
    const marker = b[offset + 1];
    if (marker === 0xff) {
      offset += 1;
      continue;
    }
    // Standalone markers (SOI/EOI/RSTn/TEM) carry no length field.
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      offset += 2;
      continue;
    }
    // Start of scan: entropy data follows, no SOF can appear after it.
    if (marker === 0xda) return null;
    if (offset + 3 >= b.length) return null;
    const segmentLength = u16be(b, offset + 2);
    if (segmentLength < 2) return null;
    if (isJpegSofMarker(marker)) {
      if (offset + 8 >= b.length) return null;
      const height = u16be(b, offset + 5);
      const width = u16be(b, offset + 7);
      return width > 0 && height > 0 ? { width, height, format: "jpeg" } : null;
    }
    offset += 2 + segmentLength;
  }
  return null;
}

function readWebpSize(b: Uint8Array): ImageSize | null {
  if (b.length < 30) return null;
  const riff = String.fromCharCode(b[0], b[1], b[2], b[3]);
  const webp = String.fromCharCode(b[8], b[9], b[10], b[11]);
  if (riff !== "RIFF" || webp !== "WEBP") return null;
  const fourcc = String.fromCharCode(b[12], b[13], b[14], b[15]);
  if (fourcc === "VP8X") {
    const width = 1 + u24le(b, 24);
    const height = 1 + u24le(b, 27);
    return { width, height, format: "webp" };
  }
  if (fourcc === "VP8 ") {
    const start = 20 + 3;
    if (b[start] !== 0x9d || b[start + 1] !== 0x01 || b[start + 2] !== 0x2a) return null;
    const width = u16le(b, start + 3) & 0x3fff;
    const height = u16le(b, start + 5) & 0x3fff;
    return width > 0 && height > 0 ? { width, height, format: "webp" } : null;
  }
  if (fourcc === "VP8L") {
    if (b[20] !== 0x2f) return null;
    const bits = (b[21] | (b[22] << 8) | (b[23] << 16) | (b[24] << 24)) >>> 0;
    const width = (bits & 0x3fff) + 1;
    const height = ((bits >>> 14) & 0x3fff) + 1;
    return width > 0 && height > 0 ? { width, height, format: "webp" } : null;
  }
  return null;
}

/** Read intrinsic dimensions from the file header. Returns null when unknown. */
export function readImageSize(bytes: Uint8Array): ImageSize | null {
  return readPngSize(bytes) ?? readJpegSize(bytes) ?? readWebpSize(bytes);
}

function aspectWarning(ref: string, size: ImageSize): AssetAuditFinding | null {
  const ratio = size.width / size.height;
  const offRatio = Math.abs(ratio - TARGET_ASPECT_RATIO) > ASPECT_RATIO_TOLERANCE;
  if (offRatio) {
    return {
      assetRef: ref,
      message: `${size.width}×${size.height} (${ratio.toFixed(3)}) is not 2:3 (${TARGET_ASPECT_RATIO.toFixed(3)})`,
    };
  }
  if (size.width < MIN_BACKDROP_WIDTH) {
    return {
      assetRef: ref,
      message: `${size.width}×${size.height} is below the ${MIN_BACKDROP_WIDTH}px minimum width`,
    };
  }
  return null;
}

function emptyMatrix(): Record<string, Record<string, string[]>> {
  const matrix: Record<string, Record<string, string[]>> = {};
  for (const genre of ALL_GENRES) {
    const row: Record<string, string[]> = {};
    for (const decade of DECADES) row[decade] = [];
    matrix[genre] = row;
  }
  return matrix;
}

const MOOD_ORDER = new Map<string, number>(REGISTRY_MOODS.map((mood, index) => [mood, index]));

function moodOrder(mood: string): number {
  return MOOD_ORDER.get(mood) ?? Number.MAX_SAFE_INTEGER;
}

function compareAssetRefs(a: string, b: string): number {
  return a.localeCompare(b);
}

function buildCoverage(registry: readonly BackdropEntry[]): AssetCoverage {
  const matrix = emptyMatrix();
  for (const entry of registry) {
    const cell = matrix[entry.genre]?.[entry.decade];
    if (!cell) continue;
    if (!cell.includes(entry.mood)) cell.push(entry.mood);
  }
  for (const row of Object.values(matrix)) {
    for (const cell of Object.values(row)) {
      cell.sort((a, b) => moodOrder(a) - moodOrder(b));
    }
  }
  let emptyCells = 0;
  let partialCells = 0;
  let fullCells = 0;
  for (const row of Object.values(matrix)) {
    for (const cell of Object.values(row)) {
      if (cell.length === 0) emptyCells += 1;
      else if (cell.length === REGISTRY_MOODS.length) fullCells += 1;
      else partialCells += 1;
    }
  }
  return {
    genres: ALL_GENRES,
    decades: DECADES,
    moods: REGISTRY_MOODS,
    matrix,
    totalCells: ALL_GENRES.length * DECADES.length,
    emptyCells,
    partialCells,
    fullCells,
    filesCovered: registry.length,
  };
}

/** Run every F1 check. Pure: all inputs are injected, nothing is read from disk. */
export function auditAssets(options: AssetAuditOptions): AssetAuditReport {
  const parse = options.parse ?? parseBackdropFile;
  const refs = [...options.assetRefs].sort(compareAssetRefs);
  const refSet = new Set(refs);
  const registryRefs = new Set(options.registry.map((e) => e.assetRef));

  const unparsed: AssetAuditFinding[] = [];
  const notDiscovered: AssetAuditFinding[] = [];
  const byKey = new Map<string, string[]>();

  for (const ref of refs) {
    const entry = parse(`assets/${ref}`);
    if (!entry) {
      unparsed.push({
        assetRef: ref,
        message:
          "filename does not match the backdrop contract (mood-backdrop-<mood> | {genre}-{mood}-{decade})",
      });
      continue;
    }
    if (!registryRefs.has(ref)) {
      notDiscovered.push({
        assetRef: ref,
        message: `parses as ${entry.genre}/${entry.mood}/${entry.decade} but is not in the registry (glob/extension mismatch?)`,
      });
    }
    const key = `${entry.genre}|${entry.mood}|${entry.decade}`;
    const list = byKey.get(key);
    if (list) list.push(ref);
    else byKey.set(key, [ref]);
  }

  const duplicates = [...byKey.entries()]
    .filter(([, assetRefs]) => assetRefs.length > 1)
    .map(([key, assetRefs]) => ({ key, assetRefs: [...assetRefs].sort(compareAssetRefs) }));

  const orphans = options.registry
    .filter((entry) => !refSet.has(entry.assetRef))
    .map((entry) => ({
      assetRef: entry.assetRef,
      message: `registry entry ${entry.genre}/${entry.mood}/${entry.decade} has no file on disk`,
    }));

  const dimensions = options.dimensions ?? {};
  const dimWarnings: AssetAuditFinding[] = [];
  const dimUnreadable: AssetAuditFinding[] = [];
  let dimChecked = 0;
  for (const [ref, size] of Object.entries(dimensions)) {
    dimChecked += 1;
    if (!size) {
      dimUnreadable.push({ assetRef: ref, message: "image header could not be decoded" });
      continue;
    }
    const warning = aspectWarning(ref, size);
    if (warning) dimWarnings.push(warning);
  }

  const errors = [
    ...duplicates.map((d) => `duplicate key ${d.key}: ${d.assetRefs.join(", ")}`),
    ...orphans.map((o) => `orphan registry entry: ${o.assetRef}`),
  ];
  const warnings = [
    ...unparsed.map((u) => `unparsed file: ${u.assetRef} — ${u.message}`),
    ...notDiscovered.map((n) => `not discovered: ${n.assetRef} — ${n.message}`),
    ...dimWarnings.map((d) => `dimension: ${d.assetRef} — ${d.message}`),
    ...dimUnreadable.map((d) => `unreadable: ${d.assetRef} — ${d.message}`),
  ];

  return {
    files: {
      total: refs.length,
      parsed: refs.length - unparsed.length,
      unparsed,
      notDiscovered,
    },
    registry: { total: options.registry.length, orphans },
    duplicates,
    dimensions: { checked: dimChecked, warnings: dimWarnings, unreadable: dimUnreadable },
    coverage: buildCoverage(options.registry),
    errors,
    warnings,
  };
}

function pad(value: string, width: number): string {
  return value.length >= width ? value : value + " ".repeat(width - value.length);
}

/** Human-readable report. Deterministic: same report → same text. */
export function formatAuditReport(report: AssetAuditReport): string {
  const lines: string[] = [];
  lines.push("ASSET AUDIT — Life in Sound (read-only)");
  lines.push("=".repeat(72));
  lines.push(`Files on disk          : ${report.files.total}`);
  lines.push(`Parsed by contract     : ${report.files.parsed}`);
  lines.push(`Unparsed (warning)     : ${report.files.unparsed.length}`);
  lines.push(`Not in registry (warn) : ${report.files.notDiscovered.length}`);
  lines.push(`Registry entries       : ${report.registry.total}`);
  lines.push(`Orphans (error)        : ${report.registry.orphans.length}`);
  lines.push(`Duplicate keys (error) : ${report.duplicates.length}`);
  lines.push(
    `Dimensions checked     : ${report.dimensions.checked} (warnings ${report.dimensions.warnings.length}, unreadable ${report.dimensions.unreadable.length})`,
  );
  const c = report.coverage;
  lines.push("");
  lines.push(
    `Coverage: ${c.genres.length} genres × ${c.decades.length} decades = ${c.totalCells} cells (up to ${c.moods.length} moods each)`,
  );
  lines.push(
    `  full ${c.fullCells} · partial ${c.partialCells} · empty ${c.emptyCells} · files ${c.filesCovered}`,
  );
  lines.push("");
  lines.push(`${pad("genre", 16)}${c.decades.map((d) => pad(d, 7)).join("")}`);
  for (const genre of c.genres) {
    const cells = c.decades.map((decade) => pad(String(c.matrix[genre]?.[decade]?.length ?? 0), 7));
    lines.push(`${pad(genre, 16)}${cells.join("")}`);
  }
  if (report.warnings.length > 0) {
    lines.push("");
    lines.push(`WARNINGS (${report.warnings.length})`);
    for (const warning of report.warnings) lines.push(`  - ${warning}`);
  }
  if (report.errors.length > 0) {
    lines.push("");
    lines.push(`ERRORS (${report.errors.length})`);
    for (const error of report.errors) lines.push(`  - ${error}`);
  }
  lines.push("");
  lines.push(`RESULT: ${report.errors.length === 0 ? "PASS" : "FAIL"}`);
  return lines.join("\n");
}
