/**
 * Database types — source of truth for the journeys table.
 *
 * In a fully wired Supabase project these would be generated via
 * `supabase gen types typescript`; the shape below mirrors migrations 0001 and
 * 0002 and should be kept in sync. Keeping it hand-authored avoids a build
 * dependency on a live project while still making the DB types the single
 * source of truth (the storage layer imports from here, not ad-hoc interfaces).
 */
import type { EncounterConflictMap, EncounterMap, EncounterMetaMap } from "../encounters";
import type { Song } from "../song/types";

export type JourneyRow = {
  id: string;
  user_id: string;
  current: number;
  answers: Record<number, string>;
  /** Structured Song selections per question id (migration 0002). */
  songs: Record<number, Song>;
  /** Encounter map per question id (migration 0006). Optional until 7.3 reads it. */
  encounters?: EncounterMap | null;
  /** Per-stage metadata (migration 0006). */
  encounters_meta?: EncounterMetaMap;
  /** Monotonic revision counter (migration 0006). */
  encounters_rev?: number;
  /** Server-captured merge conflicts (migration 0006). */
  encounters_conflicts?: EncounterConflictMap;
  version: number;
  created_at: string;
  updated_at: string;
};

export type JourneyUpsert = Pick<
  JourneyRow,
  "user_id" | "current" | "answers" | "songs" | "version"
> & {
  /** Optional until 7.4 writes encounters. */
  encounters?: EncounterMap | null;
  /** Client-owned stage metadata; rev/appliedAt are server-owned. */
  encounters_meta?: EncounterMetaMap;
  /** Append-only losing snapshots. */
  encounters_conflicts?: EncounterConflictMap;
};
