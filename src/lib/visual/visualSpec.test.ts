/**
 * FAZ 3 / 3.2 — VisualResolver + decade-aware backdrop registry contract tests
 * (deterministic, no I/O). Kanonik karar (STATE KARARLAR): mood+genre+decade
 * interactive; eksik eksen deterministik fallback'e iner; uydurma yok.
 *
 * Fallback sırası (bkz. backdropRegistry.resolveBackdrop):
 *   (a) exact genre+mood+decade  (b) genre+decade→nearest mood
 *   (c) genre+mood→nearest decade (ties→later)  (d) genre→nearest decade  (e) default
 * Tüm fallback testleri TABLO güdümlüdür (Sonar kopya oranı düşük kalsın).
 */
import { existsSync } from "fs";
import { resolve as resolvePath } from "path";
import { describe, expect, it } from "vitest";

import { ALL_GENRES, GENRE_ALIASES, normalizeGenre } from "./assetRegistry";
import {
  BACKDROP_REGISTRY,
  DECADES,
  decadeForYear,
  normalizeDecade,
  parseBackdropFile,
  resolveBackdrop,
  type BackdropEntry,
} from "./backdropRegistry";
import { resolveSceneVisualSpec } from "./visualResolver";

/** Sentetik kayıt kurucu — test tablolarını kısa tutar (kopya azaltır). */
function reg(genre: string, mood: string, decade: string): BackdropEntry {
  return {
    genre,
    mood,
    decade: decade as BackdropEntry["decade"],
    assetRef: `${genre}/${mood}-${decade}.webp`,
  };
}

/**
 * Fixture registry built through the REAL parser (`parseBackdropFile`) from a
 * fixed list of module keys. Resolution tests must NOT read `src/assets`:
 * otherwise every asset PR (1970s, remaining genres…) silently rewrites the
 * expected result. Naming rule: docs/ASSETS.md.
 */
const FIXTURE_KEYS = [
  "assets/metal/mood-backdrop-dark.jpg", // legacy → metal/Dark/1980s
  "assets/metal/metal-dark-1990s.webp", // decade-tagged → metal/Dark/1990s
  "assets/rock/rock-dark-1970s.webp", // rock/Dark: 1970s + 1990s only (no 1980s → tie test)
  "assets/rock/rock-dark-1990s.webp",
  "assets/pop/mood-backdrop-dark.jpg", // neutral default wall
  "assets/pop/mood-backdrop-dreamy.jpg",
  "assets/pop/mood-backdrop-energetic.jpg",
  "assets/soul/mood-backdrop-romantic.jpg",
];

const FIXTURE_REGISTRY: readonly BackdropEntry[] = FIXTURE_KEYS.map(parseBackdropFile).filter(
  (e): e is BackdropEntry => e !== null,
);

/** Mirrors the real glob's `?url` shape without touching disk. */
const fixtureUrl = (assetRef: string | null | undefined): string | undefined =>
  assetRef ? `/src/assets/${assetRef}` : undefined;

const FIXTURE_DEPS = { registry: FIXTURE_REGISTRY, urlFor: fixtureUrl };

describe("resolveSceneVisualSpec — interactive Song{mood, genre, decade}", () => {
  it("same mood + different decade → differentiatable via eraStyle/eraTheme (not identical visuals)", () => {
    const seventies = resolveSceneVisualSpec({
      mood: "Energetic",
      genre: "Rock",
      releaseYear: 1975,
    });
    const eighties = resolveSceneVisualSpec({
      mood: "Energetic",
      genre: "Rock",
      releaseYear: 1985,
    });

    // Yalnız eski (1980s) dosyalar varken backdrop AYNI dosyaya inebilir; ama
    // çözüm dönemi raporlar ve exact=false olur → görsel kimlik farklılaşır.
    expect(seventies.backdropUrl).toBeDefined();
    expect(eighties.backdropUrl).toBeDefined();
    expect(seventies.matchedDecade).toBe("1980s");
    expect(seventies.backdropExact).toBe(false);
    expect(eighties.backdropExact).toBe(true);
    expect(seventies.eraStyle?.decade).not.toBe(eighties.eraStyle?.decade);
    expect(seventies.eraTheme).not.toBe(eighties.eraTheme);
    expect(seventies.eraStyle ?? eighties.eraStyle).toBeDefined();
  });

  it("same mood + different genre → differentiatable via sceneThemeId/palette", () => {
    const goth = resolveSceneVisualSpec({ mood: "Dark", genre: "Doom Metal", releaseYear: 1990 });
    const grunge = resolveSceneVisualSpec({ mood: "Dark", genre: "Grunge", releaseYear: 1990 });

    expect(goth.sceneThemeId).not.toBe(grunge.sceneThemeId);
    expect(goth.backdropUrl).not.toBe(grunge.backdropUrl);
  });

  it("missing mood → NO backdrop fallback (backdropUrl undefined), genre/decade still work", () => {
    const { backdropUrl, sceneThemeId, matchedDecade } = resolveSceneVisualSpec({
      mood: null,
      genre: "Jazz",
      releaseYear: 1972,
    });
    expect(backdropUrl).toBeUndefined();
    expect(matchedDecade).toBeUndefined();
    expect(sceneThemeId).toBe("jazz");
  });

  it("missing genre → neutral gothic regardless of releaseYear (year no longer guesses a genre)", () => {
    const seventies = resolveSceneVisualSpec({ mood: null, genre: null, releaseYear: 1975 });
    const eighties = resolveSceneVisualSpec({ mood: null, genre: null, releaseYear: 1986 });
    expect(seventies.sceneThemeId).toBe("gothic");
    expect(eighties.sceneThemeId).toBe("gothic");
  });

  it("missing genre + missing releaseYear → gothic", () => {
    const { sceneThemeId } = resolveSceneVisualSpec({ mood: null, genre: null, decade: null });
    expect(sceneThemeId).toBe("gothic");
  });

  it("releaseYear missing → eraStyle/eraTheme empty", () => {
    const res = resolveSceneVisualSpec({ mood: "Dreamy", genre: "Soul", decade: null });
    expect(res.eraStyle).toBeUndefined();
    expect(res.eraTheme).toBeUndefined();
    expect(res.sceneThemeId).toBe("soul");
  });

  it("all three axes missing → nötr: gothic theme + no backdrop (no fabrication)", () => {
    const res = resolveSceneVisualSpec({});
    expect(res.sceneThemeId).toBe("gothic");
    expect(res.backdropUrl).toBeUndefined();
    expect(res.eraStyle).toBeUndefined();
    expect(res.eraTheme).toBeUndefined();
  });

  it("fallbackTrace is deterministic and ordered", () => {
    const res = resolveSceneVisualSpec({});
    const res2 = resolveSceneVisualSpec({});
    expect(res.fallbackTrace).toEqual(res2.fallbackTrace);
    expect(res.fallbackTrace.join("|")).toContain("backdrop:missing-mood->none");
    expect(res.fallbackTrace.join("|")).toContain("theme:missing-genre->decade-ladder");
    expect(res.fallbackTrace.join("|")).toContain("theme:decade-ladder->gothic-default");
    expect(res.fallbackTrace.join("|")).toContain("era:missing-year->eraStyle/eraTheme-empty");
  });

  it("never fabricates a missing axis — no invented genre/decade/mood values", () => {
    const res = resolveSceneVisualSpec({ mood: null, genre: null, releaseYear: null });
    expect(res.backdropUrl).toBeUndefined();
    expect(res.sceneThemeId).toBe("gothic");
    expect(res.eraStyle).toBeUndefined();
    expect(res.fallbackTrace.some((t) => /source=provider/.test(t) && /genre/.test(t))).toBe(false);
  });

  it("preserves existing moodBackdropUrl behavior — valid mood resolves a backdrop URL", () => {
    const res = resolveSceneVisualSpec(
      { mood: "Dark", genre: "Metal", releaseYear: 2010 },
      FIXTURE_DEPS,
    );
    // Fixture has metal/Dark for 1980s + 1990s only → 2010s falls to the
    // NEAREST decade (1990s, distance 2) rather than 1980s (distance 3).
    expect(res.backdropUrl).toBe(fixtureUrl("metal/metal-dark-1990s.webp"));
    expect(res.matchedDecade).toBe("1990s");
    expect(res.backdropStrategy).toBe("decade");
    expect(res.sceneThemeId).toBe("gothic");
    expect(res.eraTheme).toBeDefined();
  });

  it("returns matched decade + exact flag so a later PR can add an era layer", () => {
    const res = resolveSceneVisualSpec(
      { mood: "Energetic", genre: "pop", releaseYear: 1985 },
      FIXTURE_DEPS,
    );
    expect(res.matchedDecade).toBe("1980s");
    expect(res.backdropExact).toBe(true);
    expect(res.backdropStrategy).toBe("exact");
    expect(res.fallbackTrace.join("|")).toContain("backdrop-match:exact:");
  });
});

describe("decadeForYear / normalizeDecade — clamping (no fabrication)", () => {
  const cases: [number, string][] = [
    [1955, "1960s"],
    [1960, "1960s"],
    [1969, "1960s"],
    [1975, "1970s"],
    [1985, "1980s"],
    [1994, "1990s"],
    [2001, "2000s"],
    [2015, "2010s"],
    [2020, "2020s"],
    [2035, "2020s"],
  ];
  it.each(cases)("decadeForYear(%i) → %s", (year, expected) => {
    expect(decadeForYear(year)).toBe(expected);
  });

  it("normalizeDecade parses labels/years and returns null for junk", () => {
    expect(normalizeDecade("1970s")).toBe("1970s");
    expect(normalizeDecade("1970")).toBe("1970s");
    expect(normalizeDecade(1999)).toBe("1990s");
    expect(normalizeDecade("  80s ")).toBeNull();
    expect(normalizeDecade("abc")).toBeNull();
    expect(normalizeDecade(null)).toBeNull();
    expect(normalizeDecade(undefined)).toBeNull();
  });

  it("DECADES is the canonical ascending list (1960s..2020s)", () => {
    expect([...DECADES]).toEqual(["1960s", "1970s", "1980s", "1990s", "2000s", "2010s", "2020s"]);
  });
});

describe("resolveBackdrop — deterministic fallback order (table-driven)", () => {
  const REG: BackdropEntry[] = [
    reg("rock", "Melancholic", "1970s"),
    reg("rock", "Melancholic", "1990s"),
    reg("rock", "Energetic", "1970s"),
    reg("rock", "Dreamy", "1970s"),
    reg("pop", "Melancholic", "1980s"),
    reg("pop", "Dreamy", "1980s"),
  ];

  // [ad, girdi(mood,genre,decade), beklenen assetRef, strateji, beklenen dönem, exact?]
  type Case = [
    name: string,
    mood: string,
    genre: string,
    decade: string | undefined,
    ref: string,
    strategy: string,
    matched: string,
    exact: boolean,
  ];
  const cases: Case[] = [
    [
      "(a) exact genre+mood+decade",
      "Melancholic",
      "rock",
      "1970s",
      "rock/Melancholic-1970s.webp",
      "exact",
      "1970s",
      true,
    ],
    [
      "(b) same genre+decade, nearest mood (requested mood absent)",
      "Euphoric",
      "rock",
      "1970s",
      "rock/Energetic-1970s.webp",
      "mood",
      "1970s",
      true, // dönem TAM eşleşti (yalnız mood düştü)
    ],
    [
      "(c) same genre+mood, nearest decade (ties prefer the LATER decade)",
      "Melancholic",
      "rock",
      "1980s",
      "rock/Melancholic-1990s.webp",
      "decade",
      "1990s",
      false,
    ],
    [
      "(d) same genre, nearest decade, any mood",
      "Dark",
      "rock",
      "2000s",
      "rock/Melancholic-1990s.webp",
      "genre-decade",
      "1990s",
      false,
    ],
    [
      "(e) unknown genre → global default (pop mood wall)",
      "Melancholic",
      "polka",
      "1970s",
      "pop/Melancholic-1980s.webp",
      "default",
      "1980s",
      false,
    ],
    [
      "(e) unknown genre + unknown mood → neutral dreamy default",
      "Dark",
      "polka",
      "1970s",
      "pop/Dreamy-1980s.webp",
      "default",
      "1980s",
      false,
    ],
    [
      "no decade (releaseYear absent) → 1980s target, ties prefer LATER decade",
      "Melancholic",
      "rock",
      undefined,
      "rock/Melancholic-1990s.webp",
      "decade",
      "1990s",
      false,
    ],
  ];

  it.each(cases)("%s", (_name, mood, genre, decade, ref, strategy, matched, exact) => {
    const res = resolveBackdrop({ mood, genre, decade }, REG);
    expect(res.assetRef).toBe(ref);
    expect(res.strategy).toBe(strategy);
    expect(res.matchedDecade).toBe(matched);
    expect(res.exact).toBe(exact);
  });

  it("(b) ties in mood distance resolve deterministically (stable across calls)", () => {
    const a = resolveBackdrop({ mood: "Dark", genre: "rock", decade: "1970s" }, REG);
    const b = resolveBackdrop({ mood: "Dark", genre: "rock", decade: "1970s" }, REG);
    expect(a.assetRef).toBe(b.assetRef);
  });

  it("empty registry → never throws, returns the neutral default", () => {
    const res = resolveBackdrop({ mood: "Melancholic", genre: "rock", decade: "1970s" }, []);
    expect(res.assetRef).toBe("pop/mood-backdrop-dreamy.jpg");
    expect(res.strategy).toBe("default");
    expect(res.exact).toBe(false);
  });

  it("empty registry + no axes → never throws", () => {
    expect(() => resolveBackdrop({}, [])).not.toThrow();
    expect(resolveBackdrop({}, []).strategy).toBe("default");
  });
});

describe("BACKDROP_REGISTRY — derived from files (no hand-written list)", () => {
  it("every entry is a real file under src/assets (no fabricated ref)", () => {
    const assetsDir = resolvePath(process.cwd(), "src", "assets");
    expect(BACKDROP_REGISTRY.length).toBeGreaterThan(0);
    for (const e of BACKDROP_REGISTRY) {
      const local = resolvePath(assetsDir, e.assetRef);
      expect({ assetRef: e.assetRef, exists: existsSync(local) }).toHaveProperty("exists", true);
    }
  });

  it("legacy (decade-less) names are treated as 1980s", () => {
    // Inventory-independent predicate: key on the LEGACY naming rule
    // (`mood-backdrop-<mood>`), not on the extension — decade-tagged files such
    // as `metal/metal-dark-1990s.jpg` are .jpg too.
    const legacy = BACKDROP_REGISTRY.filter((e) => /(?:^|\/)mood-backdrop-[^/]+$/.test(e.assetRef));
    expect(legacy.length).toBeGreaterThan(0);
    for (const e of legacy) expect(e.decade).toBe("1980s");
  });

  it("parseBackdropFile: legacy name → 1980s, decade-tagged name → its decade", () => {
    // Rule-level proof that does not read src/assets at all.
    expect(parseBackdropFile("assets/rock/mood-backdrop-dark.jpg")).toMatchObject({
      genre: "rock",
      mood: "Dark",
      decade: "1980s",
    });
    expect(parseBackdropFile("assets/metal/metal-dark-1990s.webp")).toMatchObject({
      genre: "metal",
      mood: "Dark",
      decade: "1990s",
    });
  });

  it("every entry has a valid decade and its (genre, mood, decade) key is unique", () => {
    for (const e of BACKDROP_REGISTRY) expect(DECADES).toContain(e.decade);
    const keys = BACKDROP_REGISTRY.map((e) => `${e.genre}|${e.mood}|${e.decade}`);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("every real entry resolves to itself on an exact genre+mood+decade query", () => {
    // Invariant, not a path assertion: adding assets keeps this true.
    for (const e of BACKDROP_REGISTRY) {
      const res = resolveBackdrop({ mood: e.mood, genre: e.genre, decade: e.decade });
      expect({ assetRef: e.assetRef, got: res.assetRef, strategy: res.strategy }).toEqual({
        assetRef: e.assetRef,
        got: e.assetRef,
        strategy: "exact",
      });
    }
  });

  it("genre ids are canonical (folder 'hip-hop' → 'hiphop')", () => {
    const hiphop = BACKDROP_REGISTRY.filter((e) => e.assetRef.startsWith("hip-hop/"));
    expect(hiphop.length).toBeGreaterThan(0);
    for (const e of hiphop) expect(e.genre).toBe("hiphop");
  });

  it("resolution is deterministic across calls (sorted, stable)", () => {
    const a = resolveBackdrop({ mood: "Dark", genre: "metal", releaseYear: 1985 });
    const b = resolveBackdrop({ mood: "Dark", genre: "metal", releaseYear: 1985 });
    expect(a).toEqual(b);
  });
});

describe("resolveSceneVisualSpec — decade-aware resolution (fixture registry)", () => {
  it("1985 pop energetic is an EXACT 1980s match", () => {
    const res = resolveSceneVisualSpec(
      { mood: "Energetic", genre: "pop", releaseYear: 1985 },
      FIXTURE_DEPS,
    );
    expect(res.exactAssetRef).toBe("pop/mood-backdrop-energetic.jpg");
    expect(res.matchedDecade).toBe("1980s");
    expect(res.backdropExact).toBe(true);
    expect(res.backdropStrategy).toBe("exact");
    expect(res.backdropUrl).toBe(fixtureUrl("pop/mood-backdrop-energetic.jpg"));
  });

  it("1975 pop energetic is APPROXIMATE (falls back to the 1980s file) — the bug this PR fixes", () => {
    const res = resolveSceneVisualSpec(
      { mood: "Energetic", genre: "pop", releaseYear: 1975 },
      FIXTURE_DEPS,
    );
    expect(res.exactAssetRef).toBe("pop/mood-backdrop-energetic.jpg");
    expect(res.matchedDecade).toBe("1980s");
    expect(res.backdropExact).toBe(false);
    expect(res.fallbackTrace.join("|")).toContain("backdrop-match:");
    expect(res.fallbackTrace.join("|")).toContain(":approx");
  });

  it("unknown genre falls back to the neutral pop mood wall, reported as default", () => {
    const res = resolveSceneVisualSpec(
      { mood: "Dark", genre: "Doom Metal", releaseYear: 1990 },
      FIXTURE_DEPS,
    );
    expect(res.backdropStrategy).toBe("default");
    expect(res.backdropUrl).toBe(fixtureUrl("pop/mood-backdrop-dark.jpg"));
    expect(res.backdropExact).toBe(false);
  });

  it("provider genre is normalized — iTunes 'R&B/Soul' → soul asset", () => {
    const res = resolveSceneVisualSpec(
      { mood: "Romantic", genre: "R&B/Soul", releaseYear: 1985 },
      FIXTURE_DEPS,
    );
    expect(res.exactAssetRef).toBe("soul/mood-backdrop-romantic.jpg");
    expect(res.matchedDecade).toBe("1980s");
    expect(res.backdropExact).toBe(true);
    expect(res.backdropUrl).toBe(fixtureUrl("soul/mood-backdrop-romantic.jpg"));
  });
});

describe("backdrop resolution contract — explicit (fixture registry, inventory-independent)", () => {
  it("fixture registry is complete (every fixture key parses via the real rule)", () => {
    expect(FIXTURE_REGISTRY).toHaveLength(FIXTURE_KEYS.length);
  });

  it("(a) legacy 1980s file resolves as before — mood-backdrop-<mood> path, decade 1980s", () => {
    const res = resolveBackdrop(
      { mood: "Dark", genre: "metal", releaseYear: 1985 },
      FIXTURE_REGISTRY,
    );
    expect(res.assetRef).toBe("metal/mood-backdrop-dark.jpg");
    expect(res.assetRef).toContain("mood-backdrop-dark");
    expect(res.matchedDecade).toBe("1980s");
    expect(res.exact).toBe(true);
    expect(res.strategy).toBe("exact");
  });

  it("(b) exact genre+mood+decade match for 1990s resolves to the 1990s file", () => {
    const res = resolveBackdrop(
      { mood: "Dark", genre: "metal", releaseYear: 1994 },
      FIXTURE_REGISTRY,
    );
    expect(res.assetRef).toBe("metal/metal-dark-1990s.webp");
    expect(res.matchedDecade).toBe("1990s");
    expect(res.exact).toBe(true);
    expect(res.strategy).toBe("exact");
  });

  it("(c) genre without 1990s art falls back per docs/ASSETS.md order (exact→mood→decade)", () => {
    // pop/Dark exists only as a legacy 1980s file: (a) exact 1990s and (b) same
    // genre+decade have no candidates, so (c) same genre+mood → nearest decade.
    const res = resolveBackdrop(
      { mood: "Dark", genre: "pop", releaseYear: 1994 },
      FIXTURE_REGISTRY,
    );
    expect(res.assetRef).toBe("pop/mood-backdrop-dark.jpg");
    expect(res.matchedDecade).toBe("1980s");
    expect(res.exact).toBe(false);
    expect(res.strategy).toBe("decade");
  });

  it("(d) decade with no art (1960s) falls back to the nearest decade", () => {
    // rock/Dark exists for 1970s + 1990s; 1960s is nearest to 1970s.
    const res = resolveBackdrop(
      { mood: "Dark", genre: "rock", releaseYear: 1965 },
      FIXTURE_REGISTRY,
    );
    expect(res.matchedDecade).toBe("1970s");
    expect(res.exact).toBe(false);
    expect(res.strategy).toBe("decade");
  });

  it("(d) equidistant decades tie → the LATER decade wins", () => {
    // 1980s sits exactly between the 1970s and 1990s rock/Dark files.
    const res = resolveBackdrop(
      { mood: "Dark", genre: "rock", releaseYear: 1985 },
      FIXTURE_REGISTRY,
    );
    expect(res.assetRef).toBe("rock/rock-dark-1990s.webp");
    expect(res.matchedDecade).toBe("1990s");
    expect(res.exact).toBe(false);
    expect(res.strategy).toBe("decade");
  });

  it("(e) unknown genre falls back to the neutral default (pop mood wall)", () => {
    const res = resolveBackdrop(
      { mood: "Dark", genre: "polka", releaseYear: 1975 },
      FIXTURE_REGISTRY,
    );
    expect(res.assetRef).toBe("pop/mood-backdrop-dark.jpg");
    expect(res.strategy).toBe("default");
    expect(res.exact).toBe(false);
  });

  it("(e) unknown genre + unknown mood → neutral dreamy default", () => {
    const res = resolveBackdrop(
      { mood: "Ska-Polka", genre: "polka", releaseYear: 1975 },
      FIXTURE_REGISTRY,
    );
    expect(res.assetRef).toBe("pop/mood-backdrop-dreamy.jpg");
    expect(res.strategy).toBe("default");
    expect(res.exact).toBe(false);
  });
});

describe("normalizeGenre — synonyms collapse, unknown preserved", () => {
  const cases: [string, string][] = [
    ["R&B/Soul", "soul"],
    ["rhythm and blues", "rnb"],
    ["soul/funk", "soul"],
    ["R&B", "rnb"],
    ["Hip-Hop", "hiphop"],
    ["New Wave", "synth"],
    ["Pop", "pop"],
    ["Rock", "rock"],
    ["Punk", "punk"],
    ["Hard Rock", "rock"],
    ["Heavy Metal", "metal"],
    ["Metal", "metal"],
    ["Hard Rock & Metal", "metal"],
    ["Hard Rock and Metal", "metal"],
    ["Classic Rock", "rock"],
    ["Rock & Roll", "rock"],
    ["German Rock", "rock"],
    ["Arena Rock", "rock"],
    ["Rockabilly", "rock"],
    ["Doom Metal", "doom metal"],
    ["Funk", "funk"],
    ["P-Funk", "funk"],
    ["Smooth Jazz", "jazz"],
    ["Acid Jazz", "jazz"],
    ["Bebop", "jazz"],
    ["Swing", "jazz"],
    ["New Age", "new age"],
    ["Newage", "new age"],
    ["Ambient", "new age"],
    ["Dancehall", "reggae"],
    ["Ska", "reggae"],
    ["Reggaeton", "reggae"],
    ["Roots Reggae", "reggae"],
    ["Soul/Funk", "soul"],
    ["Funk/Soul", "soul"],
  ];
  it.each(cases)("normalizeGenre(%s) → %s", (input, expected) => {
    expect(normalizeGenre(input)).toBe(expected);
  });

  it("null/blank → null (no fabrication)", () => {
    expect(normalizeGenre(null)).toBeNull();
    expect(normalizeGenre("  ")).toBeNull();
  });
});

describe("taxonomy integrity — 23 genres, aliases target canonical ids", () => {
  it("ALL_GENRES is the closed 23-genre set", () => {
    expect(ALL_GENRES).toHaveLength(23);
    expect(new Set(ALL_GENRES).size).toBe(23);
  });

  it("every GENRE_ALIASES target is a valid GenreId", () => {
    const genreIds: Set<string> = new Set(ALL_GENRES);
    for (const [alias, target] of Object.entries(GENRE_ALIASES)) {
      expect({ alias, target }).toSatisfy((x: { target: string }) => genreIds.has(x.target));
    }
  });
});
