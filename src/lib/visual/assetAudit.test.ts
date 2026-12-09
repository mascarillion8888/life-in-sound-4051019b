import { readFileSync, readdirSync } from "node:fs";
import { resolve as resolvePath } from "node:path";

import { describe, expect, it } from "vitest";

import { ALL_GENRES, REGISTRY_MOODS } from "./assetRegistry";
import {
  BACKDROP_REGISTRY,
  DECADES,
  parseBackdropFile,
  type BackdropEntry,
} from "./backdropRegistry";
import {
  ASPECT_RATIO_TOLERANCE,
  TARGET_ASPECT_RATIO,
  auditAssets,
  formatAuditReport,
  isAssetImageFile,
  readImageSize,
  type ImageSize,
} from "./assetAudit";

/* ------------------------------------------------------------------ */
/* Synthetic image headers (no real files, no image dependency)        */
/* ------------------------------------------------------------------ */

function pngHeader(width: number, height: number): Uint8Array {
  const bytes = new Uint8Array(33);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  const view = new DataView(bytes.buffer);
  view.setUint32(8, 13);
  bytes.set([0x49, 0x48, 0x44, 0x52], 12); // IHDR
  view.setUint32(16, width);
  view.setUint32(20, height);
  return bytes;
}

function jpegHeader(width: number, height: number): Uint8Array {
  const bytes = new Uint8Array(32);
  bytes.set([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10], 0);
  // APP0 payload (14 bytes) — parser must skip it by segment length.
  bytes.set(
    [0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00],
    6,
  );
  bytes.set([0xff, 0xc0, 0x00, 0x11, 0x08], 20);
  bytes[25] = (height >> 8) & 0xff;
  bytes[26] = height & 0xff;
  bytes[27] = (width >> 8) & 0xff;
  bytes[28] = width & 0xff;
  return bytes;
}

function webpVp8xHeader(width: number, height: number): Uint8Array {
  const bytes = new Uint8Array(30);
  bytes.set([0x52, 0x49, 0x46, 0x46], 0); // RIFF
  bytes.set([0x57, 0x45, 0x42, 0x50], 8); // WEBP
  bytes.set([0x56, 0x50, 0x38, 0x58], 12); // VP8X
  const w = width - 1;
  const h = height - 1;
  bytes[24] = w & 0xff;
  bytes[25] = (w >> 8) & 0xff;
  bytes[26] = (w >> 16) & 0xff;
  bytes[27] = h & 0xff;
  bytes[28] = (h >> 8) & 0xff;
  bytes[29] = (h >> 16) & 0xff;
  return bytes;
}

/* ------------------------------------------------------------------ */
/* readImageSize                                                       */
/* ------------------------------------------------------------------ */

describe("readImageSize — header-only decoding", () => {
  it("reads PNG dimensions from IHDR", () => {
    expect(readImageSize(pngHeader(832, 1248))).toEqual({
      width: 832,
      height: 1248,
      format: "png",
    });
  });

  it("reads JPEG dimensions from the SOF segment, skipping APP0", () => {
    expect(readImageSize(jpegHeader(2048, 3072))).toEqual({
      width: 2048,
      height: 3072,
      format: "jpeg",
    });
  });

  it("reads WebP (VP8X) dimensions", () => {
    expect(readImageSize(webpVp8xHeader(832, 1248))).toEqual({
      width: 832,
      height: 1248,
      format: "webp",
    });
  });

  it("returns null for unknown/corrupt headers", () => {
    expect(readImageSize(new Uint8Array([0, 1, 2, 3]))).toBeNull();
    expect(readImageSize(new Uint8Array(0))).toBeNull();
    expect(readImageSize(pngHeader(0, 0))).toBeNull();
  });

  it("isAssetImageFile accepts the four contract extensions, case-insensitively", () => {
    expect(isAssetImageFile("rock/mood-backdrop-dark.jpg")).toBe(true);
    expect(isAssetImageFile("rock/rock-dark-1990s.WEBP")).toBe(true);
    expect(isAssetImageFile("rock/notes.txt")).toBe(false);
    expect(isAssetImageFile("rock/noext")).toBe(false);
  });
});

/* ------------------------------------------------------------------ */
/* Audit logic (synthetic inputs)                                      */
/* ------------------------------------------------------------------ */

const entry = (genre: string, mood: string, decade: BackdropEntry["decade"], assetRef: string) => ({
  genre,
  mood,
  decade,
  assetRef,
});

const NO_DIMENSIONS = {};

describe("auditAssets — approved F1 error policy", () => {
  it("flags a duplicate (genre|mood|decade) key as an ERROR", () => {
    const refs = ["rock/mood-backdrop-dark.jpg", "rock/rock-dark-1980s.jpg"];
    const registry = [
      entry("rock", "Dark", "1980s", refs[0]),
      entry("rock", "Dark", "1980s", refs[1]),
    ];
    const report = auditAssets({ assetRefs: refs, registry, dimensions: NO_DIMENSIONS });
    expect(report.duplicates).toHaveLength(1);
    expect(report.duplicates[0].key).toBe("rock|Dark|1980s");
    expect(report.errors.join("|")).toContain("duplicate key rock|Dark|1980s");
    expect(report.warnings).toEqual([]);
  });

  it("flags an orphan registry entry as an ERROR", () => {
    const registry = [entry("rock", "Dark", "1980s", "rock/mood-backdrop-dark.jpg")];
    const report = auditAssets({ assetRefs: [], registry, dimensions: NO_DIMENSIONS });
    expect(report.registry.orphans).toHaveLength(1);
    expect(report.errors.join("|")).toContain("orphan registry entry");
  });

  it("treats an unparseable file as a WARNING (never fatal)", () => {
    const report = auditAssets({
      assetRefs: ["rock/cover-art.png"],
      registry: [],
      dimensions: NO_DIMENSIONS,
    });
    expect(report.files.unparsed).toHaveLength(1);
    expect(report.warnings.join("|")).toContain("unparsed file: rock/cover-art.png");
    expect(report.errors).toEqual([]);
  });

  it("warns when a valid name is not in the registry (glob/extension mismatch)", () => {
    const report = auditAssets({
      assetRefs: ["rock/rock-dark-1990s.JPG"],
      registry: [],
      dimensions: NO_DIMENSIONS,
    });
    expect(report.files.parsed).toBe(1);
    expect(report.files.notDiscovered).toHaveLength(1);
    expect(report.warnings.join("|")).toContain("not discovered: rock/rock-dark-1990s.JPG");
  });

  it("warns on aspect-ratio drift and on unreadable headers, without failing", () => {
    const refs = ["rock/mood-backdrop-dark.jpg", "pop/mood-backdrop-dark.jpg"];
    const registry = [
      entry("rock", "Dark", "1980s", refs[0]),
      entry("pop", "Dark", "1980s", refs[1]),
    ];
    const dimensions: Record<string, ImageSize | null> = {
      [refs[0]]: { width: 1000, height: 1000, format: "jpeg" },
      [refs[1]]: null,
    };
    const report = auditAssets({ assetRefs: refs, registry, dimensions });
    expect(report.dimensions.checked).toBe(2);
    expect(report.dimensions.warnings).toHaveLength(1);
    expect(report.dimensions.warnings[0].assetRef).toBe(refs[0]);
    expect(report.dimensions.unreadable).toHaveLength(1);
    expect(report.errors).toEqual([]);
  });

  it("accepts the 832×1248 contract size without warnings", () => {
    const refs = ["rock/mood-backdrop-dark.jpg"];
    const registry = [entry("rock", "Dark", "1980s", refs[0])];
    const report = auditAssets({
      assetRefs: refs,
      registry,
      dimensions: { [refs[0]]: { width: 832, height: 1248, format: "jpeg" } },
    });
    expect(report.dimensions.warnings).toEqual([]);
    expect(report.warnings).toEqual([]);
    expect(report.errors).toEqual([]);
  });

  it("builds the genre × decade × mood coverage matrix from the registry", () => {
    const registry = [
      entry("rock", "Dark", "1980s", "rock/mood-backdrop-dark.jpg"),
      entry("rock", "Dreamy", "1980s", "rock/mood-backdrop-dreamy.jpg"),
      entry("rock", "Dark", "1990s", "rock/rock-dark-1990s.jpg"),
    ];
    const report = auditAssets({
      assetRefs: registry.map((e) => e.assetRef),
      registry,
      dimensions: NO_DIMENSIONS,
    });
    expect(report.coverage.totalCells).toBe(ALL_GENRES.length * DECADES.length);
    expect(report.coverage.matrix.rock["1980s"]).toEqual(["Dreamy", "Dark"]);
    expect(report.coverage.matrix.rock["1990s"]).toEqual(["Dark"]);
    expect(report.coverage.matrix.pop["1980s"]).toEqual([]);
    expect(report.coverage.filesCovered).toBe(3);
    expect(
      report.coverage.fullCells + report.coverage.partialCells + report.coverage.emptyCells,
    ).toBe(report.coverage.totalCells);
  });

  it("formatAuditReport is deterministic and shows PASS/FAIL", () => {
    const ok = auditAssets({ assetRefs: [], registry: [], dimensions: NO_DIMENSIONS });
    expect(formatAuditReport(ok)).toBe(formatAuditReport(ok));
    expect(formatAuditReport(ok)).toContain("RESULT: PASS");
    expect(formatAuditReport(ok)).toContain("genre");

    const bad = auditAssets({
      assetRefs: [],
      registry: [entry("rock", "Dark", "1980s", "rock/mood-backdrop-dark.jpg")],
      dimensions: NO_DIMENSIONS,
    });
    expect(formatAuditReport(bad)).toContain("RESULT: FAIL");
    expect(formatAuditReport(bad)).toContain("ERRORS (1)");
  });
});

/* ------------------------------------------------------------------ */
/* Integration — the real manual library                               */
/* ------------------------------------------------------------------ */

const ASSETS_DIR = resolvePath(process.cwd(), "src", "assets");

function listAssetRefs(dir = ASSETS_DIR, prefix = ""): string[] {
  const refs: string[] = [];
  for (const dirent of readdirSync(dir, { withFileTypes: true })) {
    const ref = prefix ? `${prefix}/${dirent.name}` : dirent.name;
    if (dirent.isDirectory()) refs.push(...listAssetRefs(resolvePath(dir, dirent.name), ref));
    else if (isAssetImageFile(dirent.name)) refs.push(ref);
  }
  return refs.sort();
}

describe("real asset library — F1 audit", () => {
  const refs = listAssetRefs();
  const dimensions: Record<string, ImageSize | null> = {};
  for (const ref of refs) {
    dimensions[ref] = readImageSize(new Uint8Array(readFileSync(resolvePath(ASSETS_DIR, ref))));
  }
  const report = auditAssets({ assetRefs: refs, registry: BACKDROP_REGISTRY, dimensions });

  it("prints a readable report", () => {
    // Vitest hides console output for passing tests by default; run this file
    // with `--disable-console-intercept` to see the full audit report.
    console.log(formatAuditReport(report));
    expect(formatAuditReport(report)).toContain("ASSET AUDIT");
  });

  it("has no duplicate keys and no orphan registry entries (errors)", () => {
    expect(report.duplicates).toEqual([]);
    expect(report.registry.orphans).toEqual([]);
    expect(report.errors).toEqual([]);
  });

  it("checks every discovered file in both directions", () => {
    expect(report.files.total).toBeGreaterThan(0);
    expect(report.files.parsed + report.files.unparsed.length).toBe(report.files.total);
    expect(report.dimensions.checked).toBe(report.files.total);
    // Every registry entry was produced by the same glob the app uses.
    expect(report.coverage.filesCovered).toBe(report.registry.total);
  });

  it("decodes every image header (parser self-check on real files)", () => {
    expect(report.dimensions.unreadable).toEqual([]);
  });

  it("keeps the aspect-ratio contract meaningful", () => {
    // Guards against a silently widened tolerance.
    expect(ASPECT_RATIO_TOLERANCE).toBeLessThan(0.05);
    expect(TARGET_ASPECT_RATIO).toBeCloseTo(2 / 3, 5);
    expect(report.coverage.moods).toEqual(REGISTRY_MOODS);
  });
});

/* ------------------------------------------------------------------ */
/* Parser agreement — audit uses the production parser                 */
/* ------------------------------------------------------------------ */

describe("audit parser agreement", () => {
  it("uses parseBackdropFile by default (same rules as the registry)", () => {
    const refs = ["rock/mood-backdrop-dark.jpg"];
    const registry = [entry("rock", "Dark", "1980s", refs[0])];
    const report = auditAssets({ assetRefs: refs, registry, dimensions: NO_DIMENSIONS });
    expect(report.files.unparsed).toEqual([]);
    expect(report.duplicates).toEqual([]);
    expect(parseBackdropFile(`assets/${refs[0]}`)).toMatchObject({
      genre: "rock",
      mood: "Dark",
      decade: "1980s",
    });
  });
});
