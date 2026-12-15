import { describe, expect, it } from "vitest";

import { buildLifeCards } from "./soundmap/lifeCards";
import type { Song } from "./song/types";
import { composeJourneyContract, type ComposeJourneyContractInput } from "./journeyContract";

const song = (over: Partial<Song> = {}): Song => ({
  provider: "itunes",
  providerId: "1",
  title: "A Song",
  artist: "An Artist",
  album: null,
  artworkUrl: null,
  releaseYear: null,
  previewUrl: null,
  isrc: null,
  ...over,
});

const track = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  provider: "itunes",
  providerId: "t-1",
  title: "A Song",
  artist: "An Artist",
  album: null,
  artworkUrl: null,
  releaseYear: null,
  isrc: null,
  ...over,
});

const encounter = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  id: "e1",
  stageQuestionId: 1,
  age: { kind: "exact", value: 9 },
  tracks: [track()],
  ...over,
});

const contract = (input: ComposeJourneyContractInput = {}) => composeJourneyContract(input);

describe("composeJourneyContract — stages", () => {
  it("always returns the eight stages, even for an empty journey", () => {
    const result = contract();
    expect(result.stages).toHaveLength(8);
    expect(result.stages.map((s) => s.questionId)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(result.stages.map((s) => s.cardIndex)).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
    expect(result.stages.every((s) => s.encounters.length === 0)).toBe(true);
    expect(result.timeline).toEqual([]);
    expect(result.coverage).toEqual({
      stages: 8,
      encounters: 0,
      tracks: 0,
      ages: 0,
      stories: 0,
      emotions: 0,
    });
  });

  it("uses the canonical eight cards when none are supplied", () => {
    expect(contract({ cards: [] }).stages.map((s) => s.stageTitle)).toEqual(
      buildLifeCards().map((c) => c.eraTitle),
    );
  });

  it("fills missing stages from the canonical eight when fewer cards are supplied", () => {
    const canonical = buildLifeCards();
    const result = contract({ cards: canonical.slice(0, 7) });
    expect(result.stages).toHaveLength(8);
    expect(result.stages.map((s) => s.questionId)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(result.stages[7].stageTitle).toBe(canonical[7].eraTitle);
  });

  it("keeps a supplied card in its own stage", () => {
    const cards = buildLifeCards();
    const result = contract({ cards: [{ ...cards[2], eraTitle: "CUSTOM STAGE" }] });
    expect(result.stages).toHaveLength(8);
    expect(result.stages[2].stageTitle).toBe("CUSTOM STAGE");
    expect(result.stages.filter((s) => s.stageTitle === "CUSTOM STAGE")).toHaveLength(1);
  });

  it("reports and ignores a duplicate stage card", () => {
    const cards = buildLifeCards();
    const result = contract({ cards: [cards[0], { ...cards[0], eraTitle: "SECOND" }] });
    expect(result.stages).toHaveLength(8);
    expect(result.stages[0].stageTitle).toBe(cards[0].eraTitle);
    expect(result.diagnostics).toContainEqual(
      expect.objectContaining({ code: "duplicate-card-stage", stageQuestionId: 1 }),
    );
  });

  it("reports and ignores a card that does not match its own stage", () => {
    const cards = buildLifeCards();
    const result = contract({ cards: [{ ...cards[3], index: 0 }] });
    expect(result.stages).toHaveLength(8);
    expect(result.stages[3].stageTitle).toBe(cards[3].eraTitle);
    expect(result.diagnostics).toContainEqual(
      expect.objectContaining({ code: "invalid-card-stage", stageQuestionId: 4 }),
    );
  });

  it("keeps the stage identity of every encounter", () => {
    const result = contract({ encounters: { 4: [encounter({ id: "e4", stageQuestionId: 4 })] } });
    expect(result.stages[3].encounters.map((e) => e.id)).toEqual(["e4"]);
    expect(result.timeline[0].stageQuestionId).toBe(4);
  });

  it("keeps the same encounter id in two stages as two timeline entries", () => {
    const result = contract({
      encounters: {
        1: [encounter({ id: "shared", age: { kind: "exact", value: 9 } })],
        2: [encounter({ id: "shared", age: { kind: "exact", value: 20 } })],
      },
    });
    expect(result.timeline).toHaveLength(2);
    expect(result.timeline.map((t) => t.encounterId)).toEqual(["shared", "shared"]);
    expect(result.timeline.map((t) => t.stageQuestionId)).toEqual([1, 2]);
    const keys = result.timeline.map((t) => `${t.stageQuestionId}:${t.encounterId}`);
    expect(new Set(keys).size).toBe(2);
  });
});

describe("composeJourneyContract — timeline ordering", () => {
  it("sorts exact ages ascending", () => {
    const result = contract({
      encounters: {
        1: [encounter({ id: "a", age: { kind: "exact", value: 18 } })],
        2: [encounter({ id: "b", age: { kind: "exact", value: 9 } })],
      },
    });
    expect(result.timeline.map((t) => t.encounterId)).toEqual(["b", "a"]);
    expect(result.timeline[0]).toMatchObject({ sortKey: 9, precision: "exact", unplaced: false });
  });

  it("sorts a range by its start and keeps the end as upperKey", () => {
    const result = contract({
      encounters: {
        1: [encounter({ id: "r", age: { kind: "range", from: 11, to: 12 } })],
        2: [encounter({ id: "e", age: { kind: "exact", value: 12 } })],
      },
    });
    expect(result.timeline.map((t) => t.encounterId)).toEqual(["r", "e"]);
    expect(result.timeline[0]).toMatchObject({
      sortKey: 11,
      upperKey: 12,
      precision: "range",
      unplaced: false,
    });
    expect(result.timeline[1]).toMatchObject({ sortKey: 12, upperKey: null, precision: "exact" });
  });

  it("places unknown ages last and marks them unplaced", () => {
    const result = contract({
      encounters: {
        1: [encounter({ id: "u", age: { kind: "unknown" } })],
        2: [encounter({ id: "e", age: { kind: "exact", value: 30 } })],
      },
    });
    expect(result.timeline.map((t) => t.encounterId)).toEqual(["e", "u"]);
    expect(result.timeline[1]).toMatchObject({
      sortKey: null,
      upperKey: null,
      precision: "unknown",
      unplaced: true,
    });
  });

  it("breaks ties by stage order, then encounter order", () => {
    const result = contract({
      encounters: {
        2: [encounter({ id: "b1" }), encounter({ id: "b2" })],
        1: [encounter({ id: "a1" })],
      },
    });
    expect(result.timeline.map((t) => t.encounterId)).toEqual(["a1", "b1", "b2"]);
  });

  it("orders the same age across different stages deterministically", () => {
    const result = contract({
      encounters: {
        5: [encounter({ id: "late-stage" })],
        2: [encounter({ id: "early-stage" })],
      },
    });
    expect(result.timeline.map((t) => t.encounterId)).toEqual(["early-stage", "late-stage"]);
  });

  it("keeps two encounters in the same stage in age order", () => {
    const result = contract({
      encounters: {
        1: [
          encounter({ id: "eleven", age: { kind: "exact", value: 11 } }),
          encounter({ id: "nine", age: { kind: "exact", value: 9 } }),
        ],
      },
    });
    expect(result.timeline.map((t) => t.encounterId)).toEqual(["nine", "eleven"]);
  });

  it("keeps a two-track encounter as one timeline entry", () => {
    const result = contract({
      encounters: {
        4: [
          encounter({
            id: "hard-time",
            stageQuestionId: 4,
            age: { kind: "exact", value: 18 },
            story: "A hard period carried by sad rock.",
            tracks: [
              track({ providerId: "dream-on", title: "Dream On", artist: "Aerosmith" }),
              track({
                providerId: "misery",
                title: "My Friend of Misery",
                artist: "Metallica",
              }),
            ],
          }),
        ],
      },
    });
    expect(result.timeline).toHaveLength(1);
    expect(result.stages[3].encounters[0].tracks).toHaveLength(2);
    expect(result.coverage.tracks).toBe(2);
  });

  it("keeps the same song in two encounters as two entries", () => {
    const shared = track({ providerId: "same", title: "Same Song" });
    const result = contract({
      encounters: {
        1: [encounter({ id: "at-9", age: { kind: "exact", value: 9 }, tracks: [shared] })],
        5: [encounter({ id: "at-30", age: { kind: "exact", value: 30 }, tracks: [shared] })],
      },
    });
    expect(result.timeline.map((t) => t.encounterId)).toEqual(["at-9", "at-30"]);
    expect(result.coverage.encounters).toBe(2);
    expect(result.coverage.tracks).toBe(2);
  });
});

describe("composeJourneyContract — coverage", () => {
  it("counts encounters, tracks, ages, stories and emotions", () => {
    const result = contract({
      encounters: {
        1: [
          encounter({
            id: "a",
            age: { kind: "exact", value: 9 },
            story: "First cassette",
            emotion: "wonder",
          }),
        ],
        2: [encounter({ id: "b", age: { kind: "unknown" } })],
        3: [
          encounter({
            id: "c",
            age: { kind: "range", from: 15, to: 16 },
            tracks: [track({ providerId: "x" }), track({ providerId: "y" })],
          }),
        ],
      },
    });
    expect(result.coverage).toEqual({
      stages: 8,
      encounters: 3,
      tracks: 4,
      ages: 2,
      stories: 1,
      emotions: 1,
    });
  });
});

describe("composeJourneyContract — diagnostics", () => {
  it("surfaces a stage mismatch after deriving the key", () => {
    const result = contract({ encounters: { 2: [encounter({ stageQuestionId: 7 })] } });
    expect(result.stages[1].encounters[0].stageQuestionId).toBe(2);
    expect(result.diagnostics).toContainEqual(
      expect.objectContaining({ code: "stage-mismatch", stageQuestionId: 2 }),
    );
  });

  it("drops an empty encounter and reports it", () => {
    const result = contract({ encounters: { 1: [encounter({ tracks: [] })] } });
    expect(result.stages[0].encounters).toHaveLength(0);
    expect(result.timeline).toHaveLength(0);
    expect(result.diagnostics).toContainEqual(
      expect.objectContaining({ code: "empty-encounter", stageQuestionId: 1 }),
    );
  });

  it("rejects encounters stored under an out-of-range stage", () => {
    const result = contract({ encounters: { 9: [encounter({ stageQuestionId: 9 })] } });
    // ADR-01: stage 9 is rejected during normalization, before the contract
    // layer can see it.
    expect(result.diagnostics).toContainEqual(
      expect.objectContaining({ code: "invalid-stage-key", detail: "9" }),
    );
    expect(result.coverage.encounters).toBe(0);
  });
});

describe("composeJourneyContract — legacy songs fallback", () => {
  it("synthesizes unknown-age encounters from songs", () => {
    const result = contract({
      songs: { 1: song({ providerId: "a" }), 3: song({ providerId: "b" }) },
    });
    expect(result.coverage.encounters).toBe(2);
    expect(result.coverage.ages).toBe(0);
    expect(result.stages[0].encounters[0].age).toEqual({ kind: "unknown" });
    expect(result.timeline.every((t) => t.unplaced)).toBe(true);
    expect(result.timeline.map((t) => t.stageQuestionId)).toEqual([1, 3]);
  });

  it("does not resurrect legacy songs when encounters is present but empty", () => {
    const result = contract({ songs: { 1: song() }, encounters: {} });
    expect(result.coverage.encounters).toBe(0);
    expect(result.timeline).toEqual([]);
  });

  it("uses stored encounters for a stage and legacy songs for the rest", () => {
    const result = contract({
      songs: { 1: song({ providerId: "legacy-1" }), 2: song({ providerId: "legacy-2" }) },
      encounters: { 1: [encounter({ id: "new", stageQuestionId: 1 })] },
    });
    expect(result.stages[0].encounters[0].id).toBe("new");
    expect(result.stages[1].encounters[0].id).toBe("legacy-2");
  });

  it("never invents an age, story or emotion for legacy songs", () => {
    const result = contract({ songs: { 2: song() } });
    const built = result.stages[1].encounters[0];
    expect(built.age).toEqual({ kind: "unknown" });
    expect(built.story).toBeUndefined();
    expect(built.emotion).toBeUndefined();
  });

  it("falls back to legacy songs when the encounters payload is corrupt", () => {
    const result = contract({
      songs: { 1: song({ providerId: "legacy" }) },
      encounters: { 1: "garbage" },
    });
    expect(result.stages[0].encounters[0].id).toBe("legacy-1");
  });
});
