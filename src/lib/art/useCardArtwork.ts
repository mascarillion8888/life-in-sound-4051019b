/**
 * useCardArtwork — client side of the decoupled visual pipeline.
 *
 * Three cache tiers, all scoped to the authenticated Supabase user:
 *   1. module memory map (cleared when the identity changes),
 *   2. localStorage (entries keyed by user, so a shared device never shows
 *      another account's painting),
 *   3. the server's bounded memo.
 *
 * The hook never sends prompt text: the server derives the brief from the
 * encounter fields below, so the route cannot be used as a general-purpose
 * image generator. Concurrent mounts of the same card share one request.
 */
import { useEffect, useState } from "react";

import { ensureClientSession, resetClientSession } from "@/lib/supabase/session";
import { getSupabase } from "@/lib/supabase/client";
import type { Song } from "@/lib/song/types";

import { generateCardArtwork } from "./cardArtwork.server";
import {
  buildMultidimensionalPrompt,
  cardArtworkSceneForGenre,
  type CardEncounter,
} from "./cardBlueprint";

const CARD_ART_STORAGE_KEY = "soundmap.card-art.v1";
const MAX_PERSISTED_PAINTINGS = 12;

export type CardArtworkStatus = "idle" | "loading" | "ready" | "unavailable";
const MEMORY_CACHE = new Map<string, string>();
/** One request per scoped key, even when several cards mount at once. */
const INFLIGHT = new Map<string, Promise<string | null>>();

export function cardArtworkKey(song: Song): string {
  if (song.provider === "manual" || !song.providerId) {
    return `manual:${song.artist.toLowerCase()}:${song.title.toLowerCase()}`;
  }
  return `${song.provider}:${song.providerId}`;
}

function promptHash(prompt: string, scene: string): string {
  let hash = 2166136261;
  const value = prompt + "::" + scene;
  for (let i = 0; i < value.length; i++) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16);
}

export function cardArtworkCacheKey(
  userId: string,
  trackKey: string,
  prompt: string,
  scene: string,
): string {
  return `${userId}::${trackKey}::${promptHash(prompt, scene)}`;
}

function readPersisted(): Record<string, string> {
  try {
    const raw = window.localStorage.getItem(CARD_ART_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const out: Record<string, string> = {};
    for (const [key, value] of Object.entries(parsed)) {
      if (typeof value === "string" && value.startsWith("data:image/")) out[key] = value;
    }
    return out;
  } catch {
    return {};
  }
}

function writePersisted(key: string, image: string): void {
  try {
    const all = readPersisted();
    delete all[key];
    all[key] = image;
    const keys = Object.keys(all);
    while (keys.length > MAX_PERSISTED_PAINTINGS) {
      const oldest = keys.shift();
      if (oldest) delete all[oldest];
    }
    window.localStorage.setItem(CARD_ART_STORAGE_KEY, JSON.stringify(all));
  } catch {
    // Storage quota/private mode — memory cache remains available.
  }
}

export function __clearCardArtworkMemoryCache(): void {
  MEMORY_CACHE.clear();
  INFLIGHT.clear();
}

/** Session-scoped memory entries for one identity only. */
function clearMemoryForOtherUsers(userId: string): void {
  for (const key of [...MEMORY_CACHE.keys()]) {
    if (!key.startsWith(`${userId}::`)) MEMORY_CACHE.delete(key);
  }
}

export function useCardArtwork(
  song: Song | null,
  context: {
    cardIndex?: number;
    birthYear?: number | null;
    encounterAge?: number | null;
    discoveredLater?: boolean;
    genre?: string | null;
    userMemory?: string | null;
    mood?: string | null;
  } = {},
): { imageUrl: string | null; status: CardArtworkStatus } {
  const key = song ? cardArtworkKey(song) : "";
  const artist = song?.artist ?? "";
  const title = song?.title ?? "";
  const album = song?.album ?? null;
  const releaseYear = song?.releaseYear ?? null;
  const cardIndex = context.cardIndex;
  const genre = context.genre ?? null;
  const birthYear = context.birthYear ?? null;
  const encounterAge = context.encounterAge ?? null;
  const discoveredLater = context.discoveredLater ?? false;

  const encounter: CardEncounter = {
    artist,
    songTitle: title,
    birthYear,
    encounterAge,
    discoveredLater,
    genre,
    userMemory: context.userMemory ?? null,
    mood: context.mood ?? null,
    releaseYear,
    cardIndex,
  };
  // Client-side cache identity only — the server derives its own brief from
  // the same fields and never accepts prompt text.
  const promptIdentity = buildMultidimensionalPrompt(encounter);
  const sceneIdentity = cardArtworkSceneForGenre(encounter);

  const [userId, setUserId] = useState("");
  const [sessionReady, setSessionReady] = useState(false);
  const [state, setState] = useState<{
    key: string;
    imageUrl: string | null;
    status: CardArtworkStatus;
  }>({ key: "", imageUrl: null, status: "idle" });

  // Resolve the shared session and follow identity changes. A new identity
  // invalidates every in-memory painting of the previous one.
  useEffect(() => {
    const supabase = getSupabase();
    if (!supabase) {
      setUserId("");
      setSessionReady(true);
      return;
    }
    let active = true;
    void ensureClientSession().then((session) => {
      if (!active) return;
      setUserId(session?.userId ?? "");
      setSessionReady(true);
    });

    const { data: subscription } = supabase.auth.onAuthStateChange((_event, session) => {
      if (!active) return;
      resetClientSession();
      const nextUserId = session?.user?.id ?? "";
      clearMemoryForOtherUsers(nextUserId);
      setUserId(nextUserId);
    });
    return () => {
      active = false;
      subscription.subscription.unsubscribe();
    };
  }, []);

  const scopedKey =
    userId && key ? cardArtworkCacheKey(userId, key, promptIdentity, sceneIdentity) : "";

  useEffect(() => {
    if (!key) {
      setState({ key: "", imageUrl: null, status: "idle" });
      return;
    }
    if (!sessionReady) return;
    if (!userId || !scopedKey) {
      setState({ key: "", imageUrl: null, status: "unavailable" });
      return;
    }

    const memory = MEMORY_CACHE.get(scopedKey);
    if (memory) {
      setState({ key: scopedKey, imageUrl: memory, status: "ready" });
      return;
    }
    const persisted = readPersisted()[scopedKey];
    if (persisted) {
      MEMORY_CACHE.set(scopedKey, persisted);
      setState({ key: scopedKey, imageUrl: persisted, status: "ready" });
      return;
    }

    let active = true;
    setState({ key: scopedKey, imageUrl: null, status: "loading" });
    const fail = () => {
      if (active) setState({ key: scopedKey, imageUrl: null, status: "unavailable" });
    };

    void (async () => {
      try {
        const session = await ensureClientSession();
        if (!session || session.userId !== userId) return fail();

        let request = INFLIGHT.get(scopedKey);
        if (!request) {
          request = generateCardArtwork({
            data: {
              trackKey: key,
              artist,
              title,
              album,
              releaseYear,
              cardIndex,
              genre,
              birthYear,
              encounterAge,
              discoveredLater,
              accessToken: session.accessToken,
            },
          })
            .then((out) => out.image ?? null)
            .catch(() => null);
          INFLIGHT.set(scopedKey, request);
          void request.finally(() => {
            if (INFLIGHT.get(scopedKey) === request) INFLIGHT.delete(scopedKey);
          });
        }

        const image = await request;
        if (!active) return;
        if (image) {
          MEMORY_CACHE.set(scopedKey, image);
          writePersisted(scopedKey, image);
          setState({ key: scopedKey, imageUrl: image, status: "ready" });
        } else {
          setState({ key: scopedKey, imageUrl: null, status: "unavailable" });
        }
      } catch {
        fail();
      }
    })();

    return () => {
      active = false;
    };
  }, [
    key,
    scopedKey,
    userId,
    sessionReady,
    artist,
    title,
    album,
    releaseYear,
    cardIndex,
    genre,
    birthYear,
    encounterAge,
    discoveredLater,
  ]);

  if (!song) return { imageUrl: null, status: "idle" };
  if (!scopedKey || state.key !== scopedKey) {
    return { imageUrl: null, status: "loading" };
  }
  return { imageUrl: state.imageUrl, status: state.status };
}
