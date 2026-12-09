/**
 * A3 — era-honest backdrop policy.
 *
 * The registry can fall back to a neighbouring decade (e.g. a 1974 song gets a
 * 1980s image). That is fine for the legacy surfaces, but a portal poster claims
 * a specific life period, so painting the wrong era would be a false statement.
 *
 * `strictEra` therefore drops any image whose decade is known to differ from the
 * song's decade. An UNKNOWN decade (no release year) is not a mismatch — the
 * image simply carries no era claim, so it is kept.
 *
 * The registry itself is untouched: `BackdropResolution.exact` already tells us
 * whether the matched asset's decade equals the requested one.
 */
import type { Decade } from "@/lib/visual/backdropRegistry";

export type EraContext = {
  /** Decade derived from the song's release year; null when unknown. */
  decade: Decade | null;
};

export function backdropAllowed(
  entry: EraContext,
  resolution: { exact: boolean },
  strictEra: boolean,
): boolean {
  if (!strictEra) return true;
  if (entry.decade === null) return true;
  return resolution.exact;
}
