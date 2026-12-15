import { isPeriod } from "./art/listenerPeriod";
import {
  canonicalJson,
  mergeEncounterState,
  normalizeEncounterConflicts,
  normalizeEncounterMeta,
  normalizeEncounters,
  reconcileSongsMirror,
  type EncounterConflictMap,
  type EncounterMap,
  type EncounterMetaMap,
} from "./encounters";
import { COERCE_TO_PERSISTED, SONG_FIELDS, type Song } from "./song/types";

export const JOURNEY_STORAGE_KEY = "soundmap.journey.v1";

export type JourneyProgress = {
  current: number;
  answers: Record<number, string>;
  /**
   * Structured Song selections per question id. Persisted alongside the
   * title strings in `answers` so the QuestionCard can restore the full
   * title + artist + artwork after a refresh. A Song is only stored here when
   * it has passed `isValidSong`; malformed entries are dropped on load.
   */
  songs: Record<number, Song>;
  /**
   * Music Encounter map per question id. Read in 7.3; the journey route and
   * remote upsert write it from 7.4 onward.
   */
  encounters?: EncounterMap;
  /** Per-stage merge metadata (migration 0006). */
  encounters_meta?: EncounterMetaMap;
  /** Row-level optimistic concurrency token (migration 0006). */
  encounters_rev?: number;
  /** Losing same-stage snapshots kept for recovery (migration 0006). */
  encounters_conflicts?: EncounterConflictMap;
};

export const emptyJourney: JourneyProgress = { current: 1, answers: {}, songs: {} };

function isBrowser() {
  return typeof window !== "undefined" && typeof window.localStorage !== "undefined";
}

/**
 * Validate a candidate Song object. Only entries with the guaranteed string
 * fields are accepted: `provider`, `providerId`, `title` must be non-empty;
 * `artist` must be a string but MAY be empty (manual entries the user did not
 * split into artist + title legitimately have `artist: ""`, per the Song type
 * contract — dropping them on load would silently lose the selected song and
 * leave a stale title-only answer behind). The nullable fields (album,
 * artworkUrl,isrc, releaseYear, previewUrl)are coerced to null when
 * absent, non-string or (for releaseYear) non-numeric so a malformed
 * payload can never produce a Song with an undefined field. Mirrors
 */
export function isValidSong(value: unknown): value is Song {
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
 * Coerce a validated Song's optional fields to their canonical persisted shapes.
 * Every field is ALWAYS present in the output — absent/invalid input collapses
 * to `null`, never `undefined`. The single exception is `verified`: it is the
 * only optional-by-value field (drops to `undefined` when not true). This
 * matches the `PersistedSong` contract ("every field present") in song/types.ts.
 * Built
 * from the shared SONG_FIELDS whitelist so the local tier and the remote tier
 * (`toProgress`) can never drift apart: every field of the Song type is
 * covered here and in the same order it is declared in the type.
 *
 * Per-field coercion lives in `coerceToPersisted` (song/types.ts), whose
 * exhaustive switch fails to compile when a new SongField is added without a
 * rule — a new Song field CANNOT be forgotten (it would fail to compile
 * instead of silently dropping data).
 */
export function normalizeSong(song: Song): Song {
  const out: Partial<Record<(typeof SONG_FIELDS)[number], unknown>> = {};
  for (const field of SONG_FIELDS) {
    // Optional-by-value fields only appear when set: `verified` when true, and
    // `period` when the listener has chosen one (absent otherwise, so a song
    // with no chosen period stays byte-identical through the round-trip).
    if (field === "verified") {
      if (song.verified === true) out.verified = true;
      continue;
    }
    if (field === "period") {
      if (isPeriod(song.period)) out.period = song.period;
      continue;
    }
    // Every other field is ALWAYS present in the output: string/number kept as
    //-is, absent/invalid input collapsing to null. A Song that went through
    // load/save keeps its full key set — the round-trip test enforces this.
    out[field] = COERCE_TO_PERSISTED[field](song[field]);
  }
  return out as Song;
}

/** Read saved journey progress from localStorage. Returns null when nothing valid is stored. */
export function loadJourney(): JourneyProgress | null {
  if (!isBrowser()) return null;

  try {
    const raw = window.localStorage.getItem(JOURNEY_STORAGE_KEY);
    if (!raw) return null;

    const parsed = JSON.parse(raw) as Partial<JourneyProgress>;
    const current =
      typeof parsed.current === "number" && parsed.current >= 1 ? Math.floor(parsed.current) : 1;

    const answers: Record<number, string> = {};
    if (parsed.answers && typeof parsed.answers === "object") {
      for (const [key, value] of Object.entries(parsed.answers)) {
        const id = Number(key);
        if (Number.isFinite(id) && typeof value === "string" && value.length > 0) {
          answers[id] = value;
        }
      }
    }

    const songs: Record<number, Song> = {};
    if (parsed.songs && typeof parsed.songs === "object") {
      for (const [key, value] of Object.entries(parsed.songs)) {
        const id = Number(key);
        if (Number.isFinite(id) && isValidSong(value)) {
          songs[id] = normalizeSong(value);
        }
      }
    }

    const normalized = normalizeEncounters(parsed.encounters);
    const result: JourneyProgress = { current, answers, songs };
    if (normalized.present) {
      if (normalized.clearAll) {
        result.encounters = {};
      } else if (Object.keys(normalized.encounters).length > 0) {
        result.encounters = normalized.encounters;
      }
    }

    const meta = normalizeEncounterMeta(parsed.encounters_meta);
    if (Object.keys(meta).length > 0) result.encounters_meta = meta;
    const conflicts = normalizeEncounterConflicts(parsed.encounters_conflicts);
    if (Object.keys(conflicts).length > 0) result.encounters_conflicts = conflicts;
    if (
      typeof parsed.encounters_rev === "number" &&
      Number.isInteger(parsed.encounters_rev) &&
      parsed.encounters_rev >= 0
    ) {
      result.encounters_rev = parsed.encounters_rev;
    }
    return result;
  } catch {
    return null;
  }
}

export type JourneySaveOptions = {
  /** Injectable clock for deterministic tests. */
  now?: string;
  /** False for remote write-back: never make remote data look locally newer. */
  stampStageChanges?: boolean;
};

export type JourneySaveResult = {
  progress: JourneyProgress;
  changedStages: number[];
};

/**
 * Missing stage keys are not clears. Preserve every existing stage that the
 * incoming map does not mention; only `{}` (all stages) and `[]` (one stage)
 * are explicit clears.
 */
function preserveMissingStages(
  existing: EncounterMap | undefined,
  incoming: EncounterMap,
): EncounterMap {
  if (Object.keys(incoming).length === 0) return incoming;
  const merged: EncounterMap = { ...(existing ?? {}) };
  for (const [key, stage] of Object.entries(incoming)) {
    const id = Number(key);
    if (Number.isInteger(id) && id >= 1 && id <= 8) merged[id] = stage;
  }
  return merged;
}

/** Canonical stage ids whose encounter payload differs between two maps. */
export function changedEncounterStages(
  before: EncounterMap | undefined,
  after: EncounterMap | undefined,
): number[] {
  const ids = new Set<number>();
  const keys = new Set([...Object.keys(before ?? {}), ...Object.keys(after ?? {})]);
  for (const key of keys) {
    const id = Number(key);
    if (!Number.isInteger(id) || id < 1 || id > 8) continue;
    if (canonicalJson(before?.[id] ?? null) !== canonicalJson(after?.[id] ?? null)) ids.add(id);
  }
  return [...ids].sort((a, b) => a - b);
}

/** Persist journey progress to localStorage. Silently ignores quota/private-mode failures. */
export function saveJourney(
  progress: JourneyProgress,
  options: JourneySaveOptions = {},
): JourneySaveResult | undefined {
  if (!isBrowser()) return undefined;
  try {
    const existing = loadJourney();
    let mirror = reconcileSongsMirror(progress.songs, progress.encounters);
    const incoming = mirror.encounters;

    let effectiveEncounters =
      incoming !== undefined
        ? preserveMissingStages(existing?.encounters, incoming)
        : existing?.encounters;

    if (incoming === undefined && existing?.encounters !== undefined) {
      // 7.3 preservation guard: keep the stored map and its mirror songs, but
      // still mirror any new songs into it without deleting existing tracks.
      const songs = { ...progress.songs };
      for (const key of Object.keys(existing.encounters)) {
        const id = Number(key);
        if (songs[id] === undefined && existing.songs[id] !== undefined) {
          songs[id] = existing.songs[id];
        }
      }
      mirror = reconcileSongsMirror(songs, existing.encounters);
      effectiveEncounters = mirror.encounters ?? existing.encounters;
    }

    let meta: EncounterMetaMap = {
      ...(existing?.encounters_meta ?? {}),
      ...(progress.encounters_meta ?? {}),
    };
    const conflicts: EncounterConflictMap =
      progress.encounters_conflicts ?? existing?.encounters_conflicts ?? {};
    const rev = progress.encounters_rev ?? existing?.encounters_rev;

    const changedStages = changedEncounterStages(existing?.encounters, effectiveEncounters);

    if (
      options.stampStageChanges !== false &&
      effectiveEncounters !== undefined &&
      changedStages.length > 0
    ) {
      const now = options.now ?? new Date().toISOString();
      meta = { ...meta };
      for (const id of changedStages) {
        const stage = effectiveEncounters[id];
        const current = meta[id] ?? {};
        const firstTrack = stage?.[0]?.tracks?.[0];
        meta[id] = {
          ...current,
          origin: current.origin ?? "client",
          state: stage === undefined || stage.length === 0 ? "cleared" : "present",
          updatedAt: now,
          ...(firstTrack
            ? {
                sourceKey: `${firstTrack.provider}:${firstTrack.providerId}`,
                sourceTrack: firstTrack,
              }
            : {}),
        };
      }
    }

    if (effectiveEncounters !== undefined && incoming !== undefined) {
      // Preserved stages need their existing mirror songs too, otherwise the
      // local cache would keep an encounter without its song.
      const preserved = Object.keys(effectiveEncounters).filter((key) => !(key in incoming));
      if (preserved.length > 0) {
        const songs = { ...mirror.songs };
        for (const key of preserved) {
          const id = Number(key);
          if (existing?.songs[id] !== undefined) songs[id] = existing.songs[id];
        }
        const finalMirror = reconcileSongsMirror(songs, effectiveEncounters);
        mirror = finalMirror;
        if (finalMirror.encounters !== undefined) effectiveEncounters = finalMirror.encounters;
      }
    }

    const payload: JourneyProgress = { ...progress, songs: mirror.songs };
    if (effectiveEncounters !== undefined) payload.encounters = effectiveEncounters;
    else delete payload.encounters;

    const cleanMeta = normalizeEncounterMeta(meta);
    if (Object.keys(cleanMeta).length > 0) payload.encounters_meta = cleanMeta;
    else delete payload.encounters_meta;

    const cleanConflicts = normalizeEncounterConflicts(conflicts);
    if (Object.keys(cleanConflicts).length > 0) payload.encounters_conflicts = cleanConflicts;
    else delete payload.encounters_conflicts;

    if (rev !== undefined) payload.encounters_rev = rev;
    else delete payload.encounters_rev;

    window.localStorage.setItem(JOURNEY_STORAGE_KEY, JSON.stringify(payload));
    return { progress: payload, changedStages };
  } catch {
    /* storage unavailable — progress simply isn't persisted */
    return undefined;
  }
}

/** Remove all saved journey progress from localStorage. */
export function clearJourney(): void {
  if (!isBrowser()) return;
  try {
    window.localStorage.removeItem(JOURNEY_STORAGE_KEY);
  } catch {
    /* nothing to do */
  }
}

/** True when there is any meaningful saved progress. */
export function hasJourneyProgress(progress: JourneyProgress | null): boolean {
  if (!progress) return false;
  return progress.current > 1 || Object.keys(progress.answers).length > 0;
}

export type JourneyMergeOptions = {
  /** Injectable clock for deterministic conflict snapshots. */
  now?: string;
  /** The server row revision that CAS must expect after this merge. */
  remoteRev?: number;
};

function songIdentity(song: Song): string {
  return `${song.provider}:${song.providerId}`;
}

function stageHasSong(stage: EncounterMap[number], song: Song | undefined): boolean {
  if (!song) return false;
  const identity = songIdentity(song);
  return stage.some((encounter) =>
    encounter.tracks.some((track) => `${track.provider}:${track.providerId}` === identity),
  );
}

function mergeSongsForEncounters(
  baseSongs: Record<number, Song>,
  localSongs: Record<number, Song>,
  remoteSongs: Record<number, Song>,
  encounters: EncounterMap | undefined,
  winners: Record<number, "local" | "remote" | "same">,
): Record<number, Song> {
  if (encounters === undefined) return { ...baseSongs };
  if (Object.keys(encounters).length === 0) return {};

  // When encounters are authoritative, only stages present in the canonical
  // map may keep a mirror song; absent stages are not implicit clears, but they
  // must not leave an orphan song behind either.
  const merged: Record<number, Song> = {};
  for (const [key, stage] of Object.entries(encounters)) {
    const id = Number(key);
    if (!Number.isInteger(id) || id < 1 || id > 8) continue;
    if (stage.length === 0) {
      delete merged[id];
      continue;
    }

    const winner = winners[id] ?? "same";
    const candidates =
      winner === "local"
        ? [localSongs[id], remoteSongs[id], baseSongs[id]]
        : winner === "remote"
          ? [remoteSongs[id], localSongs[id], baseSongs[id]]
          : [baseSongs[id], localSongs[id], remoteSongs[id]];
    const chosen = candidates.find((song) => stageHasSong(stage, song));
    if (chosen) merged[id] = chosen;
    else delete merged[id];
  }
  return merged;
}

/**
 * Merge two journey snapshots, preferring the one with more answers (ties break
 * toward higher `current`). Encounter data is merged per stage; non-encounter
 * fields keep the existing whole-document precedence.
 */
export function mergeJourneys(
  a: JourneyProgress | null,
  b: JourneyProgress | null,
  options: JourneyMergeOptions = {},
): JourneyProgress | null {
  if (!a && !b) return null;
  if (!a) return b;
  if (!b) return a;

  const aCount = Object.keys(a.answers).length;
  const bCount = Object.keys(b.answers).length;
  const base = aCount === bCount ? (a.current >= b.current ? a : b) : aCount > bCount ? a : b;

  const mergedEncounters = mergeEncounterState(
    { encounters: a.encounters, meta: a.encounters_meta, conflicts: a.encounters_conflicts },
    { encounters: b.encounters, meta: b.encounters_meta, conflicts: b.encounters_conflicts },
    { now: options.now },
  );

  const result: JourneyProgress = { ...base };

  if (mergedEncounters.encounters !== undefined) result.encounters = mergedEncounters.encounters;
  else delete result.encounters;

  if (Object.keys(mergedEncounters.meta).length > 0) result.encounters_meta = mergedEncounters.meta;
  else delete result.encounters_meta;

  if (Object.keys(mergedEncounters.conflicts).length > 0) {
    result.encounters_conflicts = mergedEncounters.conflicts;
  } else delete result.encounters_conflicts;

  const rev = options.remoteRev ?? b.encounters_rev ?? a.encounters_rev;
  const hasEncounterState =
    result.encounters !== undefined ||
    Object.keys(mergedEncounters.meta).length > 0 ||
    Object.keys(mergedEncounters.conflicts).length > 0;
  if (hasEncounterState && rev !== undefined) result.encounters_rev = rev;
  else delete result.encounters_rev;

  const mergedSongs = mergeSongsForEncounters(
    base.songs,
    a.songs,
    b.songs,
    result.encounters,
    mergedEncounters.winners,
  );
  const mirror = reconcileSongsMirror(mergedSongs, result.encounters);
  result.songs = mirror.songs;
  if (mirror.encounters !== undefined) result.encounters = mirror.encounters;
  else delete result.encounters;

  return result;
}
