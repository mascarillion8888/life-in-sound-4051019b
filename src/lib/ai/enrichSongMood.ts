/**
 * Song mood enrichment — client-safe, per-session cached with bounded retries.
 *
 * Anal_mimari §2.2: mood is a DERIVED field (AI-inferred), not provider-sourced
 * and never typed in from the UI. It is computed by `inferMood` (the sanctioned
 * mood layer) and stamped onto the journey Song's `mood` so SceneRoom can show
 * the matching mood wallpaper during the journey. Unknown/unrecoverable mood
 * stays null — never guessed (ANA_YASA §0).
 *
 * Failure handling (recoverable, but bounded):
 *   - A null/throwing inference is retried up to `RETRY_DELAYS_MS.length` times
 *     (default 2 retries: 1.5 s, 4 s) with a short backoff.
 *   - Only a non-null result is cached as success. After the retry budget is
 *     exhausted the song is marked "exhausted" so the same page never starts a
 *     fresh retry cycle forever (no call storm on every render).
 *   - Concurrent calls for the same song share one in-flight request, so the
 *     same track is never requested twice at the same time.
 */
import type { Song } from "@/lib/song/types";

import { inferMood } from "./moodInference";

/** Stable identity key for a Song — the same track always yields the same key. */
export function songMoodKey(song: Song): string {
  return song.provider === "manual" || !song.providerId
    ? `manual:${song.artist.toLowerCase()}:${song.title.toLowerCase()}`
    : `${song.provider}:${song.providerId}`;
}

/** Backoff before each retry (2 retries → 1.5 s, 4 s). */
const RETRY_DELAYS_MS = [1_500, 4_000] as const;

/** Success cache: key → the mood that was actually inferred. */
const resolvedMoods = new Map<string, string>();
/** Songs that failed every retry — skipped for the page lifetime. */
const exhausted = new Set<string>();
/** Concurrent de-dupe: key → the single in-flight inference. */
const inFlight = new Map<string, Promise<string | null>>();

/** Test-only: clear the per-session state. */
export function __resetSongMoodAttempts(): void {
  resolvedMoods.clear();
  exhausted.clear();
  inFlight.clear();
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function inferWithRetries(
  key: string,
  song: Song,
  retryDelaysMs: readonly number[],
): Promise<string | null> {
  for (let attempt = 0; attempt <= retryDelaysMs.length; attempt += 1) {
    try {
      const mood = await inferMood({
        title: song.title,
        artist: song.artist,
        genre: song.genre ?? null,
      });
      if (mood) {
        resolvedMoods.set(key, mood);
        return mood;
      }
    } catch {
      // A thrown inference is treated like a null result: retry, then give up.
    }
    if (attempt < retryDelaysMs.length) await sleep(retryDelaysMs[attempt]);
  }
  exhausted.add(key);
  return null;
}

/**
 * Return `song` with its inferred mood on `song.mood`, or the same `song`
 * untouched when a mood is already present, the song already succeeded, the
 * retry budget is exhausted, or inference never returned a mood. Never throws;
 * never fabricates.
 */
export async function resolveSongMood(
  song: Song,
  options: { retryDelaysMs?: readonly number[] } = {},
): Promise<Song> {
  if (song.mood?.trim()) return song;
  const key = songMoodKey(song);
  const cached = resolvedMoods.get(key);
  if (cached) return { ...song, mood: cached };
  if (exhausted.has(key)) return song;

  let pending = inFlight.get(key);
  if (!pending) {
    const task = inferWithRetries(key, song, options.retryDelaysMs ?? RETRY_DELAYS_MS);
    pending = task;
    inFlight.set(key, task);
    void task.finally(() => {
      if (inFlight.get(key) === task) inFlight.delete(key);
    });
  }
  const mood = await pending;
  return mood ? { ...song, mood } : song;
}
