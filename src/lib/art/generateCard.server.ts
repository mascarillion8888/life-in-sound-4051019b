/**
 * Multidimensional Dynamic Card — server route (Option B port).
 *
 * One server function owns the full card lifecycle that card-studio split
 * across NextAuth + Prisma + Vercel Blob:
 *
 *   1. Lore: a friendly, poetic 2-sentence nostalgia snippet for the lore
 *      box. The Orchestra `summarizer` role writes it when GROQ_API_KEY is
 *      configured; otherwise the deterministic track-seeded fallback serves
 *      (the lore box is never empty, never fabricated by the client).
 *   2. Painting: the multidimensional blueprint prompt
 *      (`cardBlueprint.ts`) flows through the existing provider chain
 *      (Imagen → Gemini native → HF) via `generateCardArtworkCore` — the
 *      card face never shows a raw album photo.
 *   3. Persistence: the painting bytes go to the private `card-artworks`
 *      Storage bucket ("<user_id>/<uuid>.png") and the full card state to
 *      the `cards` table (migration 0003), both through the caller's own
 *      Supabase session (anon key + RLS — no service role anywhere).
 *
 * SECURITY:
 *   - LLM/image keys stay server-only (orchestra.ts / cardArtwork.server.ts).
 *   - The client passes its own access token; the session is verified here and
 *     persistence runs under that user's RLS context, so one user can never
 *     write another's cards.
 *   - Prompt + scene are derived server-side from validated fields; the client
 *     cannot inject prompt text.
 *   - One ONE-SHOT quota claim guards the provider calls. A replayed request
 *     is served from the persisted card (or denied) — it never buys a second
 *     LLM call and never writes a duplicate row.
 *   - The claim is refunded when neither provider produced anything.
 *   - Every failure degrades: lore → deterministic, image → null (gothic
 *     placeholder), persistence → skipped. This route never throws.
 */
import { createServerFn } from "@tanstack/react-start";
import { createClient } from "@supabase/supabase-js";

import { invalidateCardsCache } from "@/lib/supabase/cards-remote";
import { DEFAULT_LANGUAGE, LANGUAGE_NAMES, isLanguage, type Language } from "@/lib/i18n/languages";
import { runRole } from "@/lib/llm/orchestra";
import { callOpenRouter } from "@/lib/openrouter.server";

import {
  normalizeInt,
  normalizeText,
  resolveCaller,
  type Caller,
} from "@/lib/security/caller.server";

import { generateCardArtworkCore } from "./cardArtwork.server";
import {
  refundGeneration,
  reserveGeneration,
  type GenerationAccess,
} from "./generation-security.server";
import {
  buildMultidimensionalPrompt,
  cardArtworkSceneForGenre,
  historicalEraYear,
  type CardEncounter,
} from "./cardBlueprint";
import {
  buildLoreUserPrompt,
  generateLoreCore,
  hasForbiddenPhrase,
  isGenericLore,
  LORE_STYLE_VERSION,
  LORE_SYSTEM_PROMPT,
  MAX_LORE_CHARS,
} from "./loreEngine";

// Text hygiene + the pipeline live in `loreEngine.ts`; re-exported so existing
// importers keep working and callers share one implementation.
export {
  cleanLore,
  hasForbiddenPhrase,
  isGenericLore,
  LORE_STYLE_VERSION,
  MAX_LORE_CHARS,
} from "./loreEngine";

export type GenerateCardInput = CardEncounter & {
  /** Stable cache identity: provider track id, or artist:title for manual. */
  trackKey: string;
  /** The card's journey position (0-based) — fallback era signal. */
  cardIndex?: number;
  /** Active UI language — the lore is written in this language. */
  language?: Language | null;
  /** Caller's Supabase access token — persistence is skipped without it. */
  accessToken?: string | null;
};

export type GenerateCardOutput = {
  /** 2-sentence lore snippet (LLM or deterministic fallback). Never null. */
  lore: string;
  /** data:image URL of the painting, or null → gothic placeholder. */
  image: string | null;
  /** The resolved scene family that steered the prompt. */
  scene: string;
  /** True when the card row + painting were persisted to Supabase. */
  persisted: boolean;
};

/* -------------------------------------------------------------------------- */
/* Lore                                                                        */
/* -------------------------------------------------------------------------- */

/** Provider deadline for one lore attempt (both tiers share it). */
const LORE_TIMEOUT_MS = 20_000;

export function buildLorePrompt(encounter: CardEncounter & { language?: Language | null }): string {
  const language = isLanguage(encounter.language) ? encounter.language : DEFAULT_LANGUAGE;
  return buildLoreUserPrompt({
    songTitle: encounter.songTitle,
    artist: encounter.artist,
    eraYear: historicalEraYear(encounter),
    releaseYear: encounter.releaseYear ?? null,
    age: encounter.encounterAge ?? null,
    genre: encounter.genre ?? null,
    mood: encounter.mood ?? null,
    userMemory: encounter.userMemory ?? null,
    discoveredLater: encounter.discoveredLater ?? null,
    languageName: LANGUAGE_NAMES[language],
  });
}

/**
 * Provider chain for lore: OpenRouter (Gemini) first, then the Groq
 * `summarizer` role. Returns null when neither is configured or both fail,
 * so the pipeline can fall back to the deterministic lines. The single call
 * returns three candidates, so the token budget covers all of them.
 */
async function writeLoreText(userPrompt: string, fetchImpl?: typeof fetch): Promise<string | null> {
  // One deadline covers both tiers — a hung provider must not hold the card.
  const signal = AbortSignal.timeout(LORE_TIMEOUT_MS);
  try {
    const viaOpenRouter = await callOpenRouter(
      [
        { role: "system", content: LORE_SYSTEM_PROMPT },
        { role: "user", content: userPrompt },
      ],
      { temperature: 0.9, maxTokens: 900, fetchImpl, signal },
    );
    if (viaOpenRouter != null) return viaOpenRouter;
  } catch {
    /* fall through to Groq */
  }
  return runRole("summarizer", userPrompt, {
    temperature: 0.9,
    maxTokens: 900,
    fetchImpl,
    signal,
  });
}

/**
 * LLM lore with deterministic fallback — never null, never throws. Delegates the
 * hygiene (leak / leading-age / copy / review-language / length) and the single
 * rewrite to `generateLoreCore` in the pure `loreEngine`.
 */
export async function generateCardLoreWithMeta(
  encounter: GenerateCardInput,
  options: { fetchImpl?: typeof fetch } = {},
): Promise<{ text: string; viaProvider: boolean }> {
  const language = isLanguage(encounter.language) ? encounter.language : DEFAULT_LANGUAGE;
  let providerAnswered = false;
  const { text } = await generateLoreCore(
    { ...encounter, languageName: LANGUAGE_NAMES[language] },
    async (userPrompt) => {
      const providerText = await writeLoreText(userPrompt, options.fetchImpl);
      if (providerText != null) providerAnswered = true;
      return { text: providerText, via: "openrouter" as const };
    },
  );
  // A provider answer that failed hygiene still counts as paid work.
  return { text, viaProvider: providerAnswered };
}

export async function generateCardLoreCore(
  encounter: GenerateCardInput,
  options: { fetchImpl?: typeof fetch } = {},
): Promise<string> {
  const { text } = await generateCardLoreWithMeta(encounter, options);
  return text;
}

/* -------------------------------------------------------------------------- */
/* Persistence (cards table + card-artworks bucket, caller's RLS context)      */
/* -------------------------------------------------------------------------- */

function dataUrlToBytes(dataUrl: string): { bytes: Uint8Array; mime: string } | null {
  const match = /^data:(image\/[a-z0-9.+-]+);base64,(.+)$/i.exec(dataUrl);
  if (!match) return null;
  try {
    const binary = atob(match[2]);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return { bytes, mime: match[1].toLowerCase() };
  } catch {
    return null;
  }
}

/**
 * Persist one card under the caller's own session. Uses the anon key with
 * the user's JWT — RLS (migration 0003) enforces ownership; no service-role
 * key exists in this codebase. Failures are swallowed: a network blip must
 * never cost the user their card.
 */
export async function persistCardCore(
  input: GenerateCardInput,
  lore: string,
  scene: string,
  image: string | null,
  options: { supabaseUrl?: string; anonKey?: string; caller?: Caller } = {},
): Promise<boolean> {
  const url = options.supabaseUrl ?? process.env.VITE_SUPABASE_URL;
  const anonKey = options.anonKey ?? process.env.VITE_SUPABASE_ANON_KEY;
  const token = input.accessToken?.trim();

  try {
    // Reuse the already-verified caller when the route resolved one; the
    // fallback path keeps this helper usable (and testable) on its own.
    let supabase = options.caller?.supabase;
    let userId = options.caller?.userId;
    if (!supabase || !userId) {
      if (!token || !url || !anonKey) return false;
      supabase = createClient(url, anonKey, {
        auth: { persistSession: false, autoRefreshToken: false },
        global: { headers: { Authorization: `Bearer ${token}` } },
      });
      userId = (await supabase.auth.getUser(token)).data.user?.id;
    }
    if (!userId) return false;

    const cardId = crypto.randomUUID();
    let imagePath: string | null = null;

    if (image) {
      const decoded = dataUrlToBytes(image);
      if (decoded) {
        const ext = decoded.mime === "image/jpeg" ? "jpg" : "png";
        imagePath = `${userId}/${cardId}.${ext}`;
        const { error: uploadError } = await supabase.storage
          .from("card-artworks")
          .upload(imagePath, decoded.bytes, { contentType: decoded.mime });
        if (uploadError) imagePath = null;
      }
    }

    const { error } = await supabase.from("cards").insert({
      id: cardId,
      user_id: userId,
      track_key: input.trackKey,
      title: input.songTitle,
      artist: input.artist,
      genre: input.genre ?? null,
      release_year: input.releaseYear ?? null,
      birth_year: input.birthYear ?? null,
      encounter_age: input.encounterAge ?? null,
      user_memory: input.userMemory ?? null,
      scene,
      lore,
      image_path: imagePath,
    });
    if (!error) invalidateCardsCache();
    return !error;
  } catch {
    return false;
  }
}

/** The stored shape a replay is allowed to serve without any provider call. */
export type PersistedCardState = {
  lore: string;
  scene: string;
  /** True when the stored card was written for this exact encounter. */
  matchesRequest: boolean;
};

/**
 * Read the caller's own persisted card for this track (RLS-scoped). Used to
 * serve replays without a second LLM call: a replayed `generateCard` request
 * returns the stored lore instead of regenerating it.
 */
export async function findPersistedCardCore(
  caller: Caller,
  input: GenerateCardInput,
  scene: string,
): Promise<PersistedCardState | null> {
  try {
    const { data, error } = await caller.supabase
      .from("cards")
      .select("lore, scene, user_memory, encounter_age, birth_year")
      .eq("track_key", input.trackKey)
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (error || !data) return null;
    const row = data as {
      lore: string | null;
      scene: string | null;
      user_memory: string | null;
      encounter_age: number | null;
      birth_year: number | null;
    };
    if (typeof row.lore !== "string" || row.lore.trim().length === 0) return null;
    const matchesRequest =
      (row.scene ?? "gothic") === scene &&
      (row.user_memory ?? null) === (input.userMemory ?? null) &&
      (row.encounter_age ?? null) === (input.encounterAge ?? null) &&
      (row.birth_year ?? null) === (input.birthYear ?? null);
    return { lore: row.lore, scene: row.scene ?? scene, matchesRequest };
  } catch {
    return null;
  }
}

/* -------------------------------------------------------------------------- */
/* Server function                                                             */
/* -------------------------------------------------------------------------- */

/** The server-function body, exported so the boundary can be tested directly. */
export async function runGenerateCard(data: GenerateCardInput): Promise<GenerateCardOutput> {
  const empty = (scene: string): GenerateCardOutput => ({
    lore: "",
    image: null,
    scene,
    persisted: false,
  });
  if (!data.trackKey || !data.songTitle) return empty("gothic");

  const encounter: CardEncounter = data;
  const scene = cardArtworkSceneForGenre(encounter);

  const caller = await resolveCaller(data.accessToken);
  if (!caller) return empty(scene);

  // Replay guard: a card already stored for this encounter is served from
  // the row — no provider call, no duplicate write.
  const stored = await findPersistedCardCore(caller, data, scene);
  if (stored?.matchesRequest) {
    return { lore: stored.lore, image: null, scene: stored.scene, persisted: true };
  }

  const prompt = buildMultidimensionalPrompt(encounter);
  let access: GenerationAccess | null = null;
  try {
    // Validate the caller and reserve one one-shot claim before any provider
    // work. A replayed request is denied here (claim already spent).
    access = await reserveGeneration(caller, data.trackKey, prompt);
    if (!access) return empty(scene);

    const lore = await generateCardLoreWithMeta(data);
    const image = await generateCardArtworkCore(
      {
        trackKey: data.trackKey,
        artist: data.artist,
        title: data.songTitle,
        releaseYear: data.releaseYear,
        cardIndex: data.cardIndex,
        genre: data.genre,
        birthYear: data.birthYear,
        encounterAge: data.encounterAge,
        discoveredLater: data.discoveredLater === true,
      },
      { userId: caller.userId },
    );

    const persisted = await persistCardCore(data, lore.text, scene, image, { caller });
    // Nothing was billed when neither provider answered — give the claim back.
    if (!lore.viaProvider && image === null) await refundGeneration(access);

    return { lore: lore.text, image, scene, persisted };
  } catch {
    await refundGeneration(access);
    return empty(scene);
  }
}

export const generateCard = createServerFn({ method: "POST" })
  .inputValidator((input: GenerateCardInput): GenerateCardInput => ({
    trackKey: normalizeText(input.trackKey, 200),
    artist: normalizeText(input.artist, 200),
    songTitle: normalizeText(input.songTitle, 200),
    genre: normalizeText(input.genre, 100) || null,
    releaseYear: normalizeInt(input.releaseYear, 1800, 2100),
    birthYear: normalizeInt(input.birthYear, 1900, 2100),
    encounterAge: normalizeInt(input.encounterAge, 0, 120),
    mood: normalizeText(input.mood, 40) || null,
    userMemory: normalizeText(input.userMemory, 500) || null,
    discoveredLater: input.discoveredLater === true,
    cardIndex: normalizeInt(input.cardIndex, 0, 31) ?? undefined,
    language: isLanguage(input.language) ? input.language : null,
    accessToken: typeof input.accessToken === "string" ? input.accessToken.slice(0, 4096) : null,
  }))
  .handler(({ data }) => runGenerateCard(data));
