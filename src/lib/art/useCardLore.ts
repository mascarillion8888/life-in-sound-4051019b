/**
 * useCardLore — client side of the multidimensional card route.
 *
 * Owns the lore line (and the card persistence side-effect) for one era
 * card. The painting itself still flows through `useCardArtwork`'s three
 * cache tiers — this hook deliberately does NOT race it; it only asks the
 * server for the poetic 2-sentence lore snippet and, when the user is
 * authenticated, lets the server persist the full card state (migration
 * 0003) under the caller's own RLS session.
 *
 * Cache contract: module-level memory Map keyed by the *user* + track +
 * encounter, so one account's lore can never be shown to another on the same
 * device, and the same encounter never re-generates within a session.
 * Concurrent mounts of one card share a single request.
 *
 * When the server reports `persisted: true`, this hook also invalidates the
 * gallery's in-memory card list (`invalidateCardsCache`) so a fresh card is
 * visible on the next gallery load without waiting out the 30s TTL.
 */
import { useEffect, useState } from "react";

import { invalidateCardsCache } from "@/lib/supabase/cards-remote";
import { getSupabase } from "@/lib/supabase/client";
import { ensureClientSession, resetClientSession } from "@/lib/supabase/session";
import { DEFAULT_LANGUAGE, isLanguage, type Language } from "@/lib/i18n/languages";
import type { Song } from "@/lib/song/types";

import { generateCard } from "./generateCard.server";
import { LORE_STYLE_VERSION } from "./loreEngine";
import { cardArtworkKey } from "./useCardArtwork";

const LORE_CACHE = new Map<string, string>();
const INFLIGHT = new Map<string, Promise<{ lore: string | null; persisted: boolean }>>();

/** Test-only: reset the session tier. */
export function __clearCardLoreCache(): void {
  LORE_CACHE.clear();
  INFLIGHT.clear();
}

/** Drop every entry that belongs to a previous identity. */
function clearCacheForOtherUsers(userId: string): void {
  for (const key of [...LORE_CACHE.keys()]) {
    if (!key.startsWith(`${userId}|`)) LORE_CACHE.delete(key);
  }
}

export type CardLoreContext = {
  cardIndex?: number;
  birthYear?: number | null;
  encounterAge?: number | null;
  /** True when an older song was met later in life — soft lore hint. */
  discoveredLater?: boolean;
  genre?: string | null;
  userMemory?: string | null;
  mood?: string | null;
  /** Active UI language — the lore is written in this language. */
  language?: Language | null;
};

export function useCardLore(song: Song | null, context: CardLoreContext = {}): string | null {
  const key = song ? cardArtworkKey(song) : "";
  const artist = song?.artist ?? "";
  const title = song?.title ?? "";
  const releaseYear = song?.releaseYear ?? null;
  const { cardIndex, birthYear, encounterAge, discoveredLater, genre, userMemory, mood } = context;
  const language = isLanguage(context.language) ? context.language : DEFAULT_LANGUAGE;

  const [userId, setUserId] = useState("");
  const [sessionReady, setSessionReady] = useState(false);

  useEffect(() => {
    const supabase = getSupabase();
    if (!supabase) {
      // No Supabase project configured: one "anonymous" scope, null token.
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
      clearCacheForOtherUsers(nextUserId);
      setUserId(nextUserId);
    });
    return () => {
      active = false;
      subscription.subscription.unsubscribe();
    };
  }, []);

  // The same track can read differently per life stage / memory / mood, and the
  // lore text is language-specific; the style version busts stale entries when
  // the prompt changes. The identity prefix keeps accounts isolated.
  const scope = userId || "anonymous";
  const cacheKey = key
    ? `${scope}|${LORE_STYLE_VERSION}|${key}|${language}|${birthYear ?? ""}|${encounterAge ?? ""}|${discoveredLater ? "later" : ""}|${mood ?? ""}|${userMemory ?? ""}`
    : "";

  const [state, setState] = useState<{ key: string; lore: string | null }>({
    key: "",
    lore: null,
  });

  useEffect(() => {
    if (!key) {
      setState({ key: "", lore: null });
      return;
    }
    // Wait for the identity: a fetch before it resolves would burn a quota
    // claim under the wrong scope and then repeat it under the right one.
    if (!sessionReady) return;
    const cached = LORE_CACHE.get(cacheKey);
    if (cached) {
      setState({ key: cacheKey, lore: cached });
      return;
    }

    let active = true;
    setState({ key: cacheKey, lore: null });

    void (async () => {
      try {
        let request = INFLIGHT.get(cacheKey);
        if (!request) {
          // The caller's own session token — persistence runs under that
          // user's RLS context server-side. Without a session the server
          // denies the request and the deterministic narrative stays.
          const session = await ensureClientSession();
          request = generateCard({
            data: {
              trackKey: key,
              artist,
              songTitle: title,
              releaseYear,
              cardIndex,
              birthYear: birthYear ?? null,
              encounterAge: encounterAge ?? null,
              discoveredLater: discoveredLater ?? false,
              genre: genre ?? null,
              userMemory: userMemory ?? null,
              mood: mood ?? null,
              language,
              accessToken: session?.accessToken ?? null,
            },
          })
            .then((out) => ({ lore: out.lore || null, persisted: out.persisted === true }))
            .catch(() => ({ lore: null, persisted: false }));
          INFLIGHT.set(cacheKey, request);
          void request.finally(() => {
            if (INFLIGHT.get(cacheKey) === request) INFLIGHT.delete(cacheKey);
          });
        }

        const out = await request;
        if (!active) return;
        if (out.lore) {
          LORE_CACHE.set(cacheKey, out.lore);
          setState({ key: cacheKey, lore: out.lore });
        }
        // A persisted card wrote a new `cards` row — bust the in-memory list
        // cache (30s TTL) so the next gallery load shows it immediately
        // instead of a fresh-card blank for up to half a minute.
        if (out.persisted) invalidateCardsCache();
      } catch {
        /* lore is an enhancement — the deterministic narrative stays */
      }
    })();

    return () => {
      active = false;
    };
  }, [
    key,
    cacheKey,
    sessionReady,
    artist,
    title,
    releaseYear,
    cardIndex,
    birthYear,
    encounterAge,
    discoveredLater,
    genre,
    userMemory,
    mood,
    language,
  ]);

  if (!song || state.key !== cacheKey) return null;
  return state.lore;
}
