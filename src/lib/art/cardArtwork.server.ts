/**
 * Era Card fine-art artwork — TanStack Start server function.
 *
 * Visuals and audio are deliberately decoupled: the music providers (iTunes /
 * Spotify) supply ONLY track metadata + the 30s preview stream. The imagery
 * on an Era Card face is a purpose-made gothic oil painting generated from
 * the song's artist + title — never the provider's square album cover.
 *
 * Provider: Gemini native image generation.
 * Needs `GEMINI_API_KEY`; with no key at all the UI keeps its
 * dark gothic placeholder. (Former Hugging Face Inference third tier was
 * removed — see HANDOFF "HF Runtime Kapatma". A dead Imagen `:predict` tier
 * was also removed 2026-10-12 — `imagen-3.0-generate-002` 404s in v1beta.)
 *
 * SECURITY:
 *   - Key is read from `GEMINI_API_KEY` — a server-only env var, NEVER
 *     `VITE_`-prefixed. This file must only be imported from server code.
 *   - No key is ever returned; failures map to `{ image: null }` so the UI
 *     keeps its dark gothic placeholder — never a fabricated image.
 *   - The prompt is derived on the server from validated encounter fields.
 *     Clients cannot supply prompt or scene text: that would turn this route
 *     into a general-purpose image generator on the project's provider key.
 *   - The caller's session is verified and one one-shot quota claim is
 *     reserved before the provider is called; the claim is refunded when the
 *     provider returns nothing.
 *   - The user's own memory note never enters the image prompt (privacy).
 *
 * Caching: generated paintings are expensive, so successes are memoized
 * server-side per process in a bounded LRU (keyed by user + track + scene +
 * prompt digest). The client hook adds a second, persistent tier
 * (localStorage) so a reload does not re-generate.
 */
import { createServerFn } from "@tanstack/react-start";

import {
  normalizeInt,
  normalizeText,
  resolveCaller,
  sha256Hex,
} from "@/lib/security/caller.server";

import { buildMultidimensionalPrompt, cardArtworkSceneForGenre } from "./cardBlueprint";
import {
  refundGeneration,
  reserveGeneration,
  type GenerationAccess,
} from "./generation-security.server";

const GEMINI_IMAGE_MODEL = "gemini-2.5-flash-image";
const API_BASE = "https://generativelanguage.googleapis.com/v1beta/models";
/** Image generation is slow — cap it hard so a hung call never stalls a card. */
const DEFAULT_TIMEOUT_MS = 25_000;
/** Bounded server memo: entries, and total base64 characters held. */
const MAX_CACHE_ENTRIES = 12;
const MAX_CACHE_CHARS = 24_000_000;

export type CardArtworkInput = {
  /** Stable cache identity: provider track id, or artist:title for manual songs. */
  trackKey: string;
  artist: string;
  title: string;
  /** Provider release year (4-digit) when known — steers the scene's era. */
  releaseYear?: number | null;
  /** The card's journey position (0-based) — the fallback era signal. */
  cardIndex?: number;
  /** Album/release name — extra genre signal text for scene selection. */
  album?: string | null;
  /**
   * Genre signal text ("gothic folk", "reggae dub", or the track's own
   * genre haystack) — steers the room and the scene family.
   */
  genre?: string | null;
  /** Listener's birth year — with `encounterAge` it dates the encounter. */
  birthYear?: number | null;
  /** Listener's age when the song was first met — steers the room's child. */
  encounterAge?: number | null;
  /** True when an older song was met later in life (soft scene hint). */
  discoveredLater?: boolean;
  /** Caller session token; validated before any provider work. */
  accessToken?: string | null;
};

export type CardArtworkOutput = {
  /** data:image/...;base64 URL of the generated painting, or null on failure. */
  image: string | null;
};

/**
 * Process-level memo — successes only (transient failures stay retryable).
 * Bounded LRU: a flood of distinct keys must not grow this map without limit.
 */
const SERVER_ART_CACHE = new Map<string, string>();
let serverArtCacheChars = 0;
/** Concurrent identical requests share one provider call. */
const SERVER_ART_INFLIGHT = new Map<string, Promise<string | null>>();

function cacheGet(key: string): string | null {
  const hit = SERVER_ART_CACHE.get(key);
  if (hit === undefined) return null;
  // Refresh recency — Map insertion order is the LRU order.
  SERVER_ART_CACHE.delete(key);
  SERVER_ART_CACHE.set(key, hit);
  return hit;
}

function cacheSet(key: string, value: string): void {
  if (value.length > MAX_CACHE_CHARS) return;
  const previous = SERVER_ART_CACHE.get(key);
  if (previous !== undefined) {
    serverArtCacheChars -= previous.length;
    SERVER_ART_CACHE.delete(key);
  }
  SERVER_ART_CACHE.set(key, value);
  serverArtCacheChars += value.length;
  while (
    (SERVER_ART_CACHE.size > MAX_CACHE_ENTRIES || serverArtCacheChars > MAX_CACHE_CHARS) &&
    SERVER_ART_CACHE.size > 0
  ) {
    const oldest = SERVER_ART_CACHE.keys().next();
    if (oldest.done) break;
    const evicted = SERVER_ART_CACHE.get(oldest.value);
    serverArtCacheChars -= evicted?.length ?? 0;
    SERVER_ART_CACHE.delete(oldest.value);
  }
}

/* -------------------------------------------------------------------------- */
/* Dynamic scene selection — user preference, then genre, then era            */
/* -------------------------------------------------------------------------- */

type SceneSpec = {
  /** Cache discriminator — the same track in a different scene is new art. */
  id: string;
  keywords: string[];
  prompt: (artist: string) => string;
};

/**
 * One scene per aesthetic family, spec'd from the product brief. Order
 * matters: the first matching family wins.
 */
const SCENE_SPECS: SceneSpec[] = [
  {
    id: "gothic",
    keywords: [
      "goth",
      "doom",
      "folk",
      "metal",
      "thrash",
      "slayer",
      "sabbath",
      "priest",
      "maiden",
      "punk",
      "acoustic",
      "country",
      "americana",
      "bluegrass",
      "classical",
      "orchestra",
      "piano",
      "symphony",
      "sonata",
    ],
    prompt: (a) =>
      `Atmospheric dark gothic oil painting concept, candlelit vintage room with detailed wood ` +
      `carvings, the child gazing at a typographic vinyl sleeve echoing ${a} — abstract glyphs ` +
      `and geometry only, seamlessly integrated into the scene.`,
  },
  {
    id: "hiphop",
    keywords: [
      "rap",
      "hiphop",
      "hip hop",
      "boombap",
      "gangsta",
      "trap",
      "eminem",
      "tupac",
      "biggie",
      "kendrick",
      "drake",
      "nas",
      "jay z",
      "wu tang",
      "outkast",
    ],
    prompt: (a) =>
      `Late-night studio glow, a typographic album sleeve echoing ${a} on a plum wall, abstract ` +
      `glyph design in a gold frame, cinematic contemporary fine-art oil painting concept.`,
  },
  {
    id: "grunge",
    keywords: [
      "grunge",
      "nirvana",
      "soundgarden",
      "shoegaze",
      "britpop",
      "mudhoney",
      "pumpkins",
      "radiohead",
      "oasis",
      "alternative",
    ],
    prompt: (a) =>
      `Moody 90s rehearsal basement, faded gig posters on the wall, dim slate ` +
      `light, an abstract typographic gig flyer for ${a} — shapes and glyphs only, no faces — ` +
      `tacked beside a worn canvas sleeve.`,
  },
  {
    id: "soul",
    keywords: [
      "soul",
      "funk",
      "motown",
      "stax",
      "rnb",
      "rhythm and blues",
      "aretha",
      "supremes",
      "temptations",
      "otis",
      "wonder",
    ],
    prompt: (a) =>
      `Warm vinyl listening room, amber lamp light and velvet textures, a typographic album ` +
      `sleeve for ${a} — abstract gold-on-plum glyph design — beside a turntable, golden ` +
      `soul-era memorial glow.`,
  },
  {
    id: "jazz",
    keywords: ["jazz", "blues", "swing", "bebop", "lounge", "crooner"],
    prompt: (a) =>
      `Dimly lit vintage jazz club atmosphere, warm brass accents, smoky haze, a typographic ` +
      `vinyl sleeve for ${a} — abstract brass-age glyphs and circles — resting on an antique desk.`,
  },
  {
    id: "reggae",
    keywords: ["reggae", "dub", "ska", "dancehall", "marley", "rastafari", "tosh"],
    prompt: (a) =>
      `Warm golden-hour sunlight, vintage Jamaican wood aesthetic, tropical/reggae fine-art oil ` +
      `painting concept featuring a typographic album sleeve for ${a} — abstract sun-ray glyphs — ` +
      `on a rustic wooden shelf, relaxed atmosphere.`,
  },
  {
    id: "synth",
    keywords: [
      "synth",
      "electro",
      "techno",
      "house",
      "pop",
      "dance",
      "disco",
      "kraftwerk",
      "depeche",
      "wave",
      "neon",
      "edm",
      "eurodance",
    ],
    prompt: (a) =>
      `Retro 80s neon-lit studio aesthetic, moody cyan and magenta ambient lighting, stylized ` +
      `typographic cassette J-card for ${a} — abstract neon glyphs and grid shapes only.`,
  },
];

/**
 * The listener's environment mirrors their age at that life era — journey
 * position stands in for the life stage when the song's own year is unknown.
 */
const LIFE_STAGE_ROOMS = [
  "a childhood bedroom",
  "a childhood bedroom",
  "a teenage den",
  "a teenage den",
  "a college dorm studio",
  "a college dorm studio",
  "a mature personal study",
  "a mature personal study",
] as const;

/** Era emotion carried into the scene's mood. */
const ERA_EMOTIONS = [
  "innocence",
  "first identity",
  "rebellion",
  "inquiry",
  "strength",
  "darkness",
  "longing",
  "acceptance",
] as const;

/**
 * Resolve the scene family for one card, strongest signal first:
 *   1. the listener's preferred aesthetic (explicit user preference),
 *   2. genre keywords in the song's own metadata (artist/title/album),
 *   3. the decade ladder as the tiebreaker — every era now carries its
 *      own visual identity ('70s soul vinyl, '90s grunge basement,
 *      contemporary hiphop studio); only a null year falls back to the
 *      gothic fine-art base rather than fabricating a culture the song
 *      never declared.
 */
export function cardArtworkScene(
  input: { aesthetic?: string | null },
  genreText: string,
  releaseYear: number | null,
): string {
  const preference = input.aesthetic?.toLowerCase() ?? "";
  for (const spec of SCENE_SPECS) {
    if (preference && spec.keywords.some((k) => preference.includes(k))) return spec.id;
  }
  const haystack = genreText.toLowerCase();
  for (const spec of SCENE_SPECS) {
    if (spec.keywords.some((k) => keywordIn(haystack, k))) return spec.id;
  }
  if (releaseYear === null) return "gothic";
  if (releaseYear <= 1969) return "jazz";
  if (releaseYear <= 1979) return "soul";
  if (releaseYear <= 1989) return "synth";
  if (releaseYear <= 1999) return "grunge";
  return "hiphop";
}

/** Word-ish boundary match — "dub" must not eat "Double Fantasy". */
function keywordIn(haystack: string, keyword: string): boolean {
  const escaped = keyword.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(^|[^a-z0-9])${escaped}([^a-z0-9]|$)`).test(haystack);
}

/**
 * Build the multi-dimensional fine-art brief. Four dimensions travel
 * together: the scene's lighting/medium (genre-aesthetic), the listener's
 * life-stage environment (journey position), the era's emotion, and a
 * TYPOGRAPHIC vinyl sleeve (abstract glyphs/geometry only — never a
 * photographic face or painted portrait) integrated organically into the
 * room's texture. Card titles live in the HTML layer; the painting renders
 * the scene only, never card text. Exported for tests; the identity of the
 * chosen scene feeds the cache key.
 */
export function buildCardArtworkPrompt(
  artist: string,
  title: string,
  context: {
    genreText?: string;
    releaseYear?: number | null;
    aesthetic?: string | null;
    cardIndex?: number;
  } = {},
): { prompt: string; scene: string } {
  const subject = artist || title;
  const scene = cardArtworkScene(
    { aesthetic: context.aesthetic },
    context.genreText ?? `${title} ${artist}`,
    context.releaseYear ?? null,
  );
  const spec = SCENE_SPECS.find((s) => s.id === scene) ?? SCENE_SPECS[0];
  const cardIndex = context.cardIndex ?? 0;
  const room = LIFE_STAGE_ROOMS[cardIndex % LIFE_STAGE_ROOMS.length];
  const emotion = ERA_EMOTIONS[cardIndex % ERA_EMOTIONS.length];
  const prompt =
    `A high-end fine-art concept illustration representing the song '${title}' by ${subject}. ` +
    `Environment: A personalized room setting — ${room} — conveying a strong sense of ${emotion}. ` +
    `Artistic Style: ${spec.prompt(subject)} ` +
    `Integration: The child holds and gazes at a vinyl album sleeve with a pure abstract ` +
    `typographic design — stylized unreadable glyphs and geometric shapes (light rays, circles, ` +
    `angular forms) on a flat muted background, seamlessly integrated into the room's decor, ` +
    `perfectly matching the room's lighting and texture. Absolutely no photographic face, ` +
    `portrait or human figure on the sleeve, and no painted artist portrait anywhere in the ` +
    `scene. Render only the scene — never draw card titles, headings or any readable text into ` +
    `the image.`;
  return { prompt, scene: spec.id };
}

function getGeminiServerKey(): string | null {
  const value = typeof process !== "undefined" ? process.env?.GEMINI_API_KEY : undefined;
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

type GeminiImageResponse = {
  candidates?: {
    content?: { parts?: { inlineData?: { data?: string; mimeType?: string } }[] };
  }[];
};

/** Gemini native image generation via `generateContent`. */
async function tryGeminiImage(
  prompt: string,
  apiKey: string,
  fetchImpl: typeof fetch,
  signal: AbortSignal,
): Promise<string | null> {
  const response = await fetchImpl(`${API_BASE}/${GEMINI_IMAGE_MODEL}:generateContent`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-goog-api-key": apiKey },
    signal,
    body: JSON.stringify({
      contents: [{ role: "user", parts: [{ text: prompt }] }],
      generationConfig: { responseModalities: ["IMAGE"] },
    }),
  });
  if (!response.ok) return null;
  const payload = (await response.json()) as GeminiImageResponse;
  const part = payload.candidates?.[0]?.content?.parts?.find((p) => p.inlineData?.data);
  if (!part?.inlineData?.data) return null;
  return `data:${part.inlineData.mimeType ?? "image/png"};base64,${part.inlineData.data}`;
}

export type GenerateCardArtworkOptions = {
  /** Authenticated Supabase user; scopes server cache between accounts. */
  userId?: string;
  /** Injectable fetch (for tests). Defaults to global fetch. */
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
};

/**
 * The brief is derived here, on the server, from validated encounter fields —
 * the client never supplies prompt text. Pure and deterministic, so the same
 * encounter always yields the same brief (and the same cache identity).
 *
 * `userMemory` is deliberately NOT part of the image brief: the listener's own
 * note stays between them and the lore text, never the image provider.
 */
export function deriveArtworkBrief(input: CardArtworkInput): { prompt: string; scene: string } {
  const encounter = {
    artist: input.artist,
    songTitle: input.title,
    genre: input.genre ?? null,
    releaseYear: input.releaseYear ?? null,
    birthYear: input.birthYear ?? null,
    encounterAge: input.encounterAge ?? null,
    discoveredLater: input.discoveredLater === true,
    cardIndex: input.cardIndex,
  };
  return {
    prompt: buildMultidimensionalPrompt(encounter),
    scene: cardArtworkSceneForGenre(encounter),
  };
}

/** Cache identity — user + track + scene + one-way prompt digest. */
export async function artworkCacheKey(
  userId: string,
  trackKey: string,
  brief: { prompt: string; scene: string },
): Promise<string> {
  const fingerprint = await sha256Hex(brief.prompt);
  return `${userId}::${trackKey}::${brief.scene}::${fingerprint}`;
}

/** Read-only peek — lets the endpoint skip a quota claim on a warm cache. */
export async function peekCardArtwork(
  userId: string,
  input: CardArtworkInput,
): Promise<string | null> {
  const brief = deriveArtworkBrief(input);
  return cacheGet(await artworkCacheKey(userId, input.trackKey, brief));
}

/**
 * Core generation logic, exported for tests. Never throws; returns the data
 * URL on success, null when no key is configured or the provider path failed.
 * Successful results are memoized per process (only for an identified user).
 */
export async function generateCardArtworkCore(
  input: CardArtworkInput,
  options: GenerateCardArtworkOptions = {},
): Promise<string | null> {
  const brief = deriveArtworkBrief(input);
  const prompt = brief.prompt;
  const cacheKey = options.userId
    ? await artworkCacheKey(options.userId, input.trackKey, brief)
    : null;

  if (cacheKey) {
    const cached = cacheGet(cacheKey);
    if (cached) return cached;
  }
  const inflightKey = cacheKey ?? `anon::${await sha256Hex(prompt)}`;
  const pending = SERVER_ART_INFLIGHT.get(inflightKey);
  if (pending) return pending;

  const generation = (async (): Promise<string | null> => {
    const apiKey = getGeminiServerKey();
    const fetchImpl = options.fetchImpl ?? fetch;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
    try {
      // Gemini is the sole configured visual provider for the legacy Era Card.
      const image = apiKey
        ? await tryGeminiImage(prompt, apiKey, fetchImpl, controller.signal).catch(() => null)
        : null;
      if (image && cacheKey) cacheSet(cacheKey, image);
      return image;
    } catch {
      return null;
    } finally {
      clearTimeout(timeout);
    }
  })();
  SERVER_ART_INFLIGHT.set(inflightKey, generation);
  try {
    return await generation;
  } finally {
    if (SERVER_ART_INFLIGHT.get(inflightKey) === generation) {
      SERVER_ART_INFLIGHT.delete(inflightKey);
    }
  }
}

/** Test-only: reset the process-level memoization. */
export function __clearCardArtworkServerCache(): void {
  SERVER_ART_CACHE.clear();
  serverArtCacheChars = 0;
  SERVER_ART_INFLIGHT.clear();
}

/**
 * Server function. Order matters:
 *   validate -> verify session -> warm-cache peek -> one-shot quota claim ->
 *   provider call -> refund the claim when the provider produced nothing.
 */
/** The server-function body, exported so the boundary can be tested directly. */
export async function runCardArtwork(data: CardArtworkInput): Promise<CardArtworkOutput> {
  if (!data.trackKey || !data.title) return { image: null };

  const caller = await resolveCaller(data.accessToken);
  if (!caller) return { image: null };

  // A warm painting is served without touching quota — it costs nothing.
  const cached = await peekCardArtwork(caller.userId, data);
  if (cached) return { image: cached };

  const brief = deriveArtworkBrief(data);
  let access: GenerationAccess | null = null;
  try {
    access = await reserveGeneration(caller, data.trackKey, brief.prompt);
    if (!access) return { image: null };

    const image = await generateCardArtworkCore(data, { userId: caller.userId });
    if (!image) {
      await refundGeneration(access);
      return { image: null };
    }
    return { image };
  } catch {
    await refundGeneration(access);
    return { image: null };
  }
}

export const generateCardArtwork = createServerFn({ method: "POST" })
  .inputValidator((input: CardArtworkInput): CardArtworkInput => ({
    trackKey: normalizeText(input.trackKey, 200),
    artist: normalizeText(input.artist, 200),
    title: normalizeText(input.title, 200),
    album: normalizeText(input.album, 200) || null,
    genre: normalizeText(input.genre, 100) || null,
    releaseYear: normalizeInt(input.releaseYear, 1800, 2100),
    cardIndex: normalizeInt(input.cardIndex, 0, 31) ?? undefined,
    birthYear: normalizeInt(input.birthYear, 1900, 2100),
    encounterAge: normalizeInt(input.encounterAge, 0, 120),
    discoveredLater: input.discoveredLater === true,
    accessToken: typeof input.accessToken === "string" ? input.accessToken.slice(0, 4096) : null,
  }))
  .handler(({ data }) => runCardArtwork(data));
