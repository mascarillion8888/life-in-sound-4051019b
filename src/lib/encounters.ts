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
  | "duplicate-card-stage"
  | "bootstrap-incomplete"
  | "invalid-next-song"
  | "previous-song-missing"
  | "previous-track-not-found"
  | "mirror-track-appended"
  | "mirror-representative-ambiguous";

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

/**
 * Canonical stage ids, in order. A write plan may only ever produce these keys.
 */
const CANONICAL_STAGE_IDS = [1, 2, 3, 4, 5, 6, 7, 8] as const;

/**
 * Mirrors `isValidSong` (journey-storage) without importing it: importing the
 * storage layer here would create a storage ↔ encounters cycle. The test suite
 * asserts this mirror agrees with `isValidSong`.
 */
function isSongShapeValid(value: unknown): value is Song {
  if (!value || typeof value !== "object") return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v.provider === "string" &&
    v.provider.length > 0 &&
    typeof v.providerId === "string" &&
    v.providerId.length > 0 &&
    typeof v.title === "string" &&
    v.title.length > 0 &&
    typeof v.artist === "string"
  );
}

/**
 * Build the first persisted encounter map from the eight journey songs.
 *
 * Strict: exactly the canonical 1..8 keys, no extras, every Song valid and
 * convertible to a TrackRef. Anything less returns `undefined` — a partial map
 * must never be persisted (4.6.5 / ADR-05).
 *
 * Age is always `unknown` (never derived); one track per stage; no story or
 * emotion is invented.
 */
export function bootstrapEncountersFromSongs(
  songs: Record<number, Song> | null | undefined,
): EncounterMap | undefined {
  if (!songs || typeof songs !== "object") return undefined;

  const keys = Object.keys(songs);
  if (keys.length !== CANONICAL_STAGE_IDS.length) return undefined;

  const ids = keys.map((key) => canonicalStageId(key));
  if (ids.some((id) => id === null)) return undefined;

  const idSet = new Set(ids as number[]);
  if (idSet.size !== CANONICAL_STAGE_IDS.length) return undefined;
  if (!CANONICAL_STAGE_IDS.every((id) => idSet.has(id))) return undefined;

  const encounters: EncounterMap = {};
  for (const id of CANONICAL_STAGE_IDS) {
    const song: Song | undefined = songs[id];
    if (!isSongShapeValid(song)) return undefined;
    const track = trackRefFromSong(song);
    if (!track) return undefined;
    encounters[id] = [
      {
        id: `stage-${id}-0`,
        stageQuestionId: id,
        age: { kind: "unknown" },
        tracks: [track],
      },
    ];
  }
  return encounters;
}

function sameTrackIdentity(a: TrackRef, b: TrackRef): boolean {
  return a.provider === b.provider && a.providerId === b.providerId;
}

export type StageTrackPlan = {
  encounters: MusicEncounter[];
  diagnostics: EncounterDiagnostic[];
};

/**
 * Reconcile one stage after a song change without deleting any data.
 *
 * - Identity match → replace that track only; age/story/emotion and every other
 *   track/encounter are preserved.
 * - Single-track stage → safe to replace even when the previous song is unknown.
 * - Multi-track/multi-encounter with no usable previous identity → append the
 *   new track only if it is not already present. The canonical mirror
 *   representative is intentionally NOT chosen here (7.5 owns that).
 */
export function reconcileStageTracks(
  stageEncounters: readonly MusicEncounter[],
  previousSong: Song | null | undefined,
  nextSong: Song,
  stageQuestionId: number,
): StageTrackPlan {
  const nextTrack = trackRefFromSong(nextSong);
  if (!nextTrack) {
    return {
      encounters: [...stageEncounters],
      diagnostics: [{ code: "invalid-next-song", stageQuestionId }],
    };
  }

  const previousTrack = previousSong ? trackRefFromSong(previousSong) : null;
  const diagnostics: EncounterDiagnostic[] = [];

  // Unchanged identity (StrictMode / redundant save): no-op.
  if (previousTrack && sameTrackIdentity(previousTrack, nextTrack)) {
    return { encounters: [...stageEncounters], diagnostics: [] };
  }

  // A cleared stage (or a fresh one) gets one honest bootstrap encounter.
  if (stageEncounters.length === 0) {
    return {
      encounters: [
        {
          id: `stage-${stageQuestionId}-0`,
          stageQuestionId,
          age: { kind: "unknown" },
          tracks: [nextTrack],
        },
      ],
      diagnostics: [],
    };
  }

  if (!previousTrack) {
    diagnostics.push({ code: "previous-song-missing", stageQuestionId });
  } else {
    for (let encounterIndex = 0; encounterIndex < stageEncounters.length; encounterIndex++) {
      const encounter = stageEncounters[encounterIndex];
      const trackIndex = encounter.tracks.findIndex((track) =>
        sameTrackIdentity(track, previousTrack),
      );
      if (trackIndex !== -1) {
        const nextAlreadyPresent = stageEncounters.some((candidate) =>
          candidate.tracks.some((track) => sameTrackIdentity(track, nextTrack)),
        );
        if (nextAlreadyPresent) {
          diagnostics.push({ code: "mirror-representative-ambiguous", stageQuestionId });
          return { encounters: [...stageEncounters], diagnostics };
        }
        const tracks = encounter.tracks.slice();
        tracks[trackIndex] = nextTrack;
        const encounters = stageEncounters.slice();
        encounters[encounterIndex] = { ...encounter, tracks };
        return { encounters, diagnostics };
      }
    }
    diagnostics.push({ code: "previous-track-not-found", stageQuestionId });
  }

  // One track in one encounter: replacement is unambiguous even without the
  // previous identity.
  if (stageEncounters.length === 1 && stageEncounters[0].tracks.length === 1) {
    return {
      encounters: [{ ...stageEncounters[0], tracks: [nextTrack] }],
      diagnostics,
    };
  }

  const alreadyPresent = stageEncounters.some((encounter) =>
    encounter.tracks.some((track) => sameTrackIdentity(track, nextTrack)),
  );
  if (alreadyPresent) {
    diagnostics.push({ code: "mirror-representative-ambiguous", stageQuestionId });
    return { encounters: [...stageEncounters], diagnostics };
  }

  const first = stageEncounters[0];
  const rest = stageEncounters.slice(1);
  const appended: MusicEncounter = { ...first, tracks: [...first.tracks, nextTrack] };
  diagnostics.push(
    { code: "mirror-track-appended", stageQuestionId },
    { code: "mirror-representative-ambiguous", stageQuestionId },
  );
  return { encounters: [appended, ...rest], diagnostics };
}

export type EncounterWritePlan = {
  encounters: EncounterMap | undefined;
  diagnostics: EncounterDiagnostic[];
};

function sameSongIdentity(a: Song | undefined, b: Song | undefined): boolean {
  return !!a && !!b && a.provider === b.provider && a.providerId === b.providerId;
}

/**
 * Decide what (if anything) to persist for the encounter map.
 *
 * - No existing map: nothing until all eight canonical stages hold valid songs.
 * - Existing map: never delete a stage/encounter/track; `{}` and `[]` stay
 *   explicit clears; missing canonical stages are filled from valid songs;
 *   changed stages are reconciled stage-locally.
 */
export function planEncountersWrite(
  existing: EncounterMap | undefined,
  previousSongs: Record<number, Song> | null | undefined,
  songs: Record<number, Song> | null | undefined,
): EncounterWritePlan {
  const songMap = songs && typeof songs === "object" ? songs : {};
  const previousMap = previousSongs && typeof previousSongs === "object" ? previousSongs : {};

  if (existing === undefined) {
    if (Object.keys(songMap).length === 0) {
      return { encounters: undefined, diagnostics: [] };
    }
    const bootstrap = bootstrapEncountersFromSongs(songMap);
    if (bootstrap) return { encounters: bootstrap, diagnostics: [] };
    return {
      encounters: undefined,
      diagnostics: [{ code: "bootstrap-incomplete" }],
    };
  }

  const next: EncounterMap = { ...existing };
  const diagnostics: EncounterDiagnostic[] = [];
  const existingIsEmptyClear = Object.keys(existing).length === 0;

  for (const id of CANONICAL_STAGE_IDS) {
    const song: Song | undefined = songMap[id];
    if (!song) continue; // no song → preserve the existing stage

    const previous: Song | undefined = previousMap[id];
    const changed = previous !== undefined && !sameSongIdentity(previous, song);
    const stage = next[id];

    // `{}` is an explicit clear; only a listener-driven song change may reopen
    // a single stage.
    if (existingIsEmptyClear && !changed) continue;

    if (!isSongShapeValid(song)) {
      if (stage === undefined || changed) {
        diagnostics.push({ code: "invalid-next-song", stageQuestionId: id });
      }
      continue;
    }
    const track = trackRefFromSong(song);
    if (!track) {
      if (stage === undefined || changed) {
        diagnostics.push({ code: "invalid-next-song", stageQuestionId: id });
      }
      continue;
    }

    if (stage === undefined) {
      next[id] = [
        {
          id: `stage-${id}-0`,
          stageQuestionId: id,
          age: { kind: "unknown" },
          tracks: [track],
        },
      ];
      continue;
    }

    // Stage-level explicit clear: only a real song change reopens it.
    if (stage.length === 0) {
      if (changed) {
        next[id] = [
          {
            id: `stage-${id}-0`,
            stageQuestionId: id,
            age: { kind: "unknown" },
            tracks: [track],
          },
        ];
      }
      continue;
    }

    if (!changed) {
      // With no previous identity we still must not silently leave a new song
      // out of a stage that does not already contain it.
      const stageHasSong =
        stage?.some((encounter) =>
          encounter.tracks.some((item) => sameTrackIdentity(item, track)),
        ) ?? false;
      if (previous !== undefined || stageHasSong) continue;
    }

    const stagePlan = reconcileStageTracks(stage, previous, song, id);
    next[id] = stagePlan.encounters;
    diagnostics.push(...stagePlan.diagnostics);
  }

  return { encounters: next, diagnostics };
}

export type JourneyMirrorPlan = {
  songs: Record<number, Song>;
  encounters: EncounterMap | undefined;
  diagnostics: EncounterDiagnostic[];
};

/**
 * Keep the legacy `songs` mirror consistent with the canonical encounter map.
 *
 * - `undefined` / `null` encounters are a legacy record. With
 *   `backfillLegacy`, the present songs are converted once into encounters;
 *   stages without a song are never invented. Without it, nothing is written
 *   (the 7.4 new-journey bootstrap gate stays in charge).
 * - `{}` is an explicit clear of every stage: the mirror is emptied too.
 * - `{ qid: [] }` clears that stage and removes its legacy mirror song.
 * - A non-empty stage must contain the `songs[qid]` identity. The matching
 *   track is refreshed from the full `Song`; an absent identity is appended
 *   without deleting any other track or encounter.
 *
 * The full `Song` object is preserved as-is; it is never reconstructed from a
 * `TrackRef`. Running this twice produces the same data (no new tracks).
 */
export function reconcileSongsMirror(
  songs: Record<number, Song> | null | undefined,
  encounters: EncounterMap | null | undefined,
  options: {
    backfillLegacy?: boolean;
    /**
     * When a stage still contains its known previous song, the 7.4 write
     * planner owns replacement of that track. Supplying the previous map lets
     * the mirror ensure the current identity first only when the previous one
     * is absent, so a lone unrelated track is never deleted as an
     * "unambiguous" replacement.
     */
    previousSongs?: Record<number, Song> | null;
  } = {},
): JourneyMirrorPlan {
  const sourceSongs: Record<number, Song> = songs && typeof songs === "object" ? songs : {};
  const previousSongs =
    options.previousSongs && typeof options.previousSongs === "object"
      ? options.previousSongs
      : null;

  if (encounters === undefined || encounters === null) {
    if (!options.backfillLegacy) {
      return { songs: sourceSongs, encounters: undefined, diagnostics: [] };
    }
    const backfilled = synthesizeEncountersFromSongs(sourceSongs);
    // Never write a blind `{}`: no songs means no backfill payload at all.
    if (Object.keys(backfilled).length === 0) {
      return { songs: sourceSongs, encounters: undefined, diagnostics: [] };
    }
    return { songs: sourceSongs, encounters: backfilled, diagnostics: [] };
  }

  if (Object.keys(encounters).length === 0) {
    // Explicit `{}` means every stage was cleared. Keep the same reference when
    // the mirror is already empty so callers do not re-render needlessly.
    const clearedSongs = Object.keys(sourceSongs).length === 0 ? sourceSongs : {};
    return { songs: clearedSongs, encounters: {}, diagnostics: [] };
  }

  let nextSongs = sourceSongs;
  let nextEncounters = encounters;
  const diagnostics: EncounterDiagnostic[] = [];

  const clearSong = (id: number) => {
    if (!(id in nextSongs)) return;
    if (nextSongs === sourceSongs) nextSongs = { ...sourceSongs };
    delete nextSongs[id];
  };

  const setStage = (id: number, stage: MusicEncounter[]) => {
    if (nextEncounters === encounters) nextEncounters = { ...encounters };
    nextEncounters[id] = stage;
  };

  for (const id of CANONICAL_STAGE_IDS) {
    const stage = encounters[id];
    // Missing stage = not canonical data yet; never invent one here. The 7.4
    // write planner owns filling a missing stage from an existing song.
    if (!stage) continue;

    if (stage.length === 0) {
      clearSong(id);
      continue;
    }

    const song = sourceSongs[id];
    // No legacy representative: preserve the canonical encounters untouched.
    if (!song) continue;

    // Known previous identity that is actually in this stage: the 7.4 planner
    // will replace that track. Doing it here first would make the new identity
    // "already present" and block the intended replacement. If the previous
    // identity is absent, append instead so the planner cannot delete an
    // unrelated lone track as an "unambiguous" replacement.
    const previousSong = previousSongs?.[id];
    const previousTrack = previousSong ? trackRefFromSong(previousSong) : null;
    const previousPresent =
      previousTrack !== null &&
      stage.some((encounter) =>
        encounter.tracks.some((item) => sameTrackIdentity(item, previousTrack)),
      );
    if (previousPresent) continue;

    const track = trackRefFromSong(song);
    if (!track) {
      diagnostics.push({ code: "invalid-next-song", stageQuestionId: id });
      continue;
    }

    let found = false;
    for (let encounterIndex = 0; encounterIndex < stage.length; encounterIndex++) {
      const encounter = stage[encounterIndex];
      const trackIndex = encounter.tracks.findIndex((item) => sameTrackIdentity(item, track));
      if (trackIndex === -1) continue;

      found = true;
      const tracks = encounter.tracks.slice();
      // Refresh metadata from the full Song; identity and every other track stay.
      tracks[trackIndex] = track;
      const encountersForStage = stage.slice();
      encountersForStage[encounterIndex] = { ...encounter, tracks };
      setStage(id, encountersForStage);
      break;
    }

    if (!found) {
      // Append losslessly. The representative is the identity above, never the
      // first encounter/track, so nothing existing is replaced or deleted.
      const first = stage[0];
      const appended: MusicEncounter = { ...first, tracks: [...first.tracks, track] };
      setStage(id, [appended, ...stage.slice(1)]);
      diagnostics.push(
        { code: "mirror-track-appended", stageQuestionId: id },
        { code: "mirror-representative-ambiguous", stageQuestionId: id },
      );
    }
  }

  return { songs: nextSongs, encounters: nextEncounters, diagnostics };
}

/** Per-stage metadata stored in `journeys.encounters_meta` (migration 0006). */
export type EncounterStageMeta = {
  origin?: string;
  state?: string;
  sourceKey?: string;
  sourceTrack?: TrackRef;
  /** Client-owned stage timestamp used for merge ordering. */
  updatedAt?: string;
  /** Server-owned stage revision. Read-only for merge ordering. */
  rev?: number;
  /** Server-owned audit timestamp. Never used for ordering. */
  appliedAt?: string;
};

export type EncounterMetaMap = Record<number, EncounterStageMeta>;

export type EncounterConflictReason = "updatedAt" | "revision" | "canonical-json" | "map-clear";

/**
 * A losing stage snapshot. `encounters` is the complete `MusicEncounter[]`
 * (all tracks, age, story, emotion); `meta` is its complete stage metadata.
 */
export type EncounterConflictRecord = {
  stageQuestionId: number;
  encounters: MusicEncounter[];
  meta: EncounterStageMeta;
  loser: "local" | "remote";
  winner: "local" | "remote";
  reason: EncounterConflictReason;
  /** Audit only; never used to decide a winner. */
  capturedAt: string;
};

export type EncounterConflictMap = Record<string, EncounterConflictRecord[]>;

export type EncounterMergeState = {
  encounters?: EncounterMap | null;
  meta?: EncounterMetaMap | null;
  conflicts?: EncounterConflictMap | null;
};

export type EncounterMergeWinner = "local" | "remote" | "same";

export type EncounterMergeResult = {
  encounters: EncounterMap | undefined;
  meta: EncounterMetaMap;
  conflicts: EncounterConflictMap;
  /** Winner per stage present in the merged map. */
  winners: Record<number, EncounterMergeWinner>;
  diagnostics: EncounterDiagnostic[];
};

/** Stable JSON: object keys sorted recursively, array order preserved. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(",")}]`;
  }
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    const parts: string[] = [];
    for (const key of Object.keys(record).sort()) {
      if (record[key] === undefined) continue;
      parts.push(`${JSON.stringify(key)}:${canonicalJson(record[key])}`);
    }
    return `{${parts.join(",")}}`;
  }
  const encoded = JSON.stringify(value);
  return encoded === undefined ? "null" : encoded;
}

function normalizeStageMeta(value: unknown): EncounterStageMeta {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const v = value as Record<string, unknown>;
  const meta: EncounterStageMeta = {};
  if (isNonEmptyString(v.origin)) meta.origin = v.origin;
  if (isNonEmptyString(v.state)) meta.state = v.state;
  if (isNonEmptyString(v.sourceKey)) meta.sourceKey = v.sourceKey;
  if (isValidTrackRef(v.sourceTrack)) meta.sourceTrack = normalizeTrackRef(v.sourceTrack);
  if (isNonEmptyString(v.updatedAt)) meta.updatedAt = v.updatedAt;
  if (typeof v.rev === "number" && Number.isInteger(v.rev) && v.rev >= 0) meta.rev = v.rev;
  if (isNonEmptyString(v.appliedAt)) meta.appliedAt = v.appliedAt;
  return meta;
}

/** Validate and normalize an `encounters_meta` payload; invalid entries are ignored. */
export function normalizeEncounterMeta(raw: unknown): EncounterMetaMap {
  const out: EncounterMetaMap = {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    const id = canonicalStageId(key);
    if (id === null) continue;
    const meta = normalizeStageMeta(value);
    if (Object.keys(meta).length > 0) out[id] = meta;
  }
  return out;
}

const CONFLICT_REASONS: readonly EncounterConflictReason[] = [
  "updatedAt",
  "revision",
  "canonical-json",
  "map-clear",
];

/** Validate and normalize an `encounters_conflicts` payload; invalid records are ignored. */
export function normalizeEncounterConflicts(raw: unknown): EncounterConflictMap {
  const out: EncounterConflictMap = {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;

  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    const id = canonicalStageId(key);
    if (id === null || !Array.isArray(value)) continue;
    const records: EncounterConflictRecord[] = [];

    for (const rawRecord of value) {
      if (!rawRecord || typeof rawRecord !== "object" || Array.isArray(rawRecord)) continue;
      const record = rawRecord as Record<string, unknown>;
      if (!Array.isArray(record.encounters)) continue;
      const normalized = normalizeEncounters({ [key]: record.encounters });
      const encounters = normalized.encounters[id] ?? [];
      if (encounters.length === 0 && record.encounters.length > 0) continue;

      const loser = record.loser === "local" || record.loser === "remote" ? record.loser : null;
      const winner = record.winner === "local" || record.winner === "remote" ? record.winner : null;
      const reason = CONFLICT_REASONS.includes(record.reason as EncounterConflictReason)
        ? (record.reason as EncounterConflictReason)
        : null;
      if (!loser || !winner || !reason) continue;

      records.push({
        stageQuestionId: id,
        encounters,
        meta: normalizeStageMeta(record.meta),
        loser,
        winner,
        reason,
        capturedAt: typeof record.capturedAt === "string" ? record.capturedAt : "",
      });
    }

    if (records.length > 0) out[key] = records;
  }
  return out;
}

function stageUpdatedAtMs(meta: EncounterStageMeta | undefined): number {
  const raw = meta?.updatedAt;
  if (!raw) return 0;
  const parsed = Date.parse(raw);
  return Number.isFinite(parsed) ? parsed : 0;
}

function stageRevision(meta: EncounterStageMeta | undefined): number {
  return typeof meta?.rev === "number" && Number.isInteger(meta.rev) && meta.rev >= 0
    ? meta.rev
    : 0;
}

function pickNewerMeta(
  local: EncounterStageMeta | undefined,
  remote: EncounterStageMeta | undefined,
): EncounterStageMeta | undefined {
  if (!local) return remote;
  if (!remote) return local;
  const localTime = stageUpdatedAtMs(local);
  const remoteTime = stageUpdatedAtMs(remote);
  if (localTime !== remoteTime) return localTime > remoteTime ? local : remote;
  const localRev = stageRevision(local);
  const remoteRev = stageRevision(remote);
  if (localRev !== remoteRev) return localRev > remoteRev ? local : remote;
  return canonicalJson(local) >= canonicalJson(remote) ? local : remote;
}

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function conflictKey(record: EncounterConflictRecord): string {
  return canonicalJson({
    stageQuestionId: record.stageQuestionId,
    encounters: record.encounters,
    meta: record.meta,
    loser: record.loser,
    winner: record.winner,
    reason: record.reason,
  });
}

function mergeConflictMaps(
  local: EncounterConflictMap,
  remote: EncounterConflictMap,
): EncounterConflictMap {
  const out: EncounterConflictMap = {};
  const seen = new Set<string>();
  const keys = new Set([...Object.keys(local), ...Object.keys(remote)]);

  for (const key of keys) {
    const kept: EncounterConflictRecord[] = [];
    for (const record of [...(local[key] ?? []), ...(remote[key] ?? [])]) {
      const id = conflictKey(record);
      if (seen.has(id)) continue;
      seen.add(id);
      kept.push(record);
    }
    if (kept.length === 0) continue;
    kept.sort(
      (a, b) =>
        a.stageQuestionId - b.stageQuestionId ||
        compareStrings(conflictKey(a), conflictKey(b)) ||
        compareStrings(a.capturedAt, b.capturedAt),
    );
    out[key] = kept;
  }
  return out;
}

type StageDecision = {
  winner: "local" | "remote";
  reason: EncounterConflictReason;
};

function decideStage(
  localStage: MusicEncounter[],
  localMeta: EncounterStageMeta | undefined,
  remoteStage: MusicEncounter[],
  remoteMeta: EncounterStageMeta | undefined,
): StageDecision {
  const localTime = stageUpdatedAtMs(localMeta);
  const remoteTime = stageUpdatedAtMs(remoteMeta);
  if (localTime !== remoteTime) {
    return { winner: localTime > remoteTime ? "local" : "remote", reason: "updatedAt" };
  }
  const localRev = stageRevision(localMeta);
  const remoteRev = stageRevision(remoteMeta);
  if (localRev !== remoteRev) {
    return { winner: localRev > remoteRev ? "local" : "remote", reason: "revision" };
  }
  return {
    winner:
      compareStrings(canonicalJson(localStage), canonicalJson(remoteStage)) > 0
        ? "local"
        : "remote",
    reason: "canonical-json",
  };
}

function mergeMetaMaps(
  local: EncounterMetaMap,
  remote: EncounterMetaMap,
  winners: Record<number, EncounterMergeWinner>,
): EncounterMetaMap {
  const out: EncounterMetaMap = {};
  const ids = new Set(
    [...Object.keys(local), ...Object.keys(remote)]
      .map((key) => Number(key))
      .filter((id) => Number.isInteger(id) && id >= 1 && id <= 8),
  );
  for (const id of ids) out[id] = pickNewerMeta(local[id], remote[id]) ?? {};

  for (const [key, winner] of Object.entries(winners)) {
    const id = Number(key);
    const chosen =
      winner === "local"
        ? local[id]
        : winner === "remote"
          ? remote[id]
          : pickNewerMeta(local[id], remote[id]);
    const fallback = chosen ?? local[id] ?? remote[id];
    if (fallback) out[id] = fallback;
    else delete out[id];
  }
  return out;
}

/**
 * Stage-level merge of two encounter snapshots.
 *
 * Different stages are preserved from whichever side owns them. A same-stage
 * conflict is decided by `updatedAt`, then stage `rev`, then canonical JSON.
 * The loser is appended to `encounters_conflicts` as a complete snapshot.
 * `appliedAt` is never consulted. Missing stages are not clears; `[]` and `{}`
 * are the only explicit clear signals.
 */
export function mergeEncounterState(
  local: EncounterMergeState,
  remote: EncounterMergeState,
  options: { now?: string } = {},
): EncounterMergeResult {
  const now = options.now ?? new Date().toISOString();
  const localMap = local.encounters ?? undefined;
  const remoteMap = remote.encounters ?? undefined;
  const localMeta = local.meta ?? {};
  const remoteMeta = remote.meta ?? {};
  const conflicts = mergeConflictMaps(local.conflicts ?? {}, remote.conflicts ?? {});
  const winners: Record<number, EncounterMergeWinner> = {};

  const addConflict = (
    id: number,
    stage: MusicEncounter[],
    meta: EncounterStageMeta | undefined,
    loser: "local" | "remote",
    winner: "local" | "remote",
    reason: EncounterConflictReason,
  ) => {
    const record: EncounterConflictRecord = {
      stageQuestionId: id,
      encounters: stage,
      meta: meta ?? {},
      loser,
      winner,
      reason,
      capturedAt: now,
    };
    const key = String(id);
    const existing = conflicts[key] ?? [];
    const idKey = conflictKey(record);
    if (existing.some((item) => conflictKey(item) === idKey)) return;
    conflicts[key] = [...existing, record];
  };

  if (localMap === undefined && remoteMap === undefined) {
    return {
      encounters: undefined,
      meta: mergeMetaMaps(localMeta, remoteMeta, winners),
      conflicts,
      winners,
      diagnostics: [],
    };
  }

  if (localMap === undefined) {
    for (const key of Object.keys(remoteMap!)) {
      const id = canonicalStageId(key);
      if (id !== null) winners[id] = "remote";
    }
    return {
      encounters: remoteMap,
      meta: mergeMetaMaps(localMeta, remoteMeta, winners),
      conflicts,
      winners,
      diagnostics: [],
    };
  }

  if (remoteMap === undefined) {
    for (const key of Object.keys(localMap)) {
      const id = canonicalStageId(key);
      if (id !== null) winners[id] = "local";
    }
    return {
      encounters: localMap,
      meta: mergeMetaMaps(localMeta, remoteMeta, winners),
      conflicts,
      winners,
      diagnostics: [],
    };
  }

  const localClear = Object.keys(localMap).length === 0;
  const remoteClear = Object.keys(remoteMap).length === 0;

  if (localClear || remoteClear) {
    if (!(localClear && remoteClear)) {
      const losingMap = localClear ? remoteMap : localMap;
      const losingMeta = localClear ? remoteMeta : localMeta;
      const loser: "local" | "remote" = localClear ? "remote" : "local";
      const winner: "local" | "remote" = localClear ? "local" : "remote";
      for (const [key, stage] of Object.entries(losingMap)) {
        const id = canonicalStageId(key);
        if (id === null) continue;
        addConflict(id, stage, losingMeta[id], loser, winner, "map-clear");
      }
    }
    return {
      encounters: {},
      meta: mergeMetaMaps(localMeta, remoteMeta, winners),
      conflicts,
      winners,
      diagnostics: [],
    };
  }

  const merged: EncounterMap = {};
  for (const id of CANONICAL_STAGE_IDS) {
    const localStage = localMap[id];
    const remoteStage = remoteMap[id];

    if (!localStage && !remoteStage) continue;
    if (!localStage) {
      merged[id] = remoteStage!;
      winners[id] = "remote";
      continue;
    }
    if (!remoteStage) {
      merged[id] = localStage;
      winners[id] = "local";
      continue;
    }

    if (canonicalJson(localStage) === canonicalJson(remoteStage)) {
      merged[id] = localStage;
      winners[id] = "same";
      continue;
    }

    const decision = decideStage(localStage, localMeta[id], remoteStage, remoteMeta[id]);
    merged[id] = decision.winner === "local" ? localStage : remoteStage;
    winners[id] = decision.winner;
    const loser: "local" | "remote" = decision.winner === "local" ? "remote" : "local";
    addConflict(
      id,
      loser === "local" ? localStage : remoteStage,
      loser === "local" ? localMeta[id] : remoteMeta[id],
      loser,
      decision.winner,
      decision.reason,
    );
  }

  return {
    encounters: merged,
    meta: mergeMetaMaps(localMeta, remoteMeta, winners),
    conflicts,
    winners,
    diagnostics: [],
  };
}
