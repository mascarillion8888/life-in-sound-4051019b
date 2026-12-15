# LIF — 7.1B Kaynak Kodlarının İnceleme İçin Dışa Aktarımı


**Mod:** STRICT READ-ONLY — yalnızca aktarım belgesi. Orijinal dosyalar değiştirilmedi.


| Alan | Değer |
|---|---|
| Branch | `feat/poster-a0-a3` |
| HEAD | `ea1066ada73ce3cd3f15ad027d52ac813dcd26f2` |
| Oluşturulma (UTC) | `2026-12-14T07:41:04Z` |

## İçindekiler

1. `src/lib/encounters.ts` — 429 satır — SHA-256 `fce1e661a38a3dc091fcb39c3d5301c19a065bbf4dd9bfcb757e49c92cfb2197`
2. `src/lib/encounters.test.ts` — 510 satır — SHA-256 `d2543e4c027bd45ac266ca654a809d6355b6439733562d5e10aa690ccca6de8c`
3. `src/lib/journeyContract.ts` — 195 satır — SHA-256 `7d352fbfc218bcf6a8ff1bc78d9f99e4f59570750fd7f1a9ca64c96477a244ea`
4. `src/lib/journeyContract.test.ts` — 320 satır — SHA-256 `30f706152304cfda82fdb66dba72ae52eb07137b2f14692a72a89b22612ade87`
5. `supabase/migrations/0006_journey_encounters.sql` — 470 satır — SHA-256 `64b699a4254d675505490b33371379cfac0a91d91c68864217cee14c5979cd08`

---

## 1. `src/lib/encounters.ts`

**Dosya yolu:** `src/lib/encounters.ts`
**Satır sayısı:** 429
**SHA-256:** `fce1e661a38a3dc091fcb39c3d5301c19a065bbf4dd9bfcb757e49c92cfb2197`

```ts
/**
 * Music Encounter contract — pure types + normalization.
 *
 * Hierarchy: Journey → Stage[8] → MusicEncounter[0..n] → TrackRef[1..n].
 *
 * Only user-declared data lives here: the encounter age the listener states,
 * their story/emotion, and the tracks they attached. Provider data (title,
 * release year, genre) rides along untouched; derived values (decade,
 * timeline sort keys, coverage) are NOT part of this module — see
 * `journeyContract.ts`.
 *
 * Everything in this file is pure and deterministic: no localStorage, no
 * network, no clock, no random ids. The same input always yields the same
 * output, which is what lets the adapter stay a pure function.
 */
import { isPeriod, type Period } from "./art/listenerPeriod";
import type { Song } from "./song/types";

/** The age the listener says they were. Never derived from a release year. */
export type EncounterAge =
  | { kind: "exact"; value: number }
  | { kind: "range"; from: number; to: number }
  | { kind: "unknown" };

/**
 * A track carried by an encounter — the narrowed view of `Song`.
 *
 * Identity stays `(provider, providerId)`, exactly as `Song` and
 * `withLocalPeriods` rely on. A manual entry is not "provider-less": it
 * carries `provider: "manual"` and a generated UUID, and is told apart from a
 * verified track by the absence of `verified`.
 *
 * `previewUrl` is intentionally not carried: the poster never plays audio.
 */
export type TrackRef = {
  provider: Song["provider"];
  providerId: string;
  title: string;
  artist: string;
  album: string | null;
  artworkUrl: string | null;
  releaseYear: number | null;
  isrc: string | null;
  /** Present only when a provider matched the track (`Song.verified === true`). */
  verified?: true;
  /** Listener-chosen life period — song level, never encounter level. */
  period?: Period;
  genre?: string | null;
  mood?: string | null;
};

/** One moment in the listener's life: an age (or range) plus the tracks it holds. */
export type MusicEncounter = {
  id: string;
  stageQuestionId: number;
  age: EncounterAge;
  story?: string;
  emotion?: string;
  tracks: TrackRef[];
};

/** Encounter list per journey question id (1..8). Mirrors `answers` / `songs`. */
export type EncounterMap = Record<number, MusicEncounter[]>;

export type EncounterDiagnosticCode =
  | "invalid-stage-key"
  | "invalid-stage-value"
  | "invalid-encounter"
  | "invalid-age"
  | "invalid-track"
  | "empty-encounter"
  | "stage-mismatch"
  | "unknown-stage"
  | "duplicate-id"
  | "invalid-story"
  | "invalid-emotion"
  | "invalid-card-stage"
  | "duplicate-card-stage";

/** A normalization finding. Never thrown — always reported alongside the data. */
export type EncounterDiagnostic = {
  code: EncounterDiagnosticCode;
  stageQuestionId?: number;
  encounterId?: string;
  detail?: string;
};

export type NormalizedEncounters = {
  encounters: EncounterMap;
  diagnostics: EncounterDiagnostic[];
  /** True when the source carried an `encounters` field — even an empty one. */
  present: boolean;
};

/** Minimal journey shape this module reads. Keeps it free of storage imports. */
export type EncounterSource = {
  songs?: Record<number, Song> | null;
  encounters?: unknown;
};

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

function nonEmptyStringOrNull(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function finiteOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function isNonNegativeFinite(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

/**
 * Track validity — the same rules as `isValidSong` (journey-storage):
 * `provider`, `providerId` and `title` must be non-empty; `artist` must be a
 * string but MAY be empty (manual entries). Nullable fields are not required.
 *
 * Kept here (instead of importing `isValidSong`) so this module stays free of
 * the storage layer; `encounters.test.ts` asserts the two agree.
 */
export function isValidTrackRef(value: unknown): value is TrackRef {
  if (!value || typeof value !== "object") return false;
  const v = value as Record<string, unknown>;
  return (
    isNonEmptyString(v.provider) &&
    isNonEmptyString(v.providerId) &&
    isNonEmptyString(v.title) &&
    typeof v.artist === "string"
  );
}

/**
 * Coerce a valid track to its canonical shape — mirrors `normalizeSong`:
 * every nullable field is always present (invalid input collapses to null),
 * `verified` appears only when true, `period` only when a known period.
 */
export function normalizeTrackRef(track: TrackRef): TrackRef {
  const out: TrackRef = {
    provider: track.provider,
    providerId: track.providerId,
    title: track.title,
    artist: typeof track.artist === "string" ? track.artist : "",
    album: nonEmptyStringOrNull(track.album),
    artworkUrl: nonEmptyStringOrNull(track.artworkUrl),
    releaseYear: finiteOrNull(track.releaseYear),
    isrc: nonEmptyStringOrNull(track.isrc),
    genre: nonEmptyStringOrNull(track.genre),
    mood: nonEmptyStringOrNull(track.mood),
  };
  if (track.verified === true) out.verified = true;
  if (isPeriod(track.period)) out.period = track.period;
  return out;
}

/** Narrow a `Song` into a `TrackRef` (dropping `previewUrl`). Returns null when invalid. */
export function trackRefFromSong(song: unknown): TrackRef | null {
  if (!song || typeof song !== "object") return null;
  const s = song as Partial<Song>;
  const candidate: TrackRef = {
    provider: s.provider as Song["provider"],
    providerId: s.providerId as string,
    title: s.title as string,
    artist: typeof s.artist === "string" ? s.artist : "",
    album: s.album ?? null,
    artworkUrl: s.artworkUrl ?? null,
    releaseYear: s.releaseYear ?? null,
    isrc: s.isrc ?? null,
    verified: s.verified === true ? true : undefined,
    period: s.period ?? undefined,
    genre: s.genre ?? null,
    mood: s.mood ?? null,
  };
  if (!isValidTrackRef(candidate)) return null;
  return normalizeTrackRef(candidate);
}

/** True when the age object is well formed (negative / inverted ranges are not). */
export function isValidEncounterAge(value: unknown): value is EncounterAge {
  if (!value || typeof value !== "object") return false;
  const v = value as Record<string, unknown>;
  if (v.kind === "exact") return isNonNegativeFinite(v.value);
  if (v.kind === "range") {
    return (
      isNonNegativeFinite(v.from) &&
      isNonNegativeFinite(v.to) &&
      (v.to as number) >= (v.from as number)
    );
  }
  return v.kind === "unknown";
}

/**
 * Normalize an age. An invalid age becomes `unknown` — it is never guessed or
 * clamped into a plausible number.
 */
export function normalizeEncounterAge(value: unknown): EncounterAge {
  if (!isValidEncounterAge(value)) return { kind: "unknown" };
  if (value.kind === "exact") return { kind: "exact", value: value.value };
  if (value.kind === "range") return { kind: "range", from: value.from, to: value.to };
  return { kind: "unknown" };
}

/** First free id: `base`, else `base-2`, `base-3`, … — deterministic, no clock. */
function uniqueId(base: string, taken: Set<string>): string {
  if (!taken.has(base)) return base;
  let suffix = 2;
  while (taken.has(`${base}-${suffix}`)) suffix += 1;
  return `${base}-${suffix}`;
}

function normalizeEncounter(
  raw: unknown,
  stageQuestionId: number,
  index: number,
  ids: { used: Set<string>; reserved: Set<string> },
  diagnostics: EncounterDiagnostic[],
): MusicEncounter | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    diagnostics.push({ code: "invalid-encounter", stageQuestionId, detail: String(index) });
    return null;
  }
  const v = raw as Record<string, unknown>;
  // Deterministic fallback id: no clock, no random source. A generated id must
  // never take an id an explicit entry owns, and a repeated explicit id is
  // suffixed rather than silently replacing the earlier encounter.
  const explicitId = isNonEmptyString(v.id) ? v.id : null;
  const baseId = explicitId ?? `stage-${stageQuestionId}-${index}`;
  const taken = new Set([...ids.used, ...ids.reserved]);
  let id = baseId;
  if (ids.used.has(baseId) || (!explicitId && ids.reserved.has(baseId))) {
    id = uniqueId(baseId, taken);
    diagnostics.push({
      code: "duplicate-id",
      stageQuestionId,
      encounterId: baseId,
      detail: `assigned=${id}`,
    });
  }

  if (typeof v.stageQuestionId === "number" && v.stageQuestionId !== stageQuestionId) {
    diagnostics.push({
      code: "stage-mismatch",
      stageQuestionId,
      encounterId: id,
      detail: `record=${stageQuestionId} encounter=${v.stageQuestionId}`,
    });
  }

  const age = normalizeEncounterAge(v.age);
  if (!isValidEncounterAge(v.age)) {
    diagnostics.push({ code: "invalid-age", stageQuestionId, encounterId: id });
  }

  const tracks: TrackRef[] = [];
  if (Array.isArray(v.tracks)) {
    v.tracks.forEach((track, trackIndex) => {
      if (isValidTrackRef(track)) {
        tracks.push(normalizeTrackRef(track));
      } else {
        diagnostics.push({
          code: "invalid-track",
          stageQuestionId,
          encounterId: id,
          detail: String(trackIndex),
        });
      }
    });
  } else if (v.tracks !== undefined) {
    diagnostics.push({
      code: "invalid-track",
      stageQuestionId,
      encounterId: id,
      detail: "tracks-not-an-array",
    });
  }

  // An encounter without a single valid track is not a music encounter.
  if (tracks.length === 0) {
    diagnostics.push({ code: "empty-encounter", stageQuestionId, encounterId: id });
    return null;
  }

  ids.used.add(id);

  const encounter: MusicEncounter = { id, stageQuestionId, age, tracks };
  // Text fields: strings are trimmed, blanks dropped, and a non-string value is
  // reported instead of vanishing. `null` means "explicitly none" (no report).
  if (v.story !== undefined && v.story !== null && typeof v.story !== "string") {
    diagnostics.push({ code: "invalid-story", stageQuestionId, encounterId: id });
  } else if (typeof v.story === "string" && v.story.trim().length > 0) {
    encounter.story = v.story.trim();
  }
  if (v.emotion !== undefined && v.emotion !== null && typeof v.emotion !== "string") {
    diagnostics.push({ code: "invalid-emotion", stageQuestionId, encounterId: id });
  } else if (typeof v.emotion === "string" && v.emotion.trim().length > 0) {
    encounter.emotion = v.emotion.trim();
  }
  return encounter;
}

/**
 * Validate and normalize a persisted `encounters` payload (JSONB or
 * localStorage). The record key is the source of truth for the stage: a
 * mismatching `stageQuestionId` is reported and then overwritten from the key.
 */
export function normalizeEncounters(raw: unknown): NormalizedEncounters {
  const encounters: EncounterMap = {};
  const diagnostics: EncounterDiagnostic[] = [];
  const present = raw !== undefined && raw !== null;

  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { encounters, diagnostics, present };
  }

  for (const [rawKey, rawList] of Object.entries(raw as Record<string, unknown>)) {
    const stageQuestionId = Number(rawKey);
    if (!Number.isInteger(stageQuestionId) || stageQuestionId < 1) {
      diagnostics.push({ code: "invalid-stage-key", detail: rawKey });
      continue;
    }
    if (!Array.isArray(rawList)) {
      diagnostics.push({ code: "invalid-stage-value", stageQuestionId });
      continue;
    }
    // Pass 1 — reserve every explicit id in this stage up front, so a
    // generated id can never take one that appears later in the array.
    const reserved = new Set<string>();
    for (const rawEncounter of rawList) {
      if (rawEncounter && typeof rawEncounter === "object" && !Array.isArray(rawEncounter)) {
        const rawId = (rawEncounter as Record<string, unknown>).id;
        if (isNonEmptyString(rawId)) reserved.add(rawId);
      }
    }
    const used = new Set<string>();
    const list: MusicEncounter[] = [];
    rawList.forEach((rawEncounter, index) => {
      const normalized = normalizeEncounter(
        rawEncounter,
        stageQuestionId,
        index,
        { used, reserved },
        diagnostics,
      );
      if (normalized) list.push(normalized);
    });
    // Keep the key even when the list is empty: "explicitly cleared" must stay
    // distinguishable from "never had encounters" (which has no key at all).
    encounters[stageQuestionId] = list;
  }

  return { encounters, diagnostics, present };
}

/**
 * Legacy bridge: one encounter per answered question, built from `songs`.
 *
 * The age is always `unknown` — the old model never captured a listening age,
 * and inventing one (or reusing `releaseYear`) would turn a guess into a
 * personal claim. No story/emotion is created either.
 */
export function synthesizeEncountersFromSongs(
  songs: Record<number, Song> | null | undefined,
): EncounterMap {
  const encounters: EncounterMap = {};
  if (!songs || typeof songs !== "object") return encounters;

  const ids = Object.keys(songs)
    .map(Number)
    .filter((id) => Number.isInteger(id) && id >= 1)
    .sort((a, b) => a - b);

  for (const id of ids) {
    const track = trackRefFromSong(songs[id]);
    if (!track) continue;
    encounters[id] = [
      {
        id: `legacy-${id}`,
        stageQuestionId: id,
        age: { kind: "unknown" },
        tracks: [track],
      },
    ];
  }
  return encounters;
}

/**
 * Read rule for the dual-write transition.
 *
 * - `encounters` absent → every stage is synthesized from legacy `songs`.
 * - `encounters` present but empty (`{}` / `[]`) → explicit clear, no fallback.
 * - `encounters` present with stage keys → a stage that has a key (even an
 *   empty list) wins; a stage with no key falls back to its legacy song.
 *
 * Nothing is written back — that is a separate (unapproved) step.
 */
export function resolveEncounters(
  source: EncounterSource | null | undefined,
): NormalizedEncounters {
  if (!source) return { encounters: {}, diagnostics: [], present: false };

  const normalized = normalizeEncounters(source.encounters);

  // Presence is meaningful. An absent field means "old journey, read the
  // legacy songs". A present field means the encounter store owns the data:
  // an empty payload is an explicit clear and must never resurrect legacy
  // songs, and a stage key that exists (even as an empty list) wins over them.
  if (!normalized.present) {
    return {
      encounters: synthesizeEncountersFromSongs(source.songs),
      diagnostics: [],
      present: false,
    };
  }

  if (Object.keys(normalized.encounters).length === 0) return normalized;

  const merged: EncounterMap = { ...normalized.encounters };
  for (const [key, list] of Object.entries(synthesizeEncountersFromSongs(source.songs))) {
    const id = Number(key);
    if (!(id in merged)) merged[id] = list;
  }

  return { encounters: merged, diagnostics: normalized.diagnostics, present: true };
}
```

<!-- END OF FILE: src/lib/encounters.ts -->

## 2. `src/lib/encounters.test.ts`

**Dosya yolu:** `src/lib/encounters.test.ts`
**Satır sayısı:** 510
**SHA-256:** `d2543e4c027bd45ac266ca654a809d6355b6439733562d5e10aa690ccca6de8c`

```ts
import { describe, expect, it } from "vitest";

import { isValidSong } from "./journey-storage";
import type { Song } from "./song/types";
import {
  isValidEncounterAge,
  isValidTrackRef,
  normalizeEncounterAge,
  normalizeEncounters,
  normalizeTrackRef,
  resolveEncounters,
  synthesizeEncountersFromSongs,
  trackRefFromSong,
  type MusicEncounter,
  type TrackRef,
} from "./encounters";

const song = (over: Partial<Song> = {}): Song => ({
  provider: "itunes",
  providerId: "1",
  title: "A Song",
  artist: "An Artist",
  album: null,
  artworkUrl: null,
  releaseYear: null,
  previewUrl: null,
  isrc: null,
  ...over,
});

const track = (over: Partial<TrackRef> = {}): TrackRef => ({
  provider: "itunes",
  providerId: "t-1",
  title: "A Song",
  artist: "An Artist",
  album: null,
  artworkUrl: null,
  releaseYear: null,
  isrc: null,
  ...over,
});

const encounter = (over: Partial<MusicEncounter> = {}): MusicEncounter => ({
  id: "e1",
  stageQuestionId: 1,
  age: { kind: "exact", value: 9 },
  tracks: [track()],
  ...over,
});

/** Raw (untrusted) shape, as it would arrive from JSONB / localStorage. */
const rawEncounter = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  id: "e1",
  stageQuestionId: 1,
  age: { kind: "exact", value: 9 },
  tracks: [track()],
  ...over,
});

describe("isValidTrackRef", () => {
  it("accepts a provider track", () => {
    expect(isValidTrackRef(track())).toBe(true);
  });

  it("accepts a manual track with an empty artist", () => {
    expect(isValidTrackRef(track({ provider: "manual", artist: "" }))).toBe(true);
  });

  it("rejects empty provider, providerId or title", () => {
    expect(isValidTrackRef(track({ provider: "" as unknown as TrackRef["provider"] }))).toBe(false);
    expect(isValidTrackRef(track({ providerId: "" }))).toBe(false);
    expect(isValidTrackRef(track({ title: "" }))).toBe(false);
  });

  it("rejects a non-string artist", () => {
    expect(isValidTrackRef({ ...track(), artist: 3 })).toBe(false);
  });

  it("rejects non-objects", () => {
    expect(isValidTrackRef(null)).toBe(false);
    expect(isValidTrackRef("track")).toBe(false);
  });

  it("agrees with isValidSong on the same input", () => {
    const asTrack = (s: Partial<Song>) => ({
      provider: s.provider,
      providerId: s.providerId,
      title: s.title,
      artist: s.artist,
      album: s.album ?? null,
      artworkUrl: s.artworkUrl ?? null,
      releaseYear: s.releaseYear ?? null,
      isrc: s.isrc ?? null,
    });
    const cases: Partial<Song>[] = [
      song(),
      song({ provider: "manual", providerId: "uuid", artist: "" }),
      song({ provider: "musicbrainz", providerId: "mbid" }),
      song({ title: "" }),
      song({ providerId: "" }),
      song({ provider: "" as unknown as Song["provider"] }),
      { ...song(), artist: undefined },
    ];
    for (const value of cases) {
      expect(isValidTrackRef(asTrack(value))).toBe(isValidSong(value));
    }
  });
});

describe("normalizeTrackRef", () => {
  it("always emits the nullable fields as null", () => {
    expect(normalizeTrackRef(track())).toEqual({
      provider: "itunes",
      providerId: "t-1",
      title: "A Song",
      artist: "An Artist",
      album: null,
      artworkUrl: null,
      releaseYear: null,
      isrc: null,
      genre: null,
      mood: null,
    });
  });

  it("turns empty nullable strings into null, like normalizeSong", () => {
    const normalized = normalizeTrackRef(
      track({ album: "", artworkUrl: "", isrc: "", genre: "", mood: "" }),
    );
    expect(normalized).toMatchObject({
      album: null,
      artworkUrl: null,
      isrc: null,
      genre: null,
      mood: null,
    });
  });

  it("keeps verified only when true", () => {
    expect(normalizeTrackRef(track({ verified: true })).verified).toBe(true);
    expect("verified" in normalizeTrackRef(track())).toBe(false);
    expect("verified" in normalizeTrackRef(track({ verified: false as unknown as true }))).toBe(
      false,
    );
  });

  it("keeps period only when it is a known period", () => {
    expect(normalizeTrackRef(track({ period: "teen" })).period).toBe("teen");
    expect("period" in normalizeTrackRef(track())).toBe(false);
    expect(
      "period" in normalizeTrackRef(track({ period: "someday" as unknown as TrackRef["period"] })),
    ).toBe(false);
  });

  it("drops non-finite release years and non-string genre/mood", () => {
    const normalized = normalizeTrackRef({
      ...track(),
      releaseYear: Number.NaN as unknown as number,
      genre: 7 as unknown as string,
      mood: undefined,
    });
    expect(normalized.releaseYear).toBeNull();
    expect(normalized.genre).toBeNull();
    expect(normalized.mood).toBeNull();
  });
});

describe("trackRefFromSong", () => {
  it("narrows a Song and keeps its identity and period", () => {
    const ref = trackRefFromSong(
      song({ provider: "spotify", providerId: "sp-9", period: "youth", verified: true }),
    );
    expect(ref).toMatchObject({
      provider: "spotify",
      providerId: "sp-9",
      title: "A Song",
      artist: "An Artist",
      period: "youth",
      verified: true,
    });
  });

  it("returns null for an invalid song", () => {
    expect(trackRefFromSong(song({ title: "" }))).toBeNull();
    expect(trackRefFromSong(null)).toBeNull();
  });

  it("does not carry previewUrl", () => {
    const ref = trackRefFromSong(song({ previewUrl: "https://example.test/a.m4a" }));
    expect(ref).not.toBeNull();
    expect(Object.keys(ref as TrackRef)).not.toContain("previewUrl");
  });
});

describe("normalizeEncounterAge", () => {
  it("keeps an exact age", () => {
    expect(normalizeEncounterAge({ kind: "exact", value: 9 })).toEqual({ kind: "exact", value: 9 });
  });

  it("keeps a valid range", () => {
    expect(normalizeEncounterAge({ kind: "range", from: 11, to: 12 })).toEqual({
      kind: "range",
      from: 11,
      to: 12,
    });
  });

  it("turns a negative exact age into unknown", () => {
    expect(normalizeEncounterAge({ kind: "exact", value: -1 })).toEqual({ kind: "unknown" });
  });

  it("turns a negative range start into unknown", () => {
    expect(normalizeEncounterAge({ kind: "range", from: -1, to: 12 })).toEqual({
      kind: "unknown",
    });
  });

  it("turns an inverted range into unknown", () => {
    expect(normalizeEncounterAge({ kind: "range", from: 12, to: 11 })).toEqual({
      kind: "unknown",
    });
  });

  it("turns non-finite values into unknown", () => {
    expect(normalizeEncounterAge({ kind: "exact", value: Number.NaN })).toEqual({
      kind: "unknown",
    });
    expect(normalizeEncounterAge({ kind: "exact", value: Number.POSITIVE_INFINITY })).toEqual({
      kind: "unknown",
    });
  });

  it("turns missing or malformed ages into unknown", () => {
    expect(normalizeEncounterAge(undefined)).toEqual({ kind: "unknown" });
    expect(normalizeEncounterAge(null)).toEqual({ kind: "unknown" });
    expect(normalizeEncounterAge({ kind: "exact" })).toEqual({ kind: "unknown" });
    expect(normalizeEncounterAge({ kind: "sometimes" })).toEqual({ kind: "unknown" });
  });

  it("accepts a zero age", () => {
    expect(normalizeEncounterAge({ kind: "exact", value: 0 })).toEqual({ kind: "exact", value: 0 });
    expect(isValidEncounterAge({ kind: "exact", value: 0 })).toBe(true);
  });
});

describe("normalizeEncounters", () => {
  it("derives stageQuestionId from the record key and reports a mismatch", () => {
    const result = normalizeEncounters({ 2: [rawEncounter({ stageQuestionId: 5 })] });
    expect(result.encounters[2][0].stageQuestionId).toBe(2);
    expect(result.diagnostics).toContainEqual(
      expect.objectContaining({ code: "stage-mismatch", stageQuestionId: 2 }),
    );
  });

  it("drops invalid tracks but keeps valid ones", () => {
    const result = normalizeEncounters({
      1: [rawEncounter({ tracks: [{ ...track(), title: "" }, track({ providerId: "ok" })] })],
    });
    expect(result.encounters[1][0].tracks).toHaveLength(1);
    expect(result.encounters[1][0].tracks[0].providerId).toBe("ok");
    expect(result.diagnostics).toContainEqual(
      expect.objectContaining({ code: "invalid-track", stageQuestionId: 1 }),
    );
  });

  it("drops an encounter without any valid track and reports it", () => {
    const result = normalizeEncounters({ 1: [rawEncounter({ tracks: [] })] });
    // The stage key survives as an explicit empty list: "cleared" must stay
    // distinguishable from "never had encounters".
    expect(result.encounters[1]).toEqual([]);
    expect(result.diagnostics).toContainEqual(
      expect.objectContaining({ code: "empty-encounter", stageQuestionId: 1 }),
    );
  });

  it("keeps multiple encounters and multiple tracks", () => {
    const result = normalizeEncounters({
      1: [
        rawEncounter({ id: "a", age: { kind: "exact", value: 9 } }),
        rawEncounter({
          id: "b",
          age: { kind: "range", from: 11, to: 12 },
          tracks: [track({ providerId: "x" }), track({ providerId: "y" })],
        }),
      ],
    });
    expect(result.encounters[1].map((e) => e.id)).toEqual(["a", "b"]);
    expect(result.encounters[1][1].tracks).toHaveLength(2);
  });

  it("reports invalid stage keys and non-array stage values", () => {
    const result = normalizeEncounters({ nope: [], 3: "not-an-array" });
    expect(result.encounters).toEqual({});
    expect(result.diagnostics).toContainEqual(
      expect.objectContaining({ code: "invalid-stage-key", detail: "nope" }),
    );
    expect(result.diagnostics).toContainEqual(
      expect.objectContaining({ code: "invalid-stage-value", stageQuestionId: 3 }),
    );
  });

  it("rejects a zero or negative stage key", () => {
    const result = normalizeEncounters({ 0: [rawEncounter()], "-1": [rawEncounter()] });
    expect(result.encounters).toEqual({});
    expect(result.diagnostics.filter((d) => d.code === "invalid-stage-key")).toHaveLength(2);
  });

  it("generates a deterministic id when one is missing", () => {
    const result = normalizeEncounters({ 2: [{ age: { kind: "unknown" }, tracks: [track()] }] });
    expect(result.encounters[2][0].id).toBe("stage-2-0");
  });

  it("never gives a generated id to an explicit id's owner", () => {
    const result = normalizeEncounters({
      1: [{ age: { kind: "unknown" }, tracks: [track()] }, rawEncounter({ id: "stage-1-0" })],
    });
    const ids = result.encounters[1].map((e) => e.id);
    expect(new Set(ids).size).toBe(2);
    expect(ids[1]).toBe("stage-1-0");
    expect(ids[0]).not.toBe("stage-1-0");
    expect(result.diagnostics).toContainEqual(
      expect.objectContaining({ code: "duplicate-id", stageQuestionId: 1 }),
    );
  });

  it("suffixes a repeated explicit id without losing either encounter", () => {
    const result = normalizeEncounters({
      1: [rawEncounter({ id: "same" }), rawEncounter({ id: "same", story: "second" })],
    });
    const list = result.encounters[1];
    expect(list).toHaveLength(2);
    expect(list[0].id).toBe("same");
    expect(list[1].id).toBe("same-2");
    expect(list[1].story).toBe("second");
    expect(result.diagnostics).toContainEqual(
      expect.objectContaining({ code: "duplicate-id", stageQuestionId: 1 }),
    );
  });

  it("keeps id collision handling deterministic", () => {
    const input = {
      1: [rawEncounter({ id: "same" }), rawEncounter({ id: "same" }), { tracks: [track()] }],
    };
    expect(normalizeEncounters(input)).toEqual(normalizeEncounters(input));
    expect(normalizeEncounters(input).encounters[1].map((e) => e.id)).toEqual([
      "same",
      "same-2",
      "stage-1-2",
    ]);
  });

  it("reports non-string story/emotion instead of dropping them silently", () => {
    const result = normalizeEncounters({
      1: [rawEncounter({ story: 42, emotion: { text: "x" } })],
    });
    expect(result.diagnostics).toContainEqual(
      expect.objectContaining({ code: "invalid-story", stageQuestionId: 1 }),
    );
    expect(result.diagnostics).toContainEqual(
      expect.objectContaining({ code: "invalid-emotion", stageQuestionId: 1 }),
    );
    expect(result.encounters[1][0].story).toBeUndefined();
    expect(result.encounters[1][0].emotion).toBeUndefined();
  });

  it("treats a null story/emotion as explicitly none", () => {
    const result = normalizeEncounters({ 1: [rawEncounter({ story: null, emotion: null })] });
    expect(
      result.diagnostics.filter((d) => d.code === "invalid-story" || d.code === "invalid-emotion"),
    ).toHaveLength(0);
    expect(result.encounters[1][0].story).toBeUndefined();
  });

  it("trims story/emotion and drops empty ones", () => {
    const result = normalizeEncounters({
      1: [
        rawEncounter({ story: "  a rainy afternoon  ", emotion: "  grief  " }),
        rawEncounter({ id: "b", story: "   ", emotion: "" }),
      ],
    });
    expect(result.encounters[1][0].story).toBe("a rainy afternoon");
    expect(result.encounters[1][0].emotion).toBe("grief");
    expect(result.encounters[1][1].story).toBeUndefined();
    expect(result.encounters[1][1].emotion).toBeUndefined();
  });

  it("is deterministic across calls", () => {
    const input = { 1: [rawEncounter({ age: { kind: "exact", value: -4 } })] };
    expect(normalizeEncounters(input)).toEqual(normalizeEncounters(input));
  });

  it("returns empty output for non-object payloads", () => {
    expect(normalizeEncounters(null)).toEqual({ encounters: {}, diagnostics: [], present: false });
    expect(normalizeEncounters(undefined)).toEqual({
      encounters: {},
      diagnostics: [],
      present: false,
    });
    expect(normalizeEncounters([])).toEqual({ encounters: {}, diagnostics: [], present: true });
    expect(normalizeEncounters("x")).toEqual({ encounters: {}, diagnostics: [], present: true });
  });

  it("reports whether the encounters field was present at all", () => {
    expect(normalizeEncounters(undefined).present).toBe(false);
    expect(normalizeEncounters(null).present).toBe(false);
    expect(normalizeEncounters({}).present).toBe(true);
    expect(normalizeEncounters({ 1: [] }).present).toBe(true);
  });
});

describe("synthesizeEncountersFromSongs", () => {
  it("creates one unknown-age encounter per song", () => {
    const result = synthesizeEncountersFromSongs({
      1: song({ providerId: "a" }),
      2: song({ providerId: "b" }),
    });
    expect(Object.keys(result).map(Number)).toEqual([1, 2]);
    expect(result[1][0]).toMatchObject({
      id: "legacy-1",
      stageQuestionId: 1,
      age: { kind: "unknown" },
    });
    expect(result[1][0].story).toBeUndefined();
    expect(result[1][0].emotion).toBeUndefined();
  });

  it("preserves provider fields, period and verified", () => {
    const result = synthesizeEncountersFromSongs({
      3: song({
        provider: "itunes",
        providerId: "42",
        album: "Album",
        releaseYear: 1973,
        period: "teen",
        verified: true,
        genre: "rock",
        mood: "Nostalgic",
      }),
    });
    expect(result[3][0].tracks[0]).toMatchObject({
      providerId: "42",
      album: "Album",
      releaseYear: 1973,
      period: "teen",
      verified: true,
      genre: "rock",
      mood: "Nostalgic",
    });
  });

  it("keeps manual entries", () => {
    const result = synthesizeEncountersFromSongs({
      1: song({ provider: "manual", providerId: "uuid-1", artist: "" }),
    });
    expect(result[1][0].tracks[0]).toMatchObject({ provider: "manual", artist: "" });
  });

  it("skips invalid songs and handles empty input", () => {
    expect(synthesizeEncountersFromSongs({ 1: song({ title: "" }) })).toEqual({});
    expect(synthesizeEncountersFromSongs(null)).toEqual({});
    expect(synthesizeEncountersFromSongs(undefined)).toEqual({});
  });
});

describe("resolveEncounters", () => {
  it("prefers stored encounters over legacy songs for the same stage", () => {
    const result = resolveEncounters({
      songs: { 1: song({ providerId: "legacy" }) },
      encounters: { 1: [encounter({ id: "new", tracks: [track({ providerId: "new-track" })] })] },
    });
    expect(result.encounters[1][0].id).toBe("new");
    expect(result.encounters[1][0].tracks[0].providerId).toBe("new-track");
  });

  it("falls back to songs for stages without encounters", () => {
    const result = resolveEncounters({
      songs: { 1: song({ providerId: "a" }), 2: song({ providerId: "b" }) },
      encounters: { 1: [encounter({ id: "new" })] },
    });
    expect(result.encounters[1][0].id).toBe("new");
    expect(result.encounters[2][0].id).toBe("legacy-2");
  });

  it("does not fall back when a stage was explicitly emptied", () => {
    const result = resolveEncounters({
      songs: { 1: song() },
      encounters: { 1: [] },
    });
    expect(result.encounters[1]).toEqual([]);
  });

  it("falls back for every stage when the encounters field is absent", () => {
    const result = resolveEncounters({ songs: { 1: song() } });
    expect(result.encounters[1][0].id).toBe("legacy-1");
  });

  it("treats an empty encounters map as an explicit clear", () => {
    const result = resolveEncounters({ songs: { 1: song() }, encounters: {} });
    expect(result.encounters).toEqual({});
  });

  it("treats an empty encounters array as an explicit clear", () => {
    const result = resolveEncounters({ songs: { 1: song() }, encounters: [] });
    expect(result.encounters).toEqual({});
  });

  it("returns empty output for a null source", () => {
    expect(resolveEncounters(null)).toEqual({ encounters: {}, diagnostics: [], present: false });
  });
});
```

<!-- END OF FILE: src/lib/encounters.test.ts -->

## 3. `src/lib/journeyContract.ts`

**Dosya yolu:** `src/lib/journeyContract.ts`
**Satır sayısı:** 195
**SHA-256:** `7d352fbfc218bcf6a8ff1bc78d9f99e4f59570750fd7f1a9ca64c96477a244ea`

```ts
/**
 * Journey → Stage → Encounter adapter (pure).
 *
 * Turns the persisted journey shape (`songs` + optional `encounters`) into the
 * two views the poster layer needs:
 *
 *   - `stages`: the eight stages in question order, identity preserved;
 *   - `timeline`: the same encounters ordered by the listener's stated age.
 *
 * Everything computed here — sort keys, precision, coverage — is derived on
 * every call and never written back. The source data stays the user's.
 */
import { resolveEncounters, type EncounterDiagnostic, type MusicEncounter } from "./encounters";
import { buildLifeCards, type LifeCard } from "./soundmap/lifeCards";
import type { Song } from "./song/types";

export type StageContract = {
  /** 0-based card position. */
  cardIndex: number;
  /** 1-based journey question id — the encounter map key. */
  questionId: number;
  /** Stage title from the life card (never invented). */
  stageTitle: string;
  encounters: MusicEncounter[];
};

export type TimelinePrecision = "exact" | "range" | "unknown";

export type TimelineEntry = {
  encounterId: string;
  /** Original stage — kept so chronology never erases the stage relation. */
  stageQuestionId: number;
  /** exact → value, range → from, unknown → null. */
  sortKey: number | null;
  /** range → to; null otherwise. */
  upperKey: number | null;
  precision: TimelinePrecision;
  /** True only for unknown ages; those entries sort last. */
  unplaced: boolean;
};

export type Coverage = {
  stages: number;
  encounters: number;
  tracks: number;
  /** Encounters with a stated age (exact or range). */
  ages: number;
  stories: number;
  emotions: number;
};

export type JourneyContract = {
  stages: StageContract[];
  timeline: TimelineEntry[];
  coverage: Coverage;
  diagnostics: EncounterDiagnostic[];
};

export type ComposeJourneyContractInput = {
  /**
   * Optional life cards. Supplied cards override the canonical card of their
   * own stage only; missing stages are filled from the canonical eight, so the
   * contract always carries all eight stages.
   */
  cards?: readonly LifeCard[];
  songs?: Record<number, Song> | null;
  /** Raw persisted encounters (untrusted: JSONB / localStorage). */
  encounters?: unknown;
};

function timelineKeys(age: MusicEncounter["age"]): {
  sortKey: number | null;
  upperKey: number | null;
  precision: TimelinePrecision;
} {
  if (age.kind === "exact") return { sortKey: age.value, upperKey: null, precision: "exact" };
  if (age.kind === "range") return { sortKey: age.from, upperKey: age.to, precision: "range" };
  return { sortKey: null, upperKey: null, precision: "unknown" };
}

type TimelineDraft = {
  entry: TimelineEntry;
  stageOrder: number;
  encounterIndex: number;
};

/**
 * Chronological order: stated ages ascending (a range sorts by its start),
 * ties broken by stage order then encounter order, and unknown ages last.
 */
function compareDrafts(a: TimelineDraft, b: TimelineDraft): number {
  const aKey = a.entry.sortKey;
  const bKey = b.entry.sortKey;
  if (aKey === null && bKey === null) {
    return a.stageOrder - b.stageOrder || a.encounterIndex - b.encounterIndex;
  }
  if (aKey === null) return 1;
  if (bKey === null) return -1;
  return aKey - bKey || a.stageOrder - b.stageOrder || a.encounterIndex - b.encounterIndex;
}

export function composeJourneyContract(input: ComposeJourneyContractInput = {}): JourneyContract {
  const canonical = buildLifeCards();
  const diagnostics: EncounterDiagnostic[] = [];
  const byQuestion = new Map<number, LifeCard>();

  // Supplied cards fill their own stage only. A card that names an unknown
  // stage, disagrees with its own index, or repeats a stage is reported and
  // dropped — it is never reassigned to a different stage.
  for (const card of input.cards ?? []) {
    const questionId = card.songIndex;
    if (!Number.isInteger(questionId) || questionId < 1 || questionId > canonical.length) {
      diagnostics.push({
        code: "invalid-card-stage",
        stageQuestionId: questionId,
        detail: `songIndex=${String(questionId)}`,
      });
      continue;
    }
    if (card.index !== questionId - 1) {
      diagnostics.push({
        code: "invalid-card-stage",
        stageQuestionId: questionId,
        detail: `index=${card.index}`,
      });
      continue;
    }
    if (byQuestion.has(questionId)) {
      diagnostics.push({ code: "duplicate-card-stage", stageQuestionId: questionId });
      continue;
    }
    byQuestion.set(questionId, card);
  }

  // Always eight stages: missing ones come from the canonical set.
  const cards = canonical.map((fallback) => byQuestion.get(fallback.songIndex) ?? fallback);

  const resolved = resolveEncounters({ songs: input.songs, encounters: input.encounters });
  diagnostics.push(...resolved.diagnostics);

  const stages: StageContract[] = cards.map((card) => ({
    cardIndex: card.index,
    questionId: card.songIndex,
    stageTitle: card.eraTitle,
    encounters: resolved.encounters[card.songIndex] ?? [],
  }));
  const stageIds = new Set(stages.map((stage) => stage.questionId));
  for (const key of Object.keys(resolved.encounters)) {
    const id = Number(key);
    if (!stageIds.has(id)) {
      diagnostics.push({ code: "unknown-stage", stageQuestionId: id });
    }
  }

  const drafts: TimelineDraft[] = [];
  stages.forEach((stage, stageOrder) => {
    stage.encounters.forEach((encounter, encounterIndex) => {
      const { sortKey, upperKey, precision } = timelineKeys(encounter.age);
      drafts.push({
        entry: {
          encounterId: encounter.id,
          stageQuestionId: stage.questionId,
          sortKey,
          upperKey,
          precision,
          unplaced: sortKey === null,
        },
        stageOrder,
        encounterIndex,
      });
    });
  });
  drafts.sort(compareDrafts);

  const allEncounters = stages.flatMap((stage) => stage.encounters);
  const coverage: Coverage = {
    stages: stages.length,
    encounters: allEncounters.length,
    tracks: allEncounters.reduce((count, encounter) => count + encounter.tracks.length, 0),
    ages: allEncounters.filter((encounter) => encounter.age.kind !== "unknown").length,
    stories: allEncounters.filter(
      (encounter) => typeof encounter.story === "string" && encounter.story.length > 0,
    ).length,
    emotions: allEncounters.filter(
      (encounter) => typeof encounter.emotion === "string" && encounter.emotion.length > 0,
    ).length,
  };

  return {
    stages,
    timeline: drafts.map((draft) => draft.entry),
    coverage,
    diagnostics,
  };
}
```

<!-- END OF FILE: src/lib/journeyContract.ts -->

## 4. `src/lib/journeyContract.test.ts`

**Dosya yolu:** `src/lib/journeyContract.test.ts`
**Satır sayısı:** 320
**SHA-256:** `30f706152304cfda82fdb66dba72ae52eb07137b2f14692a72a89b22612ade87`

```ts
import { describe, expect, it } from "vitest";

import { buildLifeCards } from "./soundmap/lifeCards";
import type { Song } from "./song/types";
import { composeJourneyContract, type ComposeJourneyContractInput } from "./journeyContract";

const song = (over: Partial<Song> = {}): Song => ({
  provider: "itunes",
  providerId: "1",
  title: "A Song",
  artist: "An Artist",
  album: null,
  artworkUrl: null,
  releaseYear: null,
  previewUrl: null,
  isrc: null,
  ...over,
});

const track = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  provider: "itunes",
  providerId: "t-1",
  title: "A Song",
  artist: "An Artist",
  album: null,
  artworkUrl: null,
  releaseYear: null,
  isrc: null,
  ...over,
});

const encounter = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  id: "e1",
  stageQuestionId: 1,
  age: { kind: "exact", value: 9 },
  tracks: [track()],
  ...over,
});

const contract = (input: ComposeJourneyContractInput = {}) => composeJourneyContract(input);

describe("composeJourneyContract — stages", () => {
  it("always returns the eight stages, even for an empty journey", () => {
    const result = contract();
    expect(result.stages).toHaveLength(8);
    expect(result.stages.map((s) => s.questionId)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(result.stages.map((s) => s.cardIndex)).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
    expect(result.stages.every((s) => s.encounters.length === 0)).toBe(true);
    expect(result.timeline).toEqual([]);
    expect(result.coverage).toEqual({
      stages: 8,
      encounters: 0,
      tracks: 0,
      ages: 0,
      stories: 0,
      emotions: 0,
    });
  });

  it("uses the canonical eight cards when none are supplied", () => {
    expect(contract({ cards: [] }).stages.map((s) => s.stageTitle)).toEqual(
      buildLifeCards().map((c) => c.eraTitle),
    );
  });

  it("fills missing stages from the canonical eight when fewer cards are supplied", () => {
    const canonical = buildLifeCards();
    const result = contract({ cards: canonical.slice(0, 7) });
    expect(result.stages).toHaveLength(8);
    expect(result.stages.map((s) => s.questionId)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(result.stages[7].stageTitle).toBe(canonical[7].eraTitle);
  });

  it("keeps a supplied card in its own stage", () => {
    const cards = buildLifeCards();
    const result = contract({ cards: [{ ...cards[2], eraTitle: "CUSTOM STAGE" }] });
    expect(result.stages).toHaveLength(8);
    expect(result.stages[2].stageTitle).toBe("CUSTOM STAGE");
    expect(result.stages.filter((s) => s.stageTitle === "CUSTOM STAGE")).toHaveLength(1);
  });

  it("reports and ignores a duplicate stage card", () => {
    const cards = buildLifeCards();
    const result = contract({ cards: [cards[0], { ...cards[0], eraTitle: "SECOND" }] });
    expect(result.stages).toHaveLength(8);
    expect(result.stages[0].stageTitle).toBe(cards[0].eraTitle);
    expect(result.diagnostics).toContainEqual(
      expect.objectContaining({ code: "duplicate-card-stage", stageQuestionId: 1 }),
    );
  });

  it("reports and ignores a card that does not match its own stage", () => {
    const cards = buildLifeCards();
    const result = contract({ cards: [{ ...cards[3], index: 0 }] });
    expect(result.stages).toHaveLength(8);
    expect(result.stages[3].stageTitle).toBe(cards[3].eraTitle);
    expect(result.diagnostics).toContainEqual(
      expect.objectContaining({ code: "invalid-card-stage", stageQuestionId: 4 }),
    );
  });

  it("keeps the stage identity of every encounter", () => {
    const result = contract({ encounters: { 4: [encounter({ id: "e4", stageQuestionId: 4 })] } });
    expect(result.stages[3].encounters.map((e) => e.id)).toEqual(["e4"]);
    expect(result.timeline[0].stageQuestionId).toBe(4);
  });
});

describe("composeJourneyContract — timeline ordering", () => {
  it("sorts exact ages ascending", () => {
    const result = contract({
      encounters: {
        1: [encounter({ id: "a", age: { kind: "exact", value: 18 } })],
        2: [encounter({ id: "b", age: { kind: "exact", value: 9 } })],
      },
    });
    expect(result.timeline.map((t) => t.encounterId)).toEqual(["b", "a"]);
    expect(result.timeline[0]).toMatchObject({ sortKey: 9, precision: "exact", unplaced: false });
  });

  it("sorts a range by its start and keeps the end as upperKey", () => {
    const result = contract({
      encounters: {
        1: [encounter({ id: "r", age: { kind: "range", from: 11, to: 12 } })],
        2: [encounter({ id: "e", age: { kind: "exact", value: 12 } })],
      },
    });
    expect(result.timeline.map((t) => t.encounterId)).toEqual(["r", "e"]);
    expect(result.timeline[0]).toMatchObject({
      sortKey: 11,
      upperKey: 12,
      precision: "range",
      unplaced: false,
    });
    expect(result.timeline[1]).toMatchObject({ sortKey: 12, upperKey: null, precision: "exact" });
  });

  it("places unknown ages last and marks them unplaced", () => {
    const result = contract({
      encounters: {
        1: [encounter({ id: "u", age: { kind: "unknown" } })],
        2: [encounter({ id: "e", age: { kind: "exact", value: 30 } })],
      },
    });
    expect(result.timeline.map((t) => t.encounterId)).toEqual(["e", "u"]);
    expect(result.timeline[1]).toMatchObject({
      sortKey: null,
      upperKey: null,
      precision: "unknown",
      unplaced: true,
    });
  });

  it("breaks ties by stage order, then encounter order", () => {
    const result = contract({
      encounters: {
        2: [encounter({ id: "b1" }), encounter({ id: "b2" })],
        1: [encounter({ id: "a1" })],
      },
    });
    expect(result.timeline.map((t) => t.encounterId)).toEqual(["a1", "b1", "b2"]);
  });

  it("orders the same age across different stages deterministically", () => {
    const result = contract({
      encounters: {
        5: [encounter({ id: "late-stage" })],
        2: [encounter({ id: "early-stage" })],
      },
    });
    expect(result.timeline.map((t) => t.encounterId)).toEqual(["early-stage", "late-stage"]);
  });

  it("keeps two encounters in the same stage in age order", () => {
    const result = contract({
      encounters: {
        1: [
          encounter({ id: "eleven", age: { kind: "exact", value: 11 } }),
          encounter({ id: "nine", age: { kind: "exact", value: 9 } }),
        ],
      },
    });
    expect(result.timeline.map((t) => t.encounterId)).toEqual(["nine", "eleven"]);
  });

  it("keeps a two-track encounter as one timeline entry", () => {
    const result = contract({
      encounters: {
        4: [
          encounter({
            id: "hard-time",
            stageQuestionId: 4,
            age: { kind: "exact", value: 18 },
            story: "A hard period carried by sad rock.",
            tracks: [
              track({ providerId: "dream-on", title: "Dream On", artist: "Aerosmith" }),
              track({
                providerId: "misery",
                title: "My Friend of Misery",
                artist: "Metallica",
              }),
            ],
          }),
        ],
      },
    });
    expect(result.timeline).toHaveLength(1);
    expect(result.stages[3].encounters[0].tracks).toHaveLength(2);
    expect(result.coverage.tracks).toBe(2);
  });

  it("keeps the same song in two encounters as two entries", () => {
    const shared = track({ providerId: "same", title: "Same Song" });
    const result = contract({
      encounters: {
        1: [encounter({ id: "at-9", age: { kind: "exact", value: 9 }, tracks: [shared] })],
        5: [encounter({ id: "at-30", age: { kind: "exact", value: 30 }, tracks: [shared] })],
      },
    });
    expect(result.timeline.map((t) => t.encounterId)).toEqual(["at-9", "at-30"]);
    expect(result.coverage.encounters).toBe(2);
    expect(result.coverage.tracks).toBe(2);
  });
});

describe("composeJourneyContract — coverage", () => {
  it("counts encounters, tracks, ages, stories and emotions", () => {
    const result = contract({
      encounters: {
        1: [
          encounter({
            id: "a",
            age: { kind: "exact", value: 9 },
            story: "First cassette",
            emotion: "wonder",
          }),
        ],
        2: [encounter({ id: "b", age: { kind: "unknown" } })],
        3: [
          encounter({
            id: "c",
            age: { kind: "range", from: 15, to: 16 },
            tracks: [track({ providerId: "x" }), track({ providerId: "y" })],
          }),
        ],
      },
    });
    expect(result.coverage).toEqual({
      stages: 8,
      encounters: 3,
      tracks: 4,
      ages: 2,
      stories: 1,
      emotions: 1,
    });
  });
});

describe("composeJourneyContract — diagnostics", () => {
  it("surfaces a stage mismatch after deriving the key", () => {
    const result = contract({ encounters: { 2: [encounter({ stageQuestionId: 7 })] } });
    expect(result.stages[1].encounters[0].stageQuestionId).toBe(2);
    expect(result.diagnostics).toContainEqual(
      expect.objectContaining({ code: "stage-mismatch", stageQuestionId: 2 }),
    );
  });

  it("drops an empty encounter and reports it", () => {
    const result = contract({ encounters: { 1: [encounter({ tracks: [] })] } });
    expect(result.stages[0].encounters).toHaveLength(0);
    expect(result.timeline).toHaveLength(0);
    expect(result.diagnostics).toContainEqual(
      expect.objectContaining({ code: "empty-encounter", stageQuestionId: 1 }),
    );
  });

  it("reports encounters stored under an unknown stage", () => {
    const result = contract({ encounters: { 9: [encounter({ stageQuestionId: 9 })] } });
    expect(result.diagnostics).toContainEqual(
      expect.objectContaining({ code: "unknown-stage", stageQuestionId: 9 }),
    );
    expect(result.coverage.encounters).toBe(0);
  });
});

describe("composeJourneyContract — legacy songs fallback", () => {
  it("synthesizes unknown-age encounters from songs", () => {
    const result = contract({
      songs: { 1: song({ providerId: "a" }), 3: song({ providerId: "b" }) },
    });
    expect(result.coverage.encounters).toBe(2);
    expect(result.coverage.ages).toBe(0);
    expect(result.stages[0].encounters[0].age).toEqual({ kind: "unknown" });
    expect(result.timeline.every((t) => t.unplaced)).toBe(true);
    expect(result.timeline.map((t) => t.stageQuestionId)).toEqual([1, 3]);
  });

  it("does not resurrect legacy songs when encounters is present but empty", () => {
    const result = contract({ songs: { 1: song() }, encounters: {} });
    expect(result.coverage.encounters).toBe(0);
    expect(result.timeline).toEqual([]);
  });

  it("uses stored encounters for a stage and legacy songs for the rest", () => {
    const result = contract({
      songs: { 1: song({ providerId: "legacy-1" }), 2: song({ providerId: "legacy-2" }) },
      encounters: { 1: [encounter({ id: "new", stageQuestionId: 1 })] },
    });
    expect(result.stages[0].encounters[0].id).toBe("new");
    expect(result.stages[1].encounters[0].id).toBe("legacy-2");
  });

  it("never invents an age, story or emotion for legacy songs", () => {
    const result = contract({ songs: { 2: song() } });
    const built = result.stages[1].encounters[0];
    expect(built.age).toEqual({ kind: "unknown" });
    expect(built.story).toBeUndefined();
    expect(built.emotion).toBeUndefined();
  });
});
```

<!-- END OF FILE: src/lib/journeyContract.test.ts -->

## 5. `supabase/migrations/0006_journey_encounters.sql`

**Dosya yolu:** `supabase/migrations/0006_journey_encounters.sql`
**Satır sayısı:** 470
**SHA-256:** `64b699a4254d675505490b33371379cfac0a91d91c68864217cee14c5979cd08`

```sql
-- ===========================================================================
-- 0006 — Music Encounter persistence (Stage 7.1B, schema only)
-- ===========================================================================
--
-- Adds the persistent home of the Music Encounter model agreed in
-- docs/architecture/CINEMATIC_LIFE_POSTER.md §4.4–§4.6:
--
--   journeys.encounters           jsonb  (nullable, NO default)
--   journeys.encounters_meta      jsonb  not null default '{}'
--   journeys.encounters_rev       bigint not null default 0
--   journeys.encounters_conflicts jsonb  not null default '{}'
--
-- Presence semantics (must match src/lib/encounters.ts §4.5.1):
--
--   encounters IS NULL   -> never migrated; legacy `songs` fallback applies
--   encounters = '{}'    -> explicitly cleared; NO fallback
--   encounters = {..}    -> authoritative for the stages it contains;
--                           stages without a key may still fall back
--
-- The nullable-without-default choice is deliberate: `NOT NULL DEFAULT '{}'`
-- would mark every legacy row as "cleared" and hide its songs (§4.6.7).
--
-- Backfill rules (7.1A-4 / 7.1A-5):
--   * only rows with encounters IS NULL
--   * only when `songs` is a JSON object
--   * only stages resolved by array_position(['1'..'8'], key) — no integer
--     cast, so "01", "9", "abc" can never overflow or be coerced
--   * only entries that satisfy the isValidTrackRef rules
--   * at least one valid stage must remain, otherwise the row is untouched
--     and encounters stays NULL
--   * `songs` is never modified by this migration
--
-- Trigger (created AFTER the backfill, so the first run cannot see it):
--   * BEFORE UPDATE on public.journeys
--   * bumps encounters_rev on encounters / encounters_meta /
--     encounters_conflicts changes
--   * bumps meta[stage].rev only for stages whose payload actually changed
--   * sets meta[stage].appliedAt from server time
--   * ignores any client-supplied encounters_rev / rev / appliedAt
--   * does nothing when the transaction-local backfill flag is set
--   * a songs-only update never bumps revisions
--
-- Idempotence: every statement is safe to re-run (IF NOT EXISTS,
-- CREATE OR REPLACE, DROP TRIGGER IF EXISTS, backfill guarded by
-- `encounters IS NULL`). The backfill flag is transaction-local and is set in
-- the same DO block as the UPDATE, so it works whether or not the migration
-- runner wraps the file in a transaction.
--
-- OUT OF SCOPE (7.2–7.7): TypeScript types, provenance read layer, CAS writes,
-- conflict append, songs mirror, merge hardening, conflict UI. This file only
-- prepares the schema; no conflict data is written here.
--
-- Staging verification checklist (run manually, never from this file):
--   1. Legacy client upsert
--        payload { user_id, current, answers, songs, version: 1 }
--        must leave encounters / encounters_meta / encounters_rev unchanged.
--   2. SQL privileges
--        select * from information_schema.column_privileges
--         where table_schema='public' and table_name='journeys';
--        select grantee, privilege_type
--          from information_schema.table_privileges
--         where table_schema='public' and table_name='journeys';
--      Column privileges are NOT assumed empty; if any column-level grant
--      exists, the new columns must be granted explicitly.
--   3. Transaction / rollback: inject a failing statement, confirm the
--      migration leaves no partial state (or that a re-run converges).
--   4. Backfill checksum: `songs` must be byte-identical before/after.
--        select md5(string_agg(id::text || md5(songs::text), '' order by id))
--          from public.journeys;
--   5. Trigger smoke test: change encounters -> encounters_rev + 1 and the
--      touched stage's meta.rev + 1; change songs only -> no revision bump.
--   6. Missed backfill (must return 0):
--        select count(*) from public.journeys j
--         where j.encounters is null
--           and exists (
--             select 1
--               from jsonb_each(case when jsonb_typeof(j.songs) = 'object'
--                                    then j.songs else '{}'::jsonb end) s
--              where array_position(array['1','2','3','4','5','6','7','8'], s.key) is not null
--                and jsonb_typeof(s.value) = 'object'
--                and jsonb_typeof(s.value -> 'provider')   = 'string' and s.value ->> 'provider'   <> ''
--                and jsonb_typeof(s.value -> 'providerId') = 'string' and s.value ->> 'providerId' <> ''
--                and jsonb_typeof(s.value -> 'title')      = 'string' and s.value ->> 'title'      <> ''
--                and jsonb_typeof(s.value -> 'artist')     = 'string'
--           );
--   7. Skipped keys report (informational):
--        select j.user_id, k
--          from public.journeys j,
--               jsonb_object_keys(case when jsonb_typeof(j.songs) = 'object'
--                                      then j.songs else '{}'::jsonb end) k
--         where k not in ('1','2','3','4','5','6','7','8');
-- ===========================================================================


-- ---------------------------------------------------------------------------
-- 0. Pre-flight: refuse to continue if a column already exists with the wrong
--    shape. `ADD COLUMN IF NOT EXISTS` would silently keep the bad definition.
-- ---------------------------------------------------------------------------
do $$
declare
  v_col record;
begin
  for v_col in
    select * from (values
      ('encounters',           'jsonb',  'YES'),
      ('encounters_meta',      'jsonb',  'NO'),
      ('encounters_rev',       'bigint', 'NO'),
      ('encounters_conflicts', 'jsonb',  'NO')
    ) as expected(name, expected_type, expected_nullable)
  loop
    if exists (
      select 1
        from information_schema.columns c
       where c.table_schema = 'public'
         and c.table_name   = 'journeys'
         and c.column_name  = v_col.name
         and (c.data_type <> v_col.expected_type
              or c.is_nullable <> v_col.expected_nullable)
    ) then
      raise exception
        'journeys.% already exists with an unexpected type/nullability (expected % %)',
        v_col.name, v_col.expected_type, v_col.expected_nullable;
    end if;
  end loop;
end $$;


-- ---------------------------------------------------------------------------
-- 1. Columns
-- ---------------------------------------------------------------------------
alter table public.journeys
  add column if not exists encounters jsonb;

alter table public.journeys
  add column if not exists encounters_meta jsonb not null default '{}'::jsonb;

alter table public.journeys
  add column if not exists encounters_rev bigint not null default 0;

alter table public.journeys
  add column if not exists encounters_conflicts jsonb not null default '{}'::jsonb;

comment on column public.journeys.encounters is
  'Music Encounter map (stage question id -> MusicEncounter[]). NULL = never migrated (legacy songs win); {} = explicitly cleared; partial map = authoritative for the stages it contains.';

comment on column public.journeys.encounters_meta is
  'Per-stage provenance/ordering metadata (origin, state, sourceKey, sourceTrack, updatedAt, rev, appliedAt). rev and appliedAt are server-owned.';

comment on column public.journeys.encounters_rev is
  'Row-level optimistic concurrency token, incremented by journeys_bump_encounters_rev() whenever encounters, encounters_meta or encounters_conflicts change. Never written by clients.';

comment on column public.journeys.encounters_conflicts is
  'Same-stage conflict snapshots kept for recovery (7.4+). Schema only at this stage; no data is written by this migration.';


-- ---------------------------------------------------------------------------
-- 2. Backfill + in-migration invariant checks
-- ---------------------------------------------------------------------------
do $$
declare
  v_updated bigint;
  v_skipped bigint;
  v_missed  bigint;
  v_orphan  bigint;
begin
  -- Transaction-local flag: the trigger (if it already exists from an earlier
  -- run) must not treat this write as a client update. Set in the same DO
  -- block as the UPDATE so it is visible regardless of runner behaviour.
  perform set_config('app.journeys_backfill', 'on', true);

  -- Keys that will be skipped: non-canonical ("01", "9") or invalid songs in
  -- rows that are still unmigrated. Counted BEFORE the update, because rows
  -- with at least one valid stage leave the NULL set afterwards. `songs` keeps
  -- every skipped key untouched.
  select count(*)
    into v_skipped
    from public.journeys j
    cross join lateral jsonb_each(
      case
        when jsonb_typeof(j.songs) = 'object' then j.songs
        else '{}'::jsonb
      end
    ) as s(key, value)
   where j.encounters is null
     and (
       array_position(array['1','2','3','4','5','6','7','8'], s.key) is null
       or not (
         jsonb_typeof(s.value) = 'object'
         and jsonb_typeof(s.value -> 'provider')   = 'string' and s.value ->> 'provider'   <> ''
         and jsonb_typeof(s.value -> 'providerId') = 'string' and s.value ->> 'providerId' <> ''
         and jsonb_typeof(s.value -> 'title')      = 'string' and s.value ->> 'title'      <> ''
         and jsonb_typeof(s.value -> 'artist')     = 'string'
       )
     );

  with candidates as (
    select
      j.id                                   as journey_id,
      s.key                                  as raw_key,
      s.value                                as song,
      array_position(
        array['1','2','3','4','5','6','7','8'],
        s.key
      )                                      as stage
    from public.journeys j
    cross join lateral jsonb_each(
      case
        when jsonb_typeof(j.songs) = 'object' then j.songs
        else '{}'::jsonb
      end
    ) as s(key, value)
    where j.encounters is null
  ),
  valid as (
    select c.*
    from candidates c
    where c.stage is not null
      and jsonb_typeof(c.song) = 'object'
      and jsonb_typeof(c.song -> 'provider')   = 'string' and c.song ->> 'provider'   <> ''
      and jsonb_typeof(c.song -> 'providerId') = 'string' and c.song ->> 'providerId' <> ''
      and jsonb_typeof(c.song -> 'title')      = 'string' and c.song ->> 'title'      <> ''
      and jsonb_typeof(c.song -> 'artist')     = 'string'
  ),
  built as (
    select
      v.journey_id,
      v.stage,
      -- Single canonical TrackRef expression, reused for the encounter track
      -- and for meta.sourceTrack so the two can never diverge.
      (
        jsonb_build_object(
          'provider',   v.song ->> 'provider',
          'providerId', v.song ->> 'providerId',
          'title',      v.song ->> 'title',
          'artist',     coalesce(v.song ->> 'artist', ''),
          'album',      case when jsonb_typeof(v.song -> 'album')      = 'string' then nullif(v.song ->> 'album', '')      end,
          'artworkUrl', case when jsonb_typeof(v.song -> 'artworkUrl') = 'string' then nullif(v.song ->> 'artworkUrl', '') end,
          'releaseYear',case when jsonb_typeof(v.song -> 'releaseYear')= 'number' then v.song -> 'releaseYear'             end,
          'isrc',       case when jsonb_typeof(v.song -> 'isrc')       = 'string' then nullif(v.song ->> 'isrc', '')       end,
          'genre',      case when jsonb_typeof(v.song -> 'genre')      = 'string' then nullif(v.song ->> 'genre', '')      end,
          'mood',       case when jsonb_typeof(v.song -> 'mood')       = 'string' then nullif(v.song ->> 'mood', '')       end
        )
        || case when v.song -> 'verified' = 'true'::jsonb
                then jsonb_build_object('verified', true)
                else '{}'::jsonb end
        || case when v.song ->> 'period' in
                  ('childhood','teen','youth','youngAdult','adulthood','laterLife','now')
                then jsonb_build_object('period', v.song -> 'period')
                else '{}'::jsonb end
      ) as track
    from valid v
  ),
  synthesized as (
    select
      b.journey_id,
      jsonb_object_agg(
        b.stage::text,
        jsonb_build_array(
          jsonb_build_object(
            'id',              'legacy-' || b.stage::text,
            'stageQuestionId', b.stage,
            'age',             jsonb_build_object('kind', 'unknown'),
            'tracks',          jsonb_build_array(b.track)
          )
        )
      ) as enc_map,
      jsonb_object_agg(
        b.stage::text,
        jsonb_build_object(
          'origin',      'legacy',
          'state',       'backfilled',
          'sourceKey',   (b.track ->> 'provider') || ':' || (b.track ->> 'providerId'),
          'sourceTrack', b.track,
          'updatedAt',   '1970-01-01T00:00:00.000Z',
          'rev',         0,
          'appliedAt',   to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
        )
      ) as meta_map
    from built b
    group by b.journey_id
  )
  update public.journeys j
     set encounters      = s.enc_map,
         encounters_meta = s.meta_map
    from synthesized s
   where j.id = s.journey_id
     and j.encounters is null;

  get diagnostics v_updated = row_count;

  -- Hard invariant: every backfilled stage must carry metadata. Only this
  -- migration writes encounters at this point, so a violation is a bug.
  select count(*)
    into v_orphan
    from public.journeys j
   where j.encounters is not null
     and exists (
       select 1
         from jsonb_object_keys(j.encounters) k
        where not (j.encounters_meta ? k)
     );

  -- Soft check: rows that still qualify for backfill but were not filled.
  -- Can be non-zero only if a legacy client wrote songs concurrently; a re-run
  -- converges. Reported as a warning, never an abort.
  select count(*)
    into v_missed
    from public.journeys j
   where j.encounters is null
     and exists (
       select 1
         from jsonb_each(
           case
             when jsonb_typeof(j.songs) = 'object' then j.songs
             else '{}'::jsonb
           end
         ) as s(key, value)
        where array_position(array['1','2','3','4','5','6','7','8'], s.key) is not null
          and jsonb_typeof(s.value) = 'object'
          and jsonb_typeof(s.value -> 'provider')   = 'string' and s.value ->> 'provider'   <> ''
          and jsonb_typeof(s.value -> 'providerId') = 'string' and s.value ->> 'providerId' <> ''
          and jsonb_typeof(s.value -> 'title')      = 'string' and s.value ->> 'title'      <> ''
          and jsonb_typeof(s.value -> 'artist')     = 'string'
     );

  perform set_config('app.journeys_backfill', '', true);

  raise notice
    'journey encounters backfill: % row(s) updated, % key(s) skipped, % row(s) still pending',
    v_updated, v_skipped, v_missed;

  if v_orphan > 0 then
    raise exception
      'backfill invariant violated: % row(s) have encounters without metadata',
      v_orphan;
  end if;
end $$;


-- ---------------------------------------------------------------------------
-- 3. Revision trigger (created only after the backfill)
-- ---------------------------------------------------------------------------
create or replace function public.journeys_bump_encounters_rev()
returns trigger
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_applied      text := to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');
  v_old_enc      jsonb := case when jsonb_typeof(old.encounters) = 'object' then old.encounters else '{}'::jsonb end;
  v_new_enc      jsonb := case when jsonb_typeof(new.encounters) = 'object' then new.encounters else '{}'::jsonb end;
  v_old_meta     jsonb := case when jsonb_typeof(old.encounters_meta) = 'object' then old.encounters_meta else '{}'::jsonb end;
  v_client_meta  jsonb := case when jsonb_typeof(new.encounters_meta) = 'object' then new.encounters_meta else '{}'::jsonb end;
  v_meta         jsonb := '{}'::jsonb;
  v_stage        text;
  v_stage_meta   jsonb;
  v_rev          int;
  v_data_changed boolean := new.encounters is distinct from old.encounters;
  v_meta_changed boolean := new.encounters_meta is distinct from old.encounters_meta;
  v_conf_changed boolean := new.encounters_conflicts is distinct from old.encounters_conflicts;
begin
  -- A migration/backfill write must never look like a client update.
  if coalesce(current_setting('app.journeys_backfill', true), '') = 'on' then
    return new;
  end if;

  -- A client must never be able to re-enable the legacy fallback by writing
  -- NULL: NULL is reserved for "never migrated", clearing is expressed as '{}'.
  if new.encounters is null and old.encounters is not null then
    new.encounters := '{}'::jsonb;
  end if;

  -- Row revision is server-owned: always overwrite whatever the client sent.
  new.encounters_rev := coalesce(old.encounters_rev, 0)
    + case when v_data_changed or v_meta_changed or v_conf_changed then 1 else 0 end;

  -- Conflicts-only change: row revision only, stage metadata untouched.
  if not (v_data_changed or v_meta_changed) then
    return new;
  end if;

  -- Start from the existing metadata so entries for stages that were removed
  -- from the map earlier are never silently dropped.
  v_meta := v_old_meta;

  -- Rebuild the metadata map from the stages that exist in the incoming
  -- encounters. Client-owned fields are kept; rev / appliedAt are server-owned.
  for v_stage in select jsonb_object_keys(v_new_enc) loop
    v_stage_meta :=
      coalesce(v_old_meta -> v_stage, '{}'::jsonb)
      || case
           when jsonb_typeof(v_client_meta -> v_stage) = 'object'
           then v_client_meta -> v_stage
           else '{}'::jsonb
         end;

    -- Cast guarded by its own regex: never evaluate ::int on a bad value.
    v_rev := case
               when coalesce(v_old_meta -> v_stage ->> 'rev', '') ~ '^[0-9]{1,9}$'
               then (v_old_meta -> v_stage ->> 'rev')::int
               else 0
             end;

    if v_new_enc -> v_stage is distinct from v_old_enc -> v_stage then
      v_rev := v_rev + 1;
      v_stage_meta := v_stage_meta
        || jsonb_build_object('rev', v_rev, 'appliedAt', v_applied);
    else
      v_stage_meta := v_stage_meta
        || jsonb_build_object(
             'rev', v_rev,
             'appliedAt', coalesce(v_old_meta -> v_stage ->> 'appliedAt', v_applied)
           );
    end if;

    v_meta := v_meta || jsonb_build_object(v_stage, v_stage_meta);
  end loop;

  -- A stage key removed from the map: keep its metadata (so a later read can
  -- tell the stage was owned) and order the removal with a revision bump.
  -- Clearing a stage must be expressed as [] , not by deleting the key.
  for v_stage in
    select jsonb_object_keys(v_old_enc)
    except
    select jsonb_object_keys(v_new_enc)
  loop
    v_rev := case
               when coalesce(v_old_meta -> v_stage ->> 'rev', '') ~ '^[0-9]{1,9}$'
               then (v_old_meta -> v_stage ->> 'rev')::int
               else 0
             end;

    v_meta := v_meta || jsonb_build_object(
      v_stage,
      coalesce(v_old_meta -> v_stage, '{}'::jsonb)
      || jsonb_build_object('rev', v_rev + 1, 'appliedAt', v_applied)
    );
  end loop;

  new.encounters_meta := v_meta;
  return new;
end;
$$;

comment on function public.journeys_bump_encounters_rev() is
  'BEFORE UPDATE: bumps journeys.encounters_rev and per-stage meta rev/appliedAt. Ignores client-supplied revision fields. No-op when app.journeys_backfill is set.';

drop trigger if exists journeys_bump_encounters_rev on public.journeys;

create trigger journeys_bump_encounters_rev
  before update on public.journeys
  for each row execute function public.journeys_bump_encounters_rev();


-- ---------------------------------------------------------------------------
-- 4. Post-flight: the trigger must exist
-- ---------------------------------------------------------------------------
do $$
begin
  if not exists (
    select 1
      from pg_trigger
     where tgname = 'journeys_bump_encounters_rev'
       and tgrelid = 'public.journeys'::regclass
       and not tgisinternal
  ) then
    raise exception 'journeys_bump_encounters_rev trigger was not created';
  end if;
end $$;
```

<!-- END OF FILE: supabase/migrations/0006_journey_encounters.sql -->
