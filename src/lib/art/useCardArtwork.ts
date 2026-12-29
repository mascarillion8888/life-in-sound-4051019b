/**
 * useCardArtwork — client side of the decoupled visual pipeline.
 *
 * Client cache entries are scoped to the authenticated Supabase user. The
 * server validates the session again before any image-provider request.
 */
import { useEffect, useState } from "react";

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
  const encounter: CardEncounter = {
    artist,
    songTitle: title,
    birthYear: context.birthYear ?? null,
    encounterAge: context.encounterAge ?? null,
    discoveredLater: context.discoveredLater ?? false,
    genre: context.genre ?? null,
    userMemory: context.userMemory ?? null,
    mood: context.mood ?? null,
    releaseYear,
    cardIndex,
  };
  const promptOverride = buildMultidimensionalPrompt(encounter);
  const sceneOverride = cardArtworkSceneForGenre(encounter);

  const [userId, setUserId] = useState("");
  const [state, setState] = useState<{
    key: string;
    imageUrl: string | null;
    status: CardArtworkStatus;
  }>({ key: "", imageUrl: null, status: "idle" });

  // Resolve/create the anonymous Supabase identity and follow session changes.
  useEffect(() => {
    const supabase = getSupabase();
    if (!supabase) {
      setUserId("");
      return;
    }
    let active = true;
    supabase.auth
      .getSession()
      .then(async ({ data }) => {
        let session = data.session;
        if (!session) {
          const signedIn = await supabase.auth.signInAnonymously();
          session = signedIn.data.session;
        }
        if (active) setUserId(session?.user.id ?? "");
      })
      .catch(() => {
        if (active) setUserId("");
      });
    const { data: subscription } = supabase.auth.onAuthStateChange((_event, session) => {
      if (active) setUserId(session?.user.id ?? "");
    });
    return () => {
      active = false;
      subscription.subscription.unsubscribe();
    };
  }, []);

  const scopedKey = userId && key ? cardArtworkCacheKey(userId, key, promptOverride, sceneOverride) : "";

  useEffect(() => {
    if (!key) {
      setState({ key: "", imageUrl: null, status: "idle" });
      return;
    }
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
        const supabase = getSupabase();
        if (!supabase) return fail();
        const session = (await supabase.auth.getSession()).data.session;
        if (!session || session.user.id !== userId) return fail();
        const out = await generateCardArtwork({
          data: {
            trackKey: key,
            artist,
            title,
            album,
            releaseYear,
            cardIndex,
            aesthetic: context.genre ?? null,
            promptOverride,
            sceneOverride,
            accessToken: session.access_token,
          },
        });
        if (!active) return;
        if (out.image) {
          MEMORY_CACHE.set(scopedKey, out.image);
          writePersisted(scopedKey, out.image);
          setState({ key: scopedKey, imageUrl: out.image, status: "ready" });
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
    artist,
    title,
    album,
    releaseYear,
    cardIndex,
    context.genre,
    promptOverride,
    sceneOverride,
  ]);

  if (!song) return { imageUrl: null, status: "idle" };
  if (!scopedKey || state.key !== scopedKey) {
    return { imageUrl: null, status: "loading" };
  }
  return { imageUrl: state.imageUrl, status: state.status };
}
