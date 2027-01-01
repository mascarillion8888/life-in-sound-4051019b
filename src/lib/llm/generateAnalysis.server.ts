/**
 * Server-only Poetic Analyzer bridge — routes the Results UI to OpenRouter.
 *
 * Receives the deterministic PersonalityProfile + songs, builds the grounded
 * poetic-analyzer prompt, calls OpenRouter (`callOpenRouter`, primary model +
 * ucuz fallback), and returns the parsed PoeticAnalysis — or `null` on any
 * failure, so the caller falls back to `deterministicPoeticAnalysis` and the
 * page never breaks.
 *
 * SECURITY:
 *   - TanStack Start server function: runs only on the server.
 *   - Both entry points verify the caller's Supabase session and take one quota
 *     claim before the provider is called (`llm-guard.server.ts`); no session →
 *     no call. Concurrent identical requests share one provider call.
 *   - Inputs are normalized and capped (song count, string lengths) before a
 *     prompt is built.
 *   - The key is read by `callOpenRouter` from `OPENROUTER_API_KEY` — a
 *     server-only env var, NEVER `VITE_`-prefixed.
 *   - No key is ever returned or logged; the return type carries analysis data
 *     only. Every failure path resolves to `{ analysis: null }`.
 */
import { createServerFn } from "@tanstack/react-start";

import type { PersonalityProfile } from "@/lib/ai/types";
import { DEFAULT_LANGUAGE, LANGUAGE_NAMES, type Language } from "@/lib/i18n/languages";
import { callOpenRouter } from "@/lib/openrouter.server";
import {
  buildPoeticAnalyzerPrompt,
  parsePoeticAnalysis,
  type PoeticAnalysis,
} from "@/lib/llm/poetic-analyzer";
import { normalizeText } from "@/lib/security/caller.server";
import { authorizeLlmCall, dedupeLlmCall, releaseLlmCall } from "@/lib/security/llm-guard.server";

/** The journey is eight songs; anything past this is not a real request. */
const MAX_SONGS = 12;
const MAX_SONG_TITLE_CHARS = 200;
const MAX_MEMORY_CHARS = 500;
const MAX_PROMPT_CHARS = 12_000;
const ANALYSIS_TIMEOUT_MS = 25_000;
const INSIGHT_TIMEOUT_MS = 8_000;

export type GenerateAnalysisInput = {
  profile: PersonalityProfile;
  songs: string[];
  memories?: (string | null)[];
  /** Active UI language — the analysis prose is written in this language. */
  language?: Language;
  /** Caller's Supabase access token — required; no session means no call. */
  accessToken?: string | null;
};

export type GenerateAnalysisOutput = {
  analysis: PoeticAnalysis | null;
};

export type GenerateEntryInsightInput = {
  songTitle: string;
  artist?: string;
  note?: string | null;
  /** Active UI language — the insight sentence is written in this language. */
  language?: Language;
  /** Caller's Supabase access token — required; no session means no call. */
  accessToken?: string | null;
};

export type GenerateEntryInsightOutput = {
  insight: string | null;
};

/** Grounded prompt for a single Life Feed entry's instant poetic insight. */
export function buildEntryInsightPrompt(input: GenerateEntryInsightInput): string {
  const note = input.note?.trim();
  const targetLanguage = LANGUAGE_NAMES[input.language ?? DEFAULT_LANGUAGE];
  return [
    "You are the poetic voice of Life in a Sound — a lifelong friend, not a report.",
    "",
    `Song: ${input.songTitle}${input.artist ? ` — ${input.artist}` : ""}`,
    note ? `The user's own memory note: "${note}"` : "No memory note supplied.",
    "",
    "RULES:",
    "1. Write ONE sentence only — a warm, poetic insight a lifelong friend might say about this moment.",
    "2. Use only the supplied song and note. Do not invent facts about the user's real life; if you genuinely know the song's real theme, you may allude to it.",
    `3. Write the sentence in ${targetLanguage}, naturally and idiomatically — only the song title and artist name stay in their original form.`,
    "4. Plain prose only. No JSON, no quotes around the whole sentence, no preamble.",
    "5. You are a friend, never a clinician — do not diagnose, label, or pathologize the user or their feelings.",
    "6. Be specific to this song and note; avoid generic fortune-cookie lines that could apply to anything.",
  ].join("\n");
}

/**
 * Call OpenRouter with the poetic-analyzer prompt. Returns the raw text on
 * success, `null` on any failure. Exported for tests (fetch injectable);
 * never throws, never exposes the key.
 */
export async function callGeminiPoeticAnalyzer(
  prompt: string,
  options: {
    fetchImpl?: typeof fetch;
    signal?: AbortSignal;
    /** Override the default strict-JSON system instruction (e.g. prose insights). */
    systemPrompt?: string;
    jsonMode?: boolean;
  } = {},
): Promise<string | null> {
  return callOpenRouter(
    [
      {
        role: "system",
        content:
          options.systemPrompt ??
          "You are a poetic music analyst. You answer with strict JSON only — no markdown, no code fences, no commentary.",
      },
      { role: "user", content: prompt },
    ],
    {
      temperature: 0.8,
      maxTokens: 2400,
      jsonMode: options.jsonMode ?? true,
      signal: options.signal,
      fetchImpl: options.fetchImpl,
    },
  ).catch(() => null);
}

/**
 * Generate the poetic Music Map analysis. `null` means "use the deterministic
 * fallback" (missing key, provider/network error, unrecoverable output).
 */
/**
 * The endpoint bodies, exported so tests can prove the guard contract without a
 * network round trip. The server functions below are thin wrappers.
 */
export async function runPoeticAnalysis(
  data: GenerateAnalysisInput,
): Promise<GenerateAnalysisOutput> {
  const profile = data?.profile;
  const songs = Array.isArray(data?.songs)
    ? data.songs
        .map((song) => normalizeText(song, MAX_SONG_TITLE_CHARS))
        .filter((song) => song.length > 0)
        .slice(0, MAX_SONGS)
    : [];
  const memories = Array.isArray(data?.memories)
    ? data.memories
        .slice(0, MAX_SONGS)
        .map((memory) =>
          typeof memory === "string" ? normalizeText(memory, MAX_MEMORY_CHARS) : null,
        )
    : undefined;

  if (!profile || songs.length === 0) return { analysis: null };

  const prompt = buildPoeticAnalyzerPrompt({
    profile,
    songs,
    memories,
    language: data.language,
  });
  if (prompt.length > MAX_PROMPT_CHARS) return { analysis: null };

  const admission = await authorizeLlmCall(data.accessToken, "analysis", prompt);
  if (!admission) return { analysis: null };

  try {
    const result = await dedupeLlmCall(
      admission,
      async (grant): Promise<GenerateAnalysisOutput> => {
        const raw = await callGeminiPoeticAnalyzer(prompt, {
          signal: AbortSignal.timeout(ANALYSIS_TIMEOUT_MS),
        });
        // Nothing was billed when the provider answered nothing — refund.
        if (!raw) {
          await releaseLlmCall(grant);
          return { analysis: null };
        }
        return { analysis: parsePoeticAnalysis(raw, { profile, songs }) };
      },
    );
    return result ?? { analysis: null };
  } catch {
    // The claim is refunded inside the shared window; this is only UI safety.
    return { analysis: null };
  }
}

export async function runEntryInsight(
  data: GenerateEntryInsightInput,
): Promise<GenerateEntryInsightOutput> {
  const insightInput: GenerateEntryInsightInput = {
    songTitle: normalizeText(data?.songTitle, MAX_SONG_TITLE_CHARS),
    artist: normalizeText(data?.artist, MAX_SONG_TITLE_CHARS) || undefined,
    note: normalizeText(data?.note, MAX_MEMORY_CHARS) || null,
    language: data?.language,
    accessToken: data?.accessToken ?? null,
  };
  if (!insightInput.songTitle) return { insight: null };

  const prompt = buildEntryInsightPrompt(insightInput);
  const admission = await authorizeLlmCall(data.accessToken, "insight", prompt);
  if (!admission) return { insight: null };

  try {
    const result = await dedupeLlmCall(
      admission,
      async (grant): Promise<GenerateEntryInsightOutput> => {
        const targetLanguage = LANGUAGE_NAMES[insightInput.language ?? DEFAULT_LANGUAGE];
        const raw = await callGeminiPoeticAnalyzer(prompt, {
          signal: AbortSignal.timeout(INSIGHT_TIMEOUT_MS),
          systemPrompt: `You are a poetic music analyst writing as a lifelong friend. Answer with ONE plain-prose sentence in ${targetLanguage} — no JSON, no markdown, no preamble.`,
          jsonMode: false,
        });
        if (!raw) {
          await releaseLlmCall(grant);
          return { insight: null };
        }
        const line = raw.split("\n").find((candidate) => candidate.trim().length > 0);
        return { insight: line ? line.trim() : null };
      },
    );
    return result ?? { insight: null };
  } catch {
    // The claim is refunded inside the shared window; this is only UI safety.
    return { insight: null };
  }
}

export const generatePoeticAnalysis = createServerFn({ method: "POST" })
  .validator((input: GenerateAnalysisInput): GenerateAnalysisInput => input)
  .handler(({ data }) => runPoeticAnalysis(data));

export const generateEntryInsight = createServerFn({ method: "POST" })
  .validator((input: GenerateEntryInsightInput): GenerateEntryInsightInput => input)
  .handler(({ data }) => runEntryInsight(data));
