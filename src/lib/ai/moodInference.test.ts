import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { MOOD_SET } from "./moodInference";
import {
  buildMoodPrompt,
  callGeminiMoodInference,
  parseMoodResponse,
} from "./moodInference.server";

/**
 * moodInference kontrat testleri.
 *
 * Gerçek API çağrısı yapılmaz — `callGeminiMoodInference`'ın `fetchImpl`
 * injectable pattern'i ile mock fetch kullanılır (orchestra.ts'teki desen).
 * `inferMood`'un kendisi bir server fonksiyonu olduğu için, kontratı
 * server modülünün saf parçaları (prompt kurma, parse/validate, fetch çağrısı)
 * üzerinden test ediyoruz — generateAnalysis.server.test.ts'in
 * `callGeminiPoeticAnalyzer`'ı test ettiği desenle aynı.
 */

// `callGeminiMoodInference` (OpenRouter üzerinden) key yoksa fetch'e hiç
// gitmez (null döner) — test ortamında key stub'layarak mock fetch'in gerçekten
// çağrıldığını garanti ederiz.
beforeAll(() => {
  vi.stubEnv("OPENROUTER_API_KEY", "test-key");
});
afterAll(() => {
  vi.unstubAllEnvs();
});

/** Mock fetch: verilen JSON gövdesini choices[0].message.content olarak döner. */
function mockFetchReturning(content: string): typeof fetch {
  return vi.fn(async () => {
    const payload = { choices: [{ message: { content } }] };
    return new Response(JSON.stringify(payload), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }) as unknown as typeof fetch;
}

describe("inferMood kontratı", () => {
  it("bilinmeyen bir şarkı için null döner (uydurmaz)", async () => {
    const fetchImpl = mockFetchReturning('{"mood": null}');
    const raw = await callGeminiMoodInference(
      buildMoodPrompt({ title: "Obscure", artist: "Nobody", genre: null }),
      { fetchImpl },
    );
    expect(parseMoodResponse(raw)).toBeNull();
  });

  it("dönen değer her zaman 9 kapalı mood setinden biridir (veya null)", async () => {
    // Geçerli mood → sette kalır.
    const fetchImpl = mockFetchReturning('{"mood": "Melancholic"}');
    const raw = await callGeminiMoodInference(
      buildMoodPrompt({ title: "Fragile", artist: "Sting", genre: "Rock" }),
      { fetchImpl },
    );
    const mood = parseMoodResponse(raw);
    expect(mood === null || (MOOD_SET as readonly string[]).includes(mood)).toBe(true);

    // Set dışı / halüsinasyon → null'a düşer, asla serbest metin geçmez.
    expect(parseMoodResponse('{"mood": "Sad but also happy"}')).toBeNull();
    expect(parseMoodResponse('{"mood": "FakeMood"}')).toBeNull();
  });

  it("aynı girdi aynı çıktıyı üretir (deterministik)", async () => {
    const fetchImpl = mockFetchReturning('{"mood": "Nostalgic"}');
    const prompt = buildMoodPrompt({ title: "Take On Me", artist: "a-ha", genre: "Synth-pop" });
    const [a, b] = await Promise.all([
      callGeminiMoodInference(prompt, { fetchImpl }),
      callGeminiMoodInference(prompt, { fetchImpl }),
    ]);
    expect(a).toBe(b);
    expect(parseMoodResponse(a)).toBe("Nostalgic");
  });

  it("sisteme tanı-dışı kimlik satırı taşır (never a clinician)", async () => {
    // Capture the outbound request body to assert the system prompt's identity line.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let capturedBody: any = null;
    const fetchImpl = vi.fn(async (_url: unknown, init?: RequestInit) => {
      capturedBody = init?.body;
      return new Response(
        JSON.stringify({ choices: [{ message: { content: '{"mood": null}' } }] }),
        {
          status: 200,
          headers: { "content-type": "application/json" },
        },
      );
    }) as unknown as typeof fetch;

    await callGeminiMoodInference(
      buildMoodPrompt({ title: "Fragile", artist: "Sting", genre: "Rock" }),
      {
        fetchImpl,
      },
    );
    expect(capturedBody).toBeTruthy();
    const parsed = JSON.parse(String(capturedBody));
    const system = parsed.messages?.find((m: { role: string }) => m.role === "system");
    expect(system?.content).toContain("never a clinician or diagnostician");
  });

  it("MOOD_SET, ANA_YASA §5.1'deki 9 mood'u içerir", () => {
    expect(MOOD_SET).toHaveLength(9);
    expect(MOOD_SET).toEqual([
      "Energetic",
      "Euphoric",
      "Playful",
      "Romantic",
      "Melancholic",
      "Dreamy",
      "Nostalgic",
      "Dark",
      "World",
    ]);
  });
});

describe("callGeminiMoodInference — failure categories (no bodies logged)", () => {
  beforeEach(() => {
    vi.stubEnv("OPENROUTER_API_KEY", "test-key");
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.stubEnv("OPENROUTER_API_KEY", "test-key");
  });

  const prompt = () =>
    buildMoodPrompt({ title: "Master of Puppets", artist: "Metallica", genre: "Metal" });

  it("classifies a missing key as 'missing-key'", async () => {
    vi.stubEnv("OPENROUTER_API_KEY", "");
    const onFailure = vi.fn();
    const raw = await callGeminiMoodInference(prompt(), { onFailure });
    expect(raw).toBeNull();
    expect(onFailure).toHaveBeenCalledWith("missing-key");
  });

  it("classifies an unparseable 2xx body as 'parse'", async () => {
    const onFailure = vi.fn();
    const fetchImpl = vi.fn(
      async () => new Response("not json", { status: 200 }),
    ) as unknown as typeof fetch;
    const raw = await callGeminiMoodInference(prompt(), { fetchImpl, onFailure });
    expect(raw).toBeNull();
    expect(onFailure).toHaveBeenCalledWith("parse");
  });

  it("classifies a provider error as 'http-<status>'", async () => {
    const onFailure = vi.fn();
    const fetchImpl = vi.fn(
      async () => new Response("{}", { status: 500 }),
    ) as unknown as typeof fetch;
    const raw = await callGeminiMoodInference(prompt(), { fetchImpl, onFailure });
    expect(raw).toBeNull();
    expect(onFailure).toHaveBeenCalledWith("http-500");
  });

  it("classifies an aborted request as 'timeout'", async () => {
    const onFailure = vi.fn();
    const controller = new AbortController();
    controller.abort();
    const fetchImpl = vi.fn(async () => {
      throw new DOMException("aborted", "AbortError");
    }) as unknown as typeof fetch;
    const raw = await callGeminiMoodInference(prompt(), {
      fetchImpl,
      signal: controller.signal,
      onFailure,
    });
    expect(raw).toBeNull();
    expect(onFailure).toHaveBeenCalledWith("timeout");
  });
});
