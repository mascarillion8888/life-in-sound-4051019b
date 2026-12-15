/**
 * Journey → Stage → Encounter adapter (pure).
 *
 * Turns the persisted journey shape (`songs` + optional `encounters`) into the
 * two views the poster layer needs:
 *
 *   - `stages`: the eight stages in question order, identity preserved;
 *   - `timeline`: the same encounters ordered by the listener's stated age.
 *
 * Everything computed here — sort keys, precision, coverage — is derived on
 * every call and never written back. The source data stays the user's.
 */
import { resolveEncounters, type EncounterDiagnostic, type MusicEncounter } from "./encounters";
import { buildLifeCards, type LifeCard } from "./soundmap/lifeCards";
import type { Song } from "./song/types";

export type StageContract = {
  /** 0-based card position. */
  cardIndex: number;
  /** 1-based journey question id — the encounter map key. */
  questionId: number;
  /** Stage title from the life card (never invented). */
  stageTitle: string;
  encounters: MusicEncounter[];
};

export type TimelinePrecision = "exact" | "range" | "unknown";

export type TimelineEntry = {
  /**
   * Stage-local id. Timeline identity is the pair
   * `(stageQuestionId, encounterId)`; neither field is unique alone (ADR-03).
   */
  encounterId: string;
  /** Original stage — kept so chronology never erases the stage relation. */
  stageQuestionId: number;
  /** exact → value, range → from, unknown → null. */
  sortKey: number | null;
  /** range → to; null otherwise. */
  upperKey: number | null;
  precision: TimelinePrecision;
  /** True only for unknown ages; those entries sort last. */
  unplaced: boolean;
};

export type Coverage = {
  stages: number;
  encounters: number;
  tracks: number;
  /** Encounters with a stated age (exact or range). */
  ages: number;
  stories: number;
  emotions: number;
};

export type JourneyContract = {
  stages: StageContract[];
  timeline: TimelineEntry[];
  coverage: Coverage;
  diagnostics: EncounterDiagnostic[];
};

export type ComposeJourneyContractInput = {
  /**
   * Optional life cards. Supplied cards override the canonical card of their
   * own stage only; missing stages are filled from the canonical eight, so the
   * contract always carries all eight stages.
   */
  cards?: readonly LifeCard[];
  songs?: Record<number, Song> | null;
  /** Raw persisted encounters (untrusted: JSONB / localStorage). */
  encounters?: unknown;
};

function timelineKeys(age: MusicEncounter["age"]): {
  sortKey: number | null;
  upperKey: number | null;
  precision: TimelinePrecision;
} {
  if (age.kind === "exact") return { sortKey: age.value, upperKey: null, precision: "exact" };
  if (age.kind === "range") return { sortKey: age.from, upperKey: age.to, precision: "range" };
  return { sortKey: null, upperKey: null, precision: "unknown" };
}

type TimelineDraft = {
  entry: TimelineEntry;
  stageOrder: number;
  encounterIndex: number;
};

/**
 * Chronological order: stated ages ascending (a range sorts by its start),
 * ties broken by stage order then encounter order, and unknown ages last.
 */
function compareDrafts(a: TimelineDraft, b: TimelineDraft): number {
  const aKey = a.entry.sortKey;
  const bKey = b.entry.sortKey;
  if (aKey === null && bKey === null) {
    return a.stageOrder - b.stageOrder || a.encounterIndex - b.encounterIndex;
  }
  if (aKey === null) return 1;
  if (bKey === null) return -1;
  return aKey - bKey || a.stageOrder - b.stageOrder || a.encounterIndex - b.encounterIndex;
}

export function composeJourneyContract(input: ComposeJourneyContractInput = {}): JourneyContract {
  const canonical = buildLifeCards();
  const diagnostics: EncounterDiagnostic[] = [];
  const byQuestion = new Map<number, LifeCard>();

  // Supplied cards fill their own stage only. A card that names an unknown
  // stage, disagrees with its own index, or repeats a stage is reported and
  // dropped — it is never reassigned to a different stage.
  for (const card of input.cards ?? []) {
    const questionId = card.songIndex;
    if (!Number.isInteger(questionId) || questionId < 1 || questionId > canonical.length) {
      diagnostics.push({
        code: "invalid-card-stage",
        stageQuestionId: questionId,
        detail: `songIndex=${String(questionId)}`,
      });
      continue;
    }
    if (card.index !== questionId - 1) {
      diagnostics.push({
        code: "invalid-card-stage",
        stageQuestionId: questionId,
        detail: `index=${card.index}`,
      });
      continue;
    }
    if (byQuestion.has(questionId)) {
      diagnostics.push({ code: "duplicate-card-stage", stageQuestionId: questionId });
      continue;
    }
    byQuestion.set(questionId, card);
  }

  // Always eight stages: missing ones come from the canonical set.
  const cards = canonical.map((fallback) => byQuestion.get(fallback.songIndex) ?? fallback);

  const resolved = resolveEncounters({ songs: input.songs, encounters: input.encounters });
  diagnostics.push(...resolved.diagnostics);

  const stages: StageContract[] = cards.map((card) => ({
    cardIndex: card.index,
    questionId: card.songIndex,
    stageTitle: card.eraTitle,
    encounters: resolved.encounters[card.songIndex] ?? [],
  }));
  const stageIds = new Set(stages.map((stage) => stage.questionId));
  for (const key of Object.keys(resolved.encounters)) {
    const id = Number(key);
    if (!stageIds.has(id)) {
      diagnostics.push({ code: "unknown-stage", stageQuestionId: id });
    }
  }

  const drafts: TimelineDraft[] = [];
  stages.forEach((stage, stageOrder) => {
    stage.encounters.forEach((encounter, encounterIndex) => {
      const { sortKey, upperKey, precision } = timelineKeys(encounter.age);
      drafts.push({
        entry: {
          encounterId: encounter.id,
          stageQuestionId: stage.questionId,
          sortKey,
          upperKey,
          precision,
          unplaced: sortKey === null,
        },
        stageOrder,
        encounterIndex,
      });
    });
  });
  drafts.sort(compareDrafts);

  const allEncounters = stages.flatMap((stage) => stage.encounters);
  const coverage: Coverage = {
    stages: stages.length,
    encounters: allEncounters.length,
    tracks: allEncounters.reduce((count, encounter) => count + encounter.tracks.length, 0),
    ages: allEncounters.filter((encounter) => encounter.age.kind !== "unknown").length,
    stories: allEncounters.filter(
      (encounter) => typeof encounter.story === "string" && encounter.story.length > 0,
    ).length,
    emotions: allEncounters.filter(
      (encounter) => typeof encounter.emotion === "string" && encounter.emotion.length > 0,
    ).length,
  };

  return {
    stages,
    timeline: drafts.map((draft) => draft.entry),
    coverage,
    diagnostics,
  };
}
