/**
 * Dev-only data seam for `/dev/poster`.
 *
 * A saved journey always wins. The sample songs are a demo fallback ONLY when
 * no journey key exists at all; an empty or partial saved journey is rendered
 * as-is and is never filled with sample data.
 */
import { composeJourneyContract } from "../journeyContract";
import type { JourneyProgress } from "../journey-storage";
import type { Song } from "../song/types";
import { buildLifeCards } from "../soundmap/lifeCards";
import { composePosterModelV3, type LifePosterModelV3 } from "./posterModel";

export type BuildDevPosterV3Input = {
  journey: JourneyProgress | null;
  /** Demo songs, already mapped by question id. Used only when journey is null. */
  sampleSongs: Record<number, Song>;
  locale: "en" | "tr";
  /** Demo lore only; a real journey never receives sample lore. */
  sampleLoreLines?: Record<number, string>;
  sampleBirthYear?: number | null;
};

export function buildDevPosterV3(input: BuildDevPosterV3Input): LifePosterModelV3 {
  const journey = input.journey;
  const useSample = journey === null;
  const songs = journey === null ? input.sampleSongs : journey.songs;
  const encounters = journey === null ? undefined : journey.encounters;
  const contract = composeJourneyContract({
    cards: buildLifeCards({ locale: input.locale }),
    songs,
    encounters,
  });
  return composePosterModelV3({
    contract,
    loreLines: useSample ? input.sampleLoreLines : undefined,
    birthYear: useSample ? (input.sampleBirthYear ?? null) : null,
    language: input.locale,
  });
}
