/**
 * SceneRoom — the application's fixed global environment: a mood-lit room
 * whose backdrop image is currently driven by the song's mood. Canonical
 * resolver input (18 Eylül — STATE KARARLAR) is the INTERACTIVE composite
 * `Song {mood, genre, decade}` (the axes are not independent filters); code
 * today resolves only the mood axis, genre/decade declared inputs for the
 * Visual Resolver (Phase 4) — they never pick an image alone, only together
 * with mood (no fixed genre->mood mapping).
 *
 * Backdrop rendering — a single SHARP `cover` layer fills the whole room,
 * centered (crop-safe, no letterbox bands / no duplicated blurred fill), over
 * the themed wall gradient.
 *
 * The backdrop image is resolved via the canonical Visual Resolver
 * (`resolveSceneVisualSpec`), which runs the exact-match asset registry
 * (FAZ 3.1) and then the multi-axis `moodBackdropUrl` fallback chain
 * (mood+genre+decade → mood). When the song has no mood yet, a neutral,
 * non-mood wall is shown (it must never be presented as an inferred "Dreamy"
 * mood) and the root exposes `data-mood="none"` so "no mood" is distinguishable
 * from a real mood.
 */
import type { ReactNode } from "react";

import type { Mood } from "@/lib/ai/moodInference";

import { SCENE_PALETTES, type ScenePalette, type SceneThemeId } from "./scenePalettes";
import { moodBackdropSlug, neutralBackdropUrl } from "./moodBackdrop";
import { eraThemeForYear } from "@/lib/visual/eraThemes";
import { resolveSceneVisualSpec } from "@/lib/visual/visualResolver";

export type { SceneThemeId } from "./scenePalettes";
export type { ScenePalette as SceneTheme } from "./scenePalettes";

/** Theme palette lookup kept for callers that still resolve colors. */
export const SCENE_THEMES = SCENE_PALETTES;

/**
 * The ambient library room. Children render over the desk zone; the backdrop
 * is the single visual standard (mood wallpapers, see moodBackdrop.ts).
 *
 * `mood` (optional): if a mood-specific wallpaper exists
 * (`src/assets/mood-backdrop-<mood>.png`) its IMAGE is shown; otherwise the
 * neutral, non-mood wall is used. Genre/decade are declared resolver inputs
 * (18 Eylül), not yet in code.
 */
export function SceneRoom({
  themeId,
  mood,
  genre,
  releaseYear,
  cardHidden = false,
  children,
}: {
  themeId: SceneThemeId;
  mood?: Mood | string | null;
  genre?: string | null;
  releaseYear?: number | null;
  /**
   * When the era card is hidden the poster should read at full brightness, so
   * both darkening scrims fade out. Default false keeps every existing caller
   * (and the card-open look) unchanged.
   */
  cardHidden?: boolean;
  children?: ReactNode;
}) {
  const theme = SCENE_PALETTES[themeId];
  const decade = typeof releaseYear === "number" ? eraThemeForYear(releaseYear).id : null;
  // A missing mood is NOT "Dreamy": resolve with null so the mood/backdrop
  // pipeline never receives a fabricated mood, then render the neutral wall.
  const hasMood = typeof mood === "string" && mood.trim().length > 0;
  const resolution = resolveSceneVisualSpec({
    mood: hasMood ? mood : null,
    genre,
    decade,
    releaseYear,
  });
  const moodImage = resolution.backdropUrl ?? neutralBackdropUrl();
  const slug = hasMood ? moodBackdropSlug(mood as string) : "none";
  /*
   * Both darkening scrims fade out when the card is hidden so the poster reads
   * at full brightness; the fade honours prefers-reduced-motion (no transition).
   */
  const scrimFade = `transition-opacity duration-500 motion-reduce:transition-none${
    cardHidden ? " opacity-0" : ""
  }`;
  return (
    <div
      data-testid={`scene-room-${themeId}`}
      data-mood={slug}
      className="pointer-events-none absolute inset-0 overflow-hidden"
      style={{ background: `linear-gradient(to bottom, ${theme.wall[0]}, ${theme.wall[1]})` }}
    >
      {/* Slight darkening so the sharp layer reads clearly — fades out with the card. */}
      <span
        aria-hidden
        data-testid="scene-backdrop-scrim"
        className={`absolute inset-0 bg-black/40 ${scrimFade}`}
      />
      {/* Sharp main layer — covers the whole room, centered (crop-safe, no letterbox bands). */}
      <span
        aria-hidden
        data-testid={`scene-backdrop-main-${slug}`}
        className="absolute inset-0"
        style={{
          backgroundImage: `url(${moodImage})`,
          backgroundSize: "cover",
          backgroundPosition: "center",
          backgroundRepeat: "no-repeat",
        }}
      />
      {/* Center fade — softens the "two halves" seam under the card so the
                centered image doesn't read as two disconnected scenes. Fades
                out with the card so the hidden poster is evenly bright. */}
      <span
        aria-hidden
        data-testid={`scene-backdrop-fade-${slug}`}
        className={`absolute inset-0 ${scrimFade}`}
        style={{
          background: "radial-gradient(ellipse at center, rgba(0,0,0,0.55) 0%, transparent 58%)",
        }}
      />
      {/* Ambient room light — the theme's personality over the texture. */}
      <span
        aria-hidden
        className="absolute inset-0"
        style={{
          background: `radial-gradient(ellipse at 14% 46%, ${theme.glow}2e 0%, transparent 52%)`,
          mixBlendMode: "screen",
        }}
      />
      {/* The card zone — children stand on the desk. */}
      <div className="pointer-events-auto absolute inset-0">{children}</div>
    </div>
  );
}
