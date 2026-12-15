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
import { isProvider, type Song } from "./song/types";

/** Canonical stage keys — exactly "1".."8", never numeric aliases (ADR-02). */
const STAGE_KEYS = ["1", "2", "3", "4", "5", "6", "7", "8"] as const;

/** Encounter age bounds (ADR-06). */
const AGE_MIN = 0;
const AGE_MAX = 100;

/**
 * Canonical stage id for a raw record key, or null when the key is not exactly
 * one of "1".."8". `Number()` coercion is deliberately not used: "01", " 1",
 * "1e2", "+1" and "0x1" must never alias a real stage (ADR-02).
 */
function canonicalStageId(rawKey: string): number | null {
  const index = (STAGE_KEYS as readonly string[]).indexOf(rawKey);
  return index === -1 ? null : index + 1;
}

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
  | "invalid-payload"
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
  /**
   * True only for an explicit `{}` payload: every stage is deliberately empty
   * and the legacy `songs` fallback must NOT run (ADR-05).
   */
  clearAll: boolean;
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

/** Whole years only, within the encounter-age bounds (ADR-06). */
function isAgeValue(value: unknown): value is number {
  return (
    typeof value === "number" && Number.isInteger(value) && value >= AGE_MIN && value <= AGE_MAX
  );
}

/**
 * Track validity. Field rules match `isValidSong` (journey-storage) —
 * `providerId` and `title` non-empty, `artist` a string that MAY be empty —
 * plus the provider allowlist (ADR-04), which `isValidSong` does not apply.
 * Nullable fields are not required.
 *
 * Kept here (instead of importing `isValidSong`) so this module stays free of
 * the storage layer; `encounters.test.ts` asserts the shared field rules agree.
 */
export function isValidTrackRef(value: unknown): value is TrackRef {
  if (!value || typeof value !== "object") return false;
  const v = value as Record<string, unknown>;
  return (
    isProvider(v.provider) &&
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
  if (v.kind === "exact") return isAgeValue(v.value);
  if (v.kind === "range") {
    return isAgeValue(v.from) && isAgeValue(v.to) && (v.to as number) >= (v.from as number);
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

  if (!present) {
    return { encounters, diagnostics, present: false, clearAll: false };
  }

  if (typeof raw !== "object" || Array.isArray(raw)) {
    // A scalar or an array is not an EncounterMap. It must never be read as an
    // explicit clear: the legacy songs fallback stays in charge (ADR-05).
    diagnostics.push({
      code: "invalid-payload",
      detail: Array.isArray(raw) ? "array" : typeof raw,
    });
    return { encounters, diagnostics, present: true, clearAll: false };
  }

  const record = raw as Record<string, unknown>;
  // Exactly `{}` is the only payload that clears every stage.
  const clearAll = Object.keys(record).length === 0;

  for (const [rawKey, rawList] of Object.entries(record)) {
    const stageQuestionId = canonicalStageId(rawKey);
    if (stageQuestionId === null) {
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
    if (list.length === 0 && rawList.length > 0) {
      // Every record was invalid: corruption, NOT an explicit clear. Omitting
      // the key lets resolveEncounters fall back to the legacy song (ADR-05).
      continue;
    }
    // An explicit `[]` clears this stage; a non-empty valid list is new data.
    encounters[stageQuestionId] = list;
  }

  return { encounters, diagnostics, present: true, clearAll };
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
    .map((key) => canonicalStageId(key))
    .filter((id): id is number => id !== null)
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
 * Read rule for the dual-write transition (ADR-05).
 *
 * - `encounters` absent → every stage is synthesized from legacy `songs`.
 * - `encounters` exactly `{}` → explicit clear of every stage; no fallback.
 * - `encounters` present with stage keys → a stage that has a key (even an
 *   explicit empty list) wins; a stage with no key falls back to its legacy song.
 * - `encounters` present but corrupt (scalar, array, non-array stage value,
 *   all-invalid records) → diagnostics are reported and the affected stages
 *   fall back to their legacy songs. Corruption is never read as a clear.
 *
 * Nothing is written back — that is a separate (unapproved) step.
 */
export function resolveEncounters(
  source: EncounterSource | null | undefined,
): NormalizedEncounters {
  if (!source) {
    return { encounters: {}, diagnostics: [], present: false, clearAll: false };
  }

  const normalized = normalizeEncounters(source.encounters);

  // Absent field: every stage comes from the legacy songs.
  if (!normalized.present) {
    return {
      encounters: synthesizeEncountersFromSongs(source.songs),
      diagnostics: [],
      present: false,
      clearAll: false,
    };
  }

  // An explicit `{}` clears the whole store and must not resurrect songs.
  if (normalized.clearAll) return normalized;

  // Present payload: every stage key that survived normalization wins (an
  // explicit empty list included); all other stages fall back to their legacy
  // song. Corrupt payloads therefore never hide the legacy data (ADR-05).
  const merged: EncounterMap = { ...normalized.encounters };
  for (const [key, list] of Object.entries(synthesizeEncountersFromSongs(source.songs))) {
    const id = Number(key);
    if (!(id in merged)) merged[id] = list;
  }

  return {
    encounters: merged,
    diagnostics: normalized.diagnostics,
    present: true,
    clearAll: false,
  };
}
