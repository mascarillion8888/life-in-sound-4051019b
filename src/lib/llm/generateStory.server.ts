/**
 * Server-only Story Engine — bridges the Results UI to the TypeScript Orchestra.
 *
 * Receives the deterministic PersonalityProfile + songs, builds the grounded
 * prompt, calls the Orchestra `summarizer` role, and returns the generated
 * narrative — or `null` on any failure (so the Results page falls back to the
 * deterministic Life Story template and never breaks).
 *
 * SECURITY:
 *   - This is a TanStack Start server function (`createServerFn`); it runs only
 *     on the server. The framework routes the client call to the server.
 *   - The caller's Supabase session is verified and one quota claim is taken
 *     before the provider is called (`llm-guard.server.ts`); no session → no
 *     call. Concurrent identical requests share one provider call.
 *   - Provider keys are read inside orchestra.ts from server-only env vars
 *     (never `VITE_`-prefixed). No key is returned or logged here.
 *   - The return type is `string | null` — never credentials, never metadata.
 */
import { createServerFn } from "@tanstack/react-start";

import type { PersonalityProfile } from "@/lib/ai/types";
import { runRole } from "@/lib/llm/orchestra";
import { buildLifeStoryPrompt } from "@/lib/llm/prompts";
import { normalizeText } from "@/lib/security/caller.server";
import { authorizeLlmCall, dedupeLlmCall, releaseLlmCall } from "@/lib/security/llm-guard.server";

/** The journey is eight songs; anything past this is not a real request. */
const MAX_SONGS = 12;
const MAX_SONG_TITLE_CHARS = 200;
const MAX_PROMPT_CHARS = 12_000;
const STORY_TIMEOUT_MS = 20_000;

export type GenerateStoryInput = {
  profile: PersonalityProfile;
  songs: string[];
  /** Caller's Supabase access token — required; no session means no call. */
  accessToken?: string | null;
};

export type GenerateStoryOutput = {
  story: string | null;
};

/**
 * Generate an LLM Life Story narrative from the deterministic profile + songs.
 *
 * Returns `{ story: string | null }`. `null` means "use the deterministic
 * fallback" (provider unavailable, missing keys, network error, empty/malformed
 * response). Never throws into the Results page — all failures are caught and
 * surfaced as `null`.
 */
/**
 * The endpoint body, exported so tests can prove the guard contract without a
 * network round trip. The server function below is a thin wrapper.
 */
export async function runStory(data: GenerateStoryInput): Promise<GenerateStoryOutput> {
  const profile = data?.profile;
  const songs = Array.isArray(data?.songs)
    ? data.songs
        .map((song) => normalizeText(song, MAX_SONG_TITLE_CHARS))
        .filter((song) => song.length > 0)
        .slice(0, MAX_SONGS)
    : [];

  if (!profile || songs.length === 0) return { story: null };

  const prompt = buildLifeStoryPrompt({ profile, songs });
  if (prompt.length > MAX_PROMPT_CHARS) return { story: null };

  const admission = await authorizeLlmCall(data.accessToken, "story", prompt);
  if (!admission) return { story: null };

  try {
    const result = await dedupeLlmCall(admission, async (grant): Promise<GenerateStoryOutput> => {
      const narrative = await runRole("summarizer", prompt, {
        temperature: 0.7,
        maxTokens: 900,
        timeoutMs: STORY_TIMEOUT_MS,
      });
      // Nothing was billed when the provider answered nothing — refund.
      if (!narrative) await releaseLlmCall(grant);
      return { story: narrative };
    });
    return result ?? { story: null };
  } catch {
    // The claim is refunded inside the shared window; this is only UI safety.
    // Never propagate to the Results page.
    return { story: null };
  }
}

export const generateStory = createServerFn({ method: "POST" })
  .validator((input: GenerateStoryInput): GenerateStoryInput => input)
  .handler(({ data }) => runStory(data));
