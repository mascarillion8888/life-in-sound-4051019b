/**
 * Server-side Journey persistence (Sprint 011).
 *
 * Coordinates Supabase (source of truth when authenticated) with the existing
 * localStorage layer (cache + offline fallback). The route never talks to
 * Supabase directly — it goes through this module so the fallback rules live in
 * one place.
 *
 * Security:
 *   - Only the browser anon client is used (see supabase/client.ts).
 *   - All rows are owned by the authenticated user and gated by RLS.
 *   - No service-role credentials ever reach the browser.
 */
import { getSupabase } from "./client";
import type { JourneyRow, JourneyUpsert } from "./types";
import {
  normalizeEncounterConflicts,
  normalizeEncounterMeta,
  normalizeEncounters,
  reconcileSongsMirror,
  type EncounterConflictMap,
  type EncounterMap,
  type EncounterMetaMap,
} from "../encounters";
import { isPeriod } from "../art/listenerPeriod";
import type { Song } from "../song/types";
import {
  changedEncounterStages,
  clearJourney,
  isValidSong,
  loadJourney,
  mergeJourneys,
  normalizeSong,
  saveJourney,
  type JourneyProgress,
} from "../journey-storage";
import { dbCache } from "../cache/supabaseCache";

const TABLE = "journeys";
const ENCOUNTERS_SELECT =
  "current, answers, songs, encounters, encounters_meta, encounters_rev, encounters_conflicts";
const LEGACY_SELECT = "current, answers, songs";
const MAX_CAS_ATTEMPTS = 3;

/** In-memory cache key (30s TTL) for a user's reconciled journey row. */
function journeyCacheKey(userId: string): string {
  return `journey:${userId}`;
}

/**
 * Load the journey for the given user id. Reconciles the server copy with the
 * local cache and writes the winner back to localStorage so subsequent loads
 * are instant and offline-safe. Returns null if nothing exists anywhere.
 */
export async function loadRemoteJourney(userId: string): Promise<JourneyProgress | null> {
  const cached = dbCache.get<JourneyProgress | null>(journeyCacheKey(userId));
  if (cached) return cached;

  const supabase = getSupabase();
  if (!supabase) return loadJourney();

  const local = loadJourney();

  try {
    let { data, error } = await supabase
      .from(TABLE)
      .select(ENCOUNTERS_SELECT)
      .eq("user_id", userId)
      .maybeSingle();

    if (error && isMissingEncountersColumn(error)) {
      // Pre-0006 project: the encounters column does not exist yet. Retry once
      // with the legacy column set so songs still restore; encounters stay absent.
      ({ data, error } = await supabase
        .from(TABLE)
        .select(LEGACY_SELECT)
        .eq("user_id", userId)
        .maybeSingle());
    }

    if (error) {
      // Network/permission issue — fall back to local cache.
      dbCache.set(journeyCacheKey(userId), local);
      return local;
    }

    const remote = toProgress(data);
    const merged = mergeJourneys(local, remote, { remoteRev: remote?.encounters_rev });
    const withPeriods = merged ? withLocalPeriods(merged, local) : null;
    const reconciled = withPeriods ? applyMirror(withPeriods) : null;

    if (reconciled) {
      // 7.3 never overwrites a stored non-empty local map. The merge result is
      // still cached in memory; the local copy keeps its own map/meta/conflicts.
      const localHasMap =
        local?.encounters !== undefined && Object.keys(local.encounters).length > 0;
      if (localHasMap) {
        // Preserve the local map/meta (7.3), but persist the merged conflict
        // snapshots and the server revision so a losing snapshot is not lost.
        saveJourney(
          {
            current: reconciled.current,
            answers: reconciled.answers,
            songs: reconciled.songs,
            ...(reconciled.encounters_conflicts
              ? { encounters_conflicts: reconciled.encounters_conflicts }
              : {}),
            ...(reconciled.encounters_rev !== undefined
              ? { encounters_rev: reconciled.encounters_rev }
              : {}),
          },
          { stampStageChanges: false },
        );
      } else {
        saveJourney(reconciled, { stampStageChanges: false });
      }
      dbCache.set(journeyCacheKey(userId), reconciled);
    }
    return reconciled;
  } catch {
    // Offline or request failed — keep using local cache.
    dbCache.set(journeyCacheKey(userId), local);
    return local;
  }
}

/**
 * The journey to restore for a resolved session: the server copy when the user
 * is authenticated (already reconciled with the local cache inside
 * `loadRemoteJourney`), otherwise the localStorage copy. When the remote read
 * yields nothing at all (no server row and an empty merge) this still falls
 * back to the local cache so a Google round-trip that lands on `/journey`
 * restores the draft instead of starting blank.
 */
export async function resolveJourneyForUser(
  userId: string | null,
): Promise<JourneyProgress | null> {
  return (userId ? await loadRemoteJourney(userId) : null) ?? loadJourney();
}

export type SaveRemoteStatus = "saved" | "offline" | "error" | "cas-exhausted" | "legacy";
export type SaveRemoteResult = { status: SaveRemoteStatus; attempts: number };

type RemoteTable = {
  upsert: (row: JourneyUpsert, options?: { onConflict?: string }) => Promise<{ error: unknown }>;
  update: (row: JourneyUpsert) => {
    eq: (
      col: string,
      val: unknown,
    ) => {
      eq: (
        col: string,
        val: unknown,
      ) => {
        select: (cols: string) => {
          maybeSingle: () => Promise<{ data: unknown; error: unknown }>;
        };
      };
    };
  };
};

function clientMetaForWrite(
  meta: EncounterMetaMap | undefined,
  changedStages: number[],
): EncounterMetaMap | undefined {
  if (!meta || changedStages.length === 0) return undefined;
  const out: EncounterMetaMap = {};
  for (const id of changedStages) {
    const stage = meta[id];
    if (!stage) continue;
    const clientOwned = { ...stage };
    delete clientOwned.rev;
    delete clientOwned.appliedAt;
    if (Object.keys(clientOwned).length > 0) out[id] = clientOwned;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function buildRemotePayload(
  userId: string,
  progress: JourneyProgress,
  changedStages: number[],
  includeEncounters: boolean,
): JourneyUpsert {
  const base: JourneyUpsert = {
    user_id: userId,
    current: progress.current,
    answers: progress.answers,
    songs: progress.songs,
    version: 1,
  };
  if (!includeEncounters || progress.encounters === undefined) return base;

  const payload: JourneyUpsert = { ...base, encounters: progress.encounters };
  const meta = clientMetaForWrite(progress.encounters_meta, changedStages);
  if (meta) payload.encounters_meta = meta;
  if (progress.encounters_conflicts && Object.keys(progress.encounters_conflicts).length > 0) {
    payload.encounters_conflicts = progress.encounters_conflicts;
  }
  return payload;
}

/**
 * Persist the journey for the given user id. Writes to localStorage first
 * (instant, offline-safe), then:
 *   - first save (no revision yet): the existing upsert path;
 *   - subsequent saves: conditional UPDATE on `encounters_rev`;
 *   - revision mismatch: re-read, stage-merge, retry up to 3 attempts.
 * A failed CAS never falls back to a blind overwrite; the local copy keeps the
 * merged data and conflict snapshots so nothing is silently lost.
 *
 * The historical `Promise<void>` contract is preserved; callers that need the
 * outcome use `saveRemoteJourneyResult`.
 */
export async function saveRemoteJourney(userId: string, progress: JourneyProgress): Promise<void> {
  await saveRemoteJourneyResult(userId, progress);
}

/** Same as `saveRemoteJourney`, returning the save status for diagnostics. */
export async function saveRemoteJourneyResult(
  userId: string,
  progress: JourneyProgress,
): Promise<SaveRemoteResult> {
  dbCache.invalidate(journeyCacheKey(userId));

  const saved = saveJourney(progress);
  const stored = saved?.progress ?? progress;
  const includeEncounters =
    progress.encounters !== undefined &&
    progress.encounters !== null &&
    stored.encounters !== undefined &&
    stored.encounters !== null;
  const changedStages =
    saved?.changedStages ?? changedEncounterStages(undefined, stored.encounters);

  const supabase = getSupabase();
  if (!supabase) return { status: "offline", attempts: 0 };

  const expectedRev = stored.encounters_rev;
  try {
    let current = stored;
    let currentChanged = changedStages;
    let expected = expectedRev;

    if (!includeEncounters) {
      const table = supabase.from(TABLE) as unknown as RemoteTable;
      const { error } = await table.upsert(buildRemotePayload(userId, current, [], false), {
        onConflict: "user_id",
      });
      return error ? { status: "error", attempts: 1 } : { status: "saved", attempts: 1 };
    }

    if (expected === undefined) {
      const table = supabase.from(TABLE) as unknown as RemoteTable;
      // No revision yet: read once before inserting so an existing row is
      // never overwritten by a blind upsert. A real insert still takes the
      // existing upsert path below.
      const read = await supabase
        .from(TABLE)
        .select(ENCOUNTERS_SELECT)
        .eq("user_id", userId)
        .maybeSingle();
      if (read.error) {
        if (isMissingEncounterWriteColumn(read.error)) {
          await table.upsert(buildRemotePayload(userId, current, [], false), {
            onConflict: "user_id",
          });
          return { status: "legacy", attempts: 0 };
        }
        return { status: "error", attempts: 0 };
      }

      const remote = toProgress(read.data);
      if (remote) {
        const merged = mergeJourneys(current, remote, { remoteRev: remote.encounters_rev });
        if (!merged) return { status: "error", attempts: 0 };
        const next = applyMirror(merged);
        const localSave = saveJourney(next, { stampStageChanges: false });
        current = localSave?.progress ?? next;
        currentChanged =
          localSave?.changedStages ?? changedEncounterStages(remote.encounters, current.encounters);
        expected = remote.encounters_rev;

        if (expected === undefined) {
          const { error } = await table.upsert(
            buildRemotePayload(userId, current, currentChanged, true),
            { onConflict: "user_id" },
          );
          if (error && isMissingEncounterWriteColumn(error)) {
            await table.upsert(buildRemotePayload(userId, current, [], false), {
              onConflict: "user_id",
            });
            return { status: "legacy", attempts: 0 };
          }
          if (!error) {
            saveJourney({ ...current, encounters_rev: 0 }, { stampStageChanges: false });
          }
          return error ? { status: "error", attempts: 0 } : { status: "saved", attempts: 0 };
        }
      } else {
        const { error } = await table.upsert(
          buildRemotePayload(userId, current, currentChanged, true),
          { onConflict: "user_id" },
        );
        if (error && isMissingEncounterWriteColumn(error)) {
          await table.upsert(buildRemotePayload(userId, current, [], false), {
            onConflict: "user_id",
          });
          return { status: "legacy", attempts: 1 };
        }
        if (!error) {
          // INSERT forces encounters_rev = 0 (migration 0006 trigger).
          saveJourney({ ...current, encounters_rev: 0 }, { stampStageChanges: false });
        }
        return error ? { status: "error", attempts: 1 } : { status: "saved", attempts: 1 };
      }
    }

    for (let attempt = 1; attempt <= MAX_CAS_ATTEMPTS; attempt++) {
      const table = supabase.from(TABLE) as unknown as RemoteTable;
      const payload = buildRemotePayload(userId, current, currentChanged, true);
      const { data, error } = await table
        .update(payload)
        .eq("user_id", userId)
        .eq("encounters_rev", expected)
        .select(ENCOUNTERS_SELECT)
        .maybeSingle();

      if (error) {
        if (isMissingEncounterWriteColumn(error)) {
          await table.upsert(buildRemotePayload(userId, current, [], false), {
            onConflict: "user_id",
          });
          return { status: "legacy", attempts: attempt };
        }
        return { status: "error", attempts: attempt };
      }

      if (data) {
        const savedRow = toProgress(data as JourneyRow | null);
        if (savedRow) saveJourney(savedRow, { stampStageChanges: false });
        return { status: "saved", attempts: attempt };
      }

      // CAS mismatch: re-read the current row and merge stage-by-stage.
      const read = await supabase
        .from(TABLE)
        .select(ENCOUNTERS_SELECT)
        .eq("user_id", userId)
        .maybeSingle();
      if (read.error) {
        if (isMissingEncounterWriteColumn(read.error)) {
          await table.upsert(buildRemotePayload(userId, current, [], false), {
            onConflict: "user_id",
          });
          return { status: "legacy", attempts: attempt };
        }
        return { status: "error", attempts: attempt };
      }

      const remote = toProgress(read.data);
      if (!remote) {
        const { error: upsertError } = await table.upsert(
          buildRemotePayload(userId, current, currentChanged, true),
          { onConflict: "user_id" },
        );
        return upsertError
          ? { status: "error", attempts: attempt }
          : { status: "saved", attempts: attempt };
      }

      const merged = mergeJourneys(current, remote, { remoteRev: remote.encounters_rev });
      if (!merged) return { status: "error", attempts: attempt };
      const next = applyMirror(merged);
      const localSave = saveJourney(next, { stampStageChanges: false });
      current = localSave?.progress ?? next;
      currentChanged =
        localSave?.changedStages ?? changedEncounterStages(remote.encounters, current.encounters);

      if (remote.encounters_rev === undefined) {
        const { error: upsertError } = await table.upsert(
          buildRemotePayload(userId, current, currentChanged, true),
          { onConflict: "user_id" },
        );
        return upsertError
          ? { status: "error", attempts: attempt }
          : { status: "saved", attempts: attempt };
      }
      expected = remote.encounters_rev;
    }

    return { status: "cas-exhausted", attempts: MAX_CAS_ATTEMPTS };
  } catch {
    /* offline — localStorage copy is the fallback; next save retries */
    return { status: "offline", attempts: 0 };
  }
}

/**
 * Delete the journey for the given user id (called when the journey completes
 * and the user moves to results). Clears both the server row and local cache.
 */
export async function clearRemoteJourney(userId: string): Promise<void> {
  // Invalidate the cached copy — the row no longer exists.
  dbCache.invalidate(journeyCacheKey(userId));
  clearJourney();

  const supabase = getSupabase();
  if (!supabase) return;

  try {
    await supabase.from(TABLE).delete().eq("user_id", userId);
  } catch {
    /* offline — local cache already cleared */
  }
}

function toProgress(
  row: Pick<
    JourneyRow,
    | "current"
    | "answers"
    | "songs"
    | "encounters"
    | "encounters_meta"
    | "encounters_rev"
    | "encounters_conflicts"
  > | null,
): JourneyProgress | null {
  if (!row) return null;
  const current = typeof row.current === "number" && row.current >= 1 ? Math.floor(row.current) : 1;
  const answers =
    row.answers && typeof row.answers === "object" ? (row.answers as Record<number, string>) : {};

  // Server data is untrusted — validate each Song entry and drop malformed ones
  // so a corrupt/partial row can never produce a Song with undefined fields.
  // Field coercion goes through the shared `normalizeSong` (powered by the
  // SONG_FIELDS whitelist) so the remote tier can never drift from the local
  // tier — a field added to the Song type is covered by both, or neither.
  const songs: Record<number, Song> = {};
  if (row.songs && typeof row.songs === "object") {
    for (const [key, value] of Object.entries(row.songs as Record<string, unknown>)) {
      const id = Number(key);
      if (Number.isFinite(id) && isValidSong(value)) {
        songs[id] = normalizeSong(value);
      }
    }
  }

  const progress: JourneyProgress = { current, answers, songs };
  const normalized = normalizeEncounters(row.encounters);
  if (normalized.present) {
    if (normalized.clearAll) {
      progress.encounters = {};
    } else if (Object.keys(normalized.encounters).length > 0) {
      progress.encounters = normalized.encounters;
    }
  }

  const meta = normalizeEncounterMeta(row.encounters_meta);
  if (Object.keys(meta).length > 0) progress.encounters_meta = meta;
  const conflicts = normalizeEncounterConflicts(row.encounters_conflicts);
  if (Object.keys(conflicts).length > 0) progress.encounters_conflicts = conflicts;
  if (
    typeof row.encounters_rev === "number" &&
    Number.isInteger(row.encounters_rev) &&
    row.encounters_rev >= 0
  ) {
    progress.encounters_rev = row.encounters_rev;
  }
  return progress;
}

function applyMirror(progress: JourneyProgress): JourneyProgress {
  const mirror = reconcileSongsMirror(progress.songs, progress.encounters);
  const next: JourneyProgress = { ...progress, songs: mirror.songs };
  if (mirror.encounters !== undefined) next.encounters = mirror.encounters;
  else delete next.encounters;
  return next;
}

type ErrorLike = { code?: unknown; message?: unknown; details?: unknown; hint?: unknown };

/** True only when PostgREST failed because the `encounters` column is missing. */
function isMissingEncountersColumn(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const e = error as ErrorLike;
  const code = typeof e.code === "string" ? e.code : "";
  if (code !== "42703" && code !== "PGRST204") return false;
  const text = [e.message, e.details, e.hint]
    .filter((value): value is string => typeof value === "string")
    .join(" ");
  // Word boundary: never match `encounters_meta`/`encounters_rev`.
  return /\bencounters\b/i.test(text);
}

/** True when any 0006 encounter column is missing (write/CAS fallback). */
function isMissingEncounterWriteColumn(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const e = error as ErrorLike;
  const code = typeof e.code === "string" ? e.code : "";
  if (code !== "42703" && code !== "PGRST204") return false;
  const text = [e.message, e.details, e.hint]
    .filter((value): value is string => typeof value === "string")
    .join(" ");
  return /\b(encounters|encounters_meta|encounters_rev|encounters_conflicts)\b/i.test(text);
}

function isExplicitClear(value: EncounterMap | undefined): boolean {
  return value !== undefined && Object.keys(value).length === 0;
}

/**
 * Legacy 7.3 helper retained for compatibility. The live load path now uses
 * the stage-level `mergeJourneys` contract.
 */
export function withMergedEncounters(
  merged: JourneyProgress,
  a: JourneyProgress | null,
  b: JourneyProgress | null,
): JourneyProgress {
  if (
    isExplicitClear(merged.encounters) ||
    isExplicitClear(a?.encounters) ||
    isExplicitClear(b?.encounters)
  ) {
    return { ...merged, encounters: {} };
  }
  if (merged.encounters !== undefined) return merged;
  if (a?.encounters !== undefined) return { ...merged, encounters: a.encounters };
  if (b?.encounters !== undefined) return { ...merged, encounters: b.encounters };
  return merged;
}

/**
 * The listener's chosen life period lives inside the song object (local-first,
 * no migration — see `song/types.ts`). A Google-link restore merges the server
 * copy back over the local draft; the remote `songs` JSONB may predate the
 * period feature and carry none. For that field the local value wins, so a
 * chosen period is never erased by a restore that has no period to offer.
 */
export function withLocalPeriods(
  merged: JourneyProgress,
  local: JourneyProgress | null,
): JourneyProgress {
  if (!local) return merged;
  let changed = false;
  const songs: Record<number, Song> = { ...merged.songs };
  for (const [key, localSong] of Object.entries(local.songs)) {
    const id = Number(key);
    if (!isPeriod(localSong.period)) continue;
    const mergedSong = songs[id];
    // Only carry the local period onto the same track (identity key + provider),
    // never onto a different song that happens to share the question id.
    if (
      mergedSong &&
      mergedSong.provider === localSong.provider &&
      mergedSong.providerId === localSong.providerId &&
      !isPeriod(mergedSong.period)
    ) {
      songs[id] = { ...mergedSong, period: localSong.period };
      changed = true;
    }
  }
  return changed ? { ...merged, songs } : merged;
}
