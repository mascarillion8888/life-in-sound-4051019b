/**
 * Handler-level boundary tests for `generateCard`.
 *
 * These pin the wiring that the unit tests cannot see: a request without a
 * verified session or without a durable claim never reaches a provider and
 * never writes a row, and a replay is answered from the stored card instead of
 * buying a second LLM/image call.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { GenerateCardInput } from "./generateCard.server";

const mocks = vi.hoisted(() => ({
  resolveCaller: vi.fn(),
  reserveGeneration: vi.fn(),
  refundGeneration: vi.fn(),
  artwork: vi.fn(),
  openRouter: vi.fn(),
  runRole: vi.fn(),
}));

vi.mock("@/lib/security/caller.server", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/security/caller.server")>();
  return { ...actual, resolveCaller: mocks.resolveCaller };
});
vi.mock("./generation-security.server", () => ({
  reserveGeneration: mocks.reserveGeneration,
  refundGeneration: mocks.refundGeneration,
}));
vi.mock("./cardArtwork.server", () => ({ generateCardArtworkCore: mocks.artwork }));
vi.mock("@/lib/openrouter.server", () => ({ callOpenRouter: mocks.openRouter }));
vi.mock("@/lib/llm/orchestra", () => ({ runRole: mocks.runRole }));
vi.mock("@/lib/supabase/cards-remote", () => ({ invalidateCardsCache: vi.fn() }));

import { runGenerateCard } from "./generateCard.server";

type Row = Record<string, unknown>;

/** Minimal RLS-scoped client: records inserts and answers the replay read. */
function fakeClient() {
  const rows: Row[] = [];
  const uploads: string[] = [];
  const client = {
    from: () => ({
      select: () => {
        const chain = {
          eq: () => chain,
          order: () => chain,
          limit: () => chain,
          maybeSingle: async () => ({ data: rows.at(-1) ?? null, error: null }),
        };
        return chain;
      },
      insert: async (row: Row) => {
        rows.push(row);
        return { error: null };
      },
    }),
    storage: {
      from: () => ({
        upload: async (path: string) => {
          uploads.push(path);
          return { error: null };
        },
      }),
    },
  };
  return { client, rows, uploads };
}

function input(overrides: Partial<GenerateCardInput> = {}): GenerateCardInput {
  return {
    trackKey: "itunes:42",
    artist: "Sting",
    songTitle: "Fragile",
    genre: "rock",
    releaseYear: 1987,
    birthYear: null,
    encounterAge: null,
    mood: null,
    userMemory: null,
    discoveredLater: false,
    cardIndex: undefined,
    language: null,
    accessToken: "valid-token",
    ...overrides,
  };
}

describe("generateCard — handler boundary", () => {
  let fake: ReturnType<typeof fakeClient>;
  let access: { caller: unknown; userId: string; reservationKey: string };

  beforeEach(() => {
    fake = fakeClient();
    access = {
      caller: { userId: "user-1", isAnonymous: false, supabase: fake.client },
      userId: "user-1",
      reservationKey: "itunes:42:digest",
    };
    mocks.resolveCaller.mockReset();
    mocks.reserveGeneration.mockReset();
    mocks.refundGeneration.mockReset();
    mocks.artwork.mockReset();
    mocks.openRouter.mockReset().mockResolvedValue(null);
    mocks.runRole.mockReset().mockResolvedValue(null);
  });

  it("denies without a verified session: no provider call, no write", async () => {
    mocks.resolveCaller.mockResolvedValue(null);
    const result = await runGenerateCard(input());

    expect(result).toEqual({ lore: "", image: null, scene: "gothic", persisted: false });
    expect(mocks.reserveGeneration).not.toHaveBeenCalled();
    expect(mocks.openRouter).not.toHaveBeenCalled();
    expect(mocks.runRole).not.toHaveBeenCalled();
    expect(mocks.artwork).not.toHaveBeenCalled();
    expect(fake.rows).toHaveLength(0);
  });

  it("denies when the durable quota refuses: no provider call, no write", async () => {
    mocks.resolveCaller.mockResolvedValue(access.caller);
    mocks.reserveGeneration.mockResolvedValue(null);

    const result = await runGenerateCard(input());

    expect(result.lore).toBe("");
    expect(result.persisted).toBe(false);
    expect(mocks.reserveGeneration).toHaveBeenCalledOnce();
    expect(mocks.openRouter).not.toHaveBeenCalled();
    expect(mocks.artwork).not.toHaveBeenCalled();
    expect(fake.rows).toHaveLength(0);
    expect(mocks.refundGeneration).not.toHaveBeenCalled();
  });

  it("runs the intended path for an authorized caller and writes exactly one row", async () => {
    mocks.resolveCaller.mockResolvedValue(access.caller);
    mocks.reserveGeneration.mockResolvedValue(access);
    mocks.artwork.mockResolvedValue("data:image/png;base64,aGVsbG8=");

    const result = await runGenerateCard(input());

    expect(result.lore.length).toBeGreaterThan(0);
    expect(result.image).toBe("data:image/png;base64,aGVsbG8=");
    expect(result.persisted).toBe(true);
    expect(mocks.reserveGeneration).toHaveBeenCalledOnce();
    expect(mocks.artwork).toHaveBeenCalledOnce();
    expect(fake.rows).toHaveLength(1);
    expect(fake.rows[0]).toMatchObject({ track_key: "itunes:42", lore: result.lore });
    expect(fake.uploads).toHaveLength(1);
    // A paying request is not refunded.
    expect(mocks.refundGeneration).not.toHaveBeenCalled();
  });

  it("answers a replay from the stored card: no second claim, call or write", async () => {
    mocks.resolveCaller.mockResolvedValue(access.caller);
    mocks.reserveGeneration.mockResolvedValue(access);
    mocks.artwork.mockResolvedValue("data:image/png;base64,aGVsbG8=");

    const first = await runGenerateCard(input());
    mocks.openRouter.mockClear();
    mocks.runRole.mockClear();
    const second = await runGenerateCard(input());

    expect(second.lore).toBe(first.lore);
    expect(second.persisted).toBe(true);
    expect(mocks.reserveGeneration).toHaveBeenCalledOnce();
    expect(mocks.artwork).toHaveBeenCalledOnce();
    expect(mocks.openRouter).not.toHaveBeenCalled();
    expect(mocks.runRole).not.toHaveBeenCalled();
    expect(fake.rows).toHaveLength(1);
  });

  it("refunds the claim when neither provider produced anything", async () => {
    mocks.resolveCaller.mockResolvedValue(access.caller);
    mocks.reserveGeneration.mockResolvedValue(access);
    // No provider answered: deterministic lore + no image, so nothing was billed.
    mocks.openRouter.mockResolvedValue(null);
    mocks.runRole.mockResolvedValue(null);
    mocks.artwork.mockResolvedValue(null);

    await runGenerateCard(input());

    expect(mocks.refundGeneration).toHaveBeenCalledWith(access);
  });
});
