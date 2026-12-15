import { beforeEach, describe, expect, it, vi } from "vitest";

import { loadJourney, type JourneyProgress } from "../journey-storage";
import type { EncounterMap, MusicEncounter, TrackRef } from "../encounters";
import type { Song } from "../song/types";
import { dbCache } from "../cache/supabaseCache";

function song(over: Partial<Song> = {}): Song {
  return {
    provider: "musicbrainz",
    providerId: "11111111-2222-3333-4444-555555555555",
    title: "Upside Down",
    artist: "Jack Johnson",
    album: null,
    artworkUrl: null,
    releaseYear: null,
    previewUrl: null,
    isrc: null,
    genre: null,
    mood: null,
    ...over,
  };
}

function track(over: Partial<TrackRef> = {}): TrackRef {
  return {
    provider: "itunes",
    providerId: "14617433",
    title: "Upside Down",
    artist: "Jack Johnson",
    album: null,
    artworkUrl: null,
    releaseYear: 2002,
    isrc: null,
    genre: null,
    mood: null,
    ...over,
  };
}

function encounter(over: Partial<MusicEncounter> = {}): MusicEncounter {
  return {
    id: "e1",
    stageQuestionId: 1,
    age: { kind: "unknown" },
    tracks: [track()],
    ...over,
  };
}

function mapA(): EncounterMap {
  return { 1: [encounter()] };
}

function mapB(): EncounterMap {
  return {
    2: [
      encounter({
        id: "e2",
        stageQuestionId: 2,
        tracks: [track({ providerId: "remote-b", title: "Remote B" })],
      }),
    ],
  };
}

/**
 * Tests exercise the remote persistence layer's contract:
 *   - load reconciles server + local and writes the merged result back to local
 *   - save writes local first, then upserts or CAS-updates the server
 *   - clear deletes server + local
 *   - when Supabase is unavailable, everything degrades to localStorage
 *   - network/permission failures never throw — local cache is the fallback
 *
 * We stub the Supabase client returned by getSupabase() (our own module), so
 * these are real code-path tests of journey-remote.ts, not of the Supabase SDK.
 */

type Chain = {
  select: (cols: string) => Chain;
  eq: (col: string, val: unknown) => Chain;
  update: (row: unknown) => Chain;
  maybeSingle: () => Promise<{ data: unknown; error: unknown }>;
  upsert: (row: unknown, opts?: { onConflict?: string }) => Promise<{ error: unknown }>;
  delete: () => { eq: (col: string, val: unknown) => Promise<void> };
};

type FakeSupabase = {
  from: (table: string) => Chain;
  calls: string[];
};

type FakeResponse = { data: unknown; error: unknown };
type FakeUpsertResponse = { error: unknown };

function makeFakeSupabase(opts: {
  existing?: JourneyProgress | null;
  error?: unknown;
  throwOnFrom?: boolean;
  responses?: FakeResponse[];
  upsertResponses?: FakeUpsertResponse[];
  updateResponses?: FakeResponse[];
}): FakeSupabase {
  const calls: string[] = [];
  const { existing, error, throwOnFrom, responses, upsertResponses, updateResponses } = opts;
  let responseIndex = 0;
  let upsertIndex = 0;
  let updateIndex = 0;
  const fake: FakeSupabase = {
    calls,
    from: (table) => {
      calls.push(`from:${table}`);
      if (throwOnFrom) throw new Error("network down");
      let operation: "select" | "update" = "select";
      const chain: Chain = {
        select: (cols) => {
          calls.push(`select:${cols}`);
          return chain;
        },
        eq: (col, val) => {
          calls.push(`eq:${col}:${String(val)}`);
          return chain;
        },
        update: (row) => {
          operation = "update";
          calls.push(`update:${JSON.stringify(row)}`);
          return chain;
        },
        maybeSingle: async () => {
          calls.push(operation === "update" ? "update:maybeSingle" : "maybeSingle");
          if (operation === "update") {
            const response = updateResponses?.[updateIndex++];
            return response ?? { data: null, error: null };
          }
          if (responses && responseIndex < responses.length) {
            return responses[responseIndex++];
          }
          if (error) return { data: null, error };
          return {
            data: existing
              ? {
                  current: existing.current,
                  answers: existing.answers,
                  songs: existing.songs,
                  encounters: existing.encounters ?? null,
                  encounters_meta: existing.encounters_meta ?? {},
                  encounters_rev: existing.encounters_rev ?? 0,
                  encounters_conflicts: existing.encounters_conflicts ?? {},
                }
              : null,
            error: null,
          };
        },
        upsert: async (row, o) => {
          calls.push(`upsert:${JSON.stringify(row)}:${o?.onConflict ?? ""}`);
          const response = upsertResponses?.[upsertIndex++];
          return response ?? { error: null };
        },
        delete: () => ({
          eq: async (col, val) => {
            calls.push(`delete:eq:${col}:${String(val)}`);
          },
        }),
      };
      return chain;
    },
  };
  return fake;
}

// Module-level holder so a single top-level vi.mock factory can serve a
// different fake per test without doMock/dynamic-import timing issues.
let currentFake: FakeSupabase | null = null;
function setFake(fake: FakeSupabase | null) {
  currentFake = fake;
}

vi.mock("./client", () => ({
  getSupabase: () => currentFake,
}));

// Import after the mock is registered so journey-remote sees the stub.
import {
  clearRemoteJourney,
  loadRemoteJourney,
  resolveJourneyForUser,
  saveRemoteJourney,
  saveRemoteJourneyResult,
} from "./journey-remote";

describe("loadRemoteJourney", () => {
  beforeEach(() => {
    localStorage.clear();
    dbCache.invalidate();
    setFake(null);
  });

  it("reconciles server copy with local cache, keeping the fuller one", async () => {
    localStorage.setItem(
      "soundmap.journey.v1",
      JSON.stringify({ current: 1, answers: { 1: "local" }, songs: {} }),
    );
    const fake = makeFakeSupabase({
      existing: { current: 3, answers: { 1: "remote", 2: "remote2" }, songs: {} },
    });
    setFake(fake);

    const result = await loadRemoteJourney("user-1");

    expect(result).toEqual({
      current: 3,
      answers: { 1: "remote", 2: "remote2" },
      songs: {},
    });
    // merged winner is cached locally
    const cached = JSON.parse(localStorage.getItem("soundmap.journey.v1")!);
    expect(cached.answers).toEqual({ 1: "remote", 2: "remote2" });
  });

  it("falls back to local cache on server error", async () => {
    localStorage.setItem(
      "soundmap.journey.v1",
      JSON.stringify({ current: 2, answers: { 1: "local-only" }, songs: {} }),
    );
    const fake = makeFakeSupabase({ error: new Error("rls denied") });
    setFake(fake);

    const result = await loadRemoteJourney("user-1");

    expect(result).toEqual({ current: 2, answers: { 1: "local-only" }, songs: {} });
  });

  it("returns local cache when Supabase is unavailable", async () => {
    localStorage.setItem(
      "soundmap.journey.v1",
      JSON.stringify({ current: 2, answers: { 1: "x" }, songs: {} }),
    );
    setFake(null);

    const result = await loadRemoteJourney("user-1");

    expect(result).toEqual({ current: 2, answers: { 1: "x" }, songs: {} });
  });

  it("serves a repeated load from the in-memory cache, skipping Supabase", async () => {
    const fake = makeFakeSupabase({
      existing: { current: 3, answers: { 1: "remote" }, songs: {} },
    });
    setFake(fake);

    await loadRemoteJourney("user-cache");
    const again = await loadRemoteJourney("user-cache");

    expect(again?.current).toBe(3);
    // Only one server round-trip; the second load came entirely from dbCache.
    expect(fake.calls.filter((c) => c === "maybeSingle")).toHaveLength(1);
  });

  it("restores structured songs from the server copy", async () => {
    const serverSong = song();
    localStorage.setItem(
      "soundmap.journey.v1",
      JSON.stringify({ current: 1, answers: { 1: "stale-local" }, songs: {} }),
    );
    // Server has MORE answers than local → it wins the merge, carrying its songs.
    const fake = makeFakeSupabase({
      existing: {
        current: 1,
        answers: { 1: "Upside Down", 2: "Second" },
        songs: { 1: serverSong },
      },
    });
    setFake(fake);

    const result = await loadRemoteJourney("user-1");

    expect(result?.songs[1]).toEqual(serverSong);
  });

  it("drops a malformed server song and keeps valid ones", async () => {
    const valid = song();
    const malformed = { provider: "musicbrainz", title: "no id/artist" };
    const fake = makeFakeSupabase({
      existing: {
        current: 1,
        answers: { 1: "Upside Down", 2: "Bad" },
        songs: { 1: valid, 2: malformed } as unknown as Record<number, Song>,
      },
    });
    setFake(fake);

    const result = await loadRemoteJourney("user-1");

    expect(result?.songs).toEqual({ 1: valid });
  });

  it("restores EVERY Song field from the server copy — releaseYear, previewUrl, genre, mood", async () => {
    const full = song({
      provider: "itunes",
      releaseYear: 1987,
      previewUrl: "https://itunes.apple.com/preview.m4a",
      genre: "Pop",
      mood: "uplifting",
    });
    const fake = makeFakeSupabase({
      existing: {
        current: 1,
        answers: { 1: full.title },
        songs: { 1: full },
      },
    });
    setFake(fake);

    const result = await loadRemoteJourney("user-1");

    expect(result?.songs[1]).toEqual(full);
  });

  it("normalizes absent optional fields on server rows (null, not undefined)", async () => {
    const sparse = song({ releaseYear: null, previewUrl: null, genre: null, mood: null });
    const fake = makeFakeSupabase({
      existing: {
        current: 1,
        answers: { 1: sparse.title },
        songs: {
          1: {
            ...sparse,
            releaseYear: undefined,
            previewUrl: undefined,
            genre: undefined,
            mood: undefined,
          } as unknown as Song,
        },
      },
    });
    setFake(fake);

    const result = await loadRemoteJourney("user-1");

    expect(result?.songs[1]).toEqual(sparse);
  });
});

describe("resolveJourneyForUser — the restore rule after a Google round-trip", () => {
  beforeEach(() => {
    localStorage.clear();
    dbCache.invalidate();
    setFake(null);
  });

  it("returns the local journey when the authenticated user has no server row", async () => {
    // The user left /journey, went to Google, and came back to /journey: the
    // local draft must still be restored even though the server row is empty.
    localStorage.setItem(
      "soundmap.journey.v1",
      JSON.stringify({ current: 3, answers: { 1: "a", 2: "b" }, songs: {} }),
    );
    setFake(makeFakeSupabase({ existing: null }));

    const result = await resolveJourneyForUser("user-1");

    expect(result).toEqual({ current: 3, answers: { 1: "a", 2: "b" }, songs: {} });
  });

  it("returns null when neither the server row nor the local cache exists", async () => {
    setFake(makeFakeSupabase({ existing: null }));

    const result = await resolveJourneyForUser("user-1");

    expect(result).toBeNull();
  });

  it("returns the local journey when the session is not authenticated (no user id)", async () => {
    localStorage.setItem(
      "soundmap.journey.v1",
      JSON.stringify({ current: 2, answers: { 1: "guest" }, songs: {} }),
    );

    const result = await resolveJourneyForUser(null);

    expect(result).toEqual({ current: 2, answers: { 1: "guest" }, songs: {} });
  });

  it("prefers the merged server copy when the server row is fuller than local", async () => {
    localStorage.setItem(
      "soundmap.journey.v1",
      JSON.stringify({ current: 1, answers: { 1: "local" }, songs: {} }),
    );
    setFake(
      makeFakeSupabase({
        existing: { current: 3, answers: { 1: "remote", 2: "remote2" }, songs: {} },
      }),
    );

    const result = await resolveJourneyForUser("user-1");

    expect(result).toEqual({ current: 3, answers: { 1: "remote", 2: "remote2" }, songs: {} });
  });
});

describe("saveRemoteJourney", () => {
  beforeEach(() => {
    localStorage.clear();
    dbCache.invalidate();
    setFake(null);
  });

  it("writes local first, then upserts to server with user_id", async () => {
    const fake = makeFakeSupabase({ existing: null });
    setFake(fake);

    await saveRemoteJourney("user-42", { current: 2, answers: { 1: "Song" }, songs: {} });

    // local written immediately
    const cached = JSON.parse(localStorage.getItem("soundmap.journey.v1")!);
    expect(cached).toEqual({ current: 2, answers: { 1: "Song" }, songs: {} });
    // upsert called with ownership user_id and onConflict
    expect(fake.calls.some((c) => c.startsWith("upsert:"))).toBe(true);
    expect(fake.calls.some((c) => c.includes('"user_id":"user-42"'))).toBe(true);
    expect(fake.calls.some((c) => c.endsWith(":user_id"))).toBe(true);
  });

  it("includes structured songs in the server upsert payload", async () => {
    const fake = makeFakeSupabase({ existing: null });
    setFake(fake);
    const selected = song({ album: "Sing-A-Longs" });

    await saveRemoteJourney("user-42", {
      current: 1,
      answers: { 1: "Upside Down" },
      songs: { 1: selected },
    });

    // local cache carries the structured song
    const cached = JSON.parse(localStorage.getItem("soundmap.journey.v1")!);
    expect(cached.songs).toEqual({ 1: selected });
    // the upsert payload sent to Supabase includes the songs column
    const upsertCall = fake.calls.find((c) => c.startsWith("upsert:"));
    expect(upsertCall).toBeTruthy();
    const payload = JSON.parse(upsertCall!.slice("upsert:".length).replace(/:user_id$/, ""));
    expect(payload.songs).toEqual({ 1: selected });
    expect(payload.user_id).toBe("user-42");
  });

  it("still writes local when Supabase is unavailable", async () => {
    setFake(null);

    await saveRemoteJourney("user-42", { current: 1, answers: { 1: "x" }, songs: {} });

    expect(localStorage.getItem("soundmap.journey.v1")).not.toBeNull();
  });

  it("does not throw on upsert failure", async () => {
    setFake(makeFakeSupabase({ existing: null, throwOnFrom: true }));

    await expect(
      saveRemoteJourney("user-42", { current: 1, answers: {}, songs: {} }),
    ).resolves.toBeUndefined();
    // local fallback still holds the data
    expect(localStorage.getItem("soundmap.journey.v1")).not.toBeNull();
  });
});

describe("clearRemoteJourney", () => {
  beforeEach(() => {
    localStorage.clear();
    dbCache.invalidate();
    setFake(null);
  });

  it("deletes server row and local cache", async () => {
    localStorage.setItem(
      "soundmap.journey.v1",
      JSON.stringify({ current: 2, answers: { 1: "x" } }),
    );
    const fake = makeFakeSupabase({ existing: null });
    setFake(fake);

    await clearRemoteJourney("user-9");

    expect(localStorage.getItem("soundmap.journey.v1")).toBeNull();
    expect(fake.calls.some((c) => c.startsWith("delete:eq:"))).toBe(true);
    expect(fake.calls.some((c) => c.includes("user_id:user-9"))).toBe(true);
  });

  it("clears local cache when Supabase unavailable", async () => {
    localStorage.setItem(
      "soundmap.journey.v1",
      JSON.stringify({ current: 2, answers: { 1: "x" } }),
    );
    setFake(null);

    await clearRemoteJourney("user-9");

    expect(localStorage.getItem("soundmap.journey.v1")).toBeNull();
  });
});

describe("withLocalPeriods — a restore never erases a locally stored period", () => {
  beforeEach(() => {
    localStorage.clear();
    dbCache.invalidate();
    setFake(null);
  });

  it("keeps the local period when the server copy carries none", async () => {
    const localSong = song({ period: "teen" });
    localStorage.setItem(
      "soundmap.journey.v1",
      JSON.stringify({ current: 1, answers: { 1: localSong.title }, songs: { 1: localSong } }),
    );
    // Server wins the merge (more answers) but its song has no period.
    const fake = makeFakeSupabase({
      existing: {
        current: 1,
        answers: { 1: localSong.title, 2: "Second" },
        songs: { 1: song() },
      },
    });
    setFake(fake);

    const result = await loadRemoteJourney("user-1");

    expect(result?.songs[1].period).toBe("teen");
    // The reconciled copy is written back to localStorage too.
    const cached = JSON.parse(localStorage.getItem("soundmap.journey.v1")!);
    expect(cached.songs[1].period).toBe("teen");
  });

  it("does not carry a local period onto a different track at the same index", async () => {
    const localSong = song({ providerId: "local-track", period: "teen" });
    localStorage.setItem(
      "soundmap.journey.v1",
      JSON.stringify({ current: 1, answers: { 1: localSong.title }, songs: { 1: localSong } }),
    );
    const remoteSong = song({ providerId: "remote-track" });
    setFake(
      makeFakeSupabase({
        existing: {
          current: 1,
          answers: { 1: remoteSong.title, 2: "Second" },
          songs: { 1: remoteSong },
        },
      }),
    );

    const result = await loadRemoteJourney("user-1");

    expect(result?.songs[1].providerId).toBe("remote-track");
    expect("period" in (result?.songs[1] ?? {})).toBe(false);
  });

  it("keeps the server's own period when both sides have one", async () => {
    const localSong = song({ period: "childhood" });
    localStorage.setItem(
      "soundmap.journey.v1",
      JSON.stringify({ current: 1, answers: { 1: localSong.title }, songs: { 1: localSong } }),
    );
    const remoteSong = song({ period: "now" });
    setFake(
      makeFakeSupabase({
        existing: {
          current: 1,
          answers: { 1: remoteSong.title, 2: "Second" },
          songs: { 1: remoteSong },
        },
      }),
    );

    const result = await loadRemoteJourney("user-1");

    expect(result?.songs[1].period).toBe("now");
  });
});

describe("encounter read integration (7.3)", () => {
  beforeEach(() => {
    localStorage.clear();
    dbCache.invalidate();
    setFake(null);
  });

  it("selects the encounters column", async () => {
    const fake = makeFakeSupabase({ existing: null });
    setFake(fake);

    await loadRemoteJourney("user-1");

    expect(fake.calls.filter((c) => c.startsWith("select:"))).toEqual([
      "select:current, answers, songs, encounters, encounters_meta, encounters_rev, encounters_conflicts",
    ]);
  });

  it("restores a valid encounter map from the server", async () => {
    const fake = makeFakeSupabase({
      existing: { current: 1, answers: { 1: "x" }, songs: {}, encounters: mapA() },
    });
    setFake(fake);

    const result = await loadRemoteJourney("user-1");

    expect(result?.encounters).toEqual(mapA());
    expect(JSON.parse(localStorage.getItem("soundmap.journey.v1")!).encounters).toEqual(mapA());
  });

  it("treats a null encounters column as absent (legacy)", async () => {
    const fake = makeFakeSupabase({
      existing: { current: 1, answers: { 1: "x" }, songs: {} },
    });
    setFake(fake);

    const result = await loadRemoteJourney("user-1");

    expect(result?.encounters).toBeUndefined();
    expect("encounters" in (result ?? {})).toBe(false);
  });

  it("keeps an explicit empty map as a clear", async () => {
    const fake = makeFakeSupabase({
      existing: { current: 1, answers: { 1: "x" }, songs: {}, encounters: {} },
    });
    setFake(fake);

    const result = await loadRemoteJourney("user-1");

    expect(result?.encounters).toEqual({});
  });

  it("retries once with the legacy select on 42703 + encounters", async () => {
    const fake = makeFakeSupabase({
      responses: [
        {
          data: null,
          error: {
            code: "42703",
            message: "column journeys.encounters does not exist",
            details: "",
            hint: "",
          },
        },
        { data: { current: 2, answers: { 1: "x" }, songs: {} }, error: null },
      ],
    });
    setFake(fake);

    const result = await loadRemoteJourney("user-1");

    expect(result?.current).toBe(2);
    expect(fake.calls.filter((c) => c.startsWith("select:"))).toEqual([
      "select:current, answers, songs, encounters, encounters_meta, encounters_rev, encounters_conflicts",
      "select:current, answers, songs",
    ]);
  });

  it("retries once with the legacy select on PGRST204 + encounters", async () => {
    const fake = makeFakeSupabase({
      responses: [
        {
          data: null,
          error: {
            code: "PGRST204",
            message: "Could not find the 'encounters' column of 'journeys' in the schema cache",
            details: "",
            hint: "",
          },
        },
        { data: { current: 3, answers: { 1: "x" }, songs: {} }, error: null },
      ],
    });
    setFake(fake);

    const result = await loadRemoteJourney("user-1");

    expect(result?.current).toBe(3);
    expect(fake.calls.filter((c) => c.startsWith("select:"))).toHaveLength(2);
  });

  it("does not retry when 42703 names a different column", async () => {
    localStorage.setItem(
      "soundmap.journey.v1",
      JSON.stringify({ current: 1, answers: { 1: "local" }, songs: {} }),
    );
    const fake = makeFakeSupabase({
      responses: [
        {
          data: null,
          error: {
            code: "42703",
            message: "column journeys.answers does not exist",
            details: "",
            hint: "",
          },
        },
      ],
    });
    setFake(fake);

    const result = await loadRemoteJourney("user-1");

    expect(result?.answers).toEqual({ 1: "local" });
    expect(fake.calls.filter((c) => c.startsWith("select:"))).toHaveLength(1);
  });

  it("does not retry for other error codes", async () => {
    localStorage.setItem(
      "soundmap.journey.v1",
      JSON.stringify({ current: 1, answers: { 1: "local" }, songs: {} }),
    );
    const fake = makeFakeSupabase({
      error: {
        code: "42501",
        message: "permission denied for table journeys",
        details: "",
        hint: "",
      },
    });
    setFake(fake);

    const result = await loadRemoteJourney("user-1");

    expect(result?.answers).toEqual({ 1: "local" });
    expect(fake.calls.filter((c) => c.startsWith("select:"))).toHaveLength(1);
  });

  it("local A + remote {}: clear wins in memory, local A is preserved", async () => {
    localStorage.setItem(
      "soundmap.journey.v1",
      JSON.stringify({
        current: 2,
        answers: { 1: "local" },
        songs: {},
        encounters: mapA(),
      }),
    );
    const fake = makeFakeSupabase({
      existing: { current: 1, answers: { 1: "remote" }, songs: {}, encounters: {} },
    });
    setFake(fake);

    const result = await loadRemoteJourney("user-1");

    expect(result?.encounters).toEqual({});
    expect(JSON.parse(localStorage.getItem("soundmap.journey.v1")!).encounters).toEqual(mapA());
    expect(dbCache.get<JourneyProgress>("journey:user-1")?.encounters).toEqual({});
    expect(fake.calls.some((c) => c.startsWith("upsert:") || c.startsWith("delete:"))).toBe(false);
  });

  it("local {} + remote B: clear wins in memory, remote B is not deleted", async () => {
    localStorage.setItem(
      "soundmap.journey.v1",
      JSON.stringify({
        current: 2,
        answers: { 1: "local" },
        songs: {},
        encounters: {},
      }),
    );
    const fake = makeFakeSupabase({
      existing: { current: 1, answers: { 1: "remote" }, songs: {}, encounters: mapB() },
    });
    setFake(fake);

    const result = await loadRemoteJourney("user-1");

    expect(result?.encounters).toEqual({});
    expect(JSON.parse(localStorage.getItem("soundmap.journey.v1")!).encounters).toEqual({});
    expect(dbCache.get<JourneyProgress>("journey:user-1")?.encounters).toEqual({});
    expect(fake.calls.some((c) => c.startsWith("upsert:") || c.startsWith("delete:"))).toBe(false);
  });

  it("local A + remote B (different stages): both stages survive, local A preserved", async () => {
    localStorage.setItem(
      "soundmap.journey.v1",
      JSON.stringify({
        current: 1,
        answers: { 1: "local" },
        songs: {},
        encounters: mapA(),
      }),
    );
    const fake = makeFakeSupabase({
      existing: {
        current: 2,
        answers: { 1: "remote", 2: "second" },
        songs: {},
        encounters: mapB(),
      },
    });
    setFake(fake);

    const result = await loadRemoteJourney("user-1");

    expect(result?.encounters).toEqual({ ...mapA(), ...mapB() });
    expect(JSON.parse(localStorage.getItem("soundmap.journey.v1")!).encounters).toEqual(mapA());
    expect(dbCache.get<JourneyProgress>("journey:user-1")?.encounters).toEqual({
      ...mapA(),
      ...mapB(),
    });
    expect(fake.calls.some((c) => c.startsWith("upsert:") || c.startsWith("delete:"))).toBe(false);
  });

  it("local absent + remote B: remote map is cached locally", async () => {
    const fake = makeFakeSupabase({
      existing: { current: 1, answers: { 1: "x" }, songs: {}, encounters: mapB() },
    });
    setFake(fake);

    const result = await loadRemoteJourney("user-1");

    expect(result?.encounters).toEqual(mapB());
    expect(JSON.parse(localStorage.getItem("soundmap.journey.v1")!).encounters).toEqual(mapB());
  });

  it("both sources absent: no encounters field", async () => {
    const fake = makeFakeSupabase({
      existing: { current: 1, answers: { 1: "x" }, songs: {} },
    });
    setFake(fake);

    const result = await loadRemoteJourney("user-1");

    expect("encounters" in (result ?? {})).toBe(false);
  });

  it("saveRemoteJourney keeps local encounters and does not send them to the server", async () => {
    localStorage.setItem(
      "soundmap.journey.v1",
      JSON.stringify({
        current: 1,
        answers: { 1: "local" },
        songs: {},
        encounters: mapA(),
      }),
    );
    const fake = makeFakeSupabase({ existing: null });
    setFake(fake);

    await saveRemoteJourney("user-42", { current: 2, answers: { 1: "x" }, songs: {} });

    expect(JSON.parse(localStorage.getItem("soundmap.journey.v1")!).encounters).toEqual(mapA());
    const upsertCall = fake.calls.find((c) => c.startsWith("upsert:"));
    expect(upsertCall).toBeTruthy();
    const payload = JSON.parse(upsertCall!.slice("upsert:".length).replace(/:user_id$/, ""));
    expect(payload.encounters).toBeUndefined();
  });
});

describe("7.3 G1–G4 — two-source encounter protection", () => {
  beforeEach(() => {
    localStorage.clear();
    dbCache.invalidate();
    setFake(null);
  });

  it("G1 — local base without encounters keeps the remote encounter map", async () => {
    localStorage.setItem(
      "soundmap.journey.v1",
      JSON.stringify({
        current: 2,
        answers: { 1: "local-1", 2: "local-2" },
        songs: {},
      }),
    );
    const fake = makeFakeSupabase({
      existing: {
        current: 1,
        answers: { 1: "remote-1" },
        songs: {},
        encounters: mapB(),
      },
    });
    setFake(fake);

    const result = await loadRemoteJourney("user-g1");

    expect(result?.encounters).toEqual(mapB());
    expect(JSON.parse(localStorage.getItem("soundmap.journey.v1")!).encounters).toEqual(mapB());
    expect(dbCache.get<JourneyProgress>("journey:user-g1")?.encounters).toEqual(mapB());
    expect(fake.calls.some((c) => c.startsWith("upsert:") || c.startsWith("delete:"))).toBe(false);
  });

  it("G2 — remote base without encounters keeps the local encounter map", async () => {
    localStorage.setItem(
      "soundmap.journey.v1",
      JSON.stringify({
        current: 1,
        answers: { 1: "local-1" },
        songs: {},
        encounters: mapA(),
      }),
    );
    const fake = makeFakeSupabase({
      existing: {
        current: 2,
        answers: { 1: "remote-1", 2: "remote-2" },
        songs: {},
      },
    });
    setFake(fake);

    const result = await loadRemoteJourney("user-g2");

    expect(result?.encounters).toEqual(mapA());
    expect(JSON.parse(localStorage.getItem("soundmap.journey.v1")!).encounters).toEqual(mapA());
    expect(dbCache.get<JourneyProgress>("journey:user-g2")?.encounters).toEqual(mapA());
    expect(fake.calls.some((c) => c.startsWith("upsert:") || c.startsWith("delete:"))).toBe(false);
  });

  it("G3 — local explicit clear wins over a fuller remote encounter map", async () => {
    localStorage.setItem(
      "soundmap.journey.v1",
      JSON.stringify({
        current: 1,
        answers: { 1: "local-1" },
        songs: {},
        encounters: {},
      }),
    );
    const fake = makeFakeSupabase({
      existing: {
        current: 2,
        answers: { 1: "remote-1", 2: "remote-2" },
        songs: {},
        encounters: mapB(),
      },
    });
    setFake(fake);

    const result = await loadRemoteJourney("user-g3");

    expect(result?.encounters).toEqual({});
    expect(JSON.parse(localStorage.getItem("soundmap.journey.v1")!).encounters).toEqual({});
    expect(dbCache.get<JourneyProgress>("journey:user-g3")?.encounters).toEqual({});
    expect(fake.calls.some((c) => c.startsWith("upsert:") || c.startsWith("delete:"))).toBe(false);
  });

  it("G4 — remote explicit clear wins over a local encounter map without overwriting it", async () => {
    localStorage.setItem(
      "soundmap.journey.v1",
      JSON.stringify({
        current: 1,
        answers: { 1: "local-1" },
        songs: {},
        encounters: mapA(),
      }),
    );
    const fake = makeFakeSupabase({
      existing: {
        current: 2,
        answers: { 1: "remote-1", 2: "remote-2" },
        songs: {},
        encounters: {},
      },
    });
    setFake(fake);

    const result = await loadRemoteJourney("user-g4");

    expect(result?.encounters).toEqual({});
    expect(JSON.parse(localStorage.getItem("soundmap.journey.v1")!).encounters).toEqual(mapA());
    expect(dbCache.get<JourneyProgress>("journey:user-g4")?.encounters).toEqual({});
    expect(fake.calls.some((c) => c.startsWith("upsert:") || c.startsWith("delete:"))).toBe(false);
  });
});

const parseUpsertPayload = (call: string): Record<string, unknown> =>
  JSON.parse(call.slice("upsert:".length).replace(/:user_id$/, "")) as Record<string, unknown>;

const parseUpdatePayload = (call: string): Record<string, unknown> =>
  JSON.parse(call.slice("update:".length)) as Record<string, unknown>;

describe("saveRemoteJourney — encounter write (7.4)", () => {
  beforeEach(() => {
    localStorage.clear();
    dbCache.invalidate();
    setFake(null);
  });

  it("includes encounters when defined and never sends server-owned fields", async () => {
    const fake = makeFakeSupabase({ existing: null });
    setFake(fake);

    await saveRemoteJourney("user-1", {
      current: 2,
      answers: { 1: "x" },
      songs: {},
      encounters: mapA(),
    });

    const upsertCall = fake.calls.find((call) => call.startsWith("upsert:"));
    expect(upsertCall).toBeTruthy();
    const payload = parseUpsertPayload(upsertCall!);
    expect(payload.encounters).toEqual(mapA());
    expect(payload.encounters_meta).toMatchObject({ 1: { origin: "client", state: "present" } });
    expect(payload.encounters_rev).toBeUndefined();
    expect(payload.encounters_conflicts).toBeUndefined();
  });

  it("omits encounters when undefined", async () => {
    const fake = makeFakeSupabase({ existing: null });
    setFake(fake);

    await saveRemoteJourney("user-1", { current: 2, answers: { 1: "x" }, songs: {} });

    const payload = parseUpsertPayload(fake.calls.find((call) => call.startsWith("upsert:"))!);
    expect("encounters" in payload).toBe(false);
  });

  it("never sends a null encounters value", async () => {
    const fake = makeFakeSupabase({ existing: null });
    setFake(fake);

    await saveRemoteJourney("user-1", {
      current: 2,
      answers: { 1: "x" },
      songs: {},
      encounters: null as unknown as EncounterMap,
    });

    const payload = parseUpsertPayload(fake.calls.find((call) => call.startsWith("upsert:"))!);
    expect("encounters" in payload).toBe(false);
  });

  it("retries once without encounters on 42703 and keeps the local map", async () => {
    const fake = makeFakeSupabase({
      existing: null,
      upsertResponses: [
        {
          error: {
            code: "42703",
            message: "column journeys.encounters does not exist",
            details: "",
            hint: "",
          },
        },
        { error: null },
      ],
    });
    setFake(fake);

    await saveRemoteJourney("user-1", {
      current: 2,
      answers: { 1: "x" },
      songs: {},
      encounters: mapA(),
    });

    const upserts = fake.calls.filter((call) => call.startsWith("upsert:"));
    expect(upserts).toHaveLength(2);
    expect(parseUpsertPayload(upserts[0]).encounters).toEqual(mapA());
    expect("encounters" in parseUpsertPayload(upserts[1])).toBe(false);
    expect(JSON.parse(localStorage.getItem("soundmap.journey.v1")!).encounters).toEqual(mapA());
  });

  it("retries once on PGRST204 + encounters", async () => {
    const fake = makeFakeSupabase({
      existing: null,
      upsertResponses: [
        {
          error: {
            code: "PGRST204",
            message: "Could not find the 'encounters' column of 'journeys' in the schema cache",
            details: "",
            hint: "",
          },
        },
        { error: null },
      ],
    });
    setFake(fake);

    await saveRemoteJourney("user-1", {
      current: 2,
      answers: { 1: "x" },
      songs: {},
      encounters: mapA(),
    });

    expect(fake.calls.filter((call) => call.startsWith("upsert:"))).toHaveLength(2);
  });

  it("does not retry for other errors", async () => {
    const fake = makeFakeSupabase({
      existing: null,
      upsertResponses: [
        { error: { code: "42501", message: "permission denied", details: "", hint: "" } },
      ],
    });
    setFake(fake);

    await saveRemoteJourney("user-1", {
      current: 2,
      answers: { 1: "x" },
      songs: {},
      encounters: mapA(),
    });

    expect(fake.calls.filter((call) => call.startsWith("upsert:"))).toHaveLength(1);
  });

  it("preserves a rich remote map through restore + save", async () => {
    const rich: EncounterMap = {
      1: [
        {
          id: "rich-1",
          stageQuestionId: 1,
          age: { kind: "exact", value: 9 },
          story: "A memory",
          emotion: "joy",
          tracks: [track({ providerId: "a" }), track({ providerId: "b" })],
        },
      ],
    };
    const fake = makeFakeSupabase({
      existing: { current: 1, answers: { 1: "x" }, songs: {}, encounters: rich },
      updateResponses: [
        {
          data: {
            current: 1,
            answers: { 1: "x" },
            songs: {},
            encounters: rich,
            encounters_meta: {},
            encounters_rev: 1,
            encounters_conflicts: {},
          },
          error: null,
        },
      ],
    });
    setFake(fake);

    const loaded = await loadRemoteJourney("user-1");
    expect(loaded?.encounters).toEqual(rich);

    await saveRemoteJourney("user-1", loaded!);
    const payload = parseUpdatePayload(fake.calls.find((call) => call.startsWith("update:"))!);
    expect(payload.encounters).toEqual(rich);
  });
});

describe("saveRemoteJourney — legacy mirror (7.5)", () => {
  beforeEach(() => {
    localStorage.clear();
    dbCache.invalidate();
    setFake(null);
  });

  it("writes the same mirror-consistent songs and encounters to local and remote", async () => {
    const fake = makeFakeSupabase({ existing: null });
    setFake(fake);
    const songs = { 1: song({ provider: "itunes", providerId: "c", title: "C" }) };
    const encounters = {
      1: [
        {
          ...encounter({ id: "e", stageQuestionId: 1 }),
          tracks: [track({ providerId: "a" }), track({ providerId: "b" })],
        },
      ],
    };

    await saveRemoteJourney("user-1", { current: 1, answers: {}, songs, encounters });

    const payload = parseUpsertPayload(fake.calls.find((call) => call.startsWith("upsert:"))!);
    expect(payload.songs).toEqual(songs);
    expect(
      (payload.encounters as EncounterMap)[1][0].tracks.map((item) => item.providerId),
    ).toEqual(["a", "b", "c"]);

    const local = loadJourney();
    expect(local?.songs).toEqual(songs);
    expect(local?.encounters![1][0].tracks.map((item) => item.providerId)).toEqual(["a", "b", "c"]);
  });

  it("clears both songs and encounters on an explicit {}", async () => {
    const fake = makeFakeSupabase({ existing: null });
    setFake(fake);

    await saveRemoteJourney("user-1", {
      current: 1,
      answers: {},
      songs: { 1: song({ provider: "itunes", providerId: "1" }) },
      encounters: {},
    });

    const payload = parseUpsertPayload(fake.calls.find((call) => call.startsWith("upsert:"))!);
    expect(payload.songs).toEqual({});
    expect(payload.encounters).toEqual({});
    expect(loadJourney()?.songs).toEqual({});
    expect(loadJourney()?.encounters).toEqual({});
  });

  it("removes only the cleared stage's mirror song", async () => {
    const fake = makeFakeSupabase({ existing: null });
    setFake(fake);
    const songs = {
      1: song({ provider: "itunes", providerId: "1" }),
      2: song({ provider: "itunes", providerId: "2" }),
    };

    await saveRemoteJourney("user-1", {
      current: 1,
      answers: {},
      songs,
      encounters: { 1: [] },
    });

    const payload = parseUpsertPayload(fake.calls.find((call) => call.startsWith("upsert:"))!);
    expect(payload.songs).toEqual({ 2: songs[2] });
    expect(payload.encounters).toEqual({ 1: [] });
    expect(loadJourney()?.songs).toEqual({ 2: songs[2] });
  });

  it("does not backfill a legacy songs-only payload at the storage layer", async () => {
    const fake = makeFakeSupabase({ existing: null });
    setFake(fake);

    await saveRemoteJourney("user-1", {
      current: 1,
      answers: {},
      songs: { 1: song({ provider: "itunes", providerId: "a" }) },
    });

    const payload = parseUpsertPayload(fake.calls.find((call) => call.startsWith("upsert:"))!);
    expect("encounters" in payload).toBe(false);
    expect(loadJourney()?.encounters).toBeUndefined();
  });

  it("retries pre-0006 with mirror-normalized songs and no encounters", async () => {
    const fake = makeFakeSupabase({
      existing: null,
      upsertResponses: [
        {
          error: {
            code: "42703",
            message: "column journeys.encounters does not exist",
            details: "",
            hint: "",
          },
        },
        { error: null },
      ],
    });
    setFake(fake);
    const songs = { 1: song({ provider: "itunes", providerId: "c", title: "C" }) };
    const encounters = {
      1: [
        {
          ...encounter({ id: "e", stageQuestionId: 1 }),
          tracks: [track({ providerId: "a" }), track({ providerId: "b" })],
        },
      ],
    };

    await saveRemoteJourney("user-1", { current: 1, answers: {}, songs, encounters });

    const upserts = fake.calls.filter((call) => call.startsWith("upsert:"));
    expect(upserts).toHaveLength(2);
    const first = parseUpsertPayload(upserts[0]);
    expect(first.songs).toEqual(songs);
    expect((first.encounters as EncounterMap)[1][0].tracks.map((item) => item.providerId)).toEqual([
      "a",
      "b",
      "c",
    ]);
    const retry = parseUpsertPayload(upserts[1]);
    expect("encounters" in retry).toBe(false);
    expect(retry.songs).toEqual(songs);
    expect(loadJourney()?.songs).toEqual(songs);
  });

  it("is idempotent across repeated remote saves", async () => {
    const fake = makeFakeSupabase({ existing: null });
    setFake(fake);
    const songs = { 1: song({ provider: "itunes", providerId: "c" }) };
    const encounters = {
      1: [
        {
          ...encounter({ id: "e", stageQuestionId: 1 }),
          tracks: [track({ providerId: "a" }), track({ providerId: "b" })],
        },
      ],
    };

    await saveRemoteJourney("user-1", { current: 1, answers: {}, songs, encounters });
    await saveRemoteJourney("user-1", { current: 1, answers: {}, songs, encounters });

    const upserts = fake.calls.filter((call) => call.startsWith("upsert:"));
    expect(upserts).toHaveLength(2);
    for (const call of upserts) {
      const payload = parseUpsertPayload(call);
      expect(
        (payload.encounters as EncounterMap)[1][0].tracks.map((item) => item.providerId),
      ).toEqual(["a", "b", "c"]);
    }
  });
});

describe("saveRemoteJourney — 7.6 CAS and retry", () => {
  beforeEach(() => {
    localStorage.clear();
    dbCache.invalidate();
    setFake(null);
  });

  it("records rev 0 after the first encounter insert and uses CAS next time", async () => {
    const fake = makeFakeSupabase({
      existing: null,
      updateResponses: [
        {
          data: {
            current: 1,
            answers: { 1: "x" },
            songs: {},
            encounters: mapA(),
            encounters_meta: {},
            encounters_rev: 1,
            encounters_conflicts: {},
          },
          error: null,
        },
      ],
    });
    setFake(fake);

    await saveRemoteJourneyResult("user-1", {
      current: 1,
      answers: { 1: "x" },
      songs: {},
      encounters: mapA(),
    });
    expect(JSON.parse(localStorage.getItem("soundmap.journey.v1")!).encounters_rev).toBe(0);

    await saveRemoteJourneyResult("user-1", {
      current: 1,
      answers: { 1: "x" },
      songs: {},
      encounters: mapA(),
    });

    expect(fake.calls).toContain("eq:encounters_rev:0");
    expect(fake.calls.some((call) => call.startsWith("update:{"))).toBe(true);
  });

  it("persists the losing snapshot even when the local map is preserved", async () => {
    localStorage.setItem(
      "soundmap.journey.v1",
      JSON.stringify({
        current: 1,
        answers: { 1: "local" },
        songs: {},
        encounters: mapA(),
        encounters_meta: { 1: { updatedAt: "2026-01-01T00:00:00.000Z" } },
        encounters_rev: 1,
      }),
    );
    const remoteRow = {
      current: 1,
      answers: { 1: "remote" },
      songs: {},
      encounters: {
        1: [encounter({ tracks: [track({ providerId: "remote-b" })] })],
      },
      encounters_meta: { 1: { updatedAt: "2026-01-02T00:00:00.000Z" } },
      encounters_rev: 2,
      encounters_conflicts: {},
    };
    const fake = makeFakeSupabase({ existing: remoteRow });
    setFake(fake);

    const result = await loadRemoteJourney("user-1");

    expect(result?.encounters![1][0].tracks[0].providerId).toBe("remote-b");
    const cached = JSON.parse(localStorage.getItem("soundmap.journey.v1")!);
    // 7.3 guard keeps the local map; the losing snapshot is still persisted.
    expect(cached.encounters[1][0].tracks[0].providerId).toBe("14617433");
    expect(cached.encounters_conflicts["1"][0].loser).toBe("local");
    expect(cached.encounters_rev).toBe(2);
  });

  it("does not blind-upsert an existing row when the local revision is missing", async () => {
    localStorage.setItem(
      "soundmap.journey.v1",
      JSON.stringify({
        current: 1,
        answers: { 1: "local" },
        songs: {},
        encounters: mapA(),
        encounters_meta: { 1: { updatedAt: "2026-01-01T00:00:00.000Z" } },
      }),
    );
    const remoteRow = {
      current: 2,
      answers: { 1: "remote", 2: "remote-2" },
      songs: {},
      encounters: mapB(),
      encounters_meta: { 2: { updatedAt: "2026-01-02T00:00:00.000Z" } },
      encounters_rev: 2,
      encounters_conflicts: {},
    };
    const fake = makeFakeSupabase({
      existing: remoteRow,
      updateResponses: [
        {
          data: {
            ...remoteRow,
            encounters: { ...mapA(), ...mapB() },
            encounters_rev: 3,
          },
          error: null,
        },
      ],
    });
    setFake(fake);

    const result = await saveRemoteJourneyResult("user-1", {
      current: 1,
      answers: { 1: "local" },
      songs: {},
      encounters: mapA(),
    });

    expect(result).toMatchObject({ status: "saved", attempts: 1 });
    expect(fake.calls.filter((call) => call.startsWith("upsert:"))).toHaveLength(0);
    expect(fake.calls).toContain("eq:encounters_rev:2");
    const update = fake.calls.find((call) => call.startsWith("update:{"));
    expect(Object.keys(parseUpdatePayload(update!).encounters as object)).toEqual(["1", "2"]);
  });

  it("detects a revision mismatch, re-reads and retries with the new revision", async () => {
    localStorage.setItem(
      "soundmap.journey.v1",
      JSON.stringify({
        current: 1,
        answers: { 1: "local" },
        songs: {},
        encounters: mapA(),
        encounters_meta: { 1: { updatedAt: "2026-01-01T00:00:00.000Z" } },
        encounters_rev: 1,
      }),
    );
    const remoteRow = {
      current: 2,
      answers: { 1: "remote", 2: "remote-2" },
      songs: {},
      encounters: mapB(),
      encounters_meta: { 2: { updatedAt: "2026-01-02T00:00:00.000Z" } },
      encounters_rev: 2,
      encounters_conflicts: {},
    };
    const fake = makeFakeSupabase({
      responses: [{ data: remoteRow, error: null }],
      updateResponses: [
        { data: null, error: null },
        {
          data: {
            ...remoteRow,
            encounters: { ...mapA(), ...mapB() },
            encounters_rev: 3,
          },
          error: null,
        },
      ],
    });
    setFake(fake);

    const result = await saveRemoteJourneyResult("user-1", {
      current: 1,
      answers: { 1: "local" },
      songs: {},
      encounters: mapA(),
    });

    expect(result).toMatchObject({ status: "saved", attempts: 2 });
    const updates = fake.calls.filter((call) => call.startsWith("update:{"));
    expect(updates).toHaveLength(2);
    expect(parseUpdatePayload(updates[0]).encounters).toEqual(mapA());
    expect(Object.keys(parseUpdatePayload(updates[1]).encounters as object)).toEqual(["1", "2"]);
    expect(fake.calls).toContain("eq:encounters_rev:1");
    expect(fake.calls).toContain("eq:encounters_rev:2");
  });

  it("exhausts the retry limit without a blind overwrite and keeps the loser snapshot", async () => {
    localStorage.setItem(
      "soundmap.journey.v1",
      JSON.stringify({
        current: 1,
        answers: { 1: "local" },
        songs: {},
        encounters: mapA(),
        encounters_meta: { 1: { updatedAt: "2026-01-01T00:00:00.000Z" } },
        encounters_rev: 1,
      }),
    );
    const remoteRow = {
      current: 1,
      answers: { 1: "remote" },
      songs: {},
      encounters: {
        1: [encounter({ tracks: [track({ providerId: "remote-b" })] })],
      },
      encounters_meta: { 1: { updatedAt: "2026-01-02T00:00:00.000Z" } },
      encounters_rev: 2,
      encounters_conflicts: {},
    };
    const fake = makeFakeSupabase({
      responses: [
        { data: remoteRow, error: null },
        { data: remoteRow, error: null },
        { data: remoteRow, error: null },
      ],
      updateResponses: [
        { data: null, error: null },
        { data: null, error: null },
        { data: null, error: null },
      ],
    });
    setFake(fake);

    const result = await saveRemoteJourneyResult("user-1", {
      current: 1,
      answers: { 1: "local" },
      songs: {},
      encounters: mapA(),
    });

    expect(result).toEqual({ status: "cas-exhausted", attempts: 3 });
    expect(fake.calls.filter((call) => call.startsWith("upsert:"))).toHaveLength(0);
    expect(fake.calls.filter((call) => call.startsWith("update:{")).length).toBe(3);

    const cached = JSON.parse(localStorage.getItem("soundmap.journey.v1")!);
    expect(cached.encounters[1][0].tracks[0].providerId).toBe("remote-b");
    expect(cached.encounters_conflicts["1"][0].loser).toBe("local");
    expect(cached.encounters_conflicts["1"][0].encounters[0].tracks[0].providerId).toBe("14617433");
  });

  it("falls back to the legacy upsert when encounters columns are missing", async () => {
    localStorage.setItem(
      "soundmap.journey.v1",
      JSON.stringify({
        current: 1,
        answers: { 1: "local" },
        songs: {},
        encounters: mapA(),
        encounters_rev: 1,
      }),
    );
    const fake = makeFakeSupabase({
      updateResponses: [
        {
          data: null,
          error: {
            code: "42703",
            message: "column journeys.encounters does not exist",
            details: "",
            hint: "",
          },
        },
      ],
    });
    setFake(fake);

    const result = await saveRemoteJourneyResult("user-1", {
      current: 1,
      answers: { 1: "local" },
      songs: {},
      encounters: mapA(),
    });

    expect(result).toMatchObject({ status: "legacy", attempts: 1 });
    const upsert = fake.calls.find((call) => call.startsWith("upsert:"));
    expect(upsert).toBeTruthy();
    expect(parseUpsertPayload(upsert!).encounters).toBeUndefined();
  });
});
