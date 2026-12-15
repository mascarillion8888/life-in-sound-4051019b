/**
 * DEV-ONLY poster preview (task P0-3, docs/architecture/CINEMATIC_LIFE_POSTER.md §8.3).
 *
 * Follows the `dev.player-card.tsx` pattern: a route that exists purely for
 * local inspection. It is NEVER linked from anywhere in the app and it is
 * hard-gated to development — `beforeLoad` throws `notFound()` whenever
 * `import.meta.env.DEV` is false, so a production request 404s and the preview
 * can never reach a real user.
 *
 * Query param `?n=` selects the entry count variant (0, 1, 3, 8, 12) so the
 * empty / large-stacked / two-column / compact-grid layouts can be eyeballed.
 */
import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useMemo, useRef, useState } from "react";

import { buildLifeCards } from "@/lib/soundmap/lifeCards";
import { loadJourney, type JourneyProgress } from "@/lib/journey-storage";
import type { Song } from "@/lib/song/types";
import { resolveBackdrop, backdropUrlByRef } from "@/lib/visual/backdropRegistry";
import {
  composePosterModel,
  type LifePosterModel,
  type LifePosterModelV3,
  type PosterEntry,
} from "@/lib/poster/posterModel";
import { buildDevPosterV3 } from "@/lib/poster/devPosterData";
import { composePosterLayout } from "@/lib/poster/posterLayout";
import {
  buildPosterDrawPlan,
  type MeasureText,
  type PosterAssets,
} from "@/lib/poster/posterDrawPlan";
import { fontStringFor, type FontToken } from "@/lib/poster/posterFonts";
import { backdropAllowed } from "@/lib/poster/posterBackdrop";
import { exportPosterPng, renderDrawPlan, type LoadPosterImage } from "@/lib/poster/posterCanvas";
import { devOnlyGuard } from "@/lib/poster/devGuard";

export const Route = createFileRoute("/dev/poster")({
  beforeLoad: () => devOnlyGuard(import.meta.env.DEV),
  component: PosterPreview,
});

const SAMPLE_SONGS: Song[] = [
  ["Aurora Field", "Nova Lumen", "dream pop", "Dreamy", 1988],
  ["Paper Kites", "Harbour Lights", "folk", "Nostalgic", 1974],
  ["Iron Meridian", "Ash Cathedral", "metal", "Dark", 1996],
  ["Neon Harbour", "Cassette Sun", "synth-pop", "Euphoric", 1984],
  ["Slow Tide", "Marla Quinn", "soul", "Romantic", 1971],
  ["Glass Corridor", "The Quiet Signal", "post-rock", "Melancholic", 2003],
  ["Voltage Garden", "Kid Static", "electronic", "Energetic", 2012],
  ["River of Salt", "Amara Diallo", "world", "World", 1999],
  ["Midnight Fold", "Lior Vance", "jazz", "Dreamy", 1962],
  ["Signal Fires", "Rook & Wren", "indie", "Playful", 2016],
  ["Ash & Amber", "Sable Choir", "gospel", "Euphoric", 2008],
  ["Low Orbit", "Field Notes", "ambient", "Melancholic", 2021],
].map(([title, artist, genre, mood, releaseYear]) => ({
  provider: "manual" as const,
  providerId: `dev-${title}`,
  title: String(title),
  artist: String(artist),
  album: null,
  artworkUrl: null,
  isrc: null,
  genre: String(genre),
  mood: String(mood),
  releaseYear: Number(releaseYear),
}));

/** A3 — long titles/artists for the two-line overflow inspection (`?stress=1`). */
const STRESS_SONGS: Song[] = [
  ["I Will Always Love You Forever And Ever", "Florence + the Machine", "pop", "Dreamy", 1988],
  ["Bir Derdim Var Ama Söyleyemiyorum", "Şebnem Ferah ve Orkestrası", "rock", "Dark", 1996],
  ["Nothing Compares 2 U And Then Some", "The Quiet Signal Orchestra", "soul", "Romantic", 1971],
  [
    "Supercalifragilisticexpialidocious",
    "Amara Diallo & The Long Name Band",
    "world",
    "World",
    1999,
  ],
  ["Neon Harbour", "Cassette Sun", "synth-pop", "Euphoric", 1984],
  ["Glass Corridor", "The Quiet Signal", "post-rock", "Melancholic", 2003],
  ["Voltage Garden", "Kid Static", "electronic", "Energetic", 2012],
  ["River of Salt", "Amara Diallo", "world", "World", 1999],
].map(([title, artist, genre, mood, releaseYear]) => ({
  provider: "manual" as const,
  providerId: `stress-${title}`,
  title: String(title),
  artist: String(artist),
  album: null,
  artworkUrl: null,
  isrc: null,
  genre: String(genre),
  mood: String(mood),
  releaseYear: Number(releaseYear),
}));

const SAMPLE_LORE = [
  "You hear it first in a room that no longer exists.",
  "The volume was louder than anything you could say.",
  "A door opened somewhere behind the drums.",
  "The city turned to colour and you followed it.",
  "Someone hummed this and the whole evening softened.",
  "The quiet arrived before you were ready for it.",
  "Every wire in the room seemed to hum along.",
  "You carried this across a border you cannot name.",
  "The night folded itself around one slow chord.",
  "A chorus opened and you forgot to be careful.",
  "It sounded like everyone you had ever missed.",
  "From far above, the earth kept its slow tempo.",
];

function sampleSongMap(count: number, stress: boolean): Record<number, Song> {
  const source = stress ? STRESS_SONGS : SAMPLE_SONGS;
  const n = Math.max(0, Math.min(count, source.length));
  const songs: Record<number, Song> = {};
  for (let i = 0; i < n; i++) songs[i + 1] = source[i];
  return songs;
}

function sampleLoreLines(count: number): Record<number, string> {
  const n = Math.max(0, Math.min(count, SAMPLE_LORE.length));
  const lore: Record<number, string> = {};
  for (let i = 0; i < n; i++) lore[i] = SAMPLE_LORE[i];
  return lore;
}

function sampleModel(
  count: number,
  includeEmptyStages: boolean,
  locale: "en" | "tr",
  stress: boolean,
): LifePosterModel {
  const source = stress ? STRESS_SONGS : SAMPLE_SONGS;
  const n = Math.max(0, Math.min(count, source.length));
  const songs = sampleSongMap(count, stress);
  const loreLines = sampleLoreLines(count);
  const progress: JourneyProgress = { current: n + 1, answers: {}, songs };
  const model = composePosterModel({
    progress,
    cards: buildLifeCards({ locale }),
    loreLines,
    birthYear: 1980,
    language: "en",
    includeEmptyStages,
  });
  // A3 — with empty stages on, the model always carries the eight life cards.
  if (includeEmptyStages) return model;
  if (n <= model.entries.length) return model;
  // Dev-only: the real model is capped at the 8 life cards, so `?n=12` would
  // never reach the compact-grid layout. Synthesize extras purely for visual
  // inspection of that variant.
  const entries = [...model.entries];
  for (let i = entries.length; i < n; i++) {
    entries.push({
      ...model.entries[i % model.entries.length],
      cardIndex: i,
      stageTitle: `STAGE ${i + 1}`,
    });
  }
  return { ...model, id: `${model.id}-synthetic-${n}`, entries };
}

/** Backdrop resolver: the EXISTING decade-aware registry, no new mapping. */
function backdropAssets(strictEra: boolean): PosterAssets {
  const resolve = (input: Pick<PosterEntry, "mood" | "genre" | "decade" | "releaseYear">) => {
    const resolution = resolveBackdrop({
      mood: input.mood,
      genre: input.genre,
      decade: input.decade,
      releaseYear: input.releaseYear,
    });
    if (!backdropAllowed(input, resolution, strictEra)) return null;
    const url = backdropUrlByRef(resolution.assetRef);
    return url ? { src: url } : null;
  };

  return {
    backdropFor: (entry: PosterEntry) => resolve(entry),
    backdropForStage: (stage) => {
      // No known release year → no era claim and no stock 1980s fallback.
      const track = stage.encounters
        .flatMap((encounter) => encounter.tracks)
        .find((candidate) => candidate.releaseYear !== null);
      if (!track) return null;
      return resolve({
        mood: track.mood,
        genre: track.genre,
        decade: track.decade,
        releaseYear: track.releaseYear,
      });
    },
  };
}

function browserLoadImage(): LoadPosterImage {
  return (src) =>
    new Promise((resolve) => {
      const img = new Image();
      img.crossOrigin = "anonymous";
      img.onload = () => resolve(img);
      img.onerror = () => resolve(null);
      img.src = src;
    });
}

function PosterPreview() {
  const params = new URLSearchParams(window.location.search);
  const requested = params.has("n") ? Number(params.get("n")) : 8;
  const count = Number.isFinite(requested) ? requested : 8;
  // A3 — portal grid is opt-in: `?layout=portal`. It implies the eight fixed
  // life stages (`?stages=0` still shows the grid, but with gaps).
  const portal = params.get("layout") === "portal" || params.get("layout") === "portal-grid";
  const includeEmptyStages = portal ? params.get("stages") !== "0" : false;
  const strictEra = params.get("strictEra") === "1";
  const locale = params.get("lang") === "tr" ? "tr" : "en";
  const stress = params.get("stress") === "1";
  // A1 preview: textures are ON here by default; `?texture=0` shows the exact
  // pre-A1 output for side-by-side comparison.
  const textures = params.get("texture") !== "0";
  const frame = params.get("frame") !== "0";
  // Inspection-only zoom (1..3). CSS scaling of the same 2048×3072 canvas.
  const zoom = Math.min(3, Math.max(1, Number(params.get("zoom")) || 1));

  // V3 is the default dev surface. `?legacy=1` keeps the old v1/v2 preview.
  const legacy = params.get("legacy") === "1";
  const savedJourney = useMemo(() => loadJourney(), []);
  const sampleSongs = useMemo(() => sampleSongMap(count, stress), [count, stress]);
  const sampleLore = useMemo(() => sampleLoreLines(count), [count]);

  const v3Model: LifePosterModelV3 = useMemo(
    () =>
      buildDevPosterV3({
        journey: savedJourney,
        sampleSongs,
        locale,
        sampleLoreLines: sampleLore,
        sampleBirthYear: 1980,
      }),
    [savedJourney, sampleSongs, locale, sampleLore],
  );

  const legacyModel = useMemo(() => {
    if (!savedJourney) return sampleModel(count, includeEmptyStages, locale, stress);
    // A real journey is never padded with sample entries.
    return composePosterModel({
      progress: savedJourney,
      cards: buildLifeCards({ locale }),
      birthYear: null,
      language: locale,
      includeEmptyStages,
    });
  }, [savedJourney, count, includeEmptyStages, locale, stress]);

  const model = legacy ? legacyModel : v3Model;
  // P5 is the default V3 surface; `?layout=stage-grid` keeps the 7.8 preview.
  const stageGrid = params.get("layout") === "stage-grid";
  const layout = useMemo(() => {
    if (legacy) return composePosterLayout(model, { layout: portal ? "portal-grid" : "auto" });
    return composePosterLayout(model, { layout: stageGrid ? "auto" : "p5-main" });
  }, [model, legacy, portal, stageGrid]);

  // A3 — real font metrics for line breaking. Built once fonts are ready; until
  // then the plan falls back to the deterministic character budget.
  const [measure, setMeasure] = useState<MeasureText | null>(null);
  const [fontCheck, setFontCheck] = useState<string>("pending");
  useEffect(() => {
    const ctx = document.createElement("canvas").getContext("2d");
    if (!ctx) return;
    let cancelled = false;
    const fonts = (document as Document & { fonts?: FontFaceSet }).fonts;
    Promise.resolve(fonts?.ready ?? null)
      .then(() => {
        if (cancelled) return;
        setMeasure(() => (text: string, font: FontToken, sizePx: number) => {
          ctx.font = fontStringFor(font, sizePx);
          return ctx.measureText(text).width;
        });
        const probe = "ŞĞİıÇÖÜşğçöü";
        const missing = (font: string) =>
          [...probe].filter((ch) => !(fonts?.check(font, ch) ?? false)).join("");
        const cinzelMissing = missing("44px Cinzel");
        const interMissing = missing("38px Inter");
        setFontCheck(
          `Cinzel ${cinzelMissing ? `missing ${cinzelMissing}` : "ok"} · Inter ${
            interMissing ? `missing ${interMissing}` : "ok"
          }`,
        );
      })
      .catch(() => {
        /* measurement stays off; the character budget still lays text out */
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const plan = useMemo(
    () =>
      buildPosterDrawPlan(layout, model, backdropAssets(strictEra), {
        textures,
        frame,
        measureText: measure ?? undefined,
      }),
    [layout, model, textures, frame, strictEra, measure],
  );

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    let cancelled = false;
    void (async () => {
      try {
        const srcs = [
          ...new Set(plan.commands.filter((c) => c.kind === "image").map((c) => c.src)),
        ];
        const loader = browserLoadImage();
        const loaded: Record<string, CanvasImageSource | null> = {};
        await Promise.all(
          srcs.map(async (src) => {
            loaded[src] = await loader(src);
          }),
        );
        if (cancelled) return;
        renderDrawPlan(ctx, plan, loaded);
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : String(err));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [plan]);

  const download = async () => {
    try {
      const blob = await exportPosterPng(plan, browserLoadImage());
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `life-poster-${model.version}.png`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const entryCount =
    "entries" in model
      ? model.entries.length
      : model.stages.reduce((count, stage) => count + stage.encounters.length, 0);

  return (
    <div style={{ minHeight: "100vh", background: "#0c0618", color: "#f5f0ff", padding: 24 }}>
      <h1 style={{ font: "600 20px Inter, sans-serif", marginBottom: 8 }}>
        Poster preview — {model.version} · {layout.variant} ({entryCount} encounters) · textures{" "}
        {textures ? "on" : "off"} · frame {frame ? "on" : "off"} · strict era{" "}
        {strictEra ? "on" : "off"} · metrics {measure ? "measured" : "budget"} · lang {locale} · TR
        glyphs {fontCheck}
      </h1>
      <p style={{ font: "400 14px Inter, sans-serif", opacity: 0.7, marginBottom: 16 }}>
        Dev-only. V3 uses the saved journey when present; sample songs appear only when no journey
        is saved. Try <code>?n=0</code>, <code>?n=1</code>, <code>?n=8</code> for the demo, or{" "}
        <code>?legacy=1</code> for the old v1/v2 preview. Add{" "}
        <code>&amp;texture=0&amp;frame=0</code> for the pre-A1 baseline; old portal grid:{" "}
        <code>?legacy=1&amp;layout=portal&amp;n=8</code>.
      </p>
      <button
        type="button"
        onClick={download}
        style={{
          font: "600 14px Inter, sans-serif",
          padding: "10px 18px",
          borderRadius: 8,
          border: "none",
          background: "#7c5cff",
          color: "#fff",
          cursor: "pointer",
          marginBottom: 16,
        }}
      >
        Download PNG
      </button>
      {error ? <p style={{ color: "#ff8a8a" }}>Error: {error}</p> : null}
      <div>
        <canvas
          ref={canvasRef}
          width={plan.canvas.width}
          height={plan.canvas.height}
          style={{
            width: 512 * zoom,
            height: 768 * zoom,
            border: "1px solid #2a2140",
            background: "#000",
          }}
        />
      </div>
    </div>
  );
}
